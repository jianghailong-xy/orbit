package main

import (
	"reflect"
	"sync"
	"testing"
)

func TestTurnStreamStartEmitsOncePerStreamingStretch(t *testing.T) {
	if got := newTurnStreamStart(false, func() string { return providerAntigravity }).observe(evTextDelta, map[string]interface{}{"text": "hi"}); got != nil {
		t.Fatalf("disabled tracker emitted %v", got)
	}

	s := newTurnStreamStart(true, func() string { return providerAntigravity })
	// Runner user echo and shell tools do not count as the engine speaking.
	if got := s.observe(evUser, map[string]interface{}{"text": "reply in Chinese"}); got != nil {
		t.Fatalf("user echo emitted %v", got)
	}
	if got := s.observe(evToolUse, map[string]interface{}{"id": "shell-1", "name": "Bash"}); got != nil {
		t.Fatalf("runner shell tool emitted %v", got)
	}

	// First streamed delta on a warm turn emits one durable boundary event with provider.
	start := s.observe(evTextDelta, map[string]interface{}{"text": "建议"})
	want := map[string]interface{}{"subtype": evSubtypeStreamStart, "provider": providerAntigravity}
	if !reflect.DeepEqual(start, want) {
		t.Fatalf("first delta = %v, want %v", start, want)
	}
	if fate, payload := linkEventFateOf(evSystem, start, providerAntigravity); fate != linkDurable || !reflect.DeepEqual(payload, want) {
		t.Fatalf("link fate = %v %v, want durable %v", fate, payload, want)
	}
	if !linkBoundaryEvent(evSystem, start) {
		t.Fatal("stream_start must flush immediately as a link boundary event")
	}

	// Further deltas in the same stretch emit nothing.
	if got := s.observe(evTextDelta, map[string]interface{}{"text": "方案"}); got != nil {
		t.Fatalf("second delta emitted %v", got)
	}
	if got := s.observe(evThinkingDelta, map[string]interface{}{"text": "..."}); got != nil {
		t.Fatalf("later thinking delta emitted %v", got)
	}

	// Ending the turn rearms the tracker for the next warm turn.
	s.observe(evAssistant, map[string]interface{}{"text": "建议方案"})
	s.observe(evTurnEnd, map[string]interface{}{"subtype": "success"})
	if got := s.observe(evThinkingDelta, map[string]interface{}{"text": "hmm"}); !reflect.DeepEqual(got, want) {
		t.Fatalf("next turn first thinking_delta = %v, want %v", got, want)
	}

	// A durable generating event before any delta suppresses stream_start for that stretch.
	s.reset()
	s.observe(evToolUse, map[string]interface{}{"id": "toolu_1", "name": "Read"})
	if got := s.observe(evTextDelta, map[string]interface{}{"text": "after tool"}); got != nil {
		t.Fatalf("delta after durable tool_use emitted %v", got)
	}

	// A compaction phase after init rearms stream_start so streaming text ends the phase at once.
	s.observe(evSystem, map[string]interface{}{"subtype": "init"})
	s.observe(evSystem, map[string]interface{}{"subtype": "status", "enginePhase": "compacting"})
	if got := s.observe(evTextDelta, map[string]interface{}{"text": "resumed output"}); !reflect.DeepEqual(got, want) {
		t.Fatalf("delta after compacting = %v, want %v", got, want)
	}
}

func TestTurnStreamStartConcurrentObserveAndReset(t *testing.T) {
	s := newTurnStreamStart(true, func() string { return providerAntigravity })
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 200; j++ {
				if id%2 == 0 {
					_ = s.observe(evTextDelta, map[string]interface{}{"text": "x"})
				} else {
					s.reset()
				}
			}
		}(i)
	}
	wg.Wait()
}
