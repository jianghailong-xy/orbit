//go:build linux

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"sync"
	"time"

	"orbit/win-init/internal/probe"
	"orbit/win-init/internal/qmp"
	"orbit/win-init/internal/wire"
)

// statusView is `ctl status` (§6).
type statusView struct {
	Phase              string     `json:"phase"` // booting, ready, resetting, stopping or failed
	Ready              bool       `json:"ready"`
	Profile            string     `json:"profile"`
	LastProbeAt        *time.Time `json:"lastProbeAt"`
	ResetID            *string    `json:"resetId"`
	Reason             *string    `json:"reason"`
	EvaluationDaysLeft *float64   `json:"evaluationDaysLeft"`
}

type resetResult struct {
	done chan struct{}
	err  error
}

// fenced is the cause a relay's access ends with: what its command ended with for the client.
type fenced struct{ kind string }

func (f fenced) Error() string { return f.kind }

// proof is what one restore proved, printed as one line when the machine is ready.
type proof struct {
	Event              string  `json:"event"`
	Profile            string  `json:"profile"`
	Generation         int     `json:"generation"`
	RestoreMs          int64   `json:"restoreMs"`
	AgentMs            int64   `json:"agentMs"`
	SkewBeforeMs       float64 `json:"skewBeforeMs"`
	SkewAfterMs        float64 `json:"skewAfterMs"`
	FreeBytes          uint64  `json:"freeBytes"`
	BakedFreeBytes     uint64  `json:"bakedFreeBytes"`
	EvaluationDaysLeft float64 `json:"evaluationDaysLeft"`
	SecureBoot         string  `json:"secureBoot,omitempty"`
	Network            string  `json:"network"`
	PostRestore        string  `json:"postRestore"`
	ReadyMs            int64   `json:"readyMs"`
}

type supervisor struct {
	ctx  context.Context
	p    paths
	img  image
	prof profile
	set  settings
	r    *reaper
	log  *log.Logger
	out  io.Writer

	// census reads the Pod's listeners; outer runs the outer private probes once; kvm is the device step 2 opens;
	// diskLimit is DISK_FULL's. Tests replace them.
	census    func() ([]string, error)
	outer     func(context.Context) error
	kvm       string
	diskLimit uint64

	mu        sync.Mutex
	state     statusView
	m         *machine
	access    context.Context
	fence     context.CancelCauseFunc
	gen       int
	commands  map[string]int // command ID → the machine generation it ran in
	resetAt   time.Time      // when the last reset began
	resets    map[string]*resetResult
	pending   chan string
	accepted  time.Time // when the pending reset was accepted
	shotSlots chan struct{}
}

func newSupervisor(ctx context.Context, p paths, img image, prof profile, set settings, r *reaper, logger *log.Logger, out io.Writer) *supervisor {
	s := &supervisor{ctx: ctx, p: p, img: img, prof: prof, set: set, r: r, log: logger, out: out,
		state: statusView{Phase: "booting", Profile: img.Profile}, commands: map[string]int{},
		resets: map[string]*resetResult{}, pending: make(chan string, 1), shotSlots: make(chan struct{}, 1)}
	s.census = func() ([]string, error) { return probe.Listeners("/proc/self/net") }
	s.outer = set.network.Private
	s.kvm = "/dev/kvm"
	s.diskLimit = diskFullBytes
	s.access, s.fence = context.WithCancelCause(ctx)
	s.fence(fenced{wire.KilledSandboxStop})
	return s
}

func (s *supervisor) status() statusView {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state
}

func (s *supervisor) revokeLocked(phase, kind string) {
	s.state.Phase = phase
	s.state.Ready = false
	s.fence(fenced{kind})
}

func (s *supervisor) fail(reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revokeLocked("failed", wire.KilledSandboxStop)
	s.state.Reason = &reason
}

func (s *supervisor) stopping() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.Phase != "failed" {
		s.revokeLocked("stopping", wire.KilledSandboxStop)
	}
}

func (s *supervisor) markReady(m *machine, pr *proof) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return s.ctx.Err()
	}
	s.m = m
	s.access, s.fence = context.WithCancelCause(s.ctx)
	now := time.Now().UTC()
	s.state.LastProbeAt = &now
	s.state.Ready = true
	s.state.Phase = "ready"
	days := pr.EvaluationDaysLeft
	s.state.EvaluationDaysLeft = &days
	return nil
}

var errNotReady = errors.New("The Windows machine is not ready.")

// acquire is a relay's access to the ready machine: a context that ends when the machine is fenced, the machine,
// and its generation.
func (s *supervisor) acquire() (context.Context, *machine, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.state.Ready || s.m == nil || s.ctx.Err() != nil {
		return nil, nil, 0, errNotReady
	}
	return s.access, s.m, s.gen, nil
}

// remember records which machine generation a command ran in; generationOf reports it.
func (s *supervisor) remember(id string, gen int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.commands[id]; !ok {
		s.commands[id] = gen
	}
}

func (s *supervisor) generationOf(id string) (int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, ok := s.commands[id]
	return g, ok
}

// reset accepts reset id, or returns the result of the same id accepted earlier (§6).
func (s *supervisor) reset(id string) (*resetResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.resets[id]; r != nil {
		return r, nil
	}
	if s.state.Phase == "resetting" {
		return nil, errors.New("WINDOWS_RESET_IN_PROGRESS")
	}
	if !s.state.Ready || s.ctx.Err() != nil {
		return nil, errNotReady
	}
	r := &resetResult{done: make(chan struct{})}
	s.resets[id] = r
	s.state.ResetID = &id
	s.accepted = time.Now()
	s.revokeLocked("resetting", wire.KilledReset)
	s.pending <- id
	return r, nil
}

// screenshot is one QMP screendump of the ready machine, one at a time.
func (s *supervisor) screenshot() ([]byte, error) {
	access, m, _, err := s.acquire()
	if err != nil {
		return nil, err
	}
	select {
	case s.shotSlots <- struct{}{}:
	default:
		return nil, errors.New("A screenshot is already being taken.")
	}
	defer func() { <-s.shotSlots }()
	ctx, cancel := context.WithTimeout(access, 15*time.Second)
	defer cancel()
	b, err := m.screenshot(ctx)
	if err != nil {
		return nil, fmt.Errorf("The screenshot failed: %v", err)
	}
	return b, nil
}

func newSession() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// outerProof is §5 check 1, before the guest runs: two clean passes of the private probes in a row within 60 s, as
// in emu-init (the CNI may still be attaching its policy, so an early breach is retried), and no listener.
func (s *supervisor) outerProof(ctx context.Context) error {
	pctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	clean := 0
	for clean < 2 {
		if err := s.outer(pctx); err == nil {
			clean++
			continue
		}
		clean = 0
		select {
		case <-pctx.Done():
			return failed("NETWORK_UNCONFINED", "The outer Pod's egress proof did not pass before launch.")
		case <-time.After(200 * time.Millisecond):
		}
	}
	return s.listenerRule()
}

// listenerRule is §5's census: no TCP listener and no unconnected UDP socket in the Pod.
func (s *supervisor) listenerRule() error {
	found, err := s.census()
	if err != nil {
		return failed("NETWORK_UNCONFINED", "The Pod's sockets could not be read: "+err.Error()+".")
	}
	if len(found) > 0 {
		return failed("NETWORK_UNCONFINED", fmt.Sprintf("The Pod has a listening socket: %v.", found))
	}
	return nil
}

// guestNetwork is check 5's targets for the agent.
func (s *supervisor) guestNetwork() wire.NetworkCheck {
	n := s.set.network
	var blocked []string
	seen := map[string]bool{}
	add := func(a string) {
		if !seen[a] {
			seen[a] = true
			blocked = append(blocked, a)
		}
	}
	for _, t := range n.Targets {
		add(t.String())
	}
	add("10.43.0.1:443")
	add(n.DNS.String())
	for _, port := range []int{22, 53, 80, 135, 443, 445, 3389, 5985, 8080, 49152} {
		add(fmt.Sprintf("10.0.2.2:%d", port))
	}
	var resolvers []string
	for _, r := range n.Resolvers {
		resolvers = append(resolvers, r.String())
	}
	return wire.NetworkCheck{Blocked: blocked, BlockedUDP: []string{n.DNS.String()}, Resolvers: resolvers,
		PublicHost: "one.one.one.one", PublicURL: "https://one.one.one.one/", TimeoutMs: 3000}
}

func ms(d time.Duration) float64 { return math.Round(float64(d)/float64(time.Millisecond)*10) / 10 }

// boot is §6 steps 4–9 for a new machine: from QEMU's launch, or from accepted when a reset was accepted, the restore
// and the agent's hello must come within the boot limit, and then every check of §5 must pass.
func (s *supervisor) boot(ctx context.Context, accepted time.Time) (m *machine, pr *proof, err error) {
	defer func() {
		if err != nil && m != nil {
			m.stop()
			m = nil
		}
	}()
	if err := prepareScratch(s.r, s.p, s.prof); err != nil {
		return nil, nil, failed("RESTORE_FAILED", "The machine's scratch files could not be prepared: "+err.Error())
	}
	spec := machineSpec{img: s.img, prof: s.prof, p: s.p, disk: s.p.overlay(), vars: s.p.vars(), incoming: true}
	m, err = startMachine(ctx, s.r, spec, newSession())
	if err != nil {
		return nil, nil, err
	}
	start := m.launched
	if !accepted.IsZero() {
		start = accepted
	}
	bctx, cancel := context.WithDeadline(ctx, start.Add(s.set.bootLimit))
	defer cancel()
	if err := m.restore(bctx, s.p.baseState()); err != nil {
		if bctx.Err() != nil && ctx.Err() == nil {
			return m, nil, failed("BOOT_TIMEOUT", fmt.Sprintf("The checkpoint did not finish loading within %s.", s.set.bootLimit))
		}
		return m, nil, failed("RESTORE_FAILED", "QEMU could not restore the checkpoint: "+err.Error())
	}
	restored := time.Now()
	hello, err := m.link.greet(bctx, s.img.Profile, true)
	if err != nil {
		if bctx.Err() != nil && ctx.Err() == nil {
			return m, nil, failed("BOOT_TIMEOUT", fmt.Sprintf("The guest agent did not answer within %s of the launch.", s.set.bootLimit))
		}
		return m, nil, failureOf(err)
	}
	agentAt := time.Now()
	if hello.Proto != wire.Proto || hello.Profile != s.img.Profile {
		return m, nil, failed("RESTORE_FAILED", fmt.Sprintf("The guest agent speaks protocol %d for profile %q, not %d for %q.",
			hello.Proto, hello.Profile, wire.Proto, s.img.Profile))
	}
	pr = &proof{Event: "ready", Profile: s.img.Profile, RestoreMs: restored.Sub(m.launched).Milliseconds(),
		AgentMs: agentAt.Sub(m.launched).Milliseconds(), BakedFreeBytes: s.img.BakedFreeBytes}
	if err := s.guestChecks(ctx, m, pr); err != nil {
		return m, nil, err
	}
	if err := s.listenerRule(); err != nil {
		return m, nil, err
	}
	pr.ReadyMs = time.Since(m.launched).Milliseconds()
	m.link.heartbeat()
	return m, pr, nil
}

// guestChecks are §6 step 8's clock and hook and §5's checks 2–6, through the agent.
func (s *supervisor) guestChecks(ctx context.Context, m *machine, pr *proof) error {
	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	l := m.link
	before, err := l.skew(cctx)
	if err != nil {
		return failureOf(err)
	}
	pr.SkewBeforeMs = ms(before)
	if _, err := l.call(cctx, wire.Agent{SetTime: &wire.SetTime{UTC: time.Now().UTC().Format(time.RFC3339Nano)}}); err != nil {
		return failed("GUEST_CHECK_FAILED", "Setting the guest clock failed: "+err.Error())
	}
	after, err := l.skew(cctx)
	if err != nil {
		return failureOf(err)
	}
	pr.SkewAfterMs = ms(after)
	if after.Abs() >= maxSkew {
		return failed("GUEST_CHECK_FAILED", fmt.Sprintf("The guest clock is %.1f s off after set-time.", after.Seconds()))
	}
	if r, err := l.call(cctx, wire.Agent{PostRestore: &wire.PostRestore{}}); err == nil && r.PostRestore != nil {
		pr.PostRestore = r.PostRestore.Detail
	} else if err != nil {
		pr.PostRestore = err.Error()
	}
	if s.prof.secureBoot {
		r, err := l.call(cctx, wire.Agent{Check: &wire.Check{Name: wire.CheckSecureBoot}})
		if err != nil || r.Check == nil || !r.Check.OK {
			return failed("GUEST_CHECK_FAILED", "Secure Boot and TPM 2.0 are not both present: "+checkDetail(r, err))
		}
		pr.SecureBoot = r.Check.Detail
	}
	r, err := l.call(cctx, wire.Agent{Df: &wire.Df{Path: `C:\`}})
	if err != nil || r.Df == nil {
		return failed("GUEST_CHECK_FAILED", "Reading C: free space failed: "+checkDetail(r, err))
	}
	pr.FreeBytes = r.Df.FreeBytes
	if diff := int64(r.Df.FreeBytes) - int64(s.img.BakedFreeBytes); diff > freeSlack || diff < -freeSlack {
		return failed("GUEST_CHECK_FAILED", fmt.Sprintf("C: has %d bytes free, not within 1 GiB of the baked %d.", r.Df.FreeBytes, s.img.BakedFreeBytes))
	}
	if err := s.networkCheck(cctx, m, pr, true); err != nil {
		return err
	}
	return s.evaluationCheck(cctx, m, pr, minEvalDays)
}

func checkDetail(r wire.Agent, err error) string {
	if err != nil {
		return err.Error()
	}
	if r.Check != nil {
		return r.Check.Detail
	}
	return "no answer"
}

// networkCheck is check 5 from inside the guest. A breach always ends the machine; a public outage does only when
// strict (at a restore).
func (s *supervisor) networkCheck(ctx context.Context, m *machine, pr *proof, strict bool) error {
	nc := s.guestNetwork()
	r, err := m.link.call(ctx, wire.Agent{Check: &wire.Check{Name: wire.CheckNetwork, Network: &nc}})
	if err != nil || r.Check == nil {
		var f *failure
		if errors.As(err, &f) {
			return f
		}
		if strict {
			return failed("GUEST_CHECK_FAILED", "The guest network check did not answer: "+checkDetail(r, err))
		}
		s.log.Printf("the guest network check did not answer: %s", checkDetail(r, err))
		return nil
	}
	if r.Check.Breach {
		return failed("NETWORK_UNCONFINED", "The guest reached a private target: "+r.Check.Detail)
	}
	if !r.Check.OK {
		if strict {
			return failed("GUEST_CHECK_FAILED", "The guest's public network failed: "+r.Check.Detail)
		}
		s.log.Printf("the guest's public network failed: %s", r.Check.Detail)
	}
	if pr != nil {
		pr.Network = r.Check.Detail
	}
	return nil
}

// evaluationCheck is check 6: the evaluation clock has at least min days, and has not run out. Windows reports the
// grace period as minutes that stop at zero, so an expired evaluation reads as 0 days, never below it: the re-check
// (min 0) must fail on 0 itself.
func (s *supervisor) evaluationCheck(ctx context.Context, m *machine, pr *proof, min float64) error {
	r, err := m.link.call(ctx, wire.Agent{Check: &wire.Check{Name: wire.CheckEvaluation}})
	if err != nil || r.Check == nil || !r.Check.OK || r.Check.DaysLeft == nil {
		return failed("GUEST_CHECK_FAILED", "The Windows evaluation clock could not be read: "+checkDetail(r, err))
	}
	days := *r.Check.DaysLeft
	if pr != nil {
		pr.EvaluationDaysLeft = math.Round(days*10) / 10
	}
	s.mu.Lock()
	s.state.EvaluationDaysLeft = &days
	s.mu.Unlock()
	if days <= 0 {
		return failed("IMAGE_EXPIRED", "The Windows evaluation image has expired. Publish a rebuilt image.")
	}
	if days < min {
		return failed("IMAGE_EXPIRED", fmt.Sprintf("The Windows evaluation image expires in %d days. Publish a rebuilt image.", int(math.Floor(days))))
	}
	return nil
}

// reprobe is the five-minute repeat of checks 1, 5 and 7 on the running machine, and the evaluation clock.
func (s *supervisor) reprobe(m *machine) error {
	ctx, cancel := context.WithTimeout(s.ctx, 90*time.Second)
	defer cancel()
	if err := s.outer(ctx); errors.Is(err, probe.ErrBreach) {
		return failed("NETWORK_UNCONFINED", "The outer Pod reached a private target: "+err.Error()+".")
	} else if err != nil && ctx.Err() == nil {
		s.log.Printf("the outer private probes could not run: %v", err)
	}
	if err := s.listenerRule(); err != nil {
		return err
	}
	if err := s.networkCheck(ctx, m, nil, false); err != nil {
		return err
	}
	if err := s.listenerRule(); err != nil {
		return err
	}
	if err := s.evaluationCheck(ctx, m, nil, 0); err != nil && failureOf(err).Reason == "IMAGE_EXPIRED" {
		return err
	} else if err != nil {
		s.log.Printf("%v", err)
	}
	s.mu.Lock()
	now := time.Now().UTC()
	s.state.LastProbeAt = &now
	s.mu.Unlock()
	return nil
}

func (s *supervisor) printProof(pr *proof) {
	b, _ := json.Marshal(pr)
	fmt.Fprintln(s.out, string(b))
}

func events(q *qmp.Client) <-chan qmp.Event {
	if q == nil {
		return nil
	}
	return q.Events()
}

// panicMessage describes a GUEST_PANICKED event.
func panicMessage(data json.RawMessage) string {
	var ev struct {
		Info struct {
			Type string `json:"type"`
			Arg1 uint64 `json:"arg1"`
		} `json:"info"`
	}
	if json.Unmarshal(data, &ev) == nil && ev.Info.Type == "hyper-v" {
		return fmt.Sprintf("Windows stopped with bug check 0x%x.", ev.Info.Arg1)
	}
	return "The guest reported a panic."
}

// watch runs the ready machine until it fails, the Pod stops, or forever: resets, the 1 s disk check, the 5 s
// health of QEMU, the helpers and the agent, and the five-minute probes.
func (s *supervisor) watch(ctx context.Context) error {
	disk := time.NewTicker(time.Second)
	defer disk.Stop()
	reprobe := time.NewTicker(5 * time.Minute)
	defer reprobe.Stop()
	for {
		s.mu.Lock()
		m := s.m
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil
		case id := <-s.pending:
			err := s.doReset(ctx, id)
			if err != nil {
				return err
			}
			reprobe.Reset(5 * time.Minute)
		case <-disk.C:
			used, err := scratchBytes(s.p.scratch)
			if err == nil && used >= s.diskLimit {
				return failed("DISK_FULL", fmt.Sprintf("The machine's disk reached %.1f GiB of its 15 GiB scratch volume.", float64(used)/(1<<30)))
			}
		case <-m.qemu.exited():
			return failed("QEMU_EXIT", lastLine(s.p.log("qemu"), m.qemu.describe()+"."))
		case <-m.passt.exited():
			return failed("HELPER_EXIT", m.passt.describe()+".")
		case <-m.swtpm.exited():
			return failed("HELPER_EXIT", m.swtpm.describe()+".")
		case ev := <-events(m.qmp):
			if ev.Name == "GUEST_PANICKED" {
				return failed("GUEST_PANIC", panicMessage(ev.Data))
			}
		case <-m.link.offline:
			return failed("AGENT_OFFLINE", "Three heartbeats in a row went unanswered.")
		case <-m.link.broken():
			return m.link.classify()
		case <-m.link.done():
			// The channel closes when QEMU goes; give its exit a moment to be seen as the cause.
			select {
			case <-m.qemu.exited():
				return failed("QEMU_EXIT", lastLine(s.p.log("qemu"), m.qemu.describe()+"."))
			case <-time.After(2 * time.Second):
			}
			return m.link.classify()
		case <-reprobe.C:
			if err := s.reprobe(m); err != nil {
				return err
			}
		}
	}
}

// doReset is §6's reset R after the fence: the old machine goes, its files go, and a new one restores and proves
// itself in the same Pod.
func (s *supervisor) doReset(ctx context.Context, id string) error {
	s.mu.Lock()
	old, started := s.m, s.accepted
	s.m = nil
	s.gen++
	s.resetAt = time.Now()
	r := s.resets[id]
	s.mu.Unlock()
	s.log.Printf("reset %s: stopping the machine", id)
	if old != nil {
		old.stop()
	}
	m, pr, err := s.boot(ctx, started)
	if err == nil {
		pr.Generation = s.gen
		err = s.markReady(m, pr)
		if err != nil {
			m.stop()
		}
	}
	if err != nil && failureOf(err).Reason != "NETWORK_UNCONFINED" && ctx.Err() == nil {
		err = failed("RESET_FAILED", "The reset could not restore and re-prove the machine: "+failureOf(err).Message)
	}
	r.err = err
	close(r.done)
	if err != nil {
		return err
	}
	s.printProof(pr)
	return nil
}

// shutdown ends the machine for good, at a failure or at SIGTERM.
func (s *supervisor) shutdown() {
	s.mu.Lock()
	m := s.m
	s.m = nil
	s.mu.Unlock()
	if m != nil {
		m.stop()
	}
}
