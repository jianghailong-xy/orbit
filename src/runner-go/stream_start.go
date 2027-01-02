package main

import "sync"

const evSubtypeStreamStart = "stream_start"

// turnStreamStart emits one durable system {subtype: "stream_start", provider} event over the
// runner link when the engine begins streaming deltas (text_delta / thinking_delta) while the
// durable stream does not yet show the engine generating.
//
// Over HTTPS, deltas ride the same batch as durable events and the server's engineStreamedIn
// stamps Session.engineStartedAt from them. Over the runner link, deltas go only in LiveBatches
// (and not at all while nobody watches the session), so durable ingest never sees them. Without
// this boundary event, a warm reused engine streaming a plain-text reply leaves engineStartedAt
// null — and any active enginePhase or parked engineTurnActive state stale — until the trailing
// `assistant` event lands at the end of the turn.
type turnStreamStart struct {
	enabled  bool
	provider func() string
	mu       sync.Mutex
	active   bool
}

func newTurnStreamStart(enabled bool, provider func() string) *turnStreamStart {
	return &turnStreamStart{enabled: enabled, provider: provider}
}

func (s *turnStreamStart) reset() {
	if s == nil || !s.enabled {
		return
	}
	s.mu.Lock()
	s.active = false
	s.mu.Unlock()
}

func (s *turnStreamStart) observe(eventType string, payload map[string]interface{}) map[string]interface{} {
	if s == nil || !s.enabled {
		return nil
	}
	generating, ended := engineTurnSignal(eventType, payload)
	phaseNamed := eventType == evSystem && namedEnginePhase(payload)
	isDelta := eventType == evTextDelta || eventType == evThinkingDelta
	if !generating && !ended && !phaseNamed && !isDelta && eventType != evInterrupt {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if isDelta {
		if s.active {
			return nil
		}
		s.active = true
		return map[string]interface{}{
			"subtype":  evSubtypeStreamStart,
			"provider": s.provider(),
		}
	}
	if generating {
		s.active = true
	} else if ended || phaseNamed || eventType == evInterrupt {
		s.active = false
	}
	return nil
}

func namedEnginePhase(payload map[string]interface{}) bool {
	phase, ok := payload["enginePhase"].(string)
	return ok && phase != "" && phase != "none"
}
