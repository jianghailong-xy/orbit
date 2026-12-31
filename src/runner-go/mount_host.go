package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
)

// The Cloud runner owns the host across runs. A self-hosted runner uses a private
// host with its service's existing lifetime.
type mountHost struct {
	manager               *previewMountManager
	ctx                   context.Context
	sessionID, scratchDir string
	t                     *Transport
	service               atomic.Pointer[bgJobService]
	mounts                sync.Map
	protected             int // under manager.mu
}

func (s *bgJobService) host() *mountHost {
	s.mountHostOnce.Do(func() {
		if s.pool != nil && s.pool.previewMounts != nil {
			p := s.pool.previewMounts
			p.mu.Lock()
			defer p.mu.Unlock()
			s.mountHost = p.hostLocked(s.sessionID)
		} else {
			s.mountHost = &mountHost{ctx: s.mountCtx, sessionID: s.sessionID, scratchDir: s.scratchDir, t: s.t}
		}
		s.mountHost.service.Store(s)
	})
	return s.mountHost
}

func (h *mountHost) key(id string) string {
	if h.manager != nil {
		return decodeSessionID(id)
	}
	return id
}

func (h *mountHost) mountSlot(id string) (*sessionMount, bool) {
	key := h.key(id)
	if v, ok := h.mounts.Load(key); ok {
		return v.(*sessionMount), true
	}
	ctx, cancel := context.WithCancel(h.ctx)
	m := &sessionMount{svc: h, ctx: ctx, cancel: cancel, sandbox: id}
	m.load()
	slot, had := h.mounts.LoadOrStore(key, m)
	if had {
		cancel()
	}
	return slot.(*sessionMount), had
}

func (h *mountHost) claim() (map[string]string, *ClaimedSession) {
	if s := h.service.Load(); s != nil {
		return s.claim()
	}
	return nil, nil
}

func (h *mountHost) mountRoot() (string, error) {
	if s := h.service.Load(); s != nil {
		return s.mountRoot()
	}
	return "", errors.New("This session has no active mount service.")
}

func (h *mountHost) mountRefusal() string {
	if s := h.service.Load(); s != nil {
		return s.mountRefusal()
	}
	return "an unknown mode"
}

func (m *sessionMount) recordPath(id string) string {
	return filepath.Join(m.svc.scratchDir, "sandbox-mounts", id+".json")
}

// An agent can use either spelling of a sandbox's id. Keep writing to the same
// record once found, including when the heartbeat uses its other spelling.
func (m *sessionMount) load() {
	ids := []string{m.sandbox}
	if m.svc.manager != nil {
		id := decodeSessionID(m.sandbox)
		ids = append(ids, id, publicID(id))
	}
	for _, id := range ids {
		path := m.recordPath(id)
		st, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || !st.Mode().IsRegular() {
			return
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return
		}
		var record mountRecord
		if json.Unmarshal(raw, &record) == nil {
			m.sandbox, m.record = id, record
		}
		return
	}
}

func (s *bgJobService) mountSlot(id string) (*sessionMount, error) {
	if !sandboxIDPattern.MatchString(id) {
		return nil, errors.New("Invalid sandbox id.")
	}
	slot, _ := s.host().mountSlot(id)
	return slot, nil
}

// Load metadata only. A listed preview is reconciled by the runner even when
// there is no service. All other mounts keep the service's recovery rules.
func (s *bgJobService) restoreMounts() {
	h := s.host()
	files, _ := filepath.Glob(filepath.Join(h.scratchDir, "sandbox-mounts", "*.json"))
	for _, f := range files {
		id := strings.TrimSuffix(filepath.Base(f), ".json")
		if !sandboxIDPattern.MatchString(id) {
			continue
		}
		m, had := h.mountSlot(id)
		if had || m.wanted() {
			continue
		}
		m.mu.Lock()
		if m.record.ID != "" || m.record.Standing {
			go m.recover(m.generation, true, nil)
		}
		m.mu.Unlock()
	}
}

func (s *bgJobService) stopSessionMounts() {
	h := s.host()
	ended := false
	select {
	case <-s.sessionEnded:
		ended = true
	default:
	}
	h.mounts.Range(func(key, v any) bool {
		m := v.(*sessionMount)
		if m.kept() {
			return true
		}
		m.cancel()
		m.mu.Lock()
		defer m.mu.Unlock()
		defer stopPhaseBegin("mounts")()
		if ended && (m.live != nil || m.record.Standing || m.record.ID != "") {
			if _, _, err := m.unmountLocked(false); err != nil {
				logln("sandbox", m.sandbox, "could not end the session mount")
			}
		} else if m.live != nil {
			m.live.cancel()
			<-m.live.done
			m.live = nil
		}
		h.mounts.CompareAndDelete(key, m)
		return true
	})
	h.releaseService(s)
}

func (h *mountHost) releaseService(s *bgJobService) {
	p := h.manager
	if p == nil {
		h.service.CompareAndSwap(s, nil)
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if !h.service.CompareAndSwap(s, nil) {
		return
	}
	if p.ctx.Err() == nil {
		// stopSessionMounts left listed mounts alone. A withdrawal during
		// that scan saw a service, so finish any such handoff here.
		h.mounts.Range(func(key, _ any) bool {
			sandbox := key.(string)
			if p.wanted[previewMountKey{h.sessionID, sandbox}] == nil {
				p.dropHostlessMountLocked(h, sandbox)
			}
			return true
		})
		if p.missing >= 10 {
			for key, w := range p.wanted {
				if w.host == h {
					p.dropLocked(key, w)
				}
			}
		}
	}
	p.pruneLocked(h)
}
