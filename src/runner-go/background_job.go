package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Runner-hosted background jobs. The agent asks (over the per-session socket in
// background_socket.go), the runner spawns, and the runner waits — so a job's life
// ends when it exits, when the session ends, or when somebody kills it. Recycling
// the engine is not on that list, which is the whole point: an engine is a latency
// cache, and evicting a cache must not destroy work.
//
// The shape is startUserShell's, generalized: own process group, bound to the
// tailer's session context rather than the engine's, registered with engineOwned
// false so killEngineShells passes it by, exit code read from the runner's own
// Wait rather than parsed out of a <task-notification> the engine writes.
//
// Two things a user `!`-shell never needed and a job does: a kind, and an
// identity the agent can name later.

const (
	// bgKindService and bgKindJob are the two things an agent runs in the
	// background, and they are told apart by the caller, never inferred. A
	// service (vite, a watcher) is valuable while it runs and costs nothing to
	// restart; a job (build, test suite) is valuable when it finishes and costs
	// hours to restart. Nothing in a command line separates them — `npm run dev`
	// and `npm run build` differ by one word — and guessing wrong in the
	// dangerous direction kills the six-hour build this project exists to save.
	bgKindService = "service"
	bgKindJob     = "job"
	// bgKindWatch is a job whose value is what it waits for — CI, a deploy, a review — rather than
	// anything it computes or writes. It is drained and held exactly as a job is (a drain waits for
	// it, the worktree GC passes its checkout by), but it takes no admission slot: a session parked
	// on a forty-minute CI run costs this machine nothing, and counting it would keep new work off
	// a runner that is idle.
	bgKindWatch = "watch"

	bgStatusRunning   = "running"
	bgStatusCompleted = "completed"
	bgStatusFailed    = "failed"
	bgStatusKilled    = "killed"

	// bgKillTeardownGrace bounds how long an explicit kill or an over-budget
	// drain waits for the process to actually go, so a wedged child cannot wedge
	// session teardown behind it.
	bgKillTeardownGrace = 5 * time.Second

	// bgDrainCapReason marks the one kill a user did not ask for. It rides on the
	// background_task event so "your build was killed" can say why, instead of
	// looking like the silent recycling this project is removing.
	bgDrainCapReason = "drain_cap"

	// bgRunnerShutdownReason marks a kill made because the runner process itself is going
	// away — re-executing into a self-update, or its service being stopped. That is not the
	// session ending, so it must not read as the session's `drain` or `drain_cap`: a count of
	// kills that sets session ends aside has to go on seeing these. Nor is it the turn's
	// evInterrupt reason "runner_restart", which marks a turn cut short, not a process killed.
	bgRunnerShutdownReason = "runner_shutdown"

	// bgSessionCancelledReason marks a kill the session's cancellation made: the control plane
	// cancelled the session, or its supervisor lost the session to a newer owner, and the jobs went
	// at once with the context they run under. Not `drain` or `drain_cap`: those are a session end
	// handled the way the two kinds are for, and a cancel handles neither kind that way. Not
	// runner_shutdown either, which is the runner going away under a session that was not ending.
	bgSessionCancelledReason = "session_cancelled"

	// bgStopReason marks a kill somebody pressed Stop for (bgTailer.stopBackgroundWork): the
	// person in front of the session ended its background work along with the turn. Its own
	// reason rather than bg_kill's "requested", because the two are not the same ask — "requested"
	// is the agent ending a job it started, this is the session's owner ending everything — and it
	// is not bgDrainCapReason, which is the one kill nobody asked for. The session is NOT ending,
	// which is what separates it from `drain`/`drain_cap`/session_cancelled: unlike those, a turn
	// the person interrupted can be followed by another turn in the same session.
	bgStopReason = "stop"

	// bgStoppedByOwnerReason marks a kill the session's owner asked for from the app, one job at a
	// time (POST /sessions/:id/background/jobs/:jobId/stop, delivered on the heartbeat as
	// stopBackgroundJobs). Not bg_kill's "requested": the agent did not ask, so unlike that kill this
	// one wakes the session when the job asked to be woken, and the wake says a person stopped it.
	// Not bgStopReason either, which ends all of a session's background work with its turn.
	bgStoppedByOwnerReason = "stopped_by_owner"

	// bgJobOutputCap bounds one bg_output read.
	bgJobOutputCap = 256 * 1024

	// A job can ask to wake its session — when it exits, when it writes something new, or when it has
	// written nothing for a while although it still runs. These are the three triggers a wake names.
	bgWakeOnExit   = "exit"
	bgWakeOnOutput = "output"
	bgWakeOnStall  = "stall"

	// bgWakeOnStallMaxSeconds is the most afterSeconds bg_run's wakeOnStall takes: thirty days, longer
	// than any session waits on one job, and far inside what a time.Duration can hold.
	bgWakeOnStallMaxSeconds = 30 * 24 * 60 * 60

	// bgWakeOutputWindow is how long new output gathers before it wakes the session. A CI log lands a
	// hundred lines at a time, and the wake should carry the burst rather than its first line.
	bgWakeOutputWindow = 10 * time.Second

	// bgWakeOutputInterval is the least time between two output wakes of one job: output that lands
	// inside it goes out as one wake once it has passed. Every wake is a turn somebody pays for.
	bgWakeOutputInterval = time.Minute

	// bgWakeExcerptCap bounds how much of the end of the output a wake quotes. The rest is one
	// bg_output away, and the wake names the file.
	bgWakeExcerptCap = 2000

	// bgWakeAttempts is how often a wake is tried against a control plane that does not answer before
	// anything else is asked, bgWakeRetryDelay apart and doubling. It is the whole budget of the wake a
	// handed-on job's late end sends (endHandedOffJob), which a runner on its way out waits for, and the
	// least every other wake gets, even from a session that ended while it was being sent.
	bgWakeAttempts   = 3
	bgWakeRetryDelay = 2 * time.Second
	// bgWakeRetryDelayCap is the longest wait between two attempts of a wake that goes on being tried
	// past bgWakeAttempts (bgWakeRetryWindow).
	bgWakeRetryDelayCap = 30 * time.Second
)

// bgWakeRetryWindow is how long a wake sent from a goroutine of its own goes on being tried against a
// control plane that does not answer, for as long as its session lives. Three attempts six seconds
// apart do not outlast the twenty seconds a deploy takes the control plane away for, and a wake lost
// that way is news nobody hears: a job that ended, or one that hung. A variable only so a test need
// not sit it out.
var bgWakeRetryWindow = 10 * time.Minute

// bgWakeOnStallMinSeconds is the least afterSeconds bg_run's wakeOnStall takes: a shorter silence is
// one a working job keeps between two lines, and every wake is a turn somebody pays for. A variable
// only so a test can ask for a few seconds of silence rather than sit a minute out for each wake.
var bgWakeOnStallMinSeconds = 60

// bgDrainWaitCap is how long a drain waits for jobs (not services) to finish
// before killing them. A drain runs where the checkout is about to be
// rewritten or removed, so waiting cannot be unbounded — but a job seconds
// from done should report its own exit code rather than be killed on the
// doorstep. A variable only so a test whose job never finishes on its own
// need not sit the whole cap out.
var bgDrainWaitCap = 30 * time.Second

// errRunnerShuttingDown refuses a job once the runner has begun to stop. The runner is the job's
// only host, so it would be killed within bgDrainWaitCap of starting, and nobody would start it
// again.
var errRunnerShuttingDown = errors.New("the runner is shutting down (restarting or updating); start the job again once the session resumes")

// bgJobSpec is one request to run something in the background. Dir and ScratchDir
// come from the runner, never from the agent's request as-is (see bgJobService).
type bgJobSpec struct {
	Command     string
	Kind        string
	Dir         string // where the command runs
	ScratchDir  string // where its output file lives — runner-owned, outside the checkout
	Description string
	Env         map[string]string
	// The session this job belongs to, as the RUNNER knows it — never as the caller claims it.
	// Set from `job.SessionID` where the service is wired, and spent below on `ORBIT_SESSION_ID`.
	SessionID string
	// WakeOnExit and WakeOnOutput ask the control plane to wake the session when the job exits, or
	// when it has written something new (bgWakeOutputWindow, bgWakeOutputInterval).
	WakeOnExit   bool
	WakeOnOutput bool
	// WakeOnStall, when set, asks for a wake once the job, still running, has written nothing for this
	// long (bg_run's wakeOnStall.afterSeconds; watchForStall).
	WakeOnStall time.Duration
	// BrowserOpener: the session's browser is on, so on the Orbit Cloud runner the job's pages open in its shared
	// Chrome, as they do from the engine's own shell (browser_opener.go).
	BrowserOpener bool
	// The session's switches, so `orbit browser`, `orbit sandbox expose` and `orbit service` exist inside the job as
	// they do in the engine's own shell (browser_tools.go, sandbox_tools.go, service_tools.go).
	BrowserEnabled, SandboxEnabled, PreviewEnabled, ServicesEnabled bool
	// Sandbox, when set, is the Orbit Cloud sandbox the command runs in (docs/sandbox-design.md §7.3): the process
	// is `orbit sandbox exec <id> -- …` with Command as one argv word, run in /work there (sandboxJobArgv).
	Sandbox string
	// SandboxKind is the sandbox's kind, LINUX, WINDOWS or MACOS, as one GET read it (sandboxKindOf): a Windows job
	// runs in PowerShell 7 in C:\work (docs/windows-sandbox-design.md §8), a macOS job in bash -lc in
	// /Users/orbit/work. Never guessed from the id.
	SandboxKind string
	Mount       string
}

// bgStallConfig is a job's wakeOnStall as bg_run takes it and bg_list shows it.
type bgStallConfig struct {
	AfterSeconds int `json:"afterSeconds"`
}

// bgJobStatus is one job as the agent sees it. Field names are the wire names of
// the bg_* tools.
type bgJobStatus struct {
	JobID string `json:"jobId"`
	// The same id under the name the event stream uses for it. A background_task
	// carries shellId, so a job and its events can be matched without a mapping
	// table that could disagree with itself.
	ShellID       string         `json:"shellId"`
	Kind          string         `json:"kind"`
	Command       string         `json:"command"`
	Description   string         `json:"description,omitempty"`
	Status        string         `json:"status"`
	PID           int            `json:"pid"`
	ExitCode      *int           `json:"exitCode"`
	OutputPath    string         `json:"outputPath"`
	StartedAt     string         `json:"startedAt"`
	EndedAt       string         `json:"endedAt,omitempty"`
	HoldsWorktree bool           `json:"holdsWorktree"`
	WakeOnExit    bool           `json:"wakeOnExit,omitempty"`
	WakeOnOutput  bool           `json:"wakeOnOutput,omitempty"`
	WakeOnStall   *bgStallConfig `json:"wakeOnStall,omitempty"`
	// Note says what to do about a job that is waiting for its card (bgGateWaitingNote).
	Note string `json:"note,omitempty"`
	// Reason is why a killed job was killed (killReason): "requested" for bg_kill,
	// bgStoppedByOwnerReason for the owner's stop, and so on. Empty for a job that was not killed.
	Reason string `json:"reason,omitempty"`
	// Sandbox is the sandbox the command runs in, for a bg_run {sandbox} job.
	Sandbox string `json:"sandbox,omitempty"`
	// Approval is what became of the job's card; absent for a job the gate started without one.
	Approval *bgJobApproval `json:"approval,omitempty"`
}

// bgJobOutput is one incremental read of a job's output file.
type bgJobOutput struct {
	JobID      string `json:"jobId"`
	ShellID    string `json:"shellId"`
	Status     string `json:"status"`
	ExitCode   *int   `json:"exitCode"`
	Output     string `json:"output"`
	NextOffset int64  `json:"nextOffset"`
	Truncated  bool   `json:"truncated"`
	OutputPath string `json:"outputPath"`
}

// bgJob is the runner's own record of a process it started. Every field except
// the immutable ones is read and written under bgTailer.mu.
type bgJob struct {
	id          string
	kind        string
	command     string
	description string
	outputPath  string
	// sandbox is the sandbox a bg_run {sandbox} job's command runs in, "" for a job on this machine; its CLI writes
	// the command's id to sandboxCommandIDPath(outputPath), which a kill reads (killSandboxCommand).
	sandbox   string
	pid       int
	startedAt time.Time
	cancel    context.CancelFunc // kills this job's process group, and only this one
	done      chan struct{}      // closed after the terminal event has been emitted
	// processCreated is when pid started, where a record needs it to tell the job's process from a later
	// one with the same pid (bgJobRecord.ProcessCreated); zero elsewhere.
	processCreated int64

	wakeOnExit   bool
	wakeOnOutput bool
	// wakeOnStall is the silence that wakes the session for this job while it runs (watchForStall),
	// zero for a job that did not ask.
	wakeOnStall time.Duration

	status   string
	exitCode *int
	endedAt  time.Time
	// lastOutputAt is when this job's output last moved, as this runner's clock reads it — the
	// instant the `idleMs` on its `running` reports counts from, and so the fact the control plane
	// turns into "still moving" (Session.runningBgJobActivity, apiserver
	// sessions/background-job-activity.ts). It starts at the job's launch, which is the truth:
	// nothing can have been written before the process existed, so a job that has produced nothing
	// at all reports its own age rather than an instant that never happened. The output tail moves
	// it forward whenever the file grows past outputSeen (bgTailer.noteOutput). Written under bgTailer.mu.
	lastOutputAt time.Time
	// outputSeen is how much of the output file the tail had found when it last moved lastOutputAt. A
	// tail that starts over — the one the image that adopted the job starts — compares its first read
	// with it, so what was there already is not taken for output written just now, and what the job
	// wrote while no image was watching still is.
	outputSeen int64
	// stallWakes is how many stall wakes this job has finished sending — answered, or given up on after
	// bgWakeRetryWindow — which numbers the next one; stallWokenFor is the silence the last of them was
	// about, named by the lastOutputAt it began at. One silence is one wake: output moves lastOutputAt
	// past it, and the next silence is new.
	stallWakes    int
	stallWokenFor time.Time
	// killReason records that this process is dying because we asked, so the
	// waiter reports "killed" rather than inventing a completion out of the exit
	// status a SIGKILL leaves behind.
	killReason string
	// wokenThrough is how many bytes of output the session has already been woken for: the next
	// wake reports from there. outputWakes numbers this job's output wakes, so each has an id of its
	// own that a retry of it is recognised by.
	wokenThrough int64
	outputWakes  int

	// recorded is whether the job has a record (background_job_record.go); one without is never
	// handed on. handedOff marks a job handed on to the runner's next image, which the tailer that
	// handed it on — formerHost — no longer kills, reaps or reports. reaping marks a job whose exited
	// process its waiter has begun to reap: it is ending here, and is not handed on. exited marks one
	// that exited after it was handed on, and adoptedExit is the exit code of one adopted from its
	// record that had exited already.
	recorded    bool
	handedOff   bool
	formerHost  *bgTailer
	reaping     bool
	exited      bool
	adoptedExit *int
	// keptPastEnd marks a job its session left running when it ended by a coordinator handing over
	// (keepJobsPastEnd): handedOff too, so the tailer neither kills nor reaps it, and its waiter ends it
	// when it exits by itself (endKeptJob).
	keptPastEnd bool
	// awaitingOwner marks a job the gate sent to a person, whose process has not started
	// (background_gate.go). Its status stays bgStatusRunning, so that everything that ends or reports a job
	// treats it as one. ownerWaitAnnounced records that a call has told the agent it is waiting, which
	// makes the answer owe the session a wake. Both are read and written under bgTailer.mu.
	awaitingOwner      bool
	ownerWaitAnnounced bool
	// approval is what became of the job's card (bgJobApproval); nil for a job the gate started at once. Under
	// bgTailer.mu.
	approval *bgJobApproval
	// kill ends the job's process group, and reap waits for its exited process and returns the exit
	// code: through the exec.Cmd that started it, or by pid for a job adopted from its record.
	kill func()
	reap func() int
	// waiterSlot gives the waiter's place in the tailer's WaitGroup back once (releaseWaiter).
	waiterSlot sync.Once
}

// statusLocked snapshots the job. Caller holds b.mu.
func (j *bgJob) statusLocked() bgJobStatus {
	st := bgJobStatus{
		JobID:         j.id,
		ShellID:       j.id,
		Kind:          j.kind,
		Command:       j.command,
		Description:   j.description,
		Status:        j.status,
		PID:           j.pid,
		ExitCode:      j.exitCode,
		OutputPath:    j.outputPath,
		StartedAt:     j.startedAt.UTC().Format(time.RFC3339),
		HoldsWorktree: j.status == bgStatusRunning,
		WakeOnExit:    j.wakeOnExit,
		WakeOnOutput:  j.wakeOnOutput,
		Sandbox:       j.sandbox,
	}
	if j.wakeOnStall > 0 {
		st.WakeOnStall = &bgStallConfig{AfterSeconds: int(j.wakeOnStall / time.Second)}
	}
	if !j.endedAt.IsZero() {
		st.EndedAt = j.endedAt.UTC().Format(time.RFC3339)
	}
	if j.awaitingOwner {
		st.Status = bgStatusWaitingForOwner
		st.Note = bgGateWaitingNote
	}
	if j.status == bgStatusKilled {
		st.Reason = j.killReason
	}
	if j.approval != nil {
		approval := *j.approval
		st.Approval = &approval
	}
	return st
}

// newBgJobID mints the id the agent will use to name this job. The runner makes
// it, which is what keeps ownership constructed rather than inferred: an id the
// runner did not issue names nothing.
func newBgJobID() (string, error) {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return "bgj_" + hex.EncodeToString(b[:]), nil
}

// validateBgJobSpec is what makes a request one that could start at all. The gate reads it first, so that
// nobody is asked about a job that would then be refused anyway.
func validateBgJobSpec(spec bgJobSpec) error {
	if spec.Kind != bgKindService && spec.Kind != bgKindJob && spec.Kind != bgKindWatch {
		return fmt.Errorf("kind must be %q, %q or %q, got %q", bgKindService, bgKindJob, bgKindWatch, spec.Kind)
	}
	if strings.TrimSpace(spec.Command) == "" {
		return errors.New("command is required")
	}
	if spec.Sandbox != "" && !sandboxIDPattern.MatchString(spec.Sandbox) {
		return fmt.Errorf("sandbox %q is not a sandbox id: give the id sandbox_create or sandbox_list returned", spec.Sandbox)
	}
	return nil
}

// startJob spawns one runner-hosted background job and returns as soon as it is
// running.
func (b *bgTailer) startJob(spec bgJobSpec) (bgJobStatus, error) {
	prepared, err := b.prepareJob(spec)
	if err != nil {
		return bgJobStatus{}, err
	}
	status, err := b.launchJob(prepared)
	if err != nil {
		b.wg.Done()
		return bgJobStatus{}, err
	}
	return status, nil
}

// bgPreparedJob is a job with everything but its process: its id, its output file and the command that
// will run, under the context that ends it.
type bgPreparedJob struct {
	job    *bgJob
	cmd    *exec.Cmd
	output *os.File
	ctx    context.Context
	cancel context.CancelFunc
	spec   bgJobSpec
}

// prepareJob reserves the job's place in the tailer's WaitGroup, for the waiter launchJob starts. Whoever
// does not get as far as starting one gives it back.
func (b *bgTailer) prepareJob(spec bgJobSpec) (*bgPreparedJob, error) {
	if err := validateBgJobSpec(spec); err != nil {
		return nil, err
	}
	jobID, err := newBgJobID()
	if err != nil {
		return nil, err
	}
	outputPath := filepath.Join(spec.ScratchDir, jobID+".output")

	// Reserve the waiter before any slow setup, exactly as startUserShell does:
	// stopAll closes this registration gate under the same mutex before it waits.
	b.mu.Lock()
	if b.stopping {
		b.mu.Unlock()
		return nil, context.Canceled
	}
	if b.runnerStoppingLocked() {
		b.mu.Unlock()
		return nil, errRunnerShuttingDown
	}
	b.wg.Add(1)
	b.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(outputPath), 0o755); err != nil {
		b.wg.Done()
		return nil, err
	}
	f, err := os.Create(outputPath)
	if err != nil {
		b.wg.Done()
		return nil, err
	}
	// A child of the tailer's context (the session), never the engine's — and its
	// own child at that, so one job can be killed without touching the others.
	jobCtx, cancel := context.WithCancel(b.ctx)
	name, args := agentBash(), []string{"-lc", spec.Command}
	if spec.Sandbox != "" {
		exe := sandboxJobExecutable()
		if exe == "" {
			cancel()
			f.Close()
			b.wg.Done()
			return nil, errors.New("the orbit executable could not be resolved, so nothing can run in a sandbox")
		}
		name, args = exe, sandboxJobArgv(spec.Sandbox, spec.SandboxKind, spec.Command, spec.Mount)
	}
	// A job that may be recorded leaves its exit code where a runner that was not running when it ended can read it, on
	// a platform whose runner cannot reap a job a runner before it started (bgJobCommand).
	exitPath := ""
	if b.pool != nil {
		exitPath = bgJobExitPath(b.sessionID, jobID)
	}
	cmd, err := bgJobCommand(jobCtx, name, args, jobID, exitPath)
	if err != nil {
		cancel()
		f.Close()
		b.wg.Done()
		return nil, err
	}
	configureSessionProcessTree(cmd)
	job := &bgJob{
		id:           jobID,
		kind:         spec.Kind,
		command:      spec.Command,
		description:  spec.Description,
		outputPath:   outputPath,
		sandbox:      spec.Sandbox,
		cancel:       cancel,
		done:         make(chan struct{}),
		wakeOnExit:   spec.WakeOnExit,
		wakeOnOutput: spec.WakeOnOutput,
		wakeOnStall:  spec.WakeOnStall,
		status:       bgStatusRunning,
		reap: func() int {
			waitErr := waitSessionProcessTree(cmd)
			f.Close()
			return exitCodeFromWait(cmd, waitErr)
		},
	}
	job.kill = func() {
		b.killSandboxCommand(job)
		_ = terminateSessionProcessTree(cmd)
	}
	// A job handed on to the runner's next image is not this image's to kill, although the context it
	// was started under ends with this image's supervisor. Nor is there anything to wait out after a
	// cancel: the output goes to a file, not a pipe, and the delay would end in a kill of its own.
	cmd.Cancel = func() error {
		if !b.killable(job) {
			return os.ErrProcessDone
		}
		b.killSandboxCommand(job)
		return terminateSessionProcessTree(cmd)
	}
	cmd.WaitDelay = 0
	cmd.Dir = spec.Dir
	// `envWithAgent` strips session context from BOTH the inherited environment and the caller's
	// env, and that stays true: an agent may not CLAIM a session it is not. The session is then put
	// back from what the runner itself knows, which is a different fact and the only one this job
	// can be about.
	//
	// It goes back because a job without it is not "headless" — it only looks that way to the gated
	// CLI writes, which read `ORBIT_SESSION_ID` to decide whether there is anybody to ask
	// (`askBeforeCreate`). Empty, `orbit task create` and `orbit project resolve-blocker` take the
	// terminal path and write without a card. The job never lost the AUTHORITY to write — it holds
	// the runner token through ORBIT_HOME either way — so stripping the id removed only the ability
	// to ASK, turning "put this in front of the owner" into "do it". 2026-09-17: that is how a
	// blocker a person was asked to rule on was resolved by an agent with no card ever shown.
	cmd.Env = envWithAgent(spec.Env)
	if spec.SessionID != "" {
		// Base62, like every other injection site (`public_id_env_test.go` scans for exactly this):
		// an id a job reads is an id it will hand back to the API and print to a person, and the
		// raw UUID is not the spelling anything else here speaks.
		cmd.Env = append(cmd.Env, "ORBIT_SESSION_ID="+publicID(spec.SessionID))
	}
	// And which job it is, for the same reason and from the same place: the runner minted this id,
	// `envWithAgent` has just stripped any the caller tried to pass, and without it a gated write
	// from inside this job files a card that the turn-ended reaper collects the moment the turn
	// ends — while the CLI that would have consumed the answer is still polling (`askBeforeCreate`).
	// No `publicID` here: that encoding is for UUIDs, and this is already the opaque token the
	// runner hands out (`newBgJobID`), the spelling `bg_list`/`bg_output` take.
	cmd.Env = append(cmd.Env, envBgJobID+"="+jobID)
	cmd.Env = browserOpenerEnv(cmd.Env, spec.BrowserOpener)
	cmd.Env = append(cmd.Env,
		envBrowser+"="+browserEnv(spec.BrowserEnabled),
		envSandbox+"="+sandboxEnv(spec.SandboxEnabled),
		envPreview+"="+previewEnv(spec.PreviewEnabled),
		envServices+"="+servicesEnv(spec.ServicesEnabled))
	if spec.Sandbox != "" {
		// Where the CLI says which command the sandbox started: the runner's kill names it (killSandboxCommand). The
		// CLI forwards no variable of this environment into the sandbox (§7.3).
		_ = os.Remove(sandboxCommandIDPath(outputPath))
		cmd.Env = append(cmd.Env, bgJobEnvPairs(spec.SessionID)...)
		cmd.Env = append(cmd.Env, envSandboxCommandIDFile+"="+sandboxCommandIDPath(outputPath))
	}
	cmd.Stdout = f
	cmd.Stderr = f
	return &bgPreparedJob{job: job, cmd: cmd, output: f, ctx: jobCtx, cancel: cancel, spec: spec}, nil
}

// launchJob starts a prepared job's process, and hands the place prepareJob reserved to the goroutine that
// waits for it. On an error the job has not joined the registry on this call's account, and the caller still
// holds that place.
func (b *bgTailer) launchJob(p *bgPreparedJob) (bgJobStatus, error) {
	job, cmd, f, cancel, spec := p.job, p.cmd, p.output, p.cancel, p.spec
	jobID, outputPath := job.id, job.outputPath
	checkOOM := watchMemoryTool(p.ctx, spec.SessionID)
	if err := startSessionProcessTree(cmd); err != nil {
		cancel()
		f.Close()
		return bgJobStatus{}, err
	}
	trackMemoryRoots(spec.SessionID, true, cmd.Process.Pid)
	b.mu.Lock()
	job.pid = cmd.Process.Pid
	job.processCreated = processCreatedAt(job.pid)
	job.startedAt = time.Now()
	// A job that has produced nothing yet has produced nothing since it existed: its first report
	// says its age, not an instant. See bgJob.lastOutputAt.
	job.lastOutputAt = job.startedAt
	job.recorded = b.recordJob(job)
	if b.stopping || b.runnerStoppingLocked() {
		// stopAll ran, or the runner began to stop, while we were starting: this
		// process belongs to an epoch that is already being torn down, so it does not
		// get to join the registry.
		b.mu.Unlock()
		cancel()
		f.Close()
		if job.recorded {
			removeBgJobRecord(b.sessionID, jobID)
		}
		return bgJobStatus{}, context.Canceled
	}
	if b.jobs == nil {
		b.jobs = map[string]*bgJob{}
	}
	b.jobs[jobID] = job
	status := job.statusLocked()
	b.mu.Unlock()

	// The launch pair the UI already understands: the "Background processes" tray
	// keys off a Bash tool_use with run_in_background, and clears on the terminal
	// background_task below. The runner emits it here because no engine tool call
	// produced this process — that is precisely what makes it survivable. The description
	// rides along because the tray titles a row with it, as it does an engine's own Bash.
	input := map[string]interface{}{"command": spec.Command, "run_in_background": true}
	if spec.Description != "" {
		input["description"] = spec.Description
	}
	b.emit(evToolUse, map[string]interface{}{"id": jobID, "name": "Bash", "input": input})
	b.emit(evToolResult, map[string]interface{}{
		"toolUseId": jobID,
		"content": fmt.Sprintf(
			"Command running in background with ID: %s. Output is being written to: %s. Read it with mcp__orbit__bg_output.",
			jobID, outputPath),
	})
	// The durable half of the launch, and the only place the command and the output file are
	// recorded as fields rather than as prose inside a tool_result. A replacement engine cannot
	// remember a job it never saw, so what the control plane hands it on resume is folded from
	// this event and the terminal one below — see apiserver background-jobs-context.ts. `kind`
	// rides along as the discriminator: an engine-owned shell has none, and it died with its
	// engine, so it must never be offered as work to pick back up.
	b.emit(evBackgroundTask, job.runningPayload(time.Now()))
	// Tails the output for live UI, registers the worktree hold, and — with
	// engineOwned false — puts this job outside killEngineShells' reach.
	b.startTail(jobID, jobID, outputPath, false)
	if spec.WakeOnOutput {
		b.startOutputWakes(job)
	}
	if spec.WakeOnStall > 0 {
		b.startStallWakes(job)
	}

	go func() {
		defer job.releaseWaiter(&b.wg)
		// Waits without reaping, so that a job handed on meanwhile stays unreaped for its next host.
		awaitChildExit(job.pid)
		if b.claimReap(job) {
			checkOOM(job.pid)
			b.finishJob(job, job.reap())
		} else {
			b.endKeptJob(job)
		}
	}()
	return status, nil
}

// exitCodeFromWait reads the code the kernel reported for our own child. The
// ProcessState is the authority: waitSessionProcessTree also reaps stragglers and
// can return an error of its own for a process that exited perfectly well.
func exitCodeFromWait(cmd *exec.Cmd, waitErr error) int {
	if cmd.ProcessState != nil {
		return cmd.ProcessState.ExitCode()
	}
	var exitErr *exec.ExitError
	if errors.As(waitErr, &exitErr) {
		return exitErr.ExitCode()
	}
	return -1
}

// runningPayload is the `running` background_task a job is reported with while it runs: at its
// launch, when the runner image that adopted it after a self-update takes it on, again behind every
// `resumed` handshake (announceRunningJobs), and again on the heartbeat that keeps a long job's
// freshness current (heartbeatJobs). One shape for all four, since the control plane reads the job
// off it (runner-api.controller bgRunning, background-jobs-context.ts).
//
// `idleMs` is how long the job has produced NOTHING, and it is a duration rather than a timestamp
// because the control plane is another machine with another clock: it restates this as
// "receivedAt - idleMs" in its own timebase, and a timestamp from here would be wrong by however
// far the two clocks disagree — wrong in the direction of a stalled job still looking busy. A
// runner that predates the field sends none, which the control plane reads as unknown rather than
// as silent.
func (j *bgJob) runningPayload(at time.Time) map[string]interface{} {
	payload := map[string]interface{}{
		"shellId":    j.id,
		"toolUseId":  j.id,
		"status":     bgStatusRunning,
		"kind":       j.kind,
		"command":    j.command,
		"outputPath": j.outputPath,
		"idleMs":     j.idleMillis(at),
	}
	// `running` is what keeps a card that names this job alive; this says its command has not started,
	// for the engine that is told about it on resume (apiserver background-jobs-context.ts).
	if j.awaitingOwner {
		payload["waitingForOwner"] = true
	}
	return payload
}

// idleMillis is how long this job has produced nothing as of `at`, never negative: a clock that
// stepped backwards while a job was writing must not report output the job has not written yet.
// A job with neither an output stamp nor a start — one built by hand, not started here — reports no
// silence rather than two thousand years of it: unknown is the safe direction, and it is what the
// control plane does with a job it has never been told about.
func (j *bgJob) idleMillis(at time.Time) int64 {
	since := j.lastOutputAt
	if since.IsZero() {
		since = j.startedAt
	}
	if since.IsZero() {
		return 0
	}
	if idle := at.Sub(since); idle > 0 {
		return idle.Milliseconds()
	}
	return 0
}

// announceRunningJobs reports every job this tailer hosts that is still running, as its launch did.
// emitThrough calls it behind each `resumed` handshake the session sends: on that handshake the
// control plane empties the session's running background set (runner-api.controller bgReset), since
// the replaced engine's own shells died with it — and these jobs did not (killEngineShells passes
// them by). heartbeatJobs calls it on a ticker, for a reason that has nothing to do with the
// handshake: freshness (see there).
//
// Emitted under b.mu, where a job's end is recorded before it is reported (finishJob), so a job that
// ends meanwhile is announced before its end is reported or not at all. A `running` report that came
// after the end would put a job that has finished back in the set.
func (b *bgTailer) announceRunningJobs() {
	b.mu.Lock()
	defer b.mu.Unlock()
	// One instant for the whole pass: every job's silence is stated as of the same moment, which is
	// what anything comparing two of these reports would assume.
	at := time.Now()
	for _, job := range b.jobs {
		if job.status == bgStatusRunning {
			b.emit(evBackgroundTask, job.runningPayload(at))
		}
	}
}

// heartbeatJobs re-reports every running job this tailer hosts, once a minute, for as long as the
// tailer lives. Liveness is not why — the control plane holds a job in `runningBgJobs` until its
// terminal report, and needs no reminding of it. FRESHNESS is: how long a job has produced nothing
// is measured from the `idleMs` on its last report, so a job that IS producing has to keep saying
// so, or its last report ages into "silent for eleven minutes" while it is still writing and the
// marker it lights goes dark. The opposite case needs no report at all — a job that has really gone
// quiet is seen as quiet by the same arithmetic, whose silence only grows — so this costs one event
// per running job per minute, and it is what gives a job that resumes after a stall its marker back
// within the minute rather than at its next launch.
func (b *bgTailer) heartbeatJobs() {
	tk := time.NewTicker(bgJobHeartbeatInterval)
	defer tk.Stop()
	for {
		select {
		case <-b.ctx.Done():
			return
		case <-tk.C:
			b.announceRunningJobs()
		}
	}
}

// noteOutput records that a background shell's output just moved. For a runner-hosted job that is
// the whole of "it is still working": the `running` report states it as `idleMs`, and the control
// plane drops a job whose output has not moved within the threshold out of the clients' in-flight
// marker while leaving it in `runningBgShells` — it is still a process, it is just no longer moving.
//
// Taken from the tail that read the file, not from the file's mtime: the tail is what a reader could
// see move, and a file something else touched is not this job's output. size is how much of the file
// that read accounted for. Output is the file growing past what was seen last (outputSeen) — by
// length rather than by the snapshot, so a job printing the same line over and over is still moving
// once the end of its file reads the same every time, and so a tail that starts over (the one the
// image that adopted the job starts) does not take what was already there for output written now.
func (b *bgTailer) noteOutput(toolUseID string, size int64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if job := b.jobs[toolUseID]; job != nil && job.status == bgStatusRunning && size != job.outputSeen {
		job.outputSeen = size
		job.lastOutputAt = time.Now()
	}
}

// finishJob retires a job whose process has gone: it ends the tail, releases the
// checkout, records the outcome, and emits the one terminal event.
func (b *bgTailer) finishJob(job *bgJob, exit int) {
	b.stop(job.id) // ends the tail, drops it from b.live, releases the worktree hold

	b.mu.Lock()
	reason := job.killReason
	if reason == "" && b.ctx.Err() != nil {
		// Every kill this tailer makes is named before it cancels (killJob, drainJobs, stopAll), so
		// a job that ends unnamed once the context is cancelled went with that cancellation: the
		// session's, which reaches the process without the tailer.
		reason, _ = b.drainReasonsLocked()
		job.killReason = reason
	}
	status := job.endLocked(exit)
	b.mu.Unlock()

	// The session is going away and events emitted now would be persisted but no
	// longer broadcast — except for a kill we performed, which is the one thing a
	// user must not have to guess about.
	if b.ctx.Err() == nil || reason != "" {
		if b.markTerminal(job.id) {
			b.emit(evBackgroundTask, job.endPayload(status, exit, reason))
			bgBetweenEndAndWake()
			b.wakeOnEnd(job, reason)
		}
	}
	if job.recorded {
		removeBgJobRecord(b.sessionID, job.id)
	}
	close(job.done)
}

// bgBetweenEndAndWake runs after finishJob has reported a job's end and before it sends the wake that
// end owes. A variable only so a test can hold a job there while the runner begins to stop — the
// moment a job that exits on its own as the runner stops sits in, too briefly to hit from outside.
var bgBetweenEndAndWake = func() {}

// finished reports whether finishJob has done everything a job's end owes: reported it, sent its
// wake, and closed done.
func (j *bgJob) finished() bool {
	select {
	case <-j.done:
		return true
	default:
		return false
	}
}

// endLocked records how a job ended — killed when a reason was named for killing it, otherwise as its
// exit code says — and returns that status. Caller holds b.mu.
func (j *bgJob) endLocked(exit int) string {
	status := bgStatusCompleted
	switch {
	case j.killReason != "":
		status = bgStatusKilled
	case exit != 0:
		status = bgStatusFailed
	}
	j.status = status
	j.endedAt = time.Now()
	if status != bgStatusKilled {
		code := exit
		j.exitCode = &code
	}
	return status
}

// endPayload is the one terminal background_task that reports how a job ended.
func (j *bgJob) endPayload(status string, exit int, reason string) map[string]interface{} {
	summary := fmt.Sprintf("Background %s completed (exit code %d)", j.kind, exit)
	if status == bgStatusKilled {
		summary = fmt.Sprintf("Background %s was killed", j.kind)
	}
	payload := map[string]interface{}{
		"shellId":    j.id,
		"toolUseId":  j.id,
		"status":     status,
		"kind":       j.kind,
		"command":    j.command,
		"summary":    summary,
		"output":     readCapped(j.outputPath),
		"outputPath": j.outputPath,
	}
	if status != bgStatusKilled {
		payload["exitCode"] = exit
	}
	if reason != "" {
		payload["reason"] = reason
	}
	return payload
}

// bgWake is what a job tells the control plane when it wakes its session. Field names are the wire
// names of POST /runner/sessions/:id/background-wake; the control plane files the wake as a turn
// of the session and writes these facts into it (apiserver runner-api/background-job-wake.ts).
type bgWake struct {
	// WakeID names this wake, so a retry of it is recognised: `<jobId>:exit`, `<jobId>:output:<n>`
	// for the job's n-th output wake, or `<jobId>:stall:<n>` for its n-th stall wake.
	WakeID      string `json:"wakeId"`
	JobID       string `json:"jobId"`
	Trigger     string `json:"trigger"`
	Kind        string `json:"kind"`
	Command     string `json:"command"`
	Description string `json:"description,omitempty"`
	Status      string `json:"status"`
	ExitCode    *int   `json:"exitCode,omitempty"`
	Reason      string `json:"reason,omitempty"`
	OutputPath  string `json:"outputPath"`
	// OutputOffset is where the output this wake is about begins — where the last wake's ended — and
	// OutputSize how long the file was when it was sent: bg_output with sinceOffset reads the rest.
	OutputOffset  int64  `json:"outputOffset"`
	OutputSize    int64  `json:"outputSize"`
	OutputExcerpt string `json:"outputExcerpt"`
	// ElapsedMs and IdleMs are a stall wake's: how long the job had run, and how long it had written
	// nothing, when the wake was sent. Durations rather than instants, as a `running` report's idleMs
	// is (runningPayload): the control plane restates the last output as receivedAt - idleMs on its
	// own clock.
	ElapsedMs *int64 `json:"elapsedMs,omitempty"`
	IdleMs    *int64 `json:"idleMs,omitempty"`
}

// wakeLocked is one wake about this job, and marks the output it reports as reported. Caller holds
// b.mu.
func (j *bgJob) wakeLocked(trigger string, size int64) bgWake {
	wake := bgWake{
		JobID:        j.id,
		Trigger:      trigger,
		Kind:         j.kind,
		Command:      j.command,
		Description:  j.description,
		Status:       j.status,
		ExitCode:     j.exitCode,
		Reason:       j.killReason,
		OutputPath:   j.outputPath,
		OutputOffset: j.wokenThrough,
		OutputSize:   size,
	}
	switch trigger {
	case bgWakeOnOutput:
		j.outputWakes++
		wake.WakeID = fmt.Sprintf("%s:%s:%d", j.id, bgWakeOnOutput, j.outputWakes)
	case bgWakeOnStall:
		// Counted once it has finished sending (watchForStall): until then a self-update hands it on
		// as owed, and the next image sends it under this same id.
		wake.WakeID = fmt.Sprintf("%s:%s:%d", j.id, bgWakeOnStall, j.stallWakes+1)
	default:
		wake.WakeID = j.id + ":" + bgWakeOnExit
	}
	if size > j.wokenThrough {
		j.wokenThrough = size
	}
	return wake
}

// wakeOnEnd sends the wake a job's end owes its session: the exit it asked to be woken for, or —
// for a job that asked only about its output — what it wrote after its last wake. Not for a kill
// somebody asked for, who is reading the answer already, and not for one the session's own end
// made: that session is waiting for nothing. A kill made by the runner's stop or by the session's
// cancellation does wake it, since the session may go on without the job; whether it has ended is
// the control plane's to say.
func (b *bgTailer) wakeOnEnd(job *bgJob, reason string) {
	if wake, ok := b.wakeFor(job, reason); ok {
		b.sendWake(wake)
	}
}

// wakeFor is the wake wakeOnEnd sends, when the job's end owes its session one.
func (b *bgTailer) wakeFor(job *bgJob, reason string) (bgWake, bool) {
	switch reason {
	case "requested", "drain", bgDrainCapReason, bgStopReason:
		// bgStopReason is here for the same reason "requested" is: whoever ended it is the person
		// reading the answer (they pressed Stop, and the transcript's own interrupt marker is on
		// the way). Waking the session they just stopped would be the opposite of what they asked
		// for, and the session's next turn already carries the kill on its background list.
		return bgWake{}, false
	}
	size := outputSizeOf(job.outputPath)
	b.mu.Lock()
	defer b.mu.Unlock()
	switch {
	case job.wakeOnExit:
		return job.wakeLocked(bgWakeOnExit, size), true
	case job.wakeOnOutput && size > job.wokenThrough:
		return job.wakeLocked(bgWakeOnOutput, size), true
	}
	return bgWake{}, false
}

// startOutputWakes watches a job that asked to be woken for new output, for as long as it runs.
func (b *bgTailer) startOutputWakes(job *bgJob) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.stopping {
		return
	}
	b.wg.Add(1)
	go b.watchOutputForWakes(job)
}

// watchOutputForWakes wakes the session when the job writes something new. New output gathers for
// bgWakeOutputWindow before it wakes anybody, and the job wakes the session at most once per
// bgWakeOutputInterval, so a log that arrives a hundred lines at a time is one wake rather than a
// hundred. What was written after the last wake goes with the job's end (wakeOnEnd).
func (b *bgTailer) watchOutputForWakes(job *bgJob) {
	defer b.wg.Done()
	tick := time.NewTicker(bgPollInterval)
	defer tick.Stop()
	var gathering, lastWake time.Time
	for {
		var now time.Time
		select {
		case <-job.done:
			return
		case <-b.ctx.Done():
			return
		case now = <-tick.C:
		}
		size := outputSizeOf(job.outputPath)
		b.mu.Lock()
		if job.handedOff {
			// The runner's next image wakes the session for it, from where this one got to.
			b.mu.Unlock()
			return
		}
		if job.status != bgStatusRunning || size <= job.wokenThrough {
			b.mu.Unlock()
			continue
		}
		if gathering.IsZero() {
			gathering = now
		}
		if now.Sub(gathering) < bgWakeOutputWindow || (!lastWake.IsZero() && now.Sub(lastWake) < bgWakeOutputInterval) {
			b.mu.Unlock()
			continue
		}
		wake := job.wakeLocked(bgWakeOnOutput, size)
		b.mu.Unlock()
		gathering, lastWake = time.Time{}, now
		b.sendWake(wake)
	}
}

// startStallWakes watches a job that asked to be woken when it goes quiet, for as long as it runs.
func (b *bgTailer) startStallWakes(job *bgJob) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.stopping {
		return
	}
	b.wg.Add(1)
	go b.watchForStall(job)
}

// watchForStall wakes the session when the job, still running, has written nothing for as long as it
// asked (wakeOnStall). One silence is one wake: the silence is named by the lastOutputAt it began at,
// a wake answered for it is remembered by that name (stallWokenFor), and output that moves
// lastOutputAt on begins a silence the watch has not reported. So a job that hangs is reported once
// however long it hangs, and a job that prints again and then hangs again is reported again.
//
// The wake is delivered from here rather than from a goroutine of its own, so no second one starts
// while the control plane has not answered the first, and it counts as sent only once that is over.
// A self-update that hands the job on meanwhile records it as still owed, and the next image sends it
// again under the same id, which the control plane recognises.
func (b *bgTailer) watchForStall(job *bgJob) {
	defer b.wg.Done()
	tick := time.NewTicker(bgPollInterval)
	defer tick.Stop()
	for {
		var now time.Time
		select {
		case <-job.done:
			return
		case <-b.ctx.Done():
			return
		case now = <-tick.C:
		}
		size := outputSizeOf(job.outputPath)
		b.mu.Lock()
		if job.handedOff {
			// The runner's next image watches it, from the record this one brought up to date.
			b.mu.Unlock()
			return
		}
		// Output the tail has not read yet is output all the same. The tail reads every
		// bgPollInterval, so a silence judged from its last read alone can end a moment after it was
		// reported — and the same silence, now dated from that read, would be reported again.
		if size > job.outputSeen {
			job.outputSeen, job.lastOutputAt = size, now
		}
		silence := job.lastOutputAt
		if job.status != bgStatusRunning || silence.Equal(job.stallWokenFor) || now.Sub(silence) < job.wakeOnStall {
			b.mu.Unlock()
			continue
		}
		wake := job.wakeLocked(bgWakeOnStall, size)
		elapsed, idle := max(now.Sub(job.startedAt), 0).Milliseconds(), job.idleMillis(now)
		wake.ElapsedMs, wake.IdleMs = &elapsed, &idle
		b.mu.Unlock()
		b.deliverWake(wake, true)
		b.mu.Lock()
		job.stallWakes++
		job.stallWokenFor = silence
		b.mu.Unlock()
	}
}

// sendWake hands one wake to the control plane without holding up whoever found it. One that cannot
// be delivered is logged and dropped: the job's end is still in its durable event, which the session's
// next turn is told.
func (b *bgTailer) sendWake(wake bgWake) {
	if b.wake == nil {
		return
	}
	b.mu.Lock()
	if b.stopping {
		b.mu.Unlock()
		logln(fmt.Sprintf("background %s %s: its %s wake was not sent — the session's background work had already stopped",
			wake.Kind, wake.JobID, wake.Trigger))
		return
	}
	b.wg.Add(1)
	b.mu.Unlock()
	go func() {
		defer b.wg.Done()
		b.deliverWake(wake, true)
	}()
}

// deliverWake sends one wake until the control plane answers it — takes it, or refuses it in a way
// that asking again would not change. A control plane that does not answer is asked again,
// bgWakeRetryDelay apart and doubling, bgWakeAttempts times in all. A patient sender — every wake sent
// from a goroutine of its own — then goes on asking, the waits capped at bgWakeRetryDelayCap, until the
// control plane answers, the session ends or bgWakeRetryWindow has passed: a deploy takes the control
// plane away for longer than the first three attempts last. An impatient one is a runner on its way out
// (endHandedOffJob), which waits for this and stops at bgWakeAttempts, as it always has.
func (b *bgTailer) deliverWake(wake bgWake, patient bool) {
	if b.wake == nil {
		return
	}
	wake.OutputExcerpt = wakeExcerpt(wake.OutputPath)
	giveUpAt := time.Now().Add(bgWakeRetryWindow)
	wait := bgWakeRetryDelay
	for attempt := 1; ; attempt++ {
		err := b.wake(wake)
		if err == nil {
			return
		}
		if !isRetryableTransportError(err) {
			if wake.Trigger == bgWakeOnStall && isTransportHTTPStatus(err, http.StatusBadRequest) {
				// The one refusal a version mismatch makes: a control plane older than wakeOnStall
				// refuses every stall wake as malformed, and the agent that asked is never woken for it.
				logln("the control plane refused the stall wake of background job", wake.JobID,
					"— a control plane older than wakeOnStall refuses every one, so the session will not hear"+
						" that the job went quiet; upgrade the control plane:", err)
			} else {
				logln("could not wake the session for background job", wake.JobID+":", err)
			}
			return
		}
		if attempt < bgWakeAttempts {
			time.Sleep(wait)
			wait = min(2*wait, bgWakeRetryDelayCap)
			continue
		}
		if !patient || b.ctx.Err() != nil || time.Now().Add(wait).After(giveUpAt) {
			logln("could not wake the session for background job", wake.JobID+":", err)
			return
		}
		select {
		case <-b.ctx.Done():
			logln("could not wake the session for background job", wake.JobID, "before the session ended:", err)
			return
		case <-time.After(wait):
		}
		wait = min(2*wait, bgWakeRetryDelayCap)
	}
}

func outputSizeOf(path string) int64 {
	info, err := os.Stat(path)
	if err != nil {
		return 0
	}
	return info.Size()
}

// wakeExcerpt is the end of a job's output as a wake quotes it: at most bgWakeExcerptCap bytes,
// starting on a whole line where there is one, without terminal colour codes or the NUL bytes a
// database text column refuses.
func wakeExcerpt(path string) string {
	text := strings.ReplaceAll(stripANSI(readCapped(path)), "\x00", "")
	if len(text) > bgWakeExcerptCap {
		text = text[len(text)-bgWakeExcerptCap:]
		if newline := strings.IndexByte(text, '\n'); newline >= 0 && newline < len(text)-1 {
			text = text[newline+1:]
		}
	}
	return strings.ToValidUTF8(text, "")
}

// jobStatus reports one job, running or finished.
func (b *bgTailer) jobStatus(jobID string) (bgJobStatus, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	job, ok := b.jobs[jobID]
	if !ok {
		return bgJobStatus{}, false
	}
	return job.statusLocked(), true
}

// listJobs is what an agent reads to find the work it left running — after an
// engine restart, that is the only way back to it.
func (b *bgTailer) listJobs(includeFinished bool) []bgJobStatus {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := []bgJobStatus{}
	for _, job := range b.jobs {
		if !includeFinished && job.status != bgStatusRunning {
			continue
		}
		out = append(out, job.statusLocked())
	}
	sortBgJobStatuses(out)
	return out
}

func sortBgJobStatuses(jobs []bgJobStatus) {
	// Oldest first, and by id within the same second: a list is built by ranging
	// over a map, so without the tiebreak two jobs started together would come
	// back in a different order every call.
	sort.Slice(jobs, func(i, j int) bool {
		if jobs[i].StartedAt != jobs[j].StartedAt {
			return jobs[i].StartedAt < jobs[j].StartedAt
		}
		return jobs[i].JobID < jobs[j].JobID
	})
}

// liveJobCount is how many of this session's runner-hosted jobs are still
// running.
func (b *bgTailer) liveJobCount() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := 0
	for _, job := range b.jobs {
		if job.status == bgStatusRunning {
			n++
		}
	}
	return n
}

// jobOutput reads a job's output file. The file belongs to the runner, so this
// answers whether or not an engine is currently up — which is the state a job
// that outlived its engine leaves the session in.
func (b *bgTailer) jobOutput(jobID string, tail int, sinceOffset int64) (bgJobOutput, error) {
	b.mu.Lock()
	job, ok := b.jobs[jobID]
	if !ok {
		b.mu.Unlock()
		return bgJobOutput{}, fmt.Errorf("no such background job: %s", jobID)
	}
	status := job.statusLocked()
	b.mu.Unlock()

	if tail <= 0 {
		tail = bgTailCap
	}
	if tail > bgJobOutputCap {
		tail = bgJobOutputCap
	}
	out := bgJobOutput{
		JobID:      status.JobID,
		ShellID:    status.ShellID,
		Status:     status.Status,
		ExitCode:   status.ExitCode,
		OutputPath: status.OutputPath,
		NextOffset: sinceOffset,
	}
	f, err := openRegularFile(status.OutputPath)
	if err != nil {
		return out, nil // not written to yet; an empty read is not an error
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return out, err
	}
	start := sinceOffset
	if start < 0 || start > info.Size() {
		start = info.Size()
	}
	if sinceOffset <= 0 && info.Size()-start > int64(tail) {
		start = info.Size() - int64(tail)
		out.Truncated = true
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return out, err
	}
	data, err := io.ReadAll(io.LimitReader(f, int64(tail)))
	if err != nil {
		return out, err
	}
	out.Output = string(data)
	out.NextOffset = start + int64(len(data))
	out.Truncated = out.Truncated || out.NextOffset < info.Size()
	return out, nil
}

// killJob is the explicit end of a job's life — one of the three there are. A job
// that already finished by itself is reported as it actually ended, never
// relabelled as killed to match the request.
func (b *bgTailer) killJob(jobID string, grace time.Duration) (bgJobStatus, error) {
	return b.killJobFor(jobID, grace, "requested")
}

// killJobFor is killJob for whoever asked: bg_kill's "requested", or the owner's stop
// (bgStoppedByOwnerReason). A job already being killed keeps the reason it is being killed for,
// so a stop that arrives again, or after the agent's bg_kill, does not rename that kill.
func (b *bgTailer) killJobFor(jobID string, grace time.Duration, reason string) (bgJobStatus, error) {
	b.mu.Lock()
	job, ok := b.jobs[jobID]
	if !ok {
		b.mu.Unlock()
		return bgJobStatus{}, fmt.Errorf("no such background job: %s", jobID)
	}
	if job.status != bgStatusRunning {
		status := job.statusLocked()
		b.mu.Unlock()
		return status, nil
	}
	if job.killReason == "" {
		job.killReason = reason
	}
	cancel := job.cancel
	done := job.done
	b.mu.Unlock()

	cancel()
	select {
	case <-done:
	case <-time.After(grace):
	}
	status, _ := b.jobStatus(jobID)
	return status, nil
}

// drainJobs is what the two kinds are for. A service is killed at once: it is
// valuable while it runs, restarting it is cheap and idempotent, and holding a
// drain open for a watcher helps nobody. A job is given until budget to finish on
// its own, because restarting one costs hours — and whatever is still running
// when the budget runs out is killed AND reported as killed, so a build that was
// cut short never reads as a completion nobody witnessed. A runner re-executing into
// a self-update ends no job at all: it hands the jobs on (handOffJobs).
func (b *bgTailer) drainJobs(budget time.Duration) {
	if b.handOffJobs() {
		return
	}
	b.mu.Lock()
	serviceReason, _ := b.drainReasonsLocked()
	var services, jobs []*bgJob
	for _, job := range b.jobs {
		if job.status != bgStatusRunning {
			// Ended, but finishJob may not have sent the wake its end owes yet. Wait for it as for a
			// running job: stopAll closes the gate sendWake checks once this drain returns, and a wake
			// arriving after that was dropped (2026-11-16, a job that exited as the runner stopped).
			if !job.finished() {
				jobs = append(jobs, job)
			}
			continue
		}
		// A job still waiting for its card has nothing to land, so waiting for it would only hold the drain.
		if job.kind == bgKindService || job.awaitingOwner {
			job.killReason = serviceReason
			services = append(services, job)
			continue
		}
		jobs = append(jobs, job)
	}
	b.mu.Unlock()

	for _, service := range services {
		service.cancel()
	}
	deadline := time.Now().Add(budget)
	overBudget := false
	for _, job := range jobs {
		if overBudget {
			break
		}
		select {
		case <-job.done:
		case <-time.After(time.Until(deadline)):
			overBudget = true
		}
	}
	if overBudget {
		b.killOverBudget(jobs)
	}
	for _, service := range services {
		select {
		case <-service.done:
		case <-time.After(bgKillTeardownGrace):
		}
	}
}

// killOverBudget ends the jobs a drain could not wait out, marking each so its
// event says why rather than leaving the user to guess.
func (b *bgTailer) killOverBudget(jobs []*bgJob) {
	b.mu.Lock()
	_, reason := b.drainReasonsLocked()
	var killing []*bgJob
	for _, job := range jobs {
		if job.status != bgStatusRunning {
			continue
		}
		job.killReason = reason
		killing = append(killing, job)
	}
	b.mu.Unlock()
	for _, job := range killing {
		job.cancel()
	}
	for _, job := range killing {
		select {
		case <-job.done:
		case <-time.After(bgKillTeardownGrace):
		}
	}
}

// drainOnRunnerShutdown ends this session's jobs when the runner process stops — re-executing
// into a self-update, or its service being stopped — and files each as ended by that. Two things
// separate it from the drain the session's own end runs:
//
//   - Why. The session is not ending; the runner hosting its jobs is. Filed as `drain` and
//     `drain_cap`, every release restart read as a session end, and a count of kills that sets
//     session ends aside could not see the builds each release was killing. Every kill a drain
//     makes once the runner has begun to stop is filed as runner_shutdown (drainReasonsLocked).
//   - When. The supervisor only reaches stopAll after its turn drain, which may take all of
//     shutdownDrainTimeout, while the flush that has to deliver the kill is given a grace counted
//     from the moment the runner began to stop. A job drain that started behind the turn drain
//     spent its bgDrainWaitCap past that grace: the kill was emitted after the last flush had
//     been cancelled, and the job's last delivered event stayed `running`. Draining from the
//     moment the runner starts to stop keeps the kill and its report inside that grace, whatever
//     the turn drain does.
//
// Called once, before the session serves any job; shutdown is runLoop's loopCtx.
func (b *bgTailer) drainOnRunnerShutdown(shutdown context.Context) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.shutdown = shutdown
	b.stopShutdownDrain = context.AfterFunc(shutdown, func() {
		// Behind the same registration gate as every other goroutine stopAll joins.
		b.mu.Lock()
		if b.stopping {
			b.mu.Unlock()
			return
		}
		b.wg.Add(1)
		stopSubagents := b.stopSubagents
		b.mu.Unlock()
		defer b.wg.Done()
		// Timed as the stop's "jobs" phase, which it starts with (stopPhases).
		defer beginRunnerStop().begin("jobs")()
		// The session's SubAgents end with the runner too, beside its jobs: INTERRUPTED, and the server wakes
		// the parent with why (subagent.go).
		var subagents sync.WaitGroup
		if stopSubagents != nil {
			subagents.Add(1)
			go func() {
				defer subagents.Done()
				stopSubagents(subagentStopRunnerStopped)
			}()
		}
		b.drainJobs(bgDrainWaitCap)
		subagents.Wait()
	})
}

// runnerStoppingLocked reports whether the runner process has begun to stop. Caller holds b.mu.
func (b *bgTailer) runnerStoppingLocked() bool {
	return b.shutdown != nil && b.shutdown.Err() != nil
}

// drainReasonsLocked names what a drain's kills are filed as — a service's, and a job's that
// outlasted the budget: the session's own end, its cancellation once the context the jobs run
// under is gone, or the runner's stop once that has begun. Caller holds b.mu.
func (b *bgTailer) drainReasonsLocked() (service, overBudget string) {
	if b.runnerStoppingLocked() {
		return bgRunnerShutdownReason, bgRunnerShutdownReason
	}
	// stopAll names its kills before it cancels the context itself, so a cancelled one here is
	// the session's: a drain racing that cancellation files what it ends as the cancellation does.
	if b.ctx.Err() != nil {
		return bgSessionCancelledReason, bgSessionCancelledReason
	}
	return "drain", bgDrainCapReason
}

// ---- bg_run {sandbox} (docs/sandbox-design.md §7.3) -------------------------------------------------------------------

// envSandboxCommandIDFile names the file `orbit sandbox exec` writes its command's id to, once the sandbox has
// started it. Only a bg_run {sandbox} job's environment carries it, from the runner.
const envSandboxCommandIDFile = "ORBIT_SANDBOX_COMMAND_ID_FILE"

// sandboxJobDir is where a sandbox job's command runs.
const sandboxJobDir = "/work"

// sandboxIDPattern is a sandbox id as the control routes hand it out, the shape `orbit sandbox cp` reads too.
var sandboxIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{2,64}$`)

// sandboxJobScript runs a bg_run {sandbox} job's command, given as $1, in /work, made if it is not there. It is
// fixed: the agent's command reaches it as one argv word, so no shell on the runner ever reads the command line.
const sandboxJobScript = `mkdir -p /work && cd /work || exit; ` + sandboxCommandScript

// sandboxCommandScript runs the command given as $1 in a Linux sandbox, for a bg_run {sandbox} job and a landing
// step: under `bash -lc`, or `sh -c` in an image without bash.
//
// The login shell keeps the image's PATH in front of the one its profile sets: Debian's /etc/profile resets PATH,
// which took /usr/local/go/bin out of golang images (`go: command not found`). The command is then read by
// `eval "set --; $1"`, so it sees no arguments, as it would under `bash -lc "$1"`.
const sandboxCommandScript = `if command -v bash >/dev/null 2>&1; then export ORBIT_IMAGE_PATH="$PATH"; ` +
	`exec bash -lc 'PATH="${ORBIT_IMAGE_PATH:+$ORBIT_IMAGE_PATH:}$PATH"; unset ORBIT_IMAGE_PATH; eval "set --; $1"' bash "$1"; fi; exec sh -c "$1"`

// bgJobTakesNoSlot says whether a runner-hosted job holds its checkout without taking an admission slot: a watch only
// waits, and a bg_run {sandbox} job runs its command in the sandbox, leaving on this machine only the `orbit sandbox
// exec` that waits for it. Counted, a session's sandbox check kept new work off the very runner it was moved off to
// spare.
func bgJobTakesNoSlot(kind, sandbox string) bool {
	return kind == bgKindWatch || sandbox != ""
}

// sandboxJobExecutable is the orbit executable a sandbox job runs, this runner's own; a variable for the tests.
var sandboxJobExecutable = orbitCLIExecutable

// sandboxJobArgv is the arguments of `orbit` for a job that runs command in sandbox id of kind: `sh -c` with the
// command as its own argv word on Linux, `pwsh … -Command <script>` on Windows (windowsJobScript), and
// `bash -lc <script>` on macOS (macosJobScript). Windows and macOS take no mount.
func sandboxJobArgv(id, kind, command string, mount ...string) []string {
	args := []string{"sandbox", "exec", id}
	if kind == sandboxKindWindows {
		return append(append(append(args, "--"), windowsPwsh...), windowsJobScript(command))
	}
	if kind == sandboxKindMacos {
		return append(append(append(args, "--"), macosBash...), macosJobScript(command))
	}
	if len(mount) > 0 && mount[0] != "" {
		args = append(args, "--mount="+mount[0])
	}
	return append(args, "--", "sh", "-c", sandboxJobScript, "orbit-bg-run", command)
}

// sandboxCommandIDPath is where a sandbox job's CLI writes its command's id: beside its output, in the runner's own
// scratch directory.
func sandboxCommandIDPath(outputPath string) string {
	return strings.TrimSuffix(outputPath, ".output") + ".sandbox-command"
}

// sandboxKillTimeout bounds the sandbox's kill of one command, which a job's end waits for before ending its CLI.
var sandboxKillTimeout = 20 * time.Second

// sandboxCaller is who the runner's own sandbox calls are made as: its credential, naming the session (§7.1).
type sandboxCaller struct {
	t       *Transport
	session string
}

// killSandboxCommand asks the sandbox to kill a sandbox job's command by its id, before the job's CLI is ended: the
// CLI ended on Windows (taskkill /F) or by SIGKILL has no chance to say anything, and a command left without a client
// would run on for 10 minutes (§7.3, §8). A job whose command has not been named yet has nothing to kill there.
func (b *bgTailer) killSandboxCommand(job *bgJob) {
	if job.sandbox == "" {
		return
	}
	data, err := os.ReadFile(sandboxCommandIDPath(job.outputPath))
	commandID := strings.TrimSpace(string(data))
	if err != nil || commandID == "" {
		return
	}
	if b.sandboxCalls == nil {
		logln(fmt.Sprintf("background job %s: no credential to kill its command %s in sandbox %s; it ends when its client is gone 10 minutes", job.id, commandID, job.sandbox))
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), sandboxKillTimeout)
	defer cancel()
	c := newSandboxExecClientFor(b.sandboxCalls.t, job.sandbox, b.sandboxCalls.session, nil, io.Discard, io.Discard)
	if err := killSandboxCommand(ctx, c, commandID); err != nil {
		logln(fmt.Sprintf("background job %s: the kill of its command %s in sandbox %s failed: %v", job.id, commandID, job.sandbox, err))
	}
}

// killSandboxCommand is op=kill for commandID: done once the sandbox answers that it killed it.
func killSandboxCommand(ctx context.Context, c *sandboxExecClient, commandID string) error {
	conn, err := c.dial(ctx, url.Values{"v": {sandboxExecProtocol}, "op": {"kill"}, "id": {commandID}}, nil)
	if err != nil {
		return errors.New(c.refusalMessage(ctx, err, false))
	}
	defer conn.CloseNow()
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return errors.New("the sandbox did not answer the kill")
		}
		if len(data) == 0 || data[0] != sandboxKindControl {
			continue
		}
		var m sandboxCopyControl
		if json.Unmarshal(data[1:], &m) != nil {
			continue
		}
		switch m.Type {
		case "kill", "exit":
			return nil
		case "error":
			return errors.New(m.Message)
		}
	}
}
