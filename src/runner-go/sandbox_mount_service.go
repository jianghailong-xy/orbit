package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"orbit/mountfs"
)

const mountRW = "read-write"
const mountRO = "read-only"

var runnerMountLimits = mountfs.NewRunnerLimits(nil)

// mountSpace is the free-space reading every mount of this runner hands mountfs (Config.Space). It is
// nil, so each mount reads its worktree's own file system; only this package's tests set it (TestMain).
var mountSpace func() (total, free uint64, err error)

type mountOptions struct {
	Mode    string   `json:"mode,omitempty"`
	Exclude []string `json:"exclude,omitempty"`
	Local   []string `json:"local,omitempty"`
}

// Both lists are written even when empty. A damaged record with an absent
// list must never turn into a mount that exposes more than it used to.
type mountRestore struct {
	Mode    string   `json:"mode"`
	Exclude []string `json:"exclude"`
	Local   []string `json:"local"`
}

func (r *mountRestore) options() (mountOptions, bool) {
	if r == nil || r.Mode != mountRO || r.Exclude == nil || r.Local == nil ||
		mountfs.ValidateOptions(r.Exclude, r.Local) != nil {
		return mountOptions{}, false
	}
	return mountOptions{Mode: r.Mode, Exclude: r.Exclude, Local: r.Local}, true
}

// The durable record is beside the jobs, outside the exported tree. The
// protocol key, epoch, change log and request table belong only to mountClient.
type mountRecord struct {
	ID        string        `json:"mountId,omitempty"`
	Options   mountOptions  `json:"options"`
	Defaults  mountOptions  `json:"defaults"`
	Standing  bool          `json:"standing,omitempty"`
	Calls     int           `json:"calls,omitempty"`
	Pending   bool          `json:"pending,omitempty"`
	Attempts  []time.Time   `json:"attempts,omitempty"`
	EndReason string        `json:"endReason,omitempty"`
	Restore   *mountRestore `json:"restore,omitempty"`
}

func (r *mountRecord) takeAttempt(now time.Time) bool {
	cut := now.Add(-10 * time.Minute)
	r.Attempts = slices.DeleteFunc(r.Attempts, func(t time.Time) bool { return !t.After(cut) })
	if len(r.Attempts) >= 3 {
		return false
	}
	r.Attempts = append(r.Attempts, now)
	return true
}

type liveMount struct {
	*mountClient
	cancel      context.CancelFunc
	done        chan struct{}
	err         error // published by closing done
	restoredFor string
	connected   bool // protected by the slot's mu
	// fate is closed once what became of a write-behind daemon's journal is known (plan W3):
	// unapplied is the list the daemon left of the changes it had not applied, and unappliedKnown
	// says whether it left one. A mount written through has nothing to list.
	fate           chan struct{}
	fateOnce       sync.Once
	unapplied      []mountfs.UnappliedEntry
	unappliedKnown bool
	// told are the sandbox commands whose result could only say that changes may be missing,
	// because the list was not in yet (over). When it comes after all, late names its paths to
	// them (settle). lateMu orders the two.
	lateMu sync.Mutex
	told   []string
	late   func(commands, lost []string)
}

// settle records the daemon's list once its mount is over, or that none can be had. The first
// call counts.
func (l *liveMount) settle(entries []mountfs.UnappliedEntry, known bool) {
	l.fateOnce.Do(func() {
		l.lateMu.Lock()
		l.unapplied, l.unappliedKnown = slices.Clone(entries), known
		close(l.fate)
		told := l.told
		l.told = nil
		l.lateMu.Unlock()
		if known && len(told) > 0 && l.late != nil {
			l.late(told, l.server.FilterUnapplied(l.unapplied))
		}
	})
}

func (l *liveMount) settled() bool {
	select {
	case <-l.fate:
		return true
	default:
		return false
	}
}

// unappliedListWait bounds how long a drain waits, once its mount is over, for the daemon's list of
// the changes it had not applied: the list comes with the mount's end, or from the sandbox once it
// can be reached again. Tests that cut a link shorten it.
var unappliedListWait = 30 * time.Second

// unappliedFetchEvery caps the interval at which the runner keeps asking a sandbox that was out of
// reach for the list, once a command's drain has stopped waiting for it. Tests shorten it.
var unappliedFetchEvery = 30 * time.Second

type sessionMount struct {
	mu           sync.Mutex
	svc          *mountHost
	ctx          context.Context
	cancel       context.CancelFunc
	startMu      sync.Mutex
	startCancel  context.CancelFunc // guarded by startMu, so an unmount can interrupt OPEN
	unmounts     int
	lastWait     string
	blockedWait  string
	lostStanding bool
	sandbox      string
	record       mountRecord
	live         *liveMount
	serving      atomic.Pointer[liveMount] // a barrier must not wait for mount setup or recovery
	generation   uint64                    // invalidates pending starts and recovery on explicit unmount
	// commands are the sandbox commands holding this slot now, each with the mounts that served
	// it so far: a remount during a command is drained at its end too (plan W3).
	commandsMu sync.Mutex
	commands   map[*mountCommand]struct{}
	// owed is the last mount that ended without its list while the sandbox was out of reach. A new
	// mount in the sandbox clears that list, so it is taken first (startLocked).
	owed *liveMount
}

// mountCommand is one sandbox command's share of a slot's mounts. label is the command as its
// result would be read by a person, for a later notice.
type mountCommand struct {
	lives []*liveMount
	label string
}

func (m *sessionMount) save() error {
	return writeJSONAtomic(m.recordPath(m.sandbox), m.record)
}

func (m *sessionMount) rememberStanding() {
	if m.svc.manager != nil {
		m.record.Restore = nil
		opts := m.record.Options
		if opts.Mode == mountRO {
			m.record.Restore = &mountRestore{Mode: opts.Mode, Exclude: append([]string{}, opts.Exclude...), Local: append([]string{}, opts.Local...)}
		}
	}
}

// An explicit unmount still goes to the server during OPEN. Register it
// before taking mu, which the interrupted start holds while it waits.
func (m *sessionMount) interruptStart() func() {
	m.startMu.Lock()
	m.unmounts++
	if m.startCancel != nil {
		m.startCancel()
	}
	m.startMu.Unlock()
	return func() {
		m.startMu.Lock()
		m.unmounts--
		m.startMu.Unlock()
	}
}

func (m *sessionMount) unmountAsked() bool {
	m.startMu.Lock()
	defer m.startMu.Unlock()
	return m.unmounts > 0
}

func (s *bgJobService) mountRoot() (string, error) {
	if err := mountfs.Supported(); err != nil {
		return "", err
	}
	job := s.currentJob()
	if job == nil || !job.SandboxEnabled {
		return "", errors.New(sandboxesOffMessage)
	}
	if s.sessionID == "" || job.WT == nil || job.WT.Path == "" || job.WT.Session != s.sessionID || job.readonlySubagent {
		return "", errors.New("Only a session with its own worktree can mount that worktree in a sandbox.")
	}
	return job.WT.Path, nil
}
func (m *sessionMount) exec() *sandboxExecClient {
	return newSandboxExecClientFor(m.svc.t, m.sandbox, publicID(m.svc.sessionID), nil, io.Discard, io.Discard)
}
func (m *sessionMount) stopRemote(ctx context.Context, id string) (string, []mountfs.UnappliedEntry, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return unmountSandbox(ctx, m.exec(), id)
}

type mountResult struct {
	ID        string   `json:"mountId"`
	Mode      string   `json:"mode"`
	Unwatched int      `json:"unwatched"`
	Notes     []string `json:"notes,omitempty"`
	Holding   bool     `json:"holding,omitempty"`
}

func (s *bgJobService) mountRefusal() string {
	if job := s.currentJob(); job == nil || job.configOnClaim {
		return "an unknown mode"
	}
	return s.liveMode.mountRefusal()
}

func (m *sessionMount) result() mountResult {
	s := m.live.server
	n, total, limit := s.Unwatched()
	r := mountResult{ID: m.live.id, Mode: m.live.mode, Unwatched: n}
	if why := m.svc.mountRefusal(); why != "" && r.Mode == mountRW {
		r.Notes = append(r.Notes, "Read-only while this session is in "+why+": writes answer EROFS until the mode changes.")
	}
	for _, note := range []string{mountfs.WatchNote(n, total, limit), mountfs.ClockNote(s.ClockOffset())} {
		if note != "" {
			r.Notes = append(r.Notes, note)
		}
	}
	return r
}

// startLocked publishes the id before OPEN. A crash at
// any later point can end exactly this mount, without authenticating to it.
func (m *sessionMount) startLocked(opts mountOptions, root, waitSince string, attempt context.Context) error {
	if root == "" {
		var err error
		root, err = m.svc.mountRoot()
		if err != nil {
			return err
		}
	}
	ctx, cancel := context.WithCancel(m.ctx)
	m.startMu.Lock()
	if m.unmounts > 0 || attempt.Err() != nil || ctx.Err() != nil {
		m.startMu.Unlock()
		cancel()
		return context.Canceled
	}
	m.startCancel = cancel
	m.startMu.Unlock()
	stop := context.AfterFunc(attempt, cancel)
	defer func() {
		stop()
		m.startMu.Lock()
		m.startCancel = nil
		m.startMu.Unlock()
	}()
	var started bool
	defer func() {
		if !started {
			cancel()
		}
	}()
	if o := m.owed; o != nil {
		m.owed = nil
		if !o.settled() {
			if _, unapplied, err := m.stopRemote(ctx, o.id); err == nil {
				o.settle(unapplied, unapplied != nil)
			}
		}
	}
	registration, err := readRunnerConfig()
	if err != nil {
		return err
	}
	env, lastClaim := m.svc.claim()
	cfg := mountfs.Config{Root: root, ReadOnly: opts.Mode == mountRO, Excludes: opts.Exclude, Locals: opts.Local,
		RunnerID: registration.RunnerID, GitEnv: envWithAgent(env), Runner: runnerMountLimits, Space: mountSpace,
		RefreshGitEnv: func() ([]string, bool) {
			env, claim := m.svc.claim()
			if claim == lastClaim {
				return nil, false
			}
			lastClaim = claim
			return envWithAgent(env), true
		},
		Refuses: func() bool { return m.svc.mountRefusal() != "" }}
	if m.svc.manager == nil {
		cfg.Logf = func(f string, a ...any) { logln(fmt.Sprintf(f, a...)) }
	}
	var endWrites func()
	var liveRef atomic.Pointer[liveMount]
	if !cfg.ReadOnly {
		cfg.BeforeServe = func() error {
			var err error
			endWrites, err = beginWorktreeMountWithDrain(m.svc.sessionID, root, func(ctx context.Context) mountfs.DrainResult {
				if l := liveRef.Load(); l != nil {
					return m.drainMount(ctx, l, 0, "")
				}
				return mountfs.DrainResult{Drained: true}
			})
			return err
		}
	}
	rand.Read(cfg.MountID[:])
	rand.Read(cfg.K[:])
	server, err := mountfs.New(cfg)
	if err != nil {
		return err
	}
	c := newMountClient(m.exec(), server, cfg)
	c.previewReports = m.svc.manager != nil
	m.record.ID, m.record.Options, m.record.EndReason = c.id, opts, ""
	if err := m.save(); err != nil {
		server.Close()
		return err
	}
	started = true
	live := &liveMount{mountClient: c, cancel: cancel, done: make(chan struct{}), fate: make(chan struct{}), restoredFor: waitSince,
		late: func(commands, lost []string) { m.lateNotice(commands, lost) }}
	liveRef.Store(live)
	m.live = live
	m.commandsMu.Lock()
	for cmd := range m.commands {
		cmd.lives = append(cmd.lives, live)
	}
	m.serving.Store(live)
	m.commandsMu.Unlock()
	go func() {
		live.err = c.run(ctx)
		var end *mountEnd
		if errors.As(live.err, &end) && end.unapplied != nil {
			live.settle(end.unapplied, true)
		} else if !server.WriteBehind() {
			live.settle(nil, true) // written through: no change was answered before it was applied
		}
		cancel()
		server.Close()
		m.serving.CompareAndSwap(live, nil)
		if endWrites != nil {
			endWrites()
		}
		close(live.done)
		if !m.afterEnd(live) {
			live.settle(nil, false) // unless an unmount already did
		}
	}()
	select {
	case <-live.ready:
	case <-live.done:
		select {
		case <-live.ready:
			// A daemon that went away just after mounted reached us
			// is a loss of a live mount. afterEnd accounts for it.
		default:
			return live.err
		}
	}
	if attempt.Err() != nil || m.ctx.Err() != nil || m.unmountAsked() {
		cancel()
		<-live.done
		return context.Canceled
	}
	stop() // a ready mount outlives its individual attempt
	if m.record.Standing && waitSince == "" {
		before := m.record.Restore
		m.rememberStanding()
		if err := m.save(); err != nil {
			m.record.Restore = before
			cancel()
			<-live.done
			return err
		}
	}
	c.requestReport(m.record.Standing, waitSince)
	return nil
}

func (m *sessionMount) acquire(opts mountOptions, standing bool) (mountResult, *liveMount, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.svc.mountRoot(); err != nil {
		return mountResult{}, nil, err
	}
	if !standing {
		opts.Exclude = m.record.Defaults.Exclude
		opts.Local = m.record.Defaults.Local
	}
	if m.live != nil {
		if m.live.mode != opts.Mode {
			message := fmt.Sprintf("This session already has this sandbox mounted %s. Unmount it first to change mode.", m.live.mode)
			return mountResult{}, nil, m.optionConflict(message)
		}
		if standing && ((opts.Exclude != nil && !slices.Equal(opts.Exclude, m.record.Options.Exclude)) ||
			(opts.Local != nil && !slices.Equal(opts.Local, m.record.Options.Local))) {
			return mountResult{}, nil, m.optionConflict("Unmount this sandbox first to change its exclude or local directories.")
		}
		select {
		case <-m.live.done:
			return mountResult{}, nil, m.live.err
		default:
		}
	}
	before := m.record
	if standing {
		m.record.Standing = true
	} else {
		m.record.Calls++
	}
	if m.live == nil {
		m.generation++
		attempt := m.ctx
		if svc := m.svc.service.Load(); svc != nil {
			attempt = svc.mountCtx
		}
		if err := m.startLocked(opts, "", "", attempt); err != nil {
			m.record.Standing, m.record.Calls = before.Standing, before.Calls
			return mountResult{}, nil, err
		}
	} else {
		promoted := standing && !before.Standing
		if promoted {
			m.rememberStanding()
		}
		if err := m.save(); err != nil {
			m.record = before
			return mountResult{}, nil, err
		}
		if promoted {
			m.live.requestReport(true, "")
		}
	}
	return m.result(), m.live, nil
}

func (m *sessionMount) optionConflict(message string) error {
	if m.svc.manager != nil && m.record.Standing && m.live.mode == mountRO {
		message += " After unmounting, Start again needs the agent to mount read-only again."
	}
	return errors.New(message)
}

// A CLI holds its per-call reference with the authenticated job socket. An
// explicit unmount invalidates every such reference, including this one.
func (m *sessionMount) release(live *liveMount) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.live != live || m.ctx.Err() != nil {
		return
	}
	m.record.Calls--
	if m.record.Calls == 0 && !m.record.Standing {
		_, _, err := m.unmountLocked(false)
		if err != nil {
			logln("sandbox", m.sandbox, "could not end the per-call mount")
		}
		return
	}
	if err := m.save(); err != nil {
		logln("sandbox", m.sandbox, "could not save mount holders")
	}
}

// unmountDrainWait bounds the drain before an unmount stops the daemon. Tests shorten it.
var unmountDrainWait = 15 * time.Second

// unmountLocked ends this slot's mount. Its notes name the changes a write-behind daemon had not
// applied when it was stopped (plan W3).
func (m *sessionMount) unmountLocked(anyMount bool) (string, []string, error) {
	m.generation++
	if anyMount {
		m.record.Restore = nil
		m.blockedWait = m.wantedWait()
	}
	m.record.Standing, m.record.Pending, m.record.Calls = false, false, 0
	saveErr := m.save()
	old := m.record.ID
	live := m.live
	var dr mountfs.DrainResult
	if live != nil {
		if live.server.WriteBehind() {
			// The journal reaches the runner before the daemon is stopped; what still does not is
			// on the list the daemon leaves.
			drainCtx, cancel := context.WithTimeout(context.Background(), unmountDrainWait)
			dr = live.server.Drain(drainCtx, 0)
			cancel()
			dr.Refused = nil // each refusal was told to the command that made the change
		}
		live.cancel()
		<-live.done
		m.live = nil
	}
	if old == "" && !anyMount {
		return "", nil, saveErr
	}
	target := old
	if anyMount {
		target = "" // the account's explicit unmount also ends another session's mount
	}
	id, unapplied, err := m.stopRemote(context.Background(), target)
	if err != nil && !(old != "" && mountAlreadyGone(err)) {
		return "", nil, err
	}
	if id == "" {
		id = old
	}
	var notes []string
	if live != nil && live.server.WriteBehind() {
		if err == nil && id == live.id {
			live.settle(unapplied, unapplied != nil)
		}
		live.settle(nil, false)
		if !dr.Drained {
			notes = mountfs.FormatDrainNotes(live.over(dr, ""))
		}
	}
	m.record.ID, m.record.EndReason = "", ""
	return id, notes, m.save()
}

// drainMount drains live's write-behind journal. When the mount ended first, it names the changes
// that were not applied: the daemon's list, checked against the runner's id table. command is the
// sandbox command it drains for, if any.
func (m *sessionMount) drainMount(ctx context.Context, live *liveMount, cursor int, command string) mountfs.DrainResult {
	dr := live.server.Drain(ctx, cursor)
	if dr.Drained || !live.server.WriteBehind() {
		return dr
	}
	wait, cancel := context.WithTimeout(ctx, unappliedListWait)
	defer cancel()
	select {
	case <-live.fate:
	case <-wait.Done():
	}
	return live.over(dr, command)
}

// over completes dr, a drain that did not finish, with what the daemon's list says, or with an
// unknown loss while there is no list. While the list may still come, the command is told that a
// later notice will name the paths, and is remembered for it.
func (l *liveMount) over(dr mountfs.DrainResult, command string) mountfs.DrainResult {
	l.lateMu.Lock()
	defer l.lateMu.Unlock()
	if !l.settled() {
		dr.LostUnknown = true
		if command != "" {
			dr.LostLater = true
			l.told = append(l.told, command)
		}
		return dr
	}
	if !l.unappliedKnown {
		dr.LostUnknown = true
		return dr
	}
	dr.Lost = l.server.FilterUnapplied(l.unapplied)
	return dr
}

// lateNotice tells the session which changes were not applied, now that the sandbox has given the
// list its result could not: to the commands whose result said some may be missing.
func (m *sessionMount) lateNotice(commands, lost []string) {
	quoted := make([]string, len(commands))
	for i, c := range commands {
		if len(c) > 200 {
			c = c[:200] + "…"
		}
		quoted[i] = "`" + c + "`"
	}
	what := "The sandbox command " + quoted[0] + " ended"
	if len(quoted) > 1 {
		what = fmt.Sprintf("The sandbox commands %s ended", strings.Join(quoted, ", "))
	}
	text := what + " saying some changes may be missing from the worktree. The sandbox can be reached again"
	if len(lost) == 0 {
		text += ", and every change reached the worktree."
	} else {
		text += ". " + strings.Join(mountfs.FormatDrainNotes(mountfs.DrainResult{Drained: true, Lost: lost}), " ")
	}
	logln("sandbox", m.sandbox, "received the final list of unapplied changes")
	if !emitSessionNotice(m.svc.sessionID, map[string]interface{}{"subtype": "sandbox_mount_unapplied", "notice": text}) {
		logln("the late list for sandbox", m.sandbox, "has no session emitter here; dropped")
	}
}

// drainCommand drains, at the end of a sandbox command, every mount that served it: from the one
// it started on, whose refusals before cursor belong to earlier commands, to the newest.
func (m *sessionMount) drainCommand(ctx context.Context, cmd *mountCommand, cursor int) mountfs.DrainResult {
	m.commandsMu.Lock()
	lives := slices.Clone(cmd.lives)
	m.commandsMu.Unlock()
	out := mountfs.DrainResult{Drained: true}
	for i, live := range lives {
		from := 0
		if i == 0 {
			from = cursor
		}
		dr := m.drainMount(ctx, live, from, cmd.label)
		out.Drained = out.Drained && dr.Drained
		out.Refused = append(out.Refused, dr.Refused...)
		out.Lost = append(out.Lost, dr.Lost...)
		out.LostUnknown = out.LostUnknown || dr.LostUnknown
		out.LostLater = out.LostLater || dr.LostLater
	}
	return out
}

// beginCommand enters a sandbox command among the slot's holders, starting from live, the mount
// serving it now (none when nil).
func (m *sessionMount) beginCommand(live *liveMount, label string) (*mountCommand, func()) {
	m.commandsMu.Lock()
	defer m.commandsMu.Unlock()
	if live == nil {
		live = m.serving.Load()
	}
	cmd := &mountCommand{label: label}
	if live != nil {
		cmd.lives = append(cmd.lives, live)
	}
	if m.commands == nil {
		m.commands = map[*mountCommand]struct{}{}
	}
	m.commands[cmd] = struct{}{}
	return cmd, func() {
		m.commandsMu.Lock()
		delete(m.commands, cmd)
		m.commandsMu.Unlock()
	}
}
func mountAlreadyGone(err error) bool {
	var e *sandboxDialError
	return errors.As(err, &e) && (e.status == 404 || e.code == "SANDBOX_MOUNT_ENDED" || e.code == "SANDBOX_NOT_RUNNING" || e.code == "SANDBOX_NOT_MOUNTED")
}

// afterEnd takes a mount that ended by itself out of the slot. It reports whether the daemon's list
// of the changes it had not applied is still being fetched for live.
func (m *sessionMount) afterEnd(live *liveMount) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.live != live || m.ctx.Err() != nil {
		return false
	}
	m.live = nil
	m.record.Calls = 0
	m.record.EndReason = live.err.Error()
	preview := live.restoredFor != "" || (m.record.Standing && m.record.Options.Mode == mountRO && m.wanted())
	if preview && errors.Is(live.err, context.Canceled) {
		// A withdrawn wait can cancel OPEN after it published its id.
		// Leave the id and standing intent for reconciliation to retire.
		return false
	}
	recover := m.record.Standing && !requestedMountEnd(live.err)
	if preview {
		m.lostStanding = recover
		if recover && live.reportInfo.Load() != nil {
			now := time.Now()
			cut := now.Add(-10 * time.Minute)
			m.record.Attempts = slices.DeleteFunc(m.record.Attempts, func(at time.Time) bool { return !at.After(cut) })
			m.record.Attempts = append(m.record.Attempts, now)
		}
	}
	m.record.Standing = recover
	if err := m.save(); err != nil {
		logln("sandbox", m.sandbox, "could not save ended mount")
		return false
	}
	if preview {
		// The server's next list supplies the wait for any new mount.
		return false
	}
	if recover {
		go m.recover(m.generation, false, live)
		return true
	}
	fetching := false
	if !requestedMountEnd(live.err) {
		_, unapplied, err := m.stopRemote(m.ctx, live.id)
		switch {
		case err == nil:
			live.settle(unapplied, unapplied != nil)
		case !live.settled() && !mountAlreadyGone(err) && mountRetryable(err):
			// The sandbox is out of reach: keep asking it for the list, for a drain that waits or,
			// after that, for a later notice.
			fetching = true
			m.owed = live
			go m.fetchUnapplied(live)
		}
	}
	m.record.ID = ""
	if err := m.save(); err != nil {
		logln("sandbox", m.sandbox, "could not save mount end")
	}
	return fetching
}

// fetchUnapplied asks the sandbox again, until it answers or the session's mounts end, for the list
// the daemon of live's ended mount left: within unappliedListWait for the drain of the command that
// waits, later for the notice to the commands that could not wait (settle). The unmount names its
// own id, so it cannot end a newer mount.
func (m *sessionMount) fetchUnapplied(live *liveMount) {
	defer live.settle(nil, false)
	ctx := m.ctx
	for wait := time.Second; waitMount(ctx, wait) == nil && !live.settled(); wait = min(2*wait, unappliedFetchEvery) {
		_, unapplied, err := m.stopRemote(ctx, live.id)
		if err == nil {
			live.settle(unapplied, unapplied != nil)
			return
		}
		if mountAlreadyGone(err) || !mountRetryable(err) {
			return
		}
	}
}

type remoteMountState struct {
	ID, State string
	Mount     *struct{ MountID, State, EndReason string }
}

func (m *sessionMount) remote(ctx context.Context) (remoteMountState, error) {
	var rows []remoteMountState
	err := m.svc.t.doHeaders(ctx, "GET", "/runner/sandboxes", nil, &rows, taskOpTimeout, sessionHeader(publicID(m.svc.sessionID)))
	if err != nil {
		return remoteMountState{}, err
	}
	for _, row := range rows {
		if m.svc.key(row.ID) == m.svc.key(m.sandbox) {
			return row, nil
		}
	}
	return remoteMountState{}, nil
}

// The list distinguishes a mount lost during an outage from one explicitly
// unmounted, stopped, or replaced while disconnected. Only the former restarts.
// ended is the mount that was lost, if this process served it: the list its daemon left of the
// changes it had not applied is taken before a remount clears it from the sandbox.
func (m *sessionMount) recover(generation uint64, restart bool, ended *liveMount) {
	if ended != nil {
		defer ended.settle(nil, false)
	}
	ctx := m.ctx
	for ctx.Err() == nil {
		row, err := m.remote(ctx)
		if err != nil {
			if waitMount(ctx, time.Second) != nil {
				return
			}
			continue
		}
		m.mu.Lock()
		if generation != m.generation || m.live != nil || ctx.Err() != nil || (m.wanted() && !m.record.Pending) {
			m.mu.Unlock()
			return
		}
		old := m.record.ID
		if m.record.Pending && (sandboxSeedPreRunning[row.State] || row.State == "SEEDING" || row.State == "WAKING") {
			m.mu.Unlock()
			if waitMount(ctx, time.Second) != nil {
				return
			}
			continue
		}
		makeAgain := m.record.Standing && row.State == "RUNNING"
		if old != "" {
			same := row.Mount != nil && row.Mount.MountID == old
			if !same {
				makeAgain = false
			}
			if same && row.Mount.State == "RUNNING" {
				_, unapplied, err := m.stopRemote(ctx, old)
				if err != nil && !mountAlreadyGone(err) {
					m.mu.Unlock()
					if waitMount(ctx, time.Second) != nil {
						return
					}
					continue
				}
				if err == nil && ended != nil && ended.id == old {
					ended.settle(unapplied, unapplied != nil)
				}
			}
		}
		if ended != nil {
			ended.settle(nil, false) // a new mount clears what the old daemon left in the sandbox
		}
		if restart {
			m.record.Calls = 0
		} // old descriptors receive EIO; no per-call holder survives
		m.record.ID = ""
		if makeAgain && !m.record.Pending && !m.record.takeAttempt(time.Now()) {
			makeAgain = false
			m.record.EndReason = strings.TrimSpace("The standing mount ended after three remount attempts in ten minutes. " + m.record.EndReason)
		}
		m.record.Pending = false
		if !makeAgain {
			m.record.Standing = false
			if err := m.save(); err != nil {
				logln("sandbox", m.sandbox, "could not save ended mount")
			}
			m.mu.Unlock()
			return
		}
		err = m.startLocked(m.record.Options, "", "", ctx)
		if err == nil || ctx.Err() != nil || m.unmountAsked() {
			// An unmount or shutdown owns the persisted id. It must still be able to unmount
			// a daemon whose mounted control arrived during the handoff.
			m.mu.Unlock()
			return
		}
		// A fresh OPEN that failed can have made a row. Retire exactly that id
		// before the next attempt. Permanent refusals (including another holder)
		// are final.
		if m.live != nil {
			m.live.cancel()
			<-m.live.done
			m.live = nil
		}
		if m.record.ID != "" {
			_, _, _ = m.stopRemote(ctx, m.record.ID)
		}
		m.record.ID = ""
		m.record.EndReason = err.Error()
		// Older sandbox images detach the dead FUSE parent but return ENOTCONN
		// for its local binds. ctl sends each errno as text on a normal close.
		// Retry a fresh OPEN here; reattaching to the refused id cannot work.
		var end *mountEnd
		m.record.Standing = mountRetryable(err) || (errors.As(err, &end) && end.reason == "closed" &&
			slices.Contains(strings.Split(end.message, "\n"), "transport endpoint is not connected"))
		again := m.record.Standing
		if again && row.Mount != nil && row.Mount.MountID == old && row.Mount.State == "LOST" {
			// A refused OPEN has no row. Recheck the original loss on the next
			// attempt so an intervening unmount or replacement cancels recovery.
			m.record.ID = old
		}
		if err := m.save(); err != nil {
			logln("sandbox", m.sandbox, "could not save remount attempt")
			again = false
		}
		m.mu.Unlock()
		if !again || waitMount(ctx, time.Second) != nil {
			return
		}
	}
}

// Remember create/wake lists even when the first holder will be a per-call
// mount. A requested standing mount starts once this run reaches RUNNING.
func (m *sessionMount) configure(opts mountOptions) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	plain := opts.Mode == "" && opts.Exclude == nil && opts.Local == nil
	if m.svc.manager != nil && plain && (m.live != nil || m.wanted()) {
		// A plain wake resets per-command defaults. A preview request may
		// already be restoring its standing mount from the saved settings.
		m.record.Defaults = mountOptions{}
		return m.save()
	}
	restore := m.record.Restore
	if !plain {
		restore = nil
		m.blockedWait = m.wantedWait()
	}
	if m.live != nil {
		if m.svc.manager != nil {
			m.record.Restore = restore
			if err := m.save(); err != nil {
				return err
			}
		}
		return m.optionConflict("Unmount this sandbox first to configure a new mount.")
	}
	m.generation++
	m.record = mountRecord{Defaults: opts, Options: opts, Standing: opts.Mode != "", Pending: opts.Mode != "", Restore: restore}
	if err := m.save(); err != nil {
		return err
	}
	if m.record.Pending {
		go m.recover(m.generation, false, nil)
	}
	return nil
}
