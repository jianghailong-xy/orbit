package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The guide's machine checks (docs/guide-in-ask-design.md §4.4, board docs/mocks/guide-in-ask 02 ③): a few named,
// read-only looks at this machine, asked for by a person in the guide's panel, collected here, redacted here
// (guide_redact.go), and shown to that person before anything reaches a model. The question rides a heartbeat and the
// answer goes back by a POST of its own, as the directory probe's does (dir_probe.go).
//
// The checks are a fixed list, and this file is all of them:
//
//	runner-log  the runner's own newest log lines, from memory;
//	engine      one engine this runner already probes: installed, its version, signed in or not;
//	workspace   one workspace's folder, as the control plane listed it: there, a directory, writable, and how many
//	            files git says changed. Never a file's name or contents.
//
// No check takes a path, a file name, a command or an argument. A workspace is named by its id and an engine by its
// name; anything else in a request — an unknown check, an unknown field, an id that is not one of this runner's — is
// refused, and nothing is opened or run for it. No model runs here.
const guideProbeCapabilityV1 = "guide-probe/v1"

const (
	guideProbeRunnerLog = "runner-log"
	guideProbeEngine    = "engine"
	guideProbeWorkspace = "workspace"

	// The most checks one collection runs, and the most log lines one answers with.
	guideProbeMaxItems = 8
	guideProbeLogLines = 200
)

// GuideProbeCommand mirrors @orbit/shared GuideProbeCommand. Each check stays raw until it is read strictly
// (readGuideProbeItem), so a field no check has is seen and refused rather than dropped by the decoder.
type GuideProbeCommand struct {
	ID          string            `json:"id"`
	Probes      []json.RawMessage `json:"probes"`
	RequestedAt string            `json:"requestedAt,omitempty"`
}

// guideProbeItem is one check as asked: its name and, for an engine or a workspace, which one.
type guideProbeItem struct {
	Name        string `json:"name"`
	Engine      string `json:"engine,omitempty"`
	WorkspaceID string `json:"workspaceId,omitempty"`
}

// GuideProbeOutput mirrors @orbit/shared GuideProbeOutput: one check's answer, redacted.
type GuideProbeOutput struct {
	Name        string                 `json:"name"`
	Engine      string                 `json:"engine,omitempty"`
	WorkspaceID string                 `json:"workspaceId,omitempty"`
	Refused     string                 `json:"refused,omitempty"`
	Lines       []string               `json:"lines,omitempty"`
	Facts       map[string]interface{} `json:"facts,omitempty"`
}

// RunnerGuideProbeResult mirrors @orbit/shared RunnerGuideProbeResult: POST /runner/guide-probe-result.
type RunnerGuideProbeResult struct {
	ID        string             `json:"id"`
	Outputs   []GuideProbeOutput `json:"outputs"`
	Redaction string             `json:"redaction"`
}

// What a refused check is told. None repeats what was asked: a refusal must not carry the path it refused.
const (
	guideRefusedUnknown   = "not one of the checks this runner collects"
	guideRefusedShape     = "a check names only itself and, for an engine or a workspace, which one"
	guideRefusedEngine    = "not an engine this runner knows"
	guideRefusedWorkspace = "not a workspace on this machine"
	guideRefusedTooMany   = "one collection runs at most 8 checks"
)

// ── The runner's own log, kept in memory ────────────────────────────────────────────────────────

// guideLog holds the newest lines logln wrote. A service manager decides where the runner's output goes — a file
// under launchd, the journal under systemd — so the log check reads none of those: it answers from here, and opens
// no file at all.
var guideLog = &guideLogRing{}

type guideLogRing struct {
	mu    sync.Mutex
	lines [guideProbeLogLines]string
	next  int
	count int
}

func (r *guideLogRing) add(line string) {
	r.mu.Lock()
	r.lines[r.next] = line
	r.next = (r.next + 1) % len(r.lines)
	if r.count < len(r.lines) {
		r.count++
	}
	r.mu.Unlock()
}

// snapshot is the lines held, oldest first.
func (r *guideLogRing) snapshot() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]string, 0, r.count)
	for i := 0; i < r.count; i++ {
		out = append(out, r.lines[(r.next-r.count+i+len(r.lines))%len(r.lines)])
	}
	return out
}

// ── The workspaces this runner may look at ──────────────────────────────────────────────────────

// guideWorkspaces is each workspace's folder on this machine by workspace id, as the last full heartbeat answer
// listed them (HeartbeatResponse.AgentDirs). It is the whole set a workspace check may look at.
var guideWorkspaces atomic.Pointer[map[string]string]

func setGuideWorkspaces(targets []AgentDirTarget) {
	dirs := make(map[string]string, len(targets))
	for _, target := range targets {
		if target.AgentID != "" && target.WorkDir != "" {
			dirs[strings.ToLower(target.AgentID)] = target.WorkDir
		}
	}
	guideWorkspaces.Store(&dirs)
}

func knownGuideWorkspaces() map[string]string {
	if dirs := guideWorkspaces.Load(); dirs != nil {
		return *dirs
	}
	return nil
}

// ── Collecting ──────────────────────────────────────────────────────────────────────────────────

// guideProbeSources is what the checks read. A struct so a test can stand in each.
type guideProbeSources struct {
	logLines   func() []string
	engines    func() []EngineHealthReport
	workspaces func() map[string]string
	// look is what is at one workspace folder; a variable so a test can stand in a disk.
	look func(ctx context.Context, dir string) map[string]interface{}
	// names are this machine's own, for the redactor: its user, its host name.
	names func() []string
}

// startGuideProbe answers a heartbeat's guideProbeRequest off the heartbeat's goroutine, as startDirProbe does and for
// its reason. Handed over once, never redelivered: a person who gets no answer presses Collect again.
func startGuideProbe(cmd *GuideProbeCommand, ops *countedOps, sources guideProbeSources, report func(RunnerGuideProbeResult) error) {
	if cmd == nil || cmd.ID == "" {
		return
	}
	ops.Add(1)
	go func(cmd GuideProbeCommand) {
		defer ops.Done()
		if err := report(collectGuideProbes(cmd, sources, agentDirProbeTimeout)); err != nil {
			logln("guide-probe-result POST failed:", err)
		}
	}(*cmd)
}

// collectGuideProbes runs each check asked for, or refuses it, and redacts everything it answers with. The redaction
// is the last thing that happens to the result, over every string in it, so no check can hand back text that skipped
// it.
func collectGuideProbes(cmd GuideProbeCommand, sources guideProbeSources, timeout time.Duration) RunnerGuideProbeResult {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	workspaces := sources.workspaces()
	outputs := make([]GuideProbeOutput, 0, len(cmd.Probes))
	for i, raw := range cmd.Probes {
		if i >= guideProbeMaxItems {
			outputs = append(outputs, GuideProbeOutput{Name: "", Refused: guideRefusedTooMany})
			break
		}
		item, refusal := readGuideProbeItem(raw)
		out := GuideProbeOutput{Name: item.Name, Engine: item.Engine, WorkspaceID: item.WorkspaceID}
		switch {
		case refusal != "":
			// Nothing of a refused check is echoed but the name of a check this runner has.
			out = GuideProbeOutput{Name: knownGuideProbeName(item.Name), Refused: refusal}
		case item.Name == guideProbeRunnerLog:
			out.Lines = sources.logLines()
			if len(out.Lines) > guideProbeLogLines {
				out.Lines = out.Lines[len(out.Lines)-guideProbeLogLines:]
			}
		case item.Name == guideProbeEngine:
			facts, ok := guideEngineFacts(sources.engines(), item.Engine)
			if !ok {
				out = GuideProbeOutput{Name: guideProbeEngine, Refused: guideRefusedEngine}
				break
			}
			out.Facts = facts
		case item.Name == guideProbeWorkspace:
			dir, ok := workspaces[strings.ToLower(item.WorkspaceID)]
			if !ok {
				out = GuideProbeOutput{Name: guideProbeWorkspace, Refused: guideRefusedWorkspace}
				break
			}
			out.Facts = sources.look(ctx, dir)
		}
		outputs = append(outputs, out)
	}
	names := sources.names()
	for _, dir := range workspaces {
		names = append(names, filepath.Base(filepath.Clean(expandTilde(dir))))
	}
	return redactGuideProbeResult(RunnerGuideProbeResult{ID: cmd.ID, Outputs: outputs}, newGuideRedactor(names...))
}

// knownGuideProbeName is name when it is one of the checks, and nothing otherwise.
func knownGuideProbeName(name string) string {
	switch name {
	case guideProbeRunnerLog, guideProbeEngine, guideProbeWorkspace:
		return name
	}
	return ""
}

// readGuideProbeItem reads one check strictly: its name is one of the three, it carries exactly the fields that name
// takes, and nothing else. A check that names a path, a file, a command or arguments has a field no check has, and is
// refused here, before anything is looked at.
func readGuideProbeItem(raw json.RawMessage) (guideProbeItem, string) {
	var item guideProbeItem
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&item); err != nil {
		// Read again loosely, only to say which check was refused.
		var named struct {
			Name string `json:"name"`
		}
		_ = json.Unmarshal(raw, &named)
		return guideProbeItem{Name: named.Name}, guideRefusedShape
	}
	switch item.Name {
	case guideProbeRunnerLog:
		if item.Engine != "" || item.WorkspaceID != "" {
			return item, guideRefusedShape
		}
	case guideProbeEngine:
		if item.Engine == "" || item.WorkspaceID != "" {
			return item, guideRefusedShape
		}
	case guideProbeWorkspace:
		if item.WorkspaceID == "" || item.Engine != "" {
			return item, guideRefusedShape
		}
	default:
		return item, guideRefusedUnknown
	}
	return item, ""
}

// guideEngineFacts is what the runner's own engine probe last found for one engine, by name. The name is only ever
// compared with the engines the probe reported: it is never joined to a path or run.
func guideEngineFacts(reports []EngineHealthReport, engine string) (map[string]interface{}, bool) {
	for _, report := range reports {
		if report.Engine != engine {
			continue
		}
		facts := map[string]interface{}{
			"installed": report.Installed,
			"version":   report.Version,
			"signedIn":  report.Auth,
			// Whether an install or an update failed, not what the installer said: the guide is given causes Orbit
			// classified, never an engine's or an installer's own message.
			"installFailed": report.InstallationError != "",
		}
		if report.Update != nil {
			facts["updateFailed"] = report.Update.Status == "failed"
		}
		return facts, true
	}
	return nil, false
}

// lookAtGuideWorkspace is what is at one workspace's folder: flags and counts, never a name. The folder is the one the
// control plane listed for the workspace; nothing about it comes from the request.
func lookAtGuideWorkspace(ctx context.Context, dir string) map[string]interface{} {
	facts := map[string]interface{}{"exists": false}
	expanded := expandTilde(dir)
	abs, err := filepath.Abs(expanded)
	if err != nil || expanded == "~" || strings.HasPrefix(expanded, "~/") {
		facts["couldNotLook"] = true
		return facts
	}
	look := lookAtDir(ctx, abs)
	if look.statErr != nil {
		if !os.IsNotExist(look.statErr) {
			facts["couldNotLook"] = true
		}
		return facts
	}
	facts["exists"], facts["isDirectory"], facts["isGitRepository"] = true, look.info.IsDir(), look.isGit
	if !look.info.IsDir() {
		return facts
	}
	// access(2), which writes nothing. Windows has no such question to ask of a directory, so it is left unsaid there.
	if runtime.GOOS != "windows" {
		facts["writable"] = enginePathWriteError(abs) == nil
	}
	if look.free != nil {
		facts["freeBytes"] = *look.free
	}
	if look.isGit {
		// --no-optional-locks: a status that refreshed the index would write to the repository.
		if status, err := gitCtx(ctx, abs, "--no-optional-locks", "status", "--porcelain"); err == nil {
			changed, untracked := 0, 0
			for _, line := range strings.Split(status, "\n") {
				switch {
				case strings.HasPrefix(line, "??"):
					untracked++
				case strings.TrimSpace(line) != "":
					changed++
				}
			}
			facts["changedFiles"], facts["untrackedFiles"] = changed, untracked
		}
		_, err := gitCtx(ctx, abs, "symbolic-ref", "-q", "HEAD")
		facts["onABranch"] = err == nil
	}
	return facts
}

// guideMachineNames are the names that say whose machine this is: the account the runner runs as, its home folder's
// name, and the host name, whole and without its domain.
func guideMachineNames() []string {
	var names []string
	if u, err := user.Current(); err == nil {
		names = append(names, u.Username, u.Name)
		// Windows spells it DOMAIN\user.
		if i := strings.LastIndexAny(u.Username, `\/`); i >= 0 {
			names = append(names, u.Username[i+1:])
		}
	}
	if home := userHome(); home != "" {
		names = append(names, filepath.Base(home))
	}
	if host, err := os.Hostname(); err == nil {
		names = append(names, host, strings.SplitN(host, ".", 2)[0])
	}
	return names
}

// redactGuideProbeResult redacts every string a result carries — each log line, each fact that is text, each refusal —
// and marks the result as redacted. A check's name and ids are its own vocabulary and the control plane's, and stay.
func redactGuideProbeResult(result RunnerGuideProbeResult, redactor *guideRedactor) RunnerGuideProbeResult {
	for i := range result.Outputs {
		out := &result.Outputs[i]
		for j, line := range out.Lines {
			out.Lines[j] = redactor.text(line)
		}
		for key, value := range out.Facts {
			if text, ok := value.(string); ok {
				out.Facts[key] = redactor.text(text)
			}
		}
	}
	result.Redaction = guideRedactionV1
	return result
}
