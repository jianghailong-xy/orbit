package main

import (
	"bufio"
	"bytes"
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
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	envDshSteerToken    = "ORBIT_DSH_STEER_TOKEN"
	envDshSteerInfoFile = "ORBIT_DSH_STEER_INFO_FILE"

	dshSteerResolveTimeout = 2 * time.Second
	dshSteerRequestTimeout = 10 * time.Second
	dshSteerDrainGrace     = 3 * time.Second
)

var (
	errDshSteerTargetExpired   = errors.New("steer target turn is no longer active")
	errDshSteerWaitingApproval = errors.New("turn is waiting on a pending approval")
	errDshSteerDuplicate       = errors.New("steer already delivered for this turn")
	errDshSteerEngineGone      = errors.New("dsh steer endpoint is unavailable")
	errDshSteerDropped         = errors.New("the turn ended before DeepSeek Harness read this message into the conversation; it was not delivered")
)

type dshSteerRefusal struct {
	code      string
	retryable bool
	requeue   bool
}

func classifyDshSteerFailure(err error) dshSteerRefusal {
	switch {
	case errors.Is(err, errDshSteerDuplicate):
		return dshSteerRefusal{code: "E-DUPLICATE", retryable: false, requeue: false}
	case errors.Is(err, errNoTurnToSteer):
		return dshSteerRefusal{code: "E-NO-ACTIVE-TURN", retryable: true, requeue: true}
	case errors.Is(err, errDshSteerTargetExpired):
		return dshSteerRefusal{code: "E-TARGET-MISMATCH", retryable: true, requeue: true}
	case errors.Is(err, errDshSteerWaitingApproval):
		return dshSteerRefusal{code: "E-WAITING-APPROVAL", retryable: true, requeue: true}
	case errors.Is(err, errDshSteerEngineGone):
		return dshSteerRefusal{code: "E-ENGINE-GONE", retryable: true, requeue: true}
	case errors.Is(err, errDshSteerDropped):
		return dshSteerRefusal{code: "E-TURN-ENDED", retryable: true, requeue: false}
	default:
		return dshSteerRefusal{code: "E-STEER-FAILED", retryable: true, requeue: false}
	}
}

func randomDshHex(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

// dshSteerClient talks to the per-process `orbit-steer` Cordis plugin running inside `dsh --profile acp`.
type dshSteerClient struct {
	token    string
	infoFile string
	http     *http.Client

	mu     sync.Mutex
	origin string
}

func newDshSteerClient(dshHome string) *dshSteerClient {
	return &dshSteerClient{
		token:    randomDshHex(32),
		infoFile: filepath.Join(dshHome, "orbit-steer-"+randomDshHex(8)+".json"),
		http:     &http.Client{},
	}
}

func (c *dshSteerClient) envPairs() []string {
	if c == nil || c.token == "" || c.infoFile == "" {
		return nil
	}
	return []string{
		envDshSteerToken + "=" + c.token,
		envDshSteerInfoFile + "=" + c.infoFile,
	}
}

func (c *dshSteerClient) cleanup() {
	if c == nil || c.infoFile == "" {
		return
	}
	_ = os.Remove(c.infoFile)
	_ = os.Remove(c.infoFile + ".tmp")
}

func (c *dshSteerClient) resolveOrigin(ctx context.Context) (string, error) {
	c.mu.Lock()
	if c.origin != "" {
		o := c.origin
		c.mu.Unlock()
		return o, nil
	}
	c.mu.Unlock()

	deadline := time.Now().Add(dshSteerResolveTimeout)
	for {
		if data, err := os.ReadFile(c.infoFile); err == nil {
			var info struct {
				Port int `json:"port"`
			}
			if json.Unmarshal(data, &info) == nil && info.Port > 0 {
				origin := fmt.Sprintf("http://127.0.0.1:%d", info.Port)
				c.mu.Lock()
				c.origin = origin
				c.mu.Unlock()
				return origin, nil
			}
		}
		if !time.Now().Before(deadline) {
			return "", errDshSteerEngineGone
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(25 * time.Millisecond):
		}
	}
}

type dshSteerHTTPResponse struct {
	OK        bool   `json:"ok"`
	Code      string `json:"code,omitempty"`
	Message   string `json:"message,omitempty"`
	MessageID string `json:"messageId,omitempty"`
	Status    string `json:"status,omitempty"`
}

func (c *dshSteerClient) post(ctx context.Context, path string, payload map[string]interface{}) (dshSteerHTTPResponse, int, error) {
	origin, err := c.resolveOrigin(ctx)
	if err != nil {
		return dshSteerHTTPResponse{}, 0, err
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return dshSteerHTTPResponse{}, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+path, bytes.NewReader(raw))
	if err != nil {
		return dshSteerHTTPResponse{}, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return dshSteerHTTPResponse{}, 0, errDshSteerEngineGone
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return dshSteerHTTPResponse{}, resp.StatusCode, err
	}
	var out dshSteerHTTPResponse
	_ = json.Unmarshal(body, &out)
	return out, resp.StatusCode, nil
}

// steer invokes `agent.steer(message)` inside the running DSH process.
func (c *dshSteerClient) steer(ctx context.Context, sessionID, text string) (string, error) {
	reqCtx, cancel := context.WithTimeout(ctx, dshSteerRequestTimeout)
	defer cancel()
	out, status, err := c.post(reqCtx, "/steer", map[string]interface{}{
		"sessionId": sessionID,
		"text":      text,
	})
	if err != nil {
		return "", err
	}
	if status == http.StatusOK && out.OK && out.MessageID != "" {
		return out.MessageID, nil
	}
	switch out.Code {
	case "E-NO-ACTIVE-TURN", "E-NO-SESSION":
		return "", errNoTurnToSteer
	default:
		msg := strings.TrimSpace(out.Message)
		if msg == "" {
			msg = fmt.Sprintf("dsh steer rejected (http=%d code=%s)", status, out.Code)
		}
		return "", errors.New(msg)
	}
}

// awaitClaim waits until DSH emits `agent/inbox/claimed` for messageID or goes idle without claiming it.
func (c *dshSteerClient) awaitClaim(ctx context.Context, sessionID, messageID string) (string, error) {
	out, status, err := c.post(ctx, "/steer/await", map[string]interface{}{
		"sessionId": sessionID,
		"messageId": messageID,
	})
	if err != nil {
		return "", err
	}
	if status == http.StatusOK && out.OK {
		return out.Status, nil
	}
	return "", fmt.Errorf("dsh steer await failed (http=%d code=%s)", status, out.Code)
}

// subscribeCompaction streams normalized compaction updates bridged by the `orbit-steer`
// Cordis plugin (`GET /events?sessionId=...`) until the returned stop function is called or
// ctx expires. Safe to call on a nil receiver (returns a no-op).
func (c *dshSteerClient) subscribeCompaction(ctx context.Context, sessionID string, onUpdate func(map[string]interface{})) func() {
	if c == nil || sessionID == "" || onUpdate == nil {
		return func() {}
	}
	subCtx, cancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for subCtx.Err() == nil {
			origin, err := c.resolveOrigin(subCtx)
			if err != nil {
				return
			}
			req, err := http.NewRequestWithContext(subCtx, http.MethodGet, origin+"/events?sessionId="+url.QueryEscape(sessionID), nil)
			if err != nil {
				return
			}
			req.Header.Set("Authorization", "Bearer "+c.token)
			resp, err := c.http.Do(req)
			if err != nil {
				if subCtx.Err() != nil {
					return
				}
				select {
				case <-subCtx.Done():
					return
				case <-time.After(200 * time.Millisecond):
				}
				continue
			}
			if resp.StatusCode != http.StatusOK {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
				return
			}
			sc := bufio.NewScanner(resp.Body)
			sc.Buffer(make([]byte, 32*1024), 4*1024*1024)
			for sc.Scan() {
				line := bytes.TrimSpace(sc.Bytes())
				if len(line) == 0 {
					continue
				}
				var upd map[string]interface{}
				if json.Unmarshal(line, &upd) == nil && upd != nil {
					onUpdate(upd)
				}
			}
			_ = resp.Body.Close()
			if subCtx.Err() != nil {
				return
			}
			select {
			case <-subCtx.Done():
				return
			case <-time.After(200 * time.Millisecond):
			}
		}
	}()
	return func() {
		cancel()
		wg.Wait()
	}
}

type dshSteerState struct {
	activeID        string
	stopped         bool
	waitingApproval bool
}

// dshSteerCoordinator serializes mid-turn steer delivery and tracks provable 2-stage receipts
// (written -> acknowledged / unclaimed) against the active DSH turn.
type dshSteerCoordinator struct {
	ctx          context.Context
	cancel       context.CancelFunc
	t            *Transport
	job          *ClaimedSession
	sessionID    string
	client       *dshSteerClient
	emitFor      emitTurnFn
	completeTurn turnCompleter
	state        func() dshSteerState

	submitCh chan *RunInboxResponse
	mu       sync.Mutex
	seen     map[string]bool
	wg       sync.WaitGroup
	awaitWG  sync.WaitGroup
}

func newDshSteerCoordinator(parentCtx context.Context, t *Transport, job *ClaimedSession, sessionID string, client *dshSteerClient, emitFor emitTurnFn, completeTurn turnCompleter, state func() dshSteerState) *dshSteerCoordinator {
	ctx, cancel := context.WithCancel(parentCtx)
	c := &dshSteerCoordinator{
		ctx:          ctx,
		cancel:       cancel,
		t:            t,
		job:          job,
		sessionID:    sessionID,
		client:       client,
		emitFor:      emitFor,
		completeTurn: completeTurn,
		state:        state,
		submitCh:     make(chan *RunInboxResponse, 16),
		seen:         map[string]bool{},
	}
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		c.worker()
	}()
	return c
}

func (c *dshSteerCoordinator) enqueue(resp *RunInboxResponse) {
	select {
	case c.submitCh <- resp:
	case <-c.ctx.Done():
	}
}

func (c *dshSteerCoordinator) drainAwaits() {
	done := make(chan struct{})
	go func() {
		c.awaitWG.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(dshSteerDrainGrace):
	}
}

func (c *dshSteerCoordinator) close() {
	c.cancel()
	c.wg.Wait()
	c.awaitWG.Wait()
}

func (c *dshSteerCoordinator) worker() {
	for {
		select {
		case <-c.ctx.Done():
			return
		case resp := <-c.submitCh:
			if resp != nil {
				c.deliver(resp)
			}
		}
	}
}

func (c *dshSteerCoordinator) deliver(resp *RunInboxResponse) {
	st := c.state()
	if st.activeID == "" || st.stopped {
		c.refuse(resp, nil, errNoTurnToSteer)
		return
	}
	if resp.TargetTurnID != "" && st.activeID != resp.TargetTurnID {
		c.refuse(resp, nil, errDshSteerTargetExpired)
		return
	}
	if st.waitingApproval {
		c.refuse(resp, nil, errDshSteerWaitingApproval)
		return
	}
	c.mu.Lock()
	if c.seen[resp.TurnID] {
		c.mu.Unlock()
		c.refuse(resp, nil, errDshSteerDuplicate)
		return
	}
	c.seen[resp.TurnID] = true
	c.mu.Unlock()

	text, refs := prepareTextOnlyPrompt(c.ctx, c.t, c.job, resp, nil, nil)
	if c.client == nil {
		c.refuse(resp, refs, errDshSteerEngineGone)
		return
	}
	messageID, err := c.client.steer(c.ctx, c.sessionID, text)
	if err != nil {
		c.refuse(resp, refs, err)
		return
	}

	// Stage 1: written into DSH's durable next-step inbox.
	userEv := map[string]interface{}{
		"text":             resp.Content,
		"steer":            true,
		"delivery":         string(deliveryWritten),
		"runtimeSessionId": c.sessionID,
		"localTurnId":      resp.TurnID,
	}
	if len(refs) > 0 {
		userEv["attachments"] = refs
	}
	c.emitFor(resp.TurnID, evUser, userEv)
	c.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{
		"turnId":   resp.TurnID,
		"delivery": string(deliveryWritten),
	})

	// Stage 2: wait for DSH's `agent/inbox/claimed` event (or idle/cancel).
	c.awaitWG.Add(1)
	go func() {
		defer c.awaitWG.Done()
		claimStatus, awaitErr := c.client.awaitClaim(c.ctx, c.sessionID, messageID)
		switch {
		case awaitErr == nil && claimStatus == "claimed":
			c.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{
				"turnId":   resp.TurnID,
				"delivery": string(deliveryAcknowledged),
			})
			settleSteerTurn(resp.TurnID, nil, c.job, c.completeTurn)
		case awaitErr == nil && claimStatus == "unclaimed":
			c.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{
				"turnId":    resp.TurnID,
				"delivery":  string(deliveryFailed),
				"reason":    errDshSteerDropped.Error(),
				"retryable": true,
			})
			settleSteerTurn(resp.TurnID, errDshSteerDropped, c.job, c.completeTurn)
		default:
			reason := "DeepSeek Harness stopped before confirming whether this steer was read (unconfirmed)"
			c.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{
				"turnId":    resp.TurnID,
				"delivery":  string(deliveryFailed),
				"reason":    reason,
				"retryable": false,
			})
			settleSteerTurn(resp.TurnID, errors.New(reason), c.job, c.completeTurn)
		}
	}()
}

func (c *dshSteerCoordinator) refuse(resp *RunInboxResponse, refs []map[string]interface{}, cause error) {
	refusal := classifyDshSteerFailure(cause)
	if refusal.code == "E-DUPLICATE" {
		logln("dsh steer E-DUPLICATE for", c.job.SessionID+":", resp.TurnID)
		return
	}
	if refusal.requeue && resp.SteerRequeue {
		logln("dsh steer", refusal.code, "for", c.job.SessionID+": provably not delivered, requeuing —", cause.Error())
		requeueSteerTurn(resp.TurnID, c.job, c.completeTurn)
		return
	}
	logln("dsh steer", refusal.code, "for", c.job.SessionID+":", cause.Error())
	userEv := map[string]interface{}{
		"text":             resp.Content,
		"steer":            true,
		"delivery":         string(deliveryFailed),
		"runtimeSessionId": c.sessionID,
		"localTurnId":      resp.TurnID,
	}
	if len(refs) > 0 {
		userEv["attachments"] = refs
	}
	c.emitFor(resp.TurnID, evUser, userEv)
	c.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{
		"turnId":    resp.TurnID,
		"delivery":  string(deliveryFailed),
		"reason":    cause.Error(),
		"retryable": refusal.retryable,
	})
	settleSteerTurn(resp.TurnID, cause, c.job, c.completeTurn)
}
