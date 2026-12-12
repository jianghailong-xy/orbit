package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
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
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// platformKey maps this host to the published artifact suffix, or "" if unsupported.
func platformKey() string {
	var osName string
	switch runtime.GOOS {
	case "linux":
		osName = "linux"
	case "darwin":
		osName = "darwin"
	case "windows":
		osName = "windows"
	default:
		return ""
	}
	switch runtime.GOARCH {
	case "amd64":
		return osName + "-x64"
	case "arm64":
		return osName + "-arm64"
	default:
		return ""
	}
}

// isNewer reports whether the published release `remote` is newer than `local`, by the same SemVer
// precedence the control plane uses (contracts/release-versions.json, runner-release.ts).
func isNewer(remote, local string) bool {
	return compareReleaseVersions(remote, local) > 0
}

// releaseVersion is a published runner release version: numeric parts, an optional SemVer prerelease
// ("0.1.257-beta.1"), and build metadata, which is read and ignored.
type releaseVersion struct {
	core []int64
	pre  []string
}

func releaseIdentifier(id string) bool {
	if id == "" {
		return false
	}
	for _, r := range id {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r == '-') {
			return false
		}
	}
	return true
}

func releaseIdentifiers(raw string) bool {
	for _, id := range strings.Split(raw, ".") {
		if !releaseIdentifier(id) {
			return false
		}
	}
	return true
}

// parseReleaseVersion reads a release version, or reports false for a string no release manifest may name.
func parseReleaseVersion(v string) (releaseVersion, bool) {
	if i := strings.IndexByte(v, '+'); i >= 0 {
		if !releaseIdentifiers(v[i+1:]) {
			return releaseVersion{}, false
		}
		v = v[:i]
	}
	var pre []string
	if i := strings.IndexByte(v, '-'); i >= 0 {
		if !releaseIdentifiers(v[i+1:]) {
			return releaseVersion{}, false
		}
		pre = strings.Split(v[i+1:], ".")
		v = v[:i]
	}
	if v == "" {
		return releaseVersion{}, false
	}
	parts := strings.Split(v, ".")
	core := make([]int64, len(parts))
	for i, part := range parts {
		if part == "" {
			return releaseVersion{}, false
		}
		for _, r := range part {
			if r < '0' || r > '9' {
				return releaseVersion{}, false
			}
		}
		n, err := strconv.ParseInt(part, 10, 64)
		if err != nil {
			return releaseVersion{}, false
		}
		core[i] = n
	}
	return releaseVersion{core: core, pre: pre}, true
}

func releaseIdentifierNumber(id string) (int64, bool) {
	for _, r := range id {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	n, err := strconv.ParseInt(id, 10, 64)
	return n, err == nil
}

func compareReleaseIdentifier(a, b string) int {
	an, aNum := releaseIdentifierNumber(a)
	bn, bNum := releaseIdentifierNumber(b)
	switch {
	case aNum && bNum:
		if an != bn {
			if an > bn {
				return 1
			}
			return -1
		}
		return 0
	case aNum:
		return -1 // numeric identifiers sort below alphanumeric ones
	case bNum:
		return 1
	case a == b:
		return 0
	case a > b:
		return 1
	default:
		return -1
	}
}

// compareReleaseVersions orders published releases by SemVer precedence. A string that is not a release
// version falls back to the legacy dot-by-dot numeric comparison this function replaced.
func compareReleaseVersions(a, b string) int {
	x, okx := parseReleaseVersion(a)
	y, oky := parseReleaseVersion(b)
	if !okx || !oky {
		return compareLegacyVersions(a, b)
	}
	for i := 0; i < len(x.core) || i < len(y.core); i++ {
		var p, q int64
		if i < len(x.core) {
			p = x.core[i]
		}
		if i < len(y.core) {
			q = y.core[i]
		}
		if p != q {
			if p > q {
				return 1
			}
			return -1
		}
	}
	switch {
	case len(x.pre) == 0 && len(y.pre) == 0:
		return 0
	case len(x.pre) == 0:
		return 1 // a release outranks its prereleases
	case len(y.pre) == 0:
		return -1
	}
	for i := 0; i < len(x.pre) && i < len(y.pre); i++ {
		if c := compareReleaseIdentifier(x.pre[i], y.pre[i]); c != 0 {
			return c
		}
	}
	switch {
	case len(x.pre) > len(y.pre):
		return 1
	case len(x.pre) < len(y.pre):
		return -1
	}
	return 0
}

// compareLegacyVersions is the ordering used before the SemVer parser: each dot-separated component read
// as an integer, anything after a non-digit reading as 0. It only answers for strings no release names.
func compareLegacyVersions(remote, local string) int {
	r := splitVer(remote)
	l := splitVer(local)
	for i := 0; i < len(r) || i < len(l); i++ {
		a, b := 0, 0
		if i < len(r) {
			a = r[i]
		}
		if i < len(l) {
			b = l[i]
		}
		if a != b {
			if a > b {
				return 1
			}
			return -1
		}
	}
	return 0
}

// elevateUpgrade re-runs `orbit upgrade` under sudo (which prompts for the
// password) and exits with its status.
func elevateUpgrade(exe string) {
	sudo, err := exec.LookPath("sudo")
	if err != nil {
		fmt.Fprintln(os.Stderr, "cannot write to the install directory; re-run orbit upgrade as root.")
		os.Exit(1)
	}
	fmt.Println("Updating orbit needs elevated permissions — you may be prompted for your password.")
	cmd := exec.Command(sudo, append([]string{exe}, os.Args[1:]...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		os.Exit(1)
	}
	os.Exit(0)
}

// osExecutable is os.Executable, a var so a test can run this binary from a symlinked
// install.
var osExecutable = os.Executable

// resolvedExecutable returns this process's binary with symlinks resolved — the
// path an update replaces, and whose directory must be writable to do so. With
// install.sh's layout that is ~/.orbit/bin/orbit, not the /usr/local/bin/orbit
// symlink to it.
func resolvedExecutable() (string, error) {
	exe, err := osExecutable()
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return exe, nil
}

// selfUpdateInstallable reports the install directory and whether an update
// could actually be swapped into it. A runner installed under a root-owned
// directory (the common `/usr/local/bin` case) can download a release but never
// replace itself, so "a newer release exists" is not on its own a reason to
// restart. A package var so tests can simulate an unwritable install.
var selfUpdateInstallable = func() (string, bool) {
	exe, err := resolvedExecutable()
	if err != nil {
		return "", false
	}
	dir := filepath.Dir(exe)
	return dir, writable(dir)
}

var selfUpdateBlockedOnce sync.Once

// warnSelfUpdateBlocked reports the one condition that otherwise pins a runner
// to an old release with no trace. Logged once per process: it is a standing
// state, not an event, and the check that finds it repeats every
// selfUpdateCheckInterval. The command it gives names this binary by its path in
// dir: sudo looks a bare `orbit` up only on its secure_path, which an account's own
// ~/.orbit/bin is never on.
func warnSelfUpdateBlocked(remote, dir string) {
	selfUpdateBlockedOnce.Do(func() {
		name := "orbit"
		if exe, err := resolvedExecutable(); err == nil {
			name = filepath.Base(exe)
		}
		logln(fmt.Sprintf("orbit %s available but cannot be installed: %s is not writable by this user; "+
			"staying on %s — run `sudo %s upgrade`", remote, dir, version, filepath.Join(dir, name)))
	})
}

// selfUpdateBlocked is what a runner does about a release it wants and cannot swap into dir. A
// shared machine binary is not this user's to replace, but it is the host broker's: hostd installs
// it once for every runner on the machine. No drain and no re-exec here either way — once the
// broker has the new binary in place, the restart arrives from systemd. A machine without a broker
// keeps the warning that predates it.
func selfUpdateBlocked(remote, dir string) {
	if reason, asked := delegateUpdateToHostd(remote, dir); asked {
		// Still dirNotWritable — that is what this runner's install is — with the reason saying who
		// took the update instead.
		noteSelfUpdate(selfUpdateStateDirNotWritable, reason, dir)
		return
	}
	warnSelfUpdateBlocked(remote, dir)
}

var selfUpdateDelegatedOnce sync.Once

// hostdRunnerSocket is where the runner's own update checks look for the machine broker. A var
// rather than the socketPath every interactive caller passes to hostdCall, because they run as
// fixed-signature callbacks (selfUpdateChecker, runWithSelfUpdates' update) with nowhere to thread
// a path through; it is the test seam for that path and nothing else.
var hostdRunnerSocket = hostdSocketPath

// delegateUpdateToHostd asks the host broker to update the machine's binary, and reports what it
// answered and whether there was a broker to ask at all. The request names nothing — not this
// runner's release, not a server: the broker installs what the control plane publishes to every
// runner. Logged once, like warnSelfUpdateBlocked: the check behind it repeats every
// selfUpdateCheckInterval, and the heartbeat reason carries each answer.
func delegateUpdateToHostd(remote, dir string) (string, bool) {
	if _, err := os.Stat(hostdRunnerSocket); err != nil {
		return "", false
	}
	resp, err := hostdCall(hostdRunnerSocket, "update")
	answer := hostdUpdateAnswer(resp, err, "for every runner on this machine")
	reason := "delegated to the host broker at " + hostdRunnerSocket + ": " + answer
	selfUpdateDelegatedOnce.Do(func() {
		logln(fmt.Sprintf("orbit %s available for %s, which only the host can replace; %s", remote, dir, reason))
	})
	return reason, true
}

// askHostdToFollow is what a runner that just installed a release into its own copy does about the
// host broker's binary, on a host that has one: it asks the broker's update verb once, so that
// hostd's own /usr/local/bin/orbit follows the release. Its own update was never the broker's —
// this runner has already installed it — and the broker restarts no runner on a host whose
// instances run each account's own copy. Whatever it answers, or if it does not, is logged and
// nothing more: hostd's binary is not this runner's to keep, and the update it just installed
// stands either way.
func askHostdToFollow(remote string) {
	if _, err := os.Stat(hostdRunnerSocket); err != nil {
		return
	}
	resp, err := hostdCall(hostdRunnerSocket, "update")
	answer := hostdUpdateAnswer(resp, err, "as its own binary")
	logln(fmt.Sprintf("installed orbit %s into this runner's own copy; asked the host broker at %s to update its own binary: %s", remote, hostdRunnerSocket, answer))
}

// hostdUpdateAnswer puts the broker's answer to the update verb in words; accepted says what an
// accepted install is for.
func hostdUpdateAnswer(resp hostdResponse, err error, accepted string) string {
	switch {
	case err != nil:
		return "it did not answer: " + err.Error()
	case !resp.OK:
		return "it declined: " + resp.Error
	case resp.Data["accepted"] == true:
		return fmt.Sprintf("it is installing orbit %v %s", resp.Data["version"], accepted)
	case resp.Data["skipped"] == true:
		return fmt.Sprintf("it skipped the request (%v)", resp.Data["reason"])
	}
	return fmt.Sprintf("it reports orbit %v installed, the latest release published to every runner", resp.Data["version"])
}

// writable reports whether we can create files in dir (i.e. swap the binary there).
func writable(dir string) bool {
	f, err := os.CreateTemp(dir, ".orbit-wtest-")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

func splitVer(v string) []int {
	parts := strings.Split(v, ".")
	out := make([]int, len(parts))
	for i, p := range parts {
		n, _ := strconv.Atoi(p)
		out[i] = n
	}
	return out
}

// selfUpdateEnabled is shared by the startup updater and the long-running
// runner's periodic update check. Dev binaries and explicitly pinned services
// must neither replace themselves nor drain merely because a release exists.
func selfUpdateEnabled() bool {
	return selfUpdateDisabledReason() == ""
}

// selfUpdateDisabledReason says what turns self-update off on this runner — the reason a
// disabledByEnv report carries — or "" when nothing does.
func selfUpdateDisabledReason() string {
	switch {
	case os.Getenv("ORBIT_NO_SELFUPDATE") != "":
		return "ORBIT_NO_SELFUPDATE is set"
	case version == "dev":
		return "development build"
	case platformKey() == "":
		return "no release is published for " + runtime.GOOS + "/" + runtime.GOARCH
	}
	return ""
}

// The states a runner reports for its updates of itself (SelfUpdateReport.State), mirroring
// @orbit/shared RunnerSelfUpdateState.
const (
	// Nothing stands in the way: the runner is on its assigned release, or about to install it.
	selfUpdateStateEnabled = "enabled"
	// ORBIT_NO_SELFUPDATE, a development build or an unpublished platform (Reason says which).
	selfUpdateStateDisabledByEnv = "disabledByEnv"
	// The install directory is not writable by this user, so no release can ever be swapped in.
	selfUpdateStateDirNotWritable = "dirNotWritable"
	// A release is waiting for the turns in flight to end (updateWhenNoTurnInFlight).
	selfUpdateStateWaitingForIdle = "waitingForIdle"
	// The release check or the install failed; Reason is the runner's own words.
	selfUpdateStateFailed = "failed"
	// A newer release exists, but its staged rollout has not reached this runner yet.
	selfUpdateStateHeldByRollout = "heldByRollout"
)

// The phases of a release this runner is behind (SelfUpdateReport.Phase), mirroring @orbit/shared
// RunnerSelfUpdatePhase.
const (
	// Waiting for the turns in flight to end, under the deferral limit: work goes on as usual.
	selfUpdatePhaseAvailable = "available"
	// Past the limit: no new work is taken until the turns in flight end (drainForUpdate).
	selfUpdatePhaseDraining = "draining"
	// Nothing in flight: stopping to install the release and start again.
	selfUpdatePhaseRestarting = "restarting"
	// The owner put the release off until PostponedUntil; work goes on as usual.
	selfUpdatePhasePostponed = "postponed"
)

// selfUpdatePostponeCapabilityV1 declares that this runner honours the owner's Later
// (HeartbeatResponse.PostponeSelfUpdateUntil): @orbit/shared's SELF_UPDATE_POSTPONE_V1. The control
// plane refuses a postpone for a runner that does not declare it, which would drop it unread.
const selfUpdatePostponeCapabilityV1 = "self-update-postpone/v1"

// selfUpdatePhase is the part of the report about a waiting release; the zero value is none.
type selfUpdatePhase struct {
	phase, targetVersion                          string
	availableSince, drainingSince, postponedUntil time.Time
	turnsInFlight, turnsAtDrain                   int
	// Restarting for the owner's Update Now: the turns it interrupted.
	interruptedTurns int
}

// selfUpdateStatus is where this runner's updates of itself stand, for the heartbeat: set by the
// update at startup, by every release check, and by the install that follows a drain.
var selfUpdateStatus struct {
	mu                        sync.Mutex
	state, reason, installDir string
	phase                     selfUpdatePhase
}

// noteSelfUpdate records what the latest look at this runner's updates found. An empty installDir
// keeps the one recorded before. It clears the phase: a look that found no release waiting, or a
// failure, ends whatever the Update card said (noteSelfUpdatePhase sets one).
func noteSelfUpdate(state, reason, installDir string) {
	noteSelfUpdatePhase(state, reason, selfUpdatePhase{})
	if installDir != "" {
		selfUpdateStatus.mu.Lock()
		selfUpdateStatus.installDir = installDir
		selfUpdateStatus.mu.Unlock()
	}
}

// noteSelfUpdatePhase records a state together with where the waiting release stands.
func noteSelfUpdatePhase(state, reason string, phase selfUpdatePhase) {
	selfUpdateStatus.mu.Lock()
	defer selfUpdateStatus.mu.Unlock()
	selfUpdateStatus.state, selfUpdateStatus.reason, selfUpdateStatus.phase = state, reason, phase
}

// selfUpdateStateOf is what one release check found. An install directory this user cannot write
// comes first: it blocks every release, the assigned one and any later one, so it is the standing
// answer whether or not one is waiting. Then a check that could not tell which release to run, then
// a rollout holding the runner back. Waiting for a turn is the turn gate's to report, and a disabled
// updater never checks.
func selfUpdateStateOf(installable bool, checkErr error, heldBack bool) (state, reason string) {
	switch {
	case !installable:
		return selfUpdateStateDirNotWritable, ""
	case checkErr != nil:
		return selfUpdateStateFailed, "cannot read the release to install: " + checkErr.Error()
	case heldBack:
		return selfUpdateStateHeldByRollout, ""
	}
	return selfUpdateStateEnabled, ""
}

// selfUpdateReport is HeartbeatRequest.SelfUpdate: the latest state with the last update installed.
// Nil until something has looked, which the control plane stores as "not reported".
func selfUpdateReport() *SelfUpdateReport {
	selfUpdateStatus.mu.Lock()
	state, reason, dir := selfUpdateStatus.state, selfUpdateStatus.reason, selfUpdateStatus.installDir
	phase := selfUpdateStatus.phase
	selfUpdateStatus.mu.Unlock()
	if state == "" {
		return nil
	}
	last := lastSelfUpdate()
	return &SelfUpdateReport{
		State: state, Reason: reason, InstallDir: dir,
		LastUpdatedAt: last.At, LastUpdatedFrom: last.From, LastUpdatedTo: last.To,
		Phase: phase.phase, TargetVersion: phase.targetVersion,
		AvailableSince: rfc3339OrEmpty(phase.availableSince),
		DrainingSince:  rfc3339OrEmpty(phase.drainingSince),
		PostponedUntil: rfc3339OrEmpty(phase.postponedUntil),
		TurnsInFlight:  phase.turnsInFlight, TurnsAtDrain: phase.turnsAtDrain,
		InterruptedTurns:           phase.interruptedTurns,
		LastUpdateSeconds:          last.restartSeconds(),
		LastUpdateInterruptedTurns: last.InterruptedTurns,
		QuietWindowSeconds:         int(selfUpdateQuietWindow / time.Second),
	}
}

func rfc3339OrEmpty(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// selfUpdateRecord is the last update this runner installed into itself. Kept on disk next to the
// config, because every update ends in a re-exec and it is the image that starts which reports it.
type selfUpdateRecord struct {
	At   string `json:"lastUpdatedAt"`
	From string `json:"lastUpdatedFrom"`
	To   string `json:"lastUpdatedTo"`
	// The restart, for the Updated card: when the stop for it began, how many turns an Update Now
	// interrupted for it, and when the image it restarted into started (markSelfUpdateBack). Absent in
	// a record an older runner wrote.
	StoppedAt        string `json:"stoppedAt,omitempty"`
	InterruptedTurns int    `json:"interruptedTurns,omitempty"`
	BackAt           string `json:"backAt,omitempty"`
}

// restartSeconds is how long the restart took, from the stop to the new image starting; 0 when the
// record does not say.
func (r selfUpdateRecord) restartSeconds() int {
	stopped, err1 := time.Parse(time.RFC3339, r.StoppedAt)
	back, err2 := time.Parse(time.RFC3339, r.BackAt)
	if err1 != nil || err2 != nil || back.Before(stopped) {
		return 0
	}
	return max(1, int(back.Sub(stopped).Round(time.Second)/time.Second))
}

// markSelfUpdateBack is the first thing the image an update restarted into says about it: it is
// back, now. Only once per update — a later start of the same image is not the restart.
func markSelfUpdateBack(now time.Time) {
	rec := lastSelfUpdate()
	if rec.StoppedAt == "" || rec.BackAt != "" || rec.To != version {
		return
	}
	rec.BackAt = now.UTC().Format(time.RFC3339)
	writeSelfUpdateRecord(rec)
}

func selfUpdateRecordPath() string { return filepath.Join(machineHome(), "self-update.json") }

// lastSelfUpdate reads the record; a missing or unreadable one reads as no update yet.
func lastSelfUpdate() selfUpdateRecord {
	var rec selfUpdateRecord
	b, err := os.ReadFile(selfUpdateRecordPath())
	if err != nil || json.Unmarshal(b, &rec) != nil {
		return selfUpdateRecord{}
	}
	return rec
}

// recordSelfUpdate files an installed update. Best-effort, like engineUpdateLog: losing it costs the
// "last updated" line, never the update.
func recordSelfUpdate(from, to string, at time.Time) {
	rec := selfUpdateRecord{At: at.UTC().Format(time.RFC3339), From: from, To: to}
	if stopped := updateNowRestart.startedAt.Load(); stopped != nil {
		rec.StoppedAt = stopped.UTC().Format(time.RFC3339)
		rec.InterruptedTurns = int(updateNowRestart.interrupted.Load())
	}
	writeSelfUpdateRecord(rec)
}

func writeSelfUpdateRecord(rec selfUpdateRecord) {
	b, err := json.Marshal(rec)
	if err != nil {
		return
	}
	if err := os.MkdirAll(machineHome(), machineHomePerm); err != nil {
		return
	}
	if err := os.WriteFile(selfUpdateRecordPath(), b, configFilePerm); err != nil {
		logln("self-update: cannot record the update:", err)
	}
}

// publishedManifest fetches and negotiates the runner release this runner is to run. Keeping
// this read separate from downloadAndSwap lets a live runner cheaply decide whether to drain, and
// makes an incompatible release a no-op rather than a binary swap followed by rejected writes.
//
// /dl publishes the latest release (version.json) and, once one release has replaced another, the
// one it replaced (previous/version.json). A runner registered with server asks it which of the two
// to run (assignedManifest), so a staged rollout can hold it at the previous release and a rollback
// can send it back there. Without a credential for server, or from a control plane older than that
// question, it is the latest. A runner whose work goes over the runner link is told instead, by the
// link's Welcome and HeartbeatAck (linkAssignedRelease), and asks nothing.
func publishedManifest(ctx context.Context, server string) (Manifest, error) {
	server = strings.TrimRight(server, "/")
	m, err := fetchManifest(ctx, server, "")
	if err != nil {
		return Manifest{}, err
	}
	if assigned := linkAssignedRelease.Load(); assigned != nil {
		if m, err = linkAssignedManifest(ctx, server, m, *assigned); err != nil {
			return Manifest{}, err
		}
	} else if token := runnerTokenFor(server); token != "" {
		if m, err = assignedManifest(ctx, server, token, m); err != nil {
			return Manifest{}, err
		}
	} else {
		recordRolloutHold("")
	}
	if err := manifestProtocolCompatible(m); err != nil {
		return Manifest{}, err
	}
	return m, nil
}

// releaseOrigin, when a test build sets it (-ldflags "-X main.releaseOrigin=<url>"), is where the runner
// reads /dl — the release manifests and the binaries beside them — in place of its control plane: a walk
// of the self-update against a release the control plane does not publish. A release build never sets it.
var releaseOrigin = ""

// releaseBase is the origin whose /dl publishes the releases of server.
func releaseBase(server string) string {
	if releaseOrigin != "" {
		return strings.TrimRight(releaseOrigin, "/")
	}
	return server
}

// errNotPublished is fetchManifest finding no manifest at all: /dl/previous/ before any release
// has replaced another.
var errNotPublished = errors.New("not published")

// fetchManifest reads <server>/dl/<dir>version.json, the manifest of the release whose assets sit
// beside it.
func fetchManifest(ctx context.Context, server, dir string) (Manifest, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releaseBase(server)+"/dl/"+dir+"version.json", nil)
	if err != nil {
		return Manifest{}, err
	}
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return Manifest{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return Manifest{}, fmt.Errorf("/dl/%sversion.json: %w (HTTP 404)", dir, errNotPublished)
	}
	if resp.StatusCode != http.StatusOK {
		return Manifest{}, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var m Manifest
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		return Manifest{}, err
	}
	if m.Version == "" {
		return Manifest{}, fmt.Errorf("empty published version")
	}
	m.dir = dir
	return m, nil
}

// releaseAssignment is the control plane's answer to which of the releases /dl publishes this
// runner is to run (GET /api/runner/release; src/apiserver/src/runner-api/runner-release.ts).
type releaseAssignment struct {
	Version string `json:"version"`
	// The control plane moved its release pointer back to Version: install it although it is older.
	Rollback bool `json:"rollback"`
	// Version is the previous release only because this runner is outside the latest's rollout.
	HeldByRollout bool `json:"heldByRollout"`
}

// assignedManifest asks server which release this runner is to run, of latest and the release
// /dl/previous/ keeps, and returns that one's manifest.
func assignedManifest(ctx context.Context, server, token string, latest Manifest) (Manifest, error) {
	query := url.Values{"latest": {latest.Version}}
	previous, err := fetchManifest(ctx, server, "previous/")
	if err == nil {
		query.Set("previous", previous.Version)
	} else if !errors.Is(err, errNotPublished) {
		return Manifest{}, err
	}
	var assigned releaseAssignment
	err = NewTransport(server, token).do(ctx, http.MethodGet, "/runner/release?"+query.Encode(), nil, &assigned, 8*time.Second)
	if isTransportHTTPStatus(err, http.StatusNotFound) {
		// A control plane older than the question: every runner runs the latest, as before it.
		recordRolloutHold("")
		return latest, nil
	}
	if err != nil {
		return Manifest{}, err
	}
	return pickAssignedManifest(latest, previous, assigned)
}

// pickAssignedManifest is the manifest of the release assigned, of latest and previous (zero when
// /dl publishes none), marked as a rollback when it is one, and records whether a staged rollout
// holds the runner back.
func pickAssignedManifest(latest, previous Manifest, assigned releaseAssignment) (Manifest, error) {
	m := latest
	switch {
	case assigned.Version == latest.Version:
	case previous.Version != "" && assigned.Version == previous.Version:
		m = previous
	default:
		return Manifest{}, fmt.Errorf("the control plane assigned release %q, which /dl does not publish", assigned.Version)
	}
	m.rollback = assigned.Rollback
	if assigned.HeldByRollout && isNewer(latest.Version, version) {
		recordRolloutHold(latest.Version)
	} else {
		recordRolloutHold("")
	}
	return m, nil
}

// linkAssignedRelease is the release the runner link last assigned this runner, in a Welcome or a
// HeartbeatAck (link_mode.go, docs/runner-link-design.md §7): what a release check installs, from
// /dl and checked against its digest as ever, in place of asking GET /api/runner/release. Nil while
// the link assigns none or is not in use.
var linkAssignedRelease atomic.Pointer[releaseAssignment]

// setLinkAssignedRelease records a, nil for none, and reports whether that changed what was recorded.
func setLinkAssignedRelease(a *releaseAssignment) bool {
	prev := linkAssignedRelease.Swap(a)
	switch {
	case prev == nil || a == nil:
		return (prev == nil) != (a == nil)
	default:
		return *prev != *a
	}
}

// linkAssignedManifest is assignedManifest for a release the link assigned. The link's
// AssignedRelease carries no heldByRollout: the previous release assigned without a rollback is
// what a staged rollout that has not reached this runner assigns (runner-release.ts), so that is
// what it means here too.
func linkAssignedManifest(ctx context.Context, server string, latest Manifest, assigned releaseAssignment) (Manifest, error) {
	var previous Manifest
	if assigned.Version != latest.Version {
		p, err := fetchManifest(ctx, server, "previous/")
		if err != nil && !errors.Is(err, errNotPublished) {
			return Manifest{}, err
		}
		previous = p
	}
	assigned.HeldByRollout = !assigned.Rollback && previous.Version != "" && assigned.Version == previous.Version
	return pickAssignedManifest(latest, previous, assigned)
}

// runnerTokenFor is the credential this machine registered with at server — the one server alone
// is ever sent — or "" when it registered with none there.
func runnerTokenFor(server string) string {
	cfg := loadConfig()
	if cfg == nil || strings.TrimRight(cfg.ServerURL, "/") != server {
		return ""
	}
	return cfg.RunnerToken
}

// rolloutHeldFrom is the newer release the last release check found withheld from this runner
// only because a staged rollout has not reached it: "" while nothing is.
var rolloutHeldFrom atomic.Pointer[string]

func recordRolloutHold(latest string) { rolloutHeldFrom.Store(&latest) }

// heldByRollout reports whether this runner stays on an older release only because the latest one's
// rollout has not reached it yet, and which release it is held back from — as the last release
// check found it. It is the heldByRollout reason the runner reports for not updating.
func heldByRollout() (string, bool) {
	if latest := rolloutHeldFrom.Load(); latest != nil && *latest != "" {
		return *latest, true
	}
	return "", false
}

var rollbackRefusedOnce sync.Once

// wantsRelease reports whether a runner on local installs m: a newer release always, an older one
// only when the control plane moved its release pointer back to it. Even then never a release that
// predates assigned releases: rolled back to it, a runner would read /dl/version.json at its next
// check and reinstall the release it was rolled back from.
func wantsRelease(m Manifest, local string) bool {
	if isNewer(m.Version, local) {
		return true
	}
	if !m.rollback || !isNewer(local, m.Version) {
		return false
	}
	if !m.RunsAssignedRelease {
		rollbackRefusedOnce.Do(func() {
			logln(fmt.Sprintf("the control plane rolled orbit back to %s, which predates assigned releases "+
				"and would reinstall %s at its next check; staying on %s", m.Version, local, local))
		})
		return false
	}
	return true
}

// availableSelfUpdate reports the release that a running runner should drain
// for: a newer one, or an older one the control plane rolled back to. Errors are
// deliberately silent: the next periodic check will retry and
// ordinary runner work must remain available through a control-plane hiccup.
// An update this process could not install is not reported: draining for one
// tears down live sessions mid-turn every check interval, forever, without the
// version ever changing. What the check found is recorded for the heartbeat
// either way (noteSelfUpdate).
func availableSelfUpdate(ctx context.Context, server string) (string, bool) {
	if !selfUpdateEnabled() {
		return "", false
	}
	m, wanted, dir, installable := checkAssignedRelease(ctx, server)
	if !wanted {
		return "", false
	}
	if !installable {
		selfUpdateBlocked(m.Version, dir)
		return "", false
	}
	return m.Version, true
}

// checkAssignedRelease reads the release this runner is assigned, says whether the runner wants it
// and whether it could swap a release into its install directory, and records what it found for
// the heartbeat — the one place the startup update and every later check both report from.
func checkAssignedRelease(ctx context.Context, server string) (m Manifest, wanted bool, dir string, installable bool) {
	m, err := publishedManifest(ctx, server)
	wanted = err == nil && wantsRelease(m, version)
	dir, installable = selfUpdateInstallable()
	_, held := heldByRollout()
	if isBetaDeclined(err) {
		// The account takes no beta releases: staying on this one is the control plane's answer, not a
		// failure. Clients say so from the runner's betaHeld; reporting it as failed drew a raw 409 there.
		err = nil
	}
	state, reason := selfUpdateStateOf(installable, err, held && !wanted)
	noteSelfUpdate(state, reason, dir)
	return m, wanted, dir, installable
}

// isBetaDeclined reports whether err is GET /api/runner/release's RUNNER_RELEASE_BETA_DECLINED: Beta updates is
// off for this account, so no newer release is assigned until a stable one ships (runner-release.ts).
func isBetaDeclined(err error) bool {
	var httpErr *transportHTTPError
	return errors.As(err, &httpErr) && httpErr.statusCode == http.StatusConflict &&
		httpErr.code() == "RUNNER_RELEASE_BETA_DECLINED"
}

type downloadedCapabilities struct {
	SchemaVersion            int    `json:"schemaVersion"`
	CapabilityRevision       int    `json:"capabilityRevision"`
	ServerCapabilityRevision int    `json:"serverCapabilityRevision"`
	ServerSchemaRevision     int    `json:"serverSchemaRevision"`
	ContractDigest           string `json:"contractDigest"`
}

func downloadedContractMatchesManifest(doc downloadedCapabilities, m Manifest) bool {
	wantCapability, wantSchema, wantDigest := m.CapabilityRevision, m.SchemaRevision, m.ContractDigest
	if wantCapability == 0 && wantSchema == 0 && wantDigest == "" {
		wantCapability, wantSchema, wantDigest = 1, 1, runnerWriteLegacyContractDigest
	}
	gotCapability := doc.ServerCapabilityRevision
	if gotCapability == 0 {
		gotCapability = doc.CapabilityRevision
	}
	gotSchema := doc.ServerSchemaRevision
	if gotSchema == 0 {
		gotSchema = doc.SchemaVersion
	}
	gotDigest := doc.ContractDigest
	if gotCapability == 0 && gotSchema == 1 && gotDigest == "" {
		gotCapability, gotDigest = 1, runnerWriteLegacyContractDigest
	}
	return gotCapability == wantCapability && gotSchema == wantSchema && gotDigest == wantDigest
}

// selfUpdateTarget is the binary downloadAndSwap replaces. A package var so tests swap a scratch
// file rather than the test binary itself.
var selfUpdateTarget = resolvedExecutable

// downloadAndSwap fetches the published binary, verifies it against the manifest's sha256 and then
// both its version and its write contract, then atomically swaps it over the current executable.
// The same check protects automatic upgrade, explicit reinstall and N-1 rollback.
func downloadAndSwap(server, key string, manifest Manifest, logf func(string)) bool {
	exe, err := selfUpdateTarget()
	if err != nil {
		logf("cannot locate executable: " + err.Error() + "\n")
		return false
	}
	return installRelease(server, key, manifest, exe, probeAsThisProcess, logf)
}

// releaseProbe runs the downloaded binary at path with args and returns its standard output. The
// version and write-contract checks are the only times a download is executed before it is
// installed, so who executes it is the installer's to say: a runner replacing its own copy runs
// them as itself, and the root machine broker as the account that asked (hostd_update.go).
type releaseProbe func(path string, args ...string) ([]byte, error)

func probeAsThisProcess(path string, args ...string) ([]byte, error) {
	var out []byte
	// A file just written may be held by a virus scanner for a moment (selfupdate_restart_windows.go).
	err := retryWhileFileBusy(func() error {
		var err error
		out, err = exec.Command(path, args...).Output()
		return err
	})
	return out, err
}

// installRelease is downloadAndSwap's check and swap of the release into exe, with the probe that
// executes the download given. hostd's central update installs through it too, so every install
// of a release passes this one chain.
func installRelease(server, key string, manifest Manifest, exe string, runProbe releaseProbe, logf func(string)) bool {
	ver := manifest.Version
	// Fail fast (before downloading) if we can't write where the binary lives.
	if dir := filepath.Dir(exe); !writable(dir) {
		logf(fmt.Sprintf("cannot write to %s (permission denied) — re-run with: sudo %s upgrade\n", dir, exe))
		return false
	}

	asset := "orbit-" + key + ".gz"
	client := &http.Client{Timeout: 300 * time.Second}
	resp, err := client.Get(releaseBase(server) + "/dl/" + manifest.dir + asset)
	if err != nil {
		logf("download failed: " + err.Error() + "\n")
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		logf(fmt.Sprintf("download failed: HTTP %d\n", resp.StatusCode))
		return false
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		logf("download failed: " + err.Error() + "\n")
		return false
	}
	// No signature on a /dl binary is checked here (a macOS one may carry a Developer ID, which only
	// macOS reads): the manifest's digest is what ties this download to the release it announces.
	// Checked before anything is decompressed or written next to the executable.
	sum := sha256.Sum256(body)
	got, want := hex.EncodeToString(sum[:]), manifest.Assets[key].SHA256
	if want == "" {
		logf(fmt.Sprintf("warning: %sversion.json publishes no sha256 for %s (a control plane older than "+
			"asset digests); installing it unverified\n", manifest.dir, asset))
	} else if !strings.EqualFold(got, want) {
		logf(fmt.Sprintf("downloaded %s has sha256 %s, but %sversion.json publishes %s; keeping current version\n",
			asset, got, manifest.dir, want))
		return false
	}
	gz, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		logf("download failed: " + err.Error() + "\n")
		return false
	}
	defer gz.Close()
	data, _ := io.ReadAll(gz)
	if len(data) < 1_000_000 {
		logf("downloaded file is implausibly small; aborting\n")
		return false
	}

	tmp := stagedReleasePath(exe)
	if err := os.WriteFile(tmp, data, 0o755); err != nil {
		logf("write failed: " + err.Error() + "\n")
		return false
	}
	giveToDirOwner(tmp, filepath.Dir(exe))

	probe, _ := runProbe(tmp, "version")
	if strings.TrimSpace(string(probe)) != ver {
		_ = os.Remove(tmp)
		logf("downloaded update failed self-test; keeping current version\n")
		return false
	}
	capabilityProbe, err := runProbe(tmp, "capabilities", "--json")
	var capabilities downloadedCapabilities
	if err != nil || json.Unmarshal(capabilityProbe, &capabilities) != nil ||
		!downloadedContractMatchesManifest(capabilities, manifest) {
		_ = os.Remove(tmp)
		logf("downloaded update reports a different runner write contract; keeping current version\n")
		return false
	}
	if err := replaceExecutable(tmp, exe); err != nil {
		_ = os.Remove(tmp)
		logf("replace failed: " + err.Error() + "\n")
		return false
	}
	return true
}

// giveToDirOwner hands a file written as root (`sudo ~/.orbit/bin/orbit upgrade`) to whoever owns the
// directory it sits in, so the binary in an account's ~/.orbit/bin stays that account's.
func giveToDirOwner(path, dir string) {
	if os.Geteuid() != 0 {
		return
	}
	fi, err := os.Stat(dir)
	if err != nil {
		return
	}
	if st, ok := unixStatOf(fi); ok {
		_ = os.Lchown(path, int(st.uid), int(st.gid))
	}
}

// restartIntoUpdate starts the binary selfUpdate just installed. A package var so tests can
// install a release without the test process replacing itself.
var restartIntoUpdate = execCurrentProcess

// selfUpdate silently installs the release this runner is assigned — a newer one, or an older one
// the control plane rolled back to — and re-execs. A dev build (version == "dev") or
// ORBIT_NO_SELFUPDATE disables it; failures never block. Each outcome is recorded for the heartbeat
// (noteSelfUpdate), and an installed update on disk for the image it restarts into.
func selfUpdate(server string) {
	if reason := selfUpdateDisabledReason(); reason != "" {
		dir := ""
		if exe, err := resolvedExecutable(); err == nil {
			dir = filepath.Dir(exe)
		}
		noteSelfUpdate(selfUpdateStateDisabledByEnv, reason, dir)
		return
	}
	key := platformKey()
	server = strings.TrimRight(server, "/")

	manifest, wanted, dir, installable := checkAssignedRelease(context.Background(), server)
	if !wanted {
		return
	}
	if !installable {
		selfUpdateBlocked(manifest.Version, dir)
		return
	}
	remote := manifest.Version

	if isNewer(remote, version) {
		fmt.Printf("orbit %s -> %s: downloading update...\n", version, remote)
	} else {
		fmt.Printf("orbit %s -> %s: the control plane rolled %s back; downloading...\n", version, remote, version)
	}
	// Never swallow the reason: a silent failure here leaves the runner pinned to
	// an old release with nothing in the log but the line above. The last line logged
	// is why it failed, which is what the heartbeat reports.
	var failure string
	if !downloadAndSwap(server, key, manifest, func(s string) {
		fmt.Fprint(os.Stderr, s)
		failure = strings.TrimSpace(s)
	}) {
		noteSelfUpdate(selfUpdateStateFailed, "installing "+remote+": "+failure, "")
		return
	}
	fmt.Printf("orbit updated to %s; restarting...\n", remote)
	recordSelfUpdate(version, remote, time.Now())
	askHostdToFollow(remote)
	if err := restartIntoUpdate(); err != nil {
		noteSelfUpdate(selfUpdateStateFailed, "installed "+remote+" but could not restart into it: "+err.Error(), "")
	}
}

// upgrade is the loud manual fallback (`orbit upgrade`) for when the silent
// auto-update isn't working; it reinstalls even when already current.
func upgrade(server string) {
	if version == "dev" {
		fmt.Fprintln(os.Stderr, "dev build; `orbit upgrade` only applies to the installed binary")
		os.Exit(1)
	}
	key := platformKey()
	if key == "" {
		fmt.Fprintf(os.Stderr, "unsupported platform %s/%s\n", runtime.GOOS, runtime.GOARCH)
		os.Exit(1)
	}
	server = strings.TrimRight(server, "/")

	// If the binary lives in a root-owned dir, re-run under sudo (prompts for the
	// password). Only when interactive — a service/script falls through to the
	// plain "re-run with sudo" hint instead of hanging on a password prompt.
	if exe, err := os.Executable(); err == nil {
		if resolved, e := filepath.EvalSymlinks(exe); e == nil {
			exe = resolved
		}
		if os.Geteuid() != 0 && !writable(filepath.Dir(exe)) && interactive() {
			elevateUpgrade(exe)
		}
	}

	fmt.Printf("checking %s for updates...\n", server)
	// The same release the runner's own update check would install: the one the control plane
	// assigns this runner when it is registered there, and the latest otherwise.
	m, err := publishedManifest(context.Background(), server)
	if err != nil {
		fmt.Fprintln(os.Stderr, "cannot read the release to install from the control plane:", err)
		os.Exit(1)
	}

	switch {
	case m.Version == version:
		fmt.Printf("already on %s; reinstalling to repair...\n", version)
	case isNewer(m.Version, version):
		fmt.Printf("updating %s -> %s...\n", version, m.Version)
	case wantsRelease(m, version):
		fmt.Printf("the control plane rolled %s back; installing %s...\n", version, m.Version)
	default:
		fmt.Printf("orbit %s is newer than %s, the release %s assigns this runner; nothing to install\n",
			version, m.Version, server)
		return
	}
	// As root — the `sudo /usr/local/bin/orbit upgrade` a runner that cannot update itself asks for —
	// first put the install in the layout the runner can update itself in (install_layout.go): a
	// /usr/local/bin/orbit linked to an account's copy becomes root's own file again and takes this
	// release, and a legacy runner service moves onto its account's own copy of it once it is in place.
	logf := func(s string) { fmt.Fprint(os.Stderr, s) }
	var restart func()
	swap := func() bool { return downloadAndSwap(server, key, m, logf) }
	if os.Geteuid() == 0 {
		if exe, err := selfUpdateTarget(); err == nil {
			var target string
			target, restart = migrateLegacyInstall(exe)
			swap = func() bool { return installRelease(server, key, m, target, probeAsThisProcess, logf) }
		}
	}
	swapped := swap()
	if restart != nil {
		restart()
	}
	if !swapped {
		fmt.Fprintln(os.Stderr, "upgrade failed.")
		os.Exit(1)
	}
	fmt.Printf("✓ orbit is now %s\n", m.Version)
}
