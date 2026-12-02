package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// subagent_send: the parent session's message to one of its own SubAgents while it runs, written into the turn the
// child engine is running, the way session_send's steer is written into a session's (placement "steer"). The child
// reads it at its next tool round and goes on; nothing stops. Only the session that started the run can reach it:
// the socket that carries the call is the session's own, and its registry holds its own runs only.
//
// Served beside delegate, to a top-level session only: a SubAgent cannot message another.

const subagentSendToolName = "subagent_send"

// subagentSteerFn writes one message into the turn a child engine is running and answers how far it got
// (deliveryWritten: the engine has it, and folds it into the conversation at its next tool round or model request).
// An error says the message was not taken.
type subagentSteerFn func(message string) (deliveryState, error)

// subagentSteerable are the engines whose child runner registers a subagentSteerFn while it runs. Any other engine
// is refused with why, rather than told to wait for a steer function that never comes.
var subagentSteerable = map[string]bool{
	providerClaude: true,
	providerCodex:  true,
}

// errSubagentTurnOver: the child's turn ended before the message could join it. The run is ending; its result
// comes back as any run's does.
var errSubagentTurnOver = errors.New("its turn has just ended, so the message could not join it")

func subagentSendToolDescriptor(obj func(map[string]interface{}, ...string) map[string]interface{}) map[string]interface{} {
	str := func(desc string) map[string]interface{} {
		return map[string]interface{}{"type": "string", "description": desc}
	}
	return map[string]interface{}{
		"name": subagentSendToolName,
		"description": "Send a message to a SubAgent this session started with delegate while it is still running, without" +
			" stopping it: to align on its plan, correct course or add something it needs. The message is written into the" +
			" turn it is running, as session_send steers a session, and the SubAgent reads it at its next tool round, then" +
			" goes on; what it makes of it comes back in its result as usual, so do not wait for a reply here. Returns" +
			" { runId, placement: \"steer\", delivery }. Only the session that started the run can message it. A run" +
			" that has ended is refused: continue it with delegate and resume set to its runId instead. A SubAgent on" +
			" another workspace (workspace or needs), or on an engine that cannot take a message mid-run, is refused" +
			" with the reason.",
		"inputSchema": obj(map[string]interface{}{
			"runId":   str("The runId delegate returned for the running SubAgent."),
			"message": str("What to tell it. It keeps its own context, so you may refer to its task and what it has done."),
		}, "runId", "message"),
	}
}

// callSubagentSend forwards one subagent_send call to the runner hosting this session.
func (s *mcpServer) callSubagentSend(args map[string]interface{}) map[string]interface{} {
	if os.Getenv(envSubagentRunID) != "" {
		return toolResult("subagent_send: a SubAgent cannot message another SubAgent.", true)
	}
	socket, token := os.Getenv(envBgSocket), os.Getenv(envBgToken)
	if socket == "" || token == "" {
		return toolResult(bgTransportUnavailable+": this session has no runner-hosted job service, so subagent_send is unavailable.", true)
	}
	runID, message := strings.TrimSpace(getString(args, "runId")), getString(args, "message")
	if runID == "" || strings.TrimSpace(message) == "" {
		return toolResult("subagent_send: runId and message are required.", true)
	}
	raw, err := bgSocketCall(socket, token, "subagent_send", map[string]interface{}{"runId": runID, "message": message})
	if err != nil {
		return toolResult("subagent_send refused: "+err.Error(), true)
	}
	var sent map[string]interface{}
	if err := json.Unmarshal(raw, &sent); err != nil {
		return toolResult("subagent_send failed: "+err.Error(), true)
	}
	return toolResult(prettyJSON(subagentJSON(sent)), false)
}

// sendToSubagent is the runner's half: the refusals, then the write into the run's turn.
func (s *bgJobService) sendToSubagent(args map[string]interface{}) (map[string]interface{}, error) {
	runID := strings.TrimSpace(getString(args, "runId"))
	message := getString(args, "message")
	if runID == "" || strings.TrimSpace(message) == "" {
		return nil, errors.New("runId and message are required")
	}
	run := s.subagents.get(runID)
	if run == nil {
		if _, err := os.Stat(filepath.Join(subagentDir(s.sessionID, runID), "run.json")); err == nil {
			// One of this session's, from before this runner process started: it is not running here.
			return nil, subagentEndedRefusal(runID, "")
		}
		return nil, fmt.Errorf("no SubAgent run %s was started by this session; only the session that started a SubAgent can message it", runID)
	}
	s.subagents.mu.Lock()
	status, workspace, engine, steer := run.status, run.workspace, run.engine, run.steer
	s.subagents.mu.Unlock()
	if status != subagentStatusRunning {
		return nil, subagentEndedRefusal(runID, status)
	}
	if workspace != "" {
		return nil, fmt.Errorf("SubAgent %s runs on workspace %s, and a remote SubAgent cannot be messaged while it runs. Wait for its"+
			" result (Orbit wakes this session when it ends), then continue it with delegate and resume set to %s", runID, workspace, runID)
	}
	if !subagentSteerable[engine] {
		return nil, fmt.Errorf("SubAgent %s runs on %s, which cannot take a message while it runs. Wait for its result (Orbit"+
			" wakes this session when it ends), then continue it with delegate and resume set to %s", runID, engine, runID)
	}
	if steer == nil {
		// Its engine is starting, or moving to the next candidate after a usage limit: nothing reads a message yet.
		return nil, fmt.Errorf("SubAgent %s is starting its engine and cannot take a message yet; send it again in a moment", runID)
	}
	delivery, err := steer(message)
	if err != nil {
		if errors.Is(err, errSubagentTurnOver) {
			return nil, fmt.Errorf("SubAgent %s is ending (%v). Its result comes back as usual; to continue it after that, call"+
				" delegate with resume set to %s and your message as its prompt", runID, err, runID)
		}
		return nil, fmt.Errorf("the message did not reach SubAgent %s, which keeps running: %v. To tell it this once it has"+
			" ended, call delegate with resume set to %s and your message as its prompt", runID, err, runID)
	}
	return map[string]interface{}{
		"runId":     runID,
		"placement": "steer",
		"delivery":  string(delivery),
		"note": "The SubAgent has your message and reads it at its next tool round, inside the turn it is running; it" +
			" keeps going. Its answer comes back in its result: do not poll for it.",
	}, nil
}

// subagentEndedRefusal refuses a message to a run that is no longer running, and says how to continue it.
func subagentEndedRefusal(runID, status string) error {
	ended := "has ended"
	if status != "" {
		ended = "has ended (" + status + ")"
	}
	return fmt.Errorf("SubAgent %s %s, so there is no running turn to message. To continue it, call delegate with resume"+
		" set to %s and your message as its prompt", runID, ended, runID)
}
