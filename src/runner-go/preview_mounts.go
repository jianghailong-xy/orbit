package main

import (
	"context"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const previewMountCapability = "preview-mount/v1"

func previewMountsSupported() bool {
	return runtime.GOOS == "linux" && currentManagedInstance() != nil
}

func declaredRunnerCapabilities() string {
	if previewMountsSupported() {
		return runnerCapabilitiesV1 + "," + previewMountCapability
	}
	return runnerCapabilitiesV1
}

type previewMount struct {
	SandboxID string `json:"sandboxId"`
	SessionID string `json:"sessionId"`
	WaitSince string `json:"waitSince"`
}

type previewMountRefusal struct {
	SandboxID string `json:"sandboxId"`
	WaitSince string `json:"waitSince"`
	Reason    string `json:"reason"`
}

const (
	previewCheckoutGone = "CHECKOUT_GONE"
	previewNoSettings   = "NO_SETTINGS"
	previewLostTooOften = "LOST_TOO_OFTEN"
	previewOtherMount   = "OTHER_MOUNT"
	previewMountFailed  = "MOUNT_FAILED"
)

type previewMountKey struct{ session, sandbox string }

// One entry of the latest complete list. Its context cancels a pending OPEN
// when the entry goes away or a newer wait replaces it.
type wantedPreviewMount struct {
	previewMount
	host   *mountHost
	ctx    context.Context
	cancel context.CancelFunc
	busy   bool
	reason string
}

type previewMountManager struct {
	ctx     context.Context
	cancel  context.CancelFunc
	pool    *sessionPool
	t       *Transport
	wake    func()
	mu      sync.Mutex
	hosts   map[string]*mountHost
	wanted  map[previewMountKey]*wantedPreviewMount
	missing int
	wg      sync.WaitGroup
}

func newPreviewMountManager(t *Transport, pool *sessionPool) *previewMountManager {
	ctx, cancel := context.WithCancel(context.Background())
	return &previewMountManager{ctx: ctx, cancel: cancel, t: t, pool: pool,
		hosts: map[string]*mountHost{}, wanted: map[previewMountKey]*wantedPreviewMount{}}
}

func (p *previewMountManager) hostLocked(id string) *mountHost {
	id = decodeSessionID(id)
	h := p.hosts[id]
	if h == nil {
		h = &mountHost{manager: p, ctx: p.ctx, sessionID: id, scratchDir: runDir(id), t: p.t}
		p.hosts[id] = h
	}
	return h
}

func (p *previewMountManager) pruneLocked(h *mountHost) {
	if h.service.Load() != nil || h.protected != 0 {
		return
	}
	if p.hosts[h.sessionID] == h {
		delete(p.hosts, h.sessionID)
	}
}

func (p *previewMountManager) protectsCheckout(id string) bool {
	if p == nil {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	h := p.hosts[id]
	return h != nil && h.protected > 0
}

func (m *sessionMount) wantedEntry() (bool, string) {
	p := m.svc.manager
	if p == nil {
		return false, ""
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if w := p.wanted[previewMountKey{m.svc.sessionID, m.svc.key(m.sandbox)}]; w != nil {
		return true, w.WaitSince
	}
	return false, ""
}

func (m *sessionMount) wanted() bool {
	ok, _ := m.wantedEntry()
	return ok
}

func (m *sessionMount) wantedWait() string {
	_, wait := m.wantedEntry()
	return wait
}

// A per-command or read-write mount keeps its original service lifetime even
// if the sandbox is listed. A missing listed mount belongs to reconciliation.
func (m *sessionMount) kept() bool {
	if !m.wanted() {
		return false
	}
	if live := m.serving.Load(); live != nil {
		info := live.reportInfo.Load()
		return live.mode == mountRO && info != nil && info.standing
	}
	return true
}

func (p *previewMountManager) refusals() []previewMountRefusal {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []previewMountRefusal
	for _, w := range p.wanted {
		if w.reason != "" {
			out = append(out, previewMountRefusal{w.SandboxID, w.WaitSince, w.reason})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SandboxID < out[j].SandboxID })
	return out[:min(len(out), 100)]
}

func (p *previewMountManager) reconcile(list []previewMount) {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ctx.Err() != nil {
		return
	}
	if list == nil {
		p.missing++
		if p.missing >= 10 {
			for key, w := range p.wanted {
				if w.host.service.Load() == nil {
					p.dropLocked(key, w)
				}
			}
		}
		return
	}
	p.missing = 0
	next := make(map[previewMountKey]previewMount, len(list))
	for _, entry := range list {
		session, sandbox := decodeSessionID(entry.SessionID), decodeSessionID(entry.SandboxID)
		if entry.SessionID != "" && entry.SandboxID != "" && uuidRE.MatchString(session) && uuidRE.MatchString(sandbox) {
			next[previewMountKey{session, sandbox}] = entry
		}
	}
	for key, w := range p.wanted {
		if _, ok := next[key]; !ok {
			p.dropLocked(key, w)
		}
	}
	for key, entry := range next {
		w := p.wanted[key]
		if w == nil || w.WaitSince != entry.WaitSince {
			h := p.hostLocked(key.session)
			if w == nil {
				h.protected++
			} else {
				w.cancel()
			}
			ctx, cancel := context.WithCancel(p.ctx)
			w = &wantedPreviewMount{previewMount: entry, host: h, ctx: ctx, cancel: cancel}
			p.wanted[key] = w
		}
		if !w.busy && w.reason == "" {
			w.busy = true
			p.wg.Add(1)
			go p.answer(key, w)
		}
	}
}

func (p *previewMountManager) answer(key previewMountKey, w *wantedPreviewMount) {
	defer p.wg.Done()
	slot, _ := w.host.mountSlot(w.SandboxID)
	reason := slot.answerPreview(w.ctx, w.WaitSince)
	p.mu.Lock()
	current := p.wanted[key] == w && w.ctx.Err() == nil
	if current {
		w.busy, w.reason = false, reason
	}
	p.mu.Unlock()
	if current && reason != "" {
		logln("sandbox", w.SandboxID, "preview mount refused:", reason)
		if p.wake != nil {
			p.wake()
		}
	}
}

func (p *previewMountManager) dropLocked(key previewMountKey, w *wantedPreviewMount) {
	delete(p.wanted, key)
	w.cancel()
	if w.host.service.Load() == nil {
		p.dropHostlessMountLocked(w.host, key.sandbox)
	}
	w.host.protected--
	p.pruneLocked(w.host)
}

// The manager lock orders withdrawal against the service giving the host back.
// Keep the checkout protected until the asynchronous unmount is finished.
func (p *previewMountManager) dropHostlessMountLocked(h *mountHost, sandbox string) {
	h.protected++
	p.wg.Add(1)
	go func() {
		defer p.wg.Done()
		if v, ok := h.mounts.Load(sandbox); ok {
			m := v.(*sessionMount)
			m.mu.Lock()
			if h.service.Load() == nil && !m.wanted() && m.record.Standing && !m.record.Pending && m.record.Options.Mode == mountRO {
				if _, _, err := m.unmountLocked(false); err != nil {
					logln("sandbox", m.sandbox, "could not drop the preview mount:", mountErrorClass(err))
				} else {
					logln("sandbox", m.sandbox, "preview mount dropped")
				}
			}
			m.mu.Unlock()
		}
		p.mu.Lock()
		h.protected--
		p.pruneLocked(h)
		p.mu.Unlock()
	}()
}

func (p *previewMountManager) stop() {
	if p == nil {
		return
	}
	p.mu.Lock()
	p.cancel()
	hosts := make([]*mountHost, 0, len(p.hosts))
	for _, h := range p.hosts {
		hosts = append(hosts, h)
	}
	p.mu.Unlock()
	p.wg.Wait()
	for _, h := range hosts {
		h.mounts.Range(func(_, v any) bool {
			m := v.(*sessionMount)
			m.mu.Lock()
			if m.live != nil {
				<-m.live.done // ending the process leaves its exact id for the successor
			}
			m.mu.Unlock()
			return true
		})
	}
}

func (m *sessionMount) answerPreview(ctx context.Context, wait string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ctx.Err() != nil || m.ctx.Err() != nil || (wait != "" && wait == m.blockedWait) {
		return ""
	}
	if live := m.live; live != nil {
		if m.serving.Load() != live {
			return "" // afterEnd will account for this loss before a new OPEN
		}
		if wait == "" {
			live.connected = true
			return ""
		}
		info := live.reportInfo.Load()
		if live.mode != mountRO || info == nil || !info.standing {
			return previewOtherMount
		}
		if live.restoredFor == "" || live.restoredFor == wait || live.connected {
			live.requestReport(true, wait)
			return ""
		}
		// A mount made for a superseded wait can still be on its way up
		// at the server. End that exact mount before answering the new wait.
		if _, _, err := m.unmountLocked(false); err != nil {
			return previewMountFailed
		}
	}
	// A connected entry without a local stream, typically after a process
	// restart, needs a wait. End only the mount whose id we recorded.
	if wait == "" {
		if id := m.record.ID; validRecordedMountID(id) && m.record.Standing && m.record.Options.Mode == mountRO {
			_, _, err := m.stopRemote(ctx, id)
			if err == nil || mountAlreadyGone(err) {
				m.record.ID = ""
				_ = m.save()
			}
		}
		return ""
	}
	// A request can arrive while the sandbox is still waking. Leave the
	// wait unanswered until the sandbox accepts a mount.
	opts, ok := m.record.Restore.options()
	if !ok {
		return previewNoSettings
	}
	release, ok := m.svc.manager.pool.holdCheckoutForSweep(m.svc.sessionID)
	if !ok {
		return ""
	}
	root := filepath.Join(worktreesDir(), m.svc.sessionID)
	st, err := os.Lstat(root)
	release()
	if err != nil || !st.IsDir() {
		return previewCheckoutGone
	}

	if wait != m.lastWait {
		if !m.lostStanding {
			m.record.Attempts = nil
		}
		m.lastWait = wait
	}
	m.lostStanding = false
	now := time.Now()
	cut := now.Add(-10 * time.Minute)
	losses := 0
	for _, at := range m.record.Attempts {
		if at.After(cut) {
			losses++
		}
	}
	if losses >= 3 {
		return previewLostTooOften
	}

	row, err := m.remote(ctx)
	if err != nil {
		return previewMountFailed
	}
	if row.State != "RUNNING" {
		return ""
	}
	if row.Mount != nil && row.Mount.State == "RUNNING" {
		id := m.record.ID
		if row.Mount.MountID != id || !validRecordedMountID(id) || !m.record.Standing || m.record.Options.Mode != mountRO {
			return previewOtherMount
		}
		if _, _, err := m.stopRemote(ctx, id); err != nil && !mountAlreadyGone(err) {
			return previewMountFailed
		}
	}
	m.generation++
	m.record.Standing, m.record.Pending, m.record.Calls = true, false, 0
	began := time.Now()
	for try := 0; try < 2; try++ {
		err := m.startLocked(opts, root, wait, ctx)
		if err == nil {
			logln("sandbox", m.sandbox, "preview mount restored", m.live.id, "in", time.Since(began).Round(time.Millisecond))
			return ""
		}
		var dial *sandboxDialError
		if ctx.Err() != nil || m.ctx.Err() != nil || m.unmountAsked() {
			return ""
		}
		// OPEN can fail after making a row. It is safe to retire just
		// that id before retrying, even if the other mount won the race.
		if m.live != nil {
			_, _, _ = m.unmountLocked(false)
		}
		if errors.As(err, &dial) {
			switch dial.code {
			case "SANDBOX_MOUNT_EXISTS":
				return previewOtherMount
			case "SANDBOX_NOT_RUNNING":
				return ""
			}
		}
		var end *mountEnd
		if try != 0 || !errors.As(err, &end) || end.reason != "closed" ||
			!strings.HasPrefix(end.message, "The sandbox could not be reached") {
			return previewMountFailed
		}
		if waitMount(ctx, time.Second) != nil {
			return ""
		}
		m.record.Standing = true
	}
	return previewMountFailed
}

func validRecordedMountID(id string) bool {
	_, err := hex.DecodeString(id)
	return len(id) == 32 && err == nil
}
