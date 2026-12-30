package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// `opencode run` outlives its turn. Once the agent has stopped it waits for every background job the turn started
// (a shell with "background": true, a subagent), because OpenCode wakes the agent when one finishes and `run` prints
// that reply too. It says so with one `background_wait` event, holds a failed turn's `error` event back until the wait
// is over, and for a web server the wait never is. The runner used to end a turn only when `run` exited, so such a
// turn stayed "running", its failure unseen. Read in OpenCode 2.6.7 and 2.7.0.
//
// So at `background_wait` the turn ends with the outcome OpenCode recorded, and that `run` stays attached as the
// server's follower: what the agent says when a job wakes it is shown as the engine's own turn, like Claude's
// (engineTurnEvent). The jobs are left alone. They belong to the private server and end with it, as an engine's own
// background work does everywhere here: when the session ends, is stopped or its idle engine is recycled.

const (
	// openCodeOutcomeTimeout bounds the loopback read of a turn's recorded outcome.
	openCodeOutcomeTimeout = 5 * time.Second
	// openCodeWaitSettle is how long the turn's last events may come after `background_wait`, which can overtake them
	// (seen with 2.6.7: the wait before the final text). An answered turn ends as soon as its last step is closed; a
	// failed one closes no step, so it ends this long after the wait.
	openCodeWaitSettle = 2 * time.Second
)

// openCodeFollower is a `run` whose own turn is over, still waiting for background jobs.
type openCodeFollower struct {
	cancel context.CancelCauseFunc
	done   chan struct{}
	// quietUntil drops events stamped (Unix ms) up to it: a turn Orbit delivered has a `run` of its own that reports
	// the same events. math.MaxInt64 while such a turn runs, its end afterwards.
	quietUntil atomic.Int64
}

func (f *openCodeFollower) stop() {
	f.cancel(nil)
	<-f.done
}

// openCodeTurnOverAtWait reports whether the turn is over although its `run` waits for background jobs, and puts a
// failure into result. A turn that failed or was interrupted is. One that succeeded is when only shells are left; a
// subagent's or another agent job's result is still part of the turn. An outcome that cannot be read ends nothing.
func openCodeTurnOverAtWait(ctx context.Context, running *openCodeRunningServer, event map[string]interface{}, emit emitFn, result *openCodeTurnResult) bool {
	outcome, failure, err := openCodeRecordedOutcome(ctx, running, firstString(event, "sessionID"))
	if err != nil {
		logln("opencode outcome not read, waiting for its background jobs:", err)
		return false
	}
	if outcome != "succeeded" {
		if failure == nil {
			failure = map[string]interface{}{"message": "Session " + outcome}
		}
		handleOpenCodeEvent(map[string]interface{}{"type": "error", "error": failure}, emit, result)
		return true
	}
	jobs, _ := event["jobs"].([]interface{})
	for _, job := range jobs {
		if firstString(mapValue(job), "kind") != "shell" {
			return false
		}
	}
	return true
}

// openCodeLastStepClosed reports whether event closes a model step that asked for no tool: the agent has stopped.
func openCodeLastStepClosed(event map[string]interface{}) bool {
	return firstString(event, "type") == "step_finish" && firstString(mapValue(event["part"]), "reason") != "tool-calls"
}

// readOpenCodeLines passes scanner's non-empty lines on, and closes at its end.
func readOpenCodeLines(scanner *bufio.Scanner) <-chan string {
	lines := make(chan string)
	go func() {
		defer close(lines)
		for scanner.Scan() {
			if line := strings.TrimSpace(scanner.Text()); line != "" {
				lines <- line
			}
		}
	}()
	return lines
}

// openCodeRecordedOutcome is how the session's last execution ended: its newest `idle` message.
func openCodeRecordedOutcome(ctx context.Context, running *openCodeRunningServer, sessionID string) (string, map[string]interface{}, error) {
	ctx, cancel := context.WithTimeout(ctx, openCodeOutcomeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		running.url+"/api/session/"+url.PathEscape(sessionID)+"/message?limit=20&order=desc", nil)
	if err != nil {
		return "", nil, err
	}
	req.SetBasicAuth(openCodeServerUsername, running.password)
	// The server is on loopback: never through a proxy the environment names.
	client := &http.Client{Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	resp, err := client.Do(req)
	if err != nil {
		return "", nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		return "", nil, fmt.Errorf("GET session messages: HTTP %d", resp.StatusCode)
	}
	var page struct {
		Data []struct {
			Type    string                 `json:"type"`
			Outcome string                 `json:"outcome"`
			Error   map[string]interface{} `json:"error"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64*1024*1024)).Decode(&page); err != nil {
		return "", nil, fmt.Errorf("GET session messages: %w", err)
	}
	for _, m := range page.Data {
		if m.Type == "idle" && m.Outcome != "" {
			return m.Outcome, m.Error, nil
		}
	}
	return "", nil, errors.New("GET session messages: no recorded outcome")
}

// follow keeps cmd, whose turn has just ended, as running's follower. A follower waits for every later job too, so a
// second one is not needed: its `run`, only a client of the server, is ended instead.
func (s *openCodeSessionServer) follow(running *openCodeRunningServer, cmd *exec.Cmd, cancel context.CancelCauseFunc, lines <-chan string, stderrWG *sync.WaitGroup, emit emitFn, job *ClaimedSession) {
	f := &openCodeFollower{cancel: cancel, done: make(chan struct{})}
	if !running.follower.CompareAndSwap(nil, f) {
		cancel(nil)
	}
	go func() {
		defer close(f.done)
		f.read(running, lines, emit, job)
		cancel(nil)
		_ = waitSessionProcessTree(cmd)
		stderrWG.Wait()
		s.followed(running, f)
	}()
}

// read shows the turns OpenCode starts by itself between Orbit's, each closed by a turn_end.
func (f *openCodeFollower) read(running *openCodeRunningServer, lines <-chan string, emit emitFn, job *ClaimedSession) {
	var turn *openCodeTurnResult
	for line := range lines {
		var event map[string]interface{}
		if json.Unmarshal([]byte(line), &event) != nil {
			continue
		}
		if running.follower.Load() != f || int64(toFloat(event["timestamp"])) <= f.quietUntil.Load() {
			turn = nil
			continue
		}
		eventType := firstString(event, "type")
		if turn == nil {
			// Anything else is about a turn already reported, such as the error `run` exits with after a failed one.
			if eventType != "step_start" {
				continue
			}
			turn = &openCodeTurnResult{Subtype: "success", RuntimeSessionID: firstString(event, "sessionID"), Model: job.Agent.Model}
		}
		handleOpenCodeEvent(event, emit, turn)
		if eventType == "background_wait" {
			// Read for a failure, which nothing else reports; a reply's own last step ends its turn.
			openCodeTurnOverAtWait(context.Background(), running, event, emit, turn)
		}
		if turn.Status == stFailed || openCodeLastStepClosed(event) {
			emit(evTurnEnd, withContextWindow(map[string]interface{}{
				"subtype":       turn.Subtype,
				"numTurns":      max(turn.NumTurns, 1),
				"costUsd":       turn.CostUSD,
				"contextTokens": turn.ContextTokens,
			}, job))
			turn = nil
		}
	}
}

// followed takes f off running once its `run` has exited: no job is left, so the idle server's timer starts.
func (s *openCodeSessionServer) followed(running *openCodeRunningServer, f *openCodeFollower) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if running.follower.CompareAndSwap(f, nil) && !s.inUse && !s.closed && s.running == running {
		s.armIdleTimerLocked(running)
	}
}

// quietFollower silences the follower while a turn Orbit delivered runs, and lets it speak again after.
func (r *openCodeRunningServer) quietFollower(turnRunning bool) {
	if f := r.follower.Load(); f != nil {
		until := int64(math.MaxInt64)
		if !turnRunning {
			until = time.Now().UnixMilli()
		}
		f.quietUntil.Store(until)
	}
}

// stopFollowed ends the server, and with it the background jobs it still runs: a Stop between turns, which ended them
// with the turn when they held it open. A server with none stays warm.
func (s *openCodeSessionServer) stopFollowed() {
	s.mu.Lock()
	following := s.running != nil && s.running.follower.Load() != nil
	s.mu.Unlock()
	if following {
		s.invalidate()
	}
}
