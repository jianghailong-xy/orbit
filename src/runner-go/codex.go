package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type codexTurnResult struct {
	Status           string
	Result           string
	Subtype          string
	Error            string
	RuntimeSessionID string
	Usage            *TokenUsage
	ContextTokens    int
	// True only after Codex reports that this concrete turn started/produced an item/completed.
	// It is the engine-read proof used for startup CURRENT_WORK, not the earlier local USER bubble.
	PromptAcknowledged bool
	// failureSaid and failureCode are what the turn's error said, in Codex's words before Orbit rewords them
	// (asAuthError), and its codexErrorInfo's name: what codexTurnFailureOf classifies. sawWork: the turn
	// started an item that is neither text nor reasoning (a command, an edit, a tool call).
	failureSaid string
	failureCode string
	// orbitCode is the code the runner decided the failure with (failure_code.go).
	orbitCode string
	sawWork   bool
	// admission is a SubAgent child's §5.2 measurement, taken where its end is merged (mergeCodexChildResult).
	admission *bool
}

func codexContextTokens(usage *TokenUsage) int {
	if usage == nil {
		return 0
	}
	// OpenAI-style usage counts cached tokens inside input_tokens, so input+output
	// is the best available context-window occupancy for Codex.
	return usage.InputTokens + usage.OutputTokens
}

// codexTurnError is what a failed turn failed with, for /turn-complete's `error`. Codex reports it
// as the turn's error, never as a reply, so Result — the reply, whenever the turn said anything
// before it died — cannot carry it. Empty for a turn that did not fail.
func codexTurnError(result codexTurnResult) string {
	if result.Status != stFailed {
		return ""
	}
	return result.Error
}

// codexCapacityRetryDelays is the wait before each replay of a turn OpenAI refused with "Selected
// model is at capacity" — one entry per retry. That refusal is an admission-side transient that
// clears in minutes and spans models, so the turn is replayed in place rather than failed; once
// these are spent the turn fails with the error it last hit.
var codexCapacityRetryDelays = []time.Duration{60 * time.Second, 90 * time.Second, 120 * time.Second}

// isCodexCapacityError reports a turn error as that refusal. The match is deliberately loose about
// the wording and nothing else. Keep it identical to MODEL_AT_CAPACITY_ERROR_MARKER in
// src/shared/src/runFailureKind.ts.
func isCodexCapacityError(msg string) bool {
	return strings.Contains(strings.ToLower(msg), "at capacity")
}

// codexFailureRules is Codex's table (§5.3), first match wins; each row's recorded sample is in
// codex_failure_test.go. The error is reported in Codex's own words, so Text is nil but for the refused
// credential, which asAuthError rewords as a sign-in. Not mapped: "Not logged in" / "OAuth session expired" (no
// turn of Codex's has been recorded saying either), a deactivated workspace, a plan without Codex.
var codexFailureRules = []failureRule{
	{Code: "usageLimitExceeded", Kind: failureUsageLimit},
	{Prefix: "You've hit your usage limit.", Kind: failureUsageLimit},
	{Prefix: "You\u2019ve hit your usage limit.", Kind: failureUsageLimit},
	{Prefix: "Selected model is at capacity", Kind: failureCapacity, Scope: failureScopeModel},
	{Code: "orbit_pool_model_not_in_plan", Kind: failureAccessDenied, Scope: failureScopeModel},
	{Prefix: "The '", AndContains: "' model is not supported when using Codex with a ChatGPT account", Kind: failureAccessDenied, Scope: failureScopeModel},
	{Prefix: "unexpected status 401 Unauthorized", Kind: failureCredentialRefused, Text: asAuthError},
	// Orbit's pool gateway on an account OpenAI signed out (loginSignedOutNotice, codex-login-gateway.ts). Codex reports
	// a 403 as this text and drops the body's code (orbit_pool_login_signed_out), so the sentence is all there is. Scoped
	// to the request: the pool itself records the account signed out, and a block by account health would outlive the
	// sign-in that fixes it. Not reworded as a sign-in: this machine's own login is not what failed.
	{Prefix: "unexpected status 403 Forbidden: The ChatGPT account ", AndContains: "\" was signed out by OpenAI", Kind: failureCredentialRefused, Scope: failureScopeRequest},
	// The same gateway on a pool that holds no account (loginMissingReason): a person signs one in on the pool's page.
	{Prefix: "unexpected status 403 Forbidden: \"", AndContains: "\" has no ChatGPT account signed in", Kind: failureCredentialRefused, Scope: failureScopeRequest},
}

// unwrapOrbitGatewayError pulls the plain sentence and code out of Orbit's own pool-gateway JSON error
// envelope (`{"error":{"message":"...","type":"orbit_gateway","code":"..."}}`), which codex reports raw
// as error.message on HTTP 4xx responses. Leaves any other text untouched.
func unwrapOrbitGatewayError(raw string) (string, string, bool) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "{") {
		return "", "", false
	}
	var envelope struct {
		Error struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Code    string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(trimmed), &envelope); err != nil {
		return "", "", false
	}
	if envelope.Error.Type != "orbit_gateway" || strings.TrimSpace(envelope.Error.Message) == "" {
		return "", "", false
	}
	return strings.TrimSpace(envelope.Error.Message), strings.TrimSpace(envelope.Error.Code), true
}

// normalizeCodexError unwraps an Orbit pool-gateway JSON body into its plain sentence and gateway code,
// keeping non-gateway errors unchanged.
func normalizeCodexError(said, code string) (string, string) {
	if msg, gwCode, ok := unwrapOrbitGatewayError(said); ok {
		return msg, firstNonEmpty(gwCode, code)
	}
	return said, code
}

// codexTurnFailureOf is what a failed Codex turn failed with; unclassified for any other end. A spent quota
// names when it resets in the runner's own time ("… or try again at Aug 9th, 2026 1:26 PM."), which is Until.
func codexTurnFailureOf(result codexTurnResult) engineFailure {
	if result.Status != stFailed {
		return engineFailure{}
	}
	said, code := normalizeCodexError(firstNonEmpty(result.failureSaid, result.Error), result.failureCode)
	failure := matchFailure(codexFailureRules, said, code)
	if failure.Kind == failureUsageLimit {
		failure.Until = codexUsageLimitReset(failure.Said, time.Local)
	}
	return failure
}

// codexResetAt is how Codex names a spent quota's reset: a month, a day with its ordinal, a year and a 12-hour
// time.
var codexResetAt = regexp.MustCompile(`try again at ([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th)?, (\d{4}) (\d{1,2}:\d{2} [AP]M)`)

// codexUsageLimitReset is the reset said names, read in loc; zero when it names none Orbit can read.
func codexUsageLimitReset(said string, loc *time.Location) time.Time {
	m := codexResetAt.FindStringSubmatch(said)
	if m == nil {
		return time.Time{}
	}
	at, err := time.ParseInLocation("Jan 2 2006 3:04 PM", m[1]+" "+m[2]+" "+m[3]+" "+m[4], loc)
	if err != nil {
		return time.Time{}
	}
	return at
}

// codexErrorInfoName is a codexErrorInfo's name: the value itself ("usageLimitExceeded"), or the one key of an
// object ({"responseTooManyFailedAttempts": {…}}).
func codexErrorInfoName(info interface{}) string {
	switch v := info.(type) {
	case string:
		return v
	case map[string]interface{}:
		if len(v) == 1 {
			for name := range v {
				return name
			}
		}
	}
	return ""
}

func codexTurnEndPayload(result codexTurnResult, numTurns int, costUsd float64, job *ClaimedSession) map[string]interface{} {
	contextTokens := result.ContextTokens
	if contextTokens <= 0 {
		contextTokens = codexContextTokens(result.Usage)
	}
	return withContextWindow(map[string]interface{}{
		"subtype":       result.Subtype,
		"numTurns":      numTurns,
		"costUsd":       costUsd,
		"contextTokens": contextTokens,
	}, job)
}

type codexPreparedTurn struct {
	Prompt            string
	AttachmentRefs    []map[string]interface{}
	ImagePaths        []string
	FailedAttachments []string
}

func runCodexSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, emitFor emitTurnFn, setTurn func(string), firstSpawn bool, bg *bgTailer, onRateLimits codexRateLimitSink, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	return runCodexAppServerSessionProcess(ctx, shutdownCtx, t, job, leaseGeneration, execDir, scratchDir, emit, emitFor, setTurn, firstSpawn, bg, onRateLimits, completeTurn, waitTurnPermit, onLeaseLost)
}

// runCodexExecSessionProcess keeps the Orbit session alive while executing each user
// message as one non-interactive `codex exec --json` turn. Codex owns conversation
// continuity via the thread/session id returned by `thread.started`.
func runCodexExecSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, setTurn func(string), _ bool, bg *bgTailer, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	setTurn("")
	var pendingShellCtx []string
	inbox := newInboxPoller(t, job.SessionID, leaseGeneration)
	inbox.holdTurns(waitTurnPermit, job, completeTurn) // a turn waiting for its permit does not stop the inbox being read
	defer inbox.close()
	inboxCtx, stopInbox := contextUntilEither(ctx, shutdownCtx)
	defer stopInbox()

	for ctx.Err() == nil && shutdownCtx.Err() == nil {
		resp, err := inbox.next(inboxCtx)
		if err != nil {
			if ctx.Err() != nil || shutdownCtx.Err() != nil {
				break
			}
			if isLeaseOwnershipError(err) {
				onLeaseLost(err)
			}
			return stCancelled, true, false
		}
		if ctx.Err() != nil || shutdownCtx.Err() != nil {
			break // timer/LRU/shutdown raced the inbox response
		}

		switch resp.Kind {
		case "message":
			if !waitTurnPermit(ctx) {
				// The permit is also lost when this session detaches or leaves the
				// pool, which does not cancel ctx. Returning (not breaking out of the
				// switch) keeps this from spinning on the inbox discarding messages.
				return stCancelled, true, false
			}
			if !inbox.markInflight(resp.TurnID) {
				continue
			}
			setTurn(resp.TurnID)
			prepared := prepareCodexTurn(ctx, t, job, resp, pendingShellCtx)
			pendingShellCtx = nil
			emitAttachmentFailureNotice(emit, prepared.FailedAttachments)
			userEv := map[string]interface{}{"text": resp.Content}
			if len(prepared.AttachmentRefs) > 0 {
				userEv["attachments"] = prepared.AttachmentRefs
			}
			emit(evUser, userEv)

			result := runCodexTurn(ctx, job, execDir, prepared.Prompt, prepared.ImagePaths, emit)
			if result.RuntimeSessionID != "" {
				job.RuntimeSessionID = result.RuntimeSessionID
				writeSessionMeta(scratchDir, job, execDir)
			}
			if result.PromptAcknowledged {
				emit(evUserDelivery, map[string]interface{}{
					"turnId": resp.TurnID, "delivery": string(deliveryAcknowledged),
				})
			}
			numTurns := 1
			if result.Status == stFailed && !result.PromptAcknowledged && currentRuntimeSessionID(job) == "" {
				numTurns = 0
			}
			emit(evTurnEnd, codexTurnEndPayload(result, numTurns, 0, job))
			liveFiles, livePatches := liveDiff(job.WT)
			liveBaseSha := job.WT.baseSha()
			request := TurnCompleteRequest{
				TurnID:           resp.TurnID,
				Status:           result.Status,
				Result:           result.Result,
				Error:            codexTurnError(result),
				Subtype:          result.Subtype,
				NumTurns:         numTurns,
				CostUsd:          0,
				Usage:            result.Usage,
				RuntimeSessionID: currentRuntimeSessionID(job),
				IsolationStatus:  job.IsolationStatus,
				ChangedFiles:     liveFiles,
				ChangedDiff:      livePatches,
				BaseSha:          liveBaseSha,
				WorktreeDirty:    worktreeIsDirty(job.WT),
				BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
				BranchMerged:   branchMergedInto(job.WT),
				WorktreeBranch: currentBranch(job.WT),
				// `codex exec` reports no item kinds this loop tracks, so the turn carries no admission.
			}.withFailure(codexTurnFailureOf(result), nil).withFailureCode(result.orbitCode).promptTaken()
			if result.orbitCode == failureCodeEngineStartFailed {
				nothingRan := true // no codex process was ever given the message
				request.NothingRan = &nothingRan
			}
			if err := completeTurn(request); err != nil {
				logln("turn-complete failed for", job.SessionID+":", err)
			}
			inbox.clearInflight(resp.TurnID)
			setTurn("")

		case "shell":
			if !waitTurnPermit(ctx) {
				return stCancelled, true, false
			}
			if !inbox.markInflight(resp.TurnID) {
				continue
			}
			setTurn(resp.TurnID)
			if shCmd, isBg := shellTurnBackgroundCommand(resp); isBg {
				runShellTurnBackground(bg, execDir, scratchDir, shCmd, resp.TurnID, emit, job.Agent.Env)
				if err := completeTurn(TurnCompleteRequest{
					TurnID: resp.TurnID, Status: stSucceeded,
					Result: "started in background", Subtype: "shell",
					RuntimeSessionID: currentRuntimeSessionID(job),
					BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
				}); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			} else {
				req, shellErr := runSynchronousShellTurn(ctx, t, job, execDir, resp, emit, inbox)
				if shellErr != nil {
					logln("executable shell start failed for", job.SessionID+":", shellErr)
					req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: shellErr.Error(), Subtype: "shell"}
				}
				if req.ShellOutput != nil {
					pendingShellCtx = append(pendingShellCtx,
						fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
				}
				req.RuntimeSessionID = currentRuntimeSessionID(job)
				req.BranchSha = effectiveBranchSha(job.WT)
				if err := completeTurn(req); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			}
			inbox.clearInflight(resp.TurnID)
			setTurn("")

		case "interrupt":
			emit(evInterrupt, map[string]interface{}{})

		case "reload":
			applyRuntimeReload(job, resp.Content)
			// No re-spawn: each turn is its own `codex exec`, launched with the environment
			// job.Agent holds at that point.
			applyProviderEnv(job, resp)
			emit(evSystem, map[string]interface{}{"subtype": "resumed", "reason": "config_changed"})

		case "diff":
			liveFiles, livePatches := liveDiff(job.WT)
			liveBaseSha := job.WT.baseSha()
			if err := t.diffResult(job.SessionID, DiffResultRequest{
				ChangedFiles:  liveFiles,
				ChangedDiff:   livePatches,
				BaseSha:       liveBaseSha,
				WorktreeDirty: worktreeIsDirty(job.WT),
				BranchSha:     effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
				BranchMerged:   branchMergedInto(job.WT),
				WorktreeBranch: currentBranch(job.WT),
			}); err != nil {
				logln("diff-result failed for", job.SessionID+":", err)
			}

		case "end":
			return stSucceeded, true, false
		}
	}

	if shutdownCtx.Err() != nil && ctx.Err() == nil {
		return stCancelled, true, false
	}
	return stCancelled, true, false
}

func applyRuntimeReload(job *ClaimedSession, content string) {
	var cfg struct {
		Model          *string `json:"model"`
		PermissionMode string  `json:"permissionMode"`
		Effort         *string `json:"effort"`
		// Absent means "not stated", exactly as effort's nil does: the control plane names fast
		// mode only on the reload that moved it.
		FastMode *bool `json:"fastMode"`
	}
	if json.Unmarshal([]byte(content), &cfg) != nil {
		return
	}
	if cfg.Model != nil {
		job.Agent.Model = *cfg.Model
	}
	if cfg.PermissionMode != "" {
		job.Agent.PermissionMode = cfg.PermissionMode
		job.notePermissionMode(cfg.PermissionMode)
	}
	if cfg.Effort != nil {
		job.Agent.Effort = *cfg.Effort
	}
	if cfg.FastMode != nil {
		job.Agent.FastMode = *cfg.FastMode
	}
}

// codexFastServiceTier is the service tier Codex calls "Fast".
//
// `priority`, not `fast`, because that is the id the catalogue itself advertises
// (`codex debug models` → service_tiers: [{id: "priority", name: "Fast"}]), and the id is what a
// session is judged against: codex omits a configured tier that a model does not advertise, with
// no error. Measured on 0.154.0 against a recording upstream, on both the app-server and exec
// paths: `priority` goes out as `service_tier: "priority"`, `fast` is accepted as an alias and ALSO
// goes out as `priority`, and an unadvertised tier (`flex`) is dropped from the request entirely.
// So the alias would work today, but only the id is something the control plane can check against
// the runner's own catalogue — which is where fast mode's availability is decided.
const codexFastServiceTier = "priority"

// applyProviderEnv installs the environment a reload carries and reports whether the engine has
// to be re-spawned to pick it up. Env arrives only when the session's provider changed (same
// runtime CLI, different account or endpoint), and it reaches the CLI at spawn — so a runtime
// that keeps one long-lived process has to restart, while one that spawns per turn is already
// done once job.Agent holds the new map. Replaces rather than merges: the variables the previous
// provider injected must not survive the move.
func applyProviderEnv(job *ClaimedSession, resp *RunInboxResponse) bool {
	if resp.Env == nil {
		return false
	}
	job.Agent.Env = resp.Env
	return true
}

func prepareCodexTurn(ctx context.Context, t *Transport, job *ClaimedSession, resp *RunInboxResponse, pendingShellCtx []string) codexPreparedTurn {
	feedText := resp.Content
	if len(pendingShellCtx) > 0 {
		feedText = strings.Join(pendingShellCtx, "\n") + "\n\n" + resp.Content
	}
	feedText = leadWithReplyFileCorrection(job.SessionID, resp, feedText)
	prepared := codexPreparedTurn{}
	var writtenPaths []string
	for _, att := range resp.Attachments {
		data, ferr := t.fetchAttachment(ctx, job.SessionID, att.ID)
		if ferr != nil {
			logln("attachment fetch failed for", job.SessionID, att.ID+":", ferr)
			prepared.FailedAttachments = append(prepared.FailedAttachments, attachmentFailureName(att))
			continue
		}
		abs, werr := writeUpload(job.SessionID, att.FileName, att.ID, data)
		if werr != nil {
			logln("attachment write failed for", job.SessionID, att.ID+":", werr)
			prepared.FailedAttachments = append(prepared.FailedAttachments, attachmentFailureName(att))
			continue
		}
		if isCodexImage(att.MimeType) {
			prepared.ImagePaths = append(prepared.ImagePaths, abs)
		} else {
			writtenPaths = append(writtenPaths, abs)
		}
		prepared.AttachmentRefs = append(prepared.AttachmentRefs, map[string]interface{}{
			"id": att.ID, "mime": att.MimeType, "name": att.FileName,
		})
	}
	if len(writtenPaths) > 0 {
		note := fmt.Sprintf("[The user uploaded %d file(s), saved at: %s - read or process them with your tools as needed.]",
			len(writtenPaths), strings.Join(writtenPaths, ", "))
		feedText = prependPromptNote(note, feedText)
	}
	feedText = prependPromptNote(attachmentFailurePromptNote(prepared.FailedAttachments), feedText)
	prepared.Prompt = feedText
	return prepared
}

func isCodexImage(mime string) bool {
	switch mime {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		return true
	default:
		return false
	}
}

// codexProviderArgs returns the `-c` overrides that point codex at a custom OpenAI-compatible
// provider. The apiserver injects OPENAI_BASE_URL + OPENAI_API_KEY into the job env for a codex
// custom provider (see custom-provider.ts); codex ignores OPENAI_BASE_URL, so we translate it
// into a `model_providers.orbit` block and select it. The key stays in the process env and codex
// reads it via env_key. No injected base URL → built-in codex (its default provider), no overrides.
//
// wire_api "responses" (=> {base_url}/responses) because it is the only dialect codex still has.
// This used to say "chat" — the Chat Completions dialect Gemini's OpenAI endpoint and generic
// OpenAI-compatible servers speak — and codex removed it (deprecated December 2025, gone in early
// February 2026, openai/codex discussion #7782, with no plan to bring it back). Every release on
// this fleet refuses it at config load and exits before making a request: measured on 0.149.0
// through 0.154.0, on exec and app-server alike, while "responses" loads and reaches
// {base_url}/responses on every one of them — so there is no version to gate on.
//
// The consequence has to be said out loud rather than papered over: an endpoint that only serves
// Chat Completions (Gemini's OpenAI-compatible one among them) cannot run on the codex runtime at
// all, whatever this block says. With it the session no longer dies at spawn on a config error; the
// turn fails on the endpoint's own 404 for /responses, which names the path it could not find. The
// apiserver's connection test probes the same path, so an owner finds out when they add the key.
// TestCodexProviderArgsLoadInTheInstalledCodex holds this to the installed engine.
func codexProviderArgs(agentEnv map[string]string) []string {
	base := strings.TrimSpace(agentEnv["OPENAI_BASE_URL"])
	if base == "" {
		return nil
	}
	block := "model_providers." + codexOrbitProviderID
	return []string{
		"-c", fmt.Sprintf("%s.name=%q", block, "Orbit provider"),
		"-c", fmt.Sprintf("%s.base_url=%q", block, base),
		"-c", block + `.env_key="OPENAI_API_KEY"`,
		"-c", block + `.wire_api="responses"`,
		"-c", fmt.Sprintf("model_provider=%q", codexOrbitProviderID),
	}
}

// codexOrbitProviderID is the id codexProviderArgs gives a configured provider. Codex records it on every thread started
// under it, so it is also what a resume reports (codexThreadOnOtherProvider).
const codexOrbitProviderID = "orbit"

// Codex launches stdio MCP servers with a filtered environment. The Orbit MCP server reads
// these values to attribute work to the current session/agent/task, gate orchestration tools,
// and disable the Claude-only permission bridge, so explicitly forward the full context.
// ORBIT_BG_SOCKET/ORBIT_BG_TOKEN are on this list because Codex passes an MCP
// server an ALLOWLIST rather than its own environment: a variable missing here
// does not reach `orbit mcp` however carefully the spawn sets it, and the bg_*
// tools would report the transport as unavailable on a session that is serving
// it perfectly well. ORBIT_WATCHES is here for the same reason: without it `orbit mcp` would list the
// watch tools in a session whose owner has Watch off (watch_rollout.go), and ORBIT_WORKFLOWS so that it does not list
// the workflow tool in a session whose Agent has Workflows off (subagent_workflow.go). The managed runner's
// instance identity is here for the same reason: `orbit mcp` sends it with the runner credential,
// which a managed runner's control plane refuses without it (managed_instance.go). ORBIT_SPAWN_DEPTH is here
// because `orbit mcp` halves its session_create(wait) budget per level of nesting (sessionWaitPolls): without it a
// Codex session started by another session waits as long as a root one, and can outlast the wait above it.
// ORBIT_RUNNER_CHILD is the runner's mark on the processes it starts (runnerChildEnv): it is how Orbit's Plan gate
// tells a session process with no socket, whose writes it refuses, from a terminal the runner did not start.
const codexOrbitMCPEnvVarsConfig = `mcp_servers.orbit.env_vars=["ORBIT_HOME","ORBIT_SESSION_ID","ORBIT_AGENT_ID","ORBIT_TASK_ID","ORBIT_ALLOW_ORCHESTRATION","ORBIT_WATCHES","ORBIT_WIKI","ORBIT_DOCUMENTS","ORBIT_BROWSER","ORBIT_SANDBOX","ORBIT_PREVIEW","ORBIT_SERVICES","ORBIT_WORKFLOWS","ORBIT_SCHEDULE_RUN","ORBIT_SESSION_ROLE","ORBIT_MCP_PERMISSION_PROMPT","ORBIT_SPAWN_DEPTH","ORBIT_RUNNER_CHILD","ORBIT_BG_SOCKET","ORBIT_BG_TOKEN","ORBIT_MANAGED_RUNNER_GENERATION","ORBIT_MANAGED_RUNNER_POD_UID","ORBIT_SUBAGENT_RUN_ID","ORBIT_SUBAGENT_REMOTE_MODE","ORBIT_TOOL_OOM_BASELINE"]`

// codexOrbitSessionEnv is the session context both Codex spawn paths export, for `orbit mcp` to read: which
// session, agent and task it acts for, what it may orchestrate, which optional tools it serves, that Claude's
// permission bridge is not its to offer, and how deep this session sits under the one that started it. Every name
// here has to be on codexOrbitMCPEnvVarsConfig too, or it never reaches `orbit mcp`
// (TestCodexForwardsTheWholeSessionContextToOrbitMCP).
func codexOrbitSessionEnv(job *ClaimedSession) []string {
	env := []string{
		"ORBIT_SESSION_ID=" + publicID(job.SessionID),
		"ORBIT_AGENT_ID=" + publicID(job.AgentID),
		"ORBIT_TASK_ID=" + publicID(job.TaskID),
		"ORBIT_ALLOW_ORCHESTRATION=" + orchestrationEnv(job.AllowOrchestration),
		envWatches + "=" + watchesEnv(job.WatchesDisabled),
		envWiki + "=" + wikiEnv(job.WikiDisabled),
		envDocuments + "=" + documentsEnv(job.DocumentsDisabled),
		envBrowser + "=" + browserEnv(job.BrowserEnabled),
		envSandbox + "=" + sandboxEnv(job.SandboxEnabled),
		envPreview + "=" + previewEnv(job.PreviewEnabled),
		envServices + "=" + servicesEnv(job.ServicesEnabled),
		envWorkflows + "=" + workflowsEnv(job.WorkflowsDisabled),
		envScheduleRun + "=" + scheduleRunEnv(job.ScheduleRun),
		envMCPPermissionPrompt + "=0",
		envSpawnDepth + "=" + strconv.Itoa(job.SpawnDepth),
	}
	if isLandingReadOnlySession(job) {
		env = append(env, envSessionRole+"="+job.OpenedBy)
		env = append(env, readOnlySessionGitEnv()...)
	}
	return env
}

// codexOrbitMCPServer is the name the config keys below register Orbit's own MCP server under —
// the `serverName` Codex then reports on an elicitation, which is how an approval tells Orbit's
// own control-plane tools apart from a third-party server's.
const codexOrbitMCPServer = "orbit"

// codexPluginsOffConfig turns Codex's plugins feature off for one session. It is a `-c` override,
// so the machine's own codex TUI keeps its plugins; only sessions go without them.
//
// A session's tools come from Orbit, not from the account signed in on the runner. Codex's plugins
// are remote, account-level installs: an installed connector ("Apps") arrives as the codex_apps MCP
// with tools inside it, plugin skills ride into the model's prompt beside the engine's own, and the
// marketplace advertises the rest of the catalog to the model. None of that is the agent's
// configuration — it is the login's, and it changes when the login does.
//
// Measured against the installed CLI (0.161.0, on a home with gmail/github installed and enabled):
// `codex debug prompt-input` renders the recommended-plugins block and the marketplace catalog
// naming openai-curated-remote plugins without this override, and neither with it.
const codexPluginsOffConfig = "features.plugins=false"

// codexLoginShellPackagePathConfig keeps the tools Codex ships with — ripgrep, which its instructions
// tell the model to search with — on the PATH of the shell a command runs in. It is a `-c` override, so
// the machine's own codex TUI is left as it is configured.
//
// Codex puts its package's codex-path directory, where its bundled rg is, first on its own PATH, and runs
// a command in a login shell unless the model asks otherwise. A login profile that assigns PATH outright
// drops that directory: Debian's /etc/profile does, so `rg` is not found. The shell snapshot hides this
// for a command in the session's own directory once the snapshot is ready, and only then: a command
// with another `workdir`, or one that runs before the snapshot exists, gets the plain login shell.
// This experimental feature (in codex since 0.161.0, off by default) has Codex put the directory back
// after the login profile has run, so a command keeps both its login environment and the bundled tools.
// It goes only to a codex that knows it (codexKeepsToolsInLoginShell): 0.160.0 takes the unknown key
// too, but reports it in two ERROR lines a transcript shows as errors.
//
// Measured against the installed CLI (0.166.0 and 0.167.0, root on Debian 13, through
// startCodexAppServer): `command -v rg` failed in every login-shell command — a `workdir` outside the
// session's directory, or any command once the snapshot was off — and succeeded in all of them with
// this override. Turning login shells off (`allow_login_shell=false`) also finds rg, but drops what a
// login profile sets up and refuses a call that asks for `login: true`.
const codexLoginShellPackagePathConfig = "features." + codexLoginShellPackagePathFeature + "=true"

// codexLoginShellPackagePathFeature is that feature's name, as `codex features list` lists it.
const codexLoginShellPackagePathFeature = "login_shell_package_path"

// codexKeepsToolsInLoginShell reports whether the codex this runner execs — the `codex` on its PATH, as
// exec.Command finds it — ships codex-path and knows login_shell_package_path, read off its own manifest
// (codex_package.go). A var so a test can answer it.
var codexKeepsToolsInLoginShell = func() bool {
	exe, err := exec.LookPath("codex")
	if err != nil {
		return false
	}
	pkg, ok := installedCodexPackage(exe)
	return ok && pkg.keepsToolsInLoginShell()
}

// appendCodexSessionToolConfig adds the overrides that keep a session's tools to what Orbit and the
// agent's own configuration put there, with Codex's bundled tools reachable from its command shell.
// Both spawn paths carry it.
func appendCodexSessionToolConfig(args []string) []string {
	args = append(args, "-c", codexPluginsOffConfig)
	if codexKeepsToolsInLoginShell() {
		args = append(args, "-c", codexLoginShellPackagePathConfig)
	}
	return args
}

func appendCodexOrbitMCPConfig(args []string, exe string) []string {
	if exe == "" {
		return args
	}
	return append(args,
		"-c", fmt.Sprintf("mcp_servers.orbit.command=%q", exe),
		"-c", `mcp_servers.orbit.args=["mcp"]`,
		"-c", codexOrbitMCPEnvVarsConfig,
	)
}

func codexExecCommandArgs(job *ClaimedSession, execDir, upDir string, imagePaths []string, exe string) []string {
	args := []string{"-C", execDir, "-s", "danger-full-access", "-a", "never", "--add-dir", upDir}
	if driveMounted() {
		args = append(args, "--add-dir", driveMountPath)
	}
	args = append(args, "exec")
	if job.RuntimeSessionID != "" {
		args = append(args, "resume")
	}
	args = append(args, "--json")
	if job.Agent.Model != "" {
		args = append(args, "-m", job.Agent.Model)
	}
	if effort := normalizeCodexReasoningEffort(job.Agent.Effort); effort != "" {
		args = append(args, "-c", fmt.Sprintf("model_reasoning_effort=%q", effort))
	}
	if job.Agent.FastMode {
		args = append(args, "-c", fmt.Sprintf("service_tier=%q", codexFastServiceTier))
	}
	args = appendCodexSessionToolConfig(args)
	args = appendCodexOrbitMCPConfig(args, exe)
	args = appendCodexBrowserMCPConfig(args, exe)
	args = append(args, codexProviderArgs(job.Agent.Env)...)
	args = append(args, "--skip-git-repo-check")
	for _, p := range imagePaths {
		args = append(args, "-i", p)
	}
	if job.RuntimeSessionID != "" {
		args = append(args, job.RuntimeSessionID)
	}
	return append(args, "-")
}

func runCodexTurn(ctx context.Context, job *ClaimedSession, execDir, prompt string, imagePaths []string, emit emitFn) codexTurnResult {
	result := codexTurnResult{Status: stSucceeded, Subtype: "success"}
	upDir := uploadsDir(job.SessionID)
	_ = os.MkdirAll(upDir, 0o755)

	exe, err := os.Executable()
	if err != nil {
		exe = ""
	}
	args := codexExecCommandArgs(job, execDir, upDir, imagePaths, exe)

	cmd := engineCommandContext(ctx, "codex", args...)
	configureSessionProcessTree(cmd)
	cmd.Dir = execDir
	cmd.Env = envWithAgent(job.Agent.Env)
	cmd.Env = append(cmd.Env, codexOrbitSessionEnv(job)...)
	cmd.Env = append(cmd.Env, bgJobEnvPairs(job.SessionID)...)
	// On the Orbit Cloud runner with the browser on, a tool the agent runs opens its pages there (browser_opener.go).
	cmd.Env = browserOpenerEnv(cmd.Env, job.BrowserEnabled)
	cmd.Stdin = strings.NewReader(prompt)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		result.Status = stFailed
		result.Subtype = "spawn_failed"
		result.Error = err.Error()
		result.Result = err.Error()
		result.orbitCode = failureCodeEngineStartFailed
		emit(evError, errorEvent("failed to prepare codex stdout: "+err.Error(), result.orbitCode))
		return result
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		result.Status = stFailed
		result.Subtype = "spawn_failed"
		result.Error = err.Error()
		result.Result = err.Error()
		result.orbitCode = failureCodeEngineStartFailed
		emit(evError, errorEvent("failed to prepare codex stderr: "+err.Error(), result.orbitCode))
		return result
	}
	if err := startSessionEngine(cmd, job.SessionID); err != nil {
		result.Status = stFailed
		result.Subtype = "spawn_failed"
		result.Error = err.Error()
		result.Result = err.Error()
		result.orbitCode = failureCodeEngineStartFailed
		emit(evError, errorEvent("failed to spawn codex: "+err.Error(), result.orbitCode))
		return result
	}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		s := bufio.NewScanner(stderr)
		s.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for s.Scan() {
			line := stripANSI(s.Text())
			payload := map[string]interface{}{"stderr": line + "\n"}
			if diagnostic, ok := codexStderrDiagnostic(line); ok {
				payload["diagnostic"] = diagnostic
			}
			emit(evSystem, payload)
		}
	}()

	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
	var lastAssistant strings.Builder
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var msg map[string]interface{}
		if json.Unmarshal([]byte(line), &msg) != nil {
			continue
		}
		handleCodexEvent(msg, emit, &result, &lastAssistant)
	}
	waitErr := waitSessionProcessTree(cmd)
	wg.Wait()
	if ctx.Err() != nil {
		result.Status = stCancelled
		result.Subtype = "cancelled"
		return result
	}
	if sc.Err() != nil && result.Status == stSucceeded {
		result.Status = stFailed
		result.Subtype = "stream_error"
		result.Error = sc.Err().Error()
		result.orbitCode = failureCodeEngineProtocol
	}
	if waitErr != nil && result.Status == stSucceeded {
		result.Status = stFailed
		result.Subtype = "process_error"
		result.Error = waitErr.Error()
		result.orbitCode = failureCodeEngineExited
	}
	if result.Result == "" {
		result.Result = strings.TrimSpace(lastAssistant.String())
	}
	if result.Status == stFailed && result.Result == "" {
		result.Result = result.Error
	}
	return result
}

func normalizeCodexReasoningEffort(effort string) string {
	switch strings.TrimSpace(effort) {
	case "":
		return ""
	case "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra":
		return strings.TrimSpace(effort)
	default:
		logln(fmt.Sprintf("unsupported Codex reasoning effort %q; using model default", effort))
		return ""
	}
}

type assistantTextProcessor func(string) string
type generatedImageFallback func(string) string

func handleCodexEvent(msg map[string]interface{}, emit emitFn, result *codexTurnResult, lastAssistant *strings.Builder) {
	eventType, _ := msg["type"].(string)
	switch eventType {
	case "thread.started":
		if id := firstString(msg, "thread_id", "threadId", "session_id", "sessionId"); id != "" {
			result.RuntimeSessionID = id
			emit(evSystem, map[string]interface{}{"subtype": "init", "sessionId": id, "provider": providerCodex})
		}
	case "turn.completed":
		result.PromptAcknowledged = true
		if usage := codexUsage(msg["usage"]); usage != nil {
			result.Usage = usage
		}
	case "turn.failed", "error":
		result.Status = stFailed
		result.Subtype = eventType
		said, code := normalizeCodexError(firstString(msg, "message", "error", "details"), "")
		result.failureSaid = said
		result.failureCode = code
		result.Error = asAuthError(said)
		if result.Error != "" {
			emit(evError, map[string]interface{}{"message": result.Error})
		}
	case "turn.started":
		result.PromptAcknowledged = true
	case "item.started":
		result.PromptAcknowledged = true
		handleCodexItem(msg, emit, result, lastAssistant, false, nil)
	case "item.completed":
		result.PromptAcknowledged = true
		handleCodexItem(msg, emit, result, lastAssistant, true, nil)
	default:
		if strings.Contains(eventType, "delta") {
			if text := codexText(msg); text != "" {
				emit(evTextDelta, map[string]interface{}{"text": text})
			}
		}
	}
}

func handleCodexItem(msg map[string]interface{}, emit emitFn, result *codexTurnResult, lastAssistant *strings.Builder, completed bool, processAssistant assistantTextProcessor) {
	handleCodexItemWithImageFallback(msg, emit, result, lastAssistant, completed, processAssistant, nil)
}

func handleCodexItemWithImageFallback(msg map[string]interface{}, emit emitFn, result *codexTurnResult, lastAssistant *strings.Builder, completed bool, processAssistant assistantTextProcessor, imageFallback generatedImageFallback) {
	item := mapValue(msg["item"])
	if item == nil {
		item = msg
	}
	itemType := firstString(item, "type", "kind")
	// Codex speaks two protocols with different item-type casing: the CLI/exec
	// stream uses snake_case (agent_message, file_change, …) while the app-server
	// "thread" stream uses camelCase (agentMessage, fileChange, webSearch,
	// mcpToolCall). Match on the lowercased type so both render.
	lower := strings.ToLower(itemType)
	id := firstString(item, "id", "item_id", "call_id")
	switch {
	case lower == "agent_message" || lower == "agentmessage" || lower == "message":
		if text := codexText(item); text != "" {
			if completed && processAssistant != nil {
				text = processAssistant(text)
			}
			emit(evAssistant, map[string]interface{}{"text": text})
			if lastAssistant.Len() > 0 {
				lastAssistant.WriteString("\n")
			}
			lastAssistant.WriteString(text)
			result.Result = text
		}
	case strings.Contains(lower, "reasoning"):
		if text := codexText(item); text != "" {
			emit(evThinking, map[string]interface{}{"text": text})
		}
	case strings.Contains(lower, "command") || strings.Contains(lower, "shell"):
		if !completed {
			emit(evToolUse, map[string]interface{}{
				"id":    fallbackID(id, itemType),
				"name":  "Bash",
				"input": map[string]interface{}{"command": firstString(item, "command", "cmd")},
			})
			return
		}
		emit(evToolResult, map[string]interface{}{
			"toolUseId": fallbackID(id, itemType),
			// The app-server carries shell output under `aggregatedOutput`; the
			// exec stream under output/stdout/stderr. A declined command produced no
			// output at all, so say why the card is empty rather than showing nothing.
			"content": codexResultContent(item, "Denied — the command did not run."),
			"isError": codexItemIsError(item),
		})
	case strings.Contains(lower, "filechange") || strings.Contains(lower, "file_change") || strings.Contains(lower, "patch"):
		files, diff := codexFileChange(item)
		if !completed {
			emit(evToolUse, map[string]interface{}{
				"id":    fallbackID(id, itemType),
				"name":  "apply_patch",
				"input": map[string]interface{}{"files": files},
			})
			return
		}
		if diff == "" && codexItemIsError(item) {
			// Same as a declined command: the patch was refused, so there is no diff to show.
			diff = codexResultContent(item, "Denied — the patch was not applied.")
		}
		emit(evToolResult, map[string]interface{}{
			"toolUseId": fallbackID(id, itemType),
			"content":   diff,
			"isError":   codexItemIsError(item),
		})
	case strings.Contains(lower, "websearch") || strings.Contains(lower, "web_search"):
		if !completed {
			emit(evToolUse, map[string]interface{}{
				"id":    fallbackID(id, itemType),
				"name":  "web_search",
				"input": map[string]interface{}{"query": firstString(item, "query")},
			})
			return
		}
		emit(evToolResult, map[string]interface{}{
			"toolUseId": fallbackID(id, itemType),
			"content":   codexWebSearchSummary(item),
			"isError":   codexItemIsError(item),
		})
	// update_plan arrives as a plan/todo item rather than a tool call, and until now
	// nothing matched it: codex's own scratch checklist was dropped on the floor. See
	// plan_events.go for why it has to be visible on a runtime that cannot deny it.
	case strings.Contains(lower, "todo") || strings.Contains(lower, "plan_update") || strings.Contains(lower, "planupdate") || strings.Contains(lower, "update_plan") || strings.Contains(lower, "updateplan"):
		rows := planEntries(item)
		if !completed {
			emit(evToolUse, map[string]interface{}{
				"id":    fallbackID(id, itemType),
				"name":  "update_plan",
				"input": map[string]interface{}{"items": rows},
			})
			return
		}
		emit(evToolResult, map[string]interface{}{
			"toolUseId": fallbackID(id, itemType),
			"content":   planChecklist(rows),
			"isError":   codexItemIsError(item),
		})
	// Codex's built-in image generation. The PNG lands under CODEX_HOME/generated_images and
	// the completed item names it in `savedPath`; nothing in the reply text links it, so until
	// now the file stayed on the runner and the turn rendered as a claim to have drawn
	// something with nothing to show. processAssistant is the reply rewrite
	// (rewriteLocalMarkdownImages), so handing it a synthesized markdown image uploads the file
	// and hands back a durable `orbit-attachment:` ref — and its root allowlist is what keeps a
	// path from outside the session's own directories out of the upload.
	case strings.Contains(lower, "imagegeneration") || strings.Contains(lower, "image_generation"):
		if !completed {
			// Only the completed item carries savedPath, and no card is emitted at start —
			// a tool_result with nothing to pair to would attach itself to the previous tool.
			return
		}
		saved := firstString(item, "savedPath", "saved_path")
		if saved == "" {
			// The item carries a failure instead of a path. Say so: silence here reads as if
			// the model never tried, which is the same symptom as an image that won't render.
			emit(evSystem, map[string]interface{}{
				"notice":     "Codex could not generate the image.",
				"noticeKind": "codex-image-generation-failed",
			})
			return
		}
		md := ""
		if processAssistant != nil {
			md = processAssistant(fmt.Sprintf("![generated image](%s)", saved))
		}
		if !strings.Contains(md, "orbit-attachment:") {
			// Keep the generated bytes in the session's own uploads directory when the control
			// plane is temporarily unavailable. The normal flush and artifact request paths can
			// retry that path later; exposing CODEX_HOME here would be unreadable to clients.
			if imageFallback != nil {
				fallbackMD := imageFallback(saved)
				if fallbackMD != "" {
					if processAssistant != nil {
						fallbackMD = processAssistant(fallbackMD)
					}
					if fallbackMD != "" {
						emit(evAssistant, map[string]interface{}{"text": fallbackMD})
						return
					}
				}
			}
			// Upload and staging both failed, or the path sits outside the upload roots. Emitting
			// the raw CODEX_HOME path instead would render as a broken image on every client.
			emit(evSystem, map[string]interface{}{
				"notice":     "Codex generated an image, but it could not be attached to this session.",
				"noticeKind": "codex-image-generation-unattached",
			})
			return
		}
		// Deliberately not folded into lastAssistant/result.Result: that string is the session's
		// last-reply preview, and an attachment ref is not something to show in a list.
		emit(evAssistant, map[string]interface{}{"text": md})
	case strings.Contains(lower, "tool"):
		name := codexToolItemName(item)
		if !completed {
			emit(evToolUse, map[string]interface{}{
				"id":    fallbackID(id, itemType),
				"name":  name,
				"input": firstPresent(item, "input", "arguments", "args"),
			})
			return
		}
		emit(evToolResult, map[string]interface{}{
			"toolUseId": fallbackID(id, itemType),
			"content":   firstPresent(item, "output", "result", "content"),
			"isError":   codexItemIsError(item),
		})
	default:
		logUnhandledStreamKind("codex", itemType)
	}
}

// codexToolItemName names a tool card. An app-server `mcpToolCall` splits the name across
// `server` and `tool` ({server:"orbit", tool:"task_list"}), so joining them back into
// orbit__task_list keeps the card reading the way the pre-split `toolName` did — without it the
// card renders with no name at all.
func codexToolItemName(item map[string]interface{}) string {
	if name := firstString(item, "toolName", "name", "tool_name"); name != "" {
		return name
	}
	tool := firstString(item, "tool")
	if server := firstString(item, "server"); server != "" && tool != "" {
		if server == codexOrbitMCPServer && tool == delegateToolName {
			// The name the control plane counts a running SubAgent by and the clients draw its block for
			// (delegateEngineToolName), as every other engine spells it.
			return delegateEngineToolName
		}
		if server == codexOrbitMCPServer && tool == workflowToolName {
			return workflowEngineToolName
		}
		return server + "__" + tool
	}
	return tool
}

// codexFileChange pulls the touched paths and a combined diff out of an
// app-server `fileChange` item (changes: [{path, kind, diff}]).
func codexFileChange(item map[string]interface{}) ([]string, string) {
	changes, _ := item["changes"].([]interface{})
	var files []string
	var diff strings.Builder
	for _, c := range changes {
		cm := mapValue(c)
		if cm == nil {
			continue
		}
		if p := firstString(cm, "path"); p != "" {
			files = append(files, p)
		}
		if d := firstString(cm, "diff", "unifiedDiff", "content"); d != "" {
			if diff.Len() > 0 {
				diff.WriteString("\n")
			}
			diff.WriteString(d)
		}
	}
	return files, diff.String()
}

// codexWebSearchSummary renders an app-server `webSearch` item (a search query
// or an opened page — it has no result body) as a one-line result string.
func codexWebSearchSummary(item map[string]interface{}) string {
	if action := mapValue(item["action"]); action != nil {
		if url := firstString(action, "url"); url != "" {
			return "Opened " + url
		}
		if q := firstString(action, "query"); q != "" {
			return "Searched: " + q
		}
	}
	if q := firstString(item, "query"); q != "" {
		return "Searched: " + q
	}
	return ""
}

func codexUsage(v interface{}) *TokenUsage {
	u := mapValue(v)
	if u == nil {
		return nil
	}
	// Codex billing is not normalized yet: keep cost/modelUsage at zero/nil and
	// only carry token counters into Orbit's aggregate usage fields.
	return &TokenUsage{
		InputTokens:              toInt(firstPresent(u, "input_tokens", "inputTokens")),
		OutputTokens:             toInt(firstPresent(u, "output_tokens", "outputTokens")),
		CacheCreationInputTokens: toInt(firstPresent(u, "cache_creation_input_tokens", "cacheCreationInputTokens")),
		CacheReadInputTokens:     toInt(firstPresent(u, "cached_input_tokens", "cache_read_input_tokens", "cacheReadInputTokens")),
	}
}

func codexUsageBreakdown(v interface{}) *TokenUsage {
	u := mapValue(v)
	if u == nil {
		return nil
	}
	return &TokenUsage{
		InputTokens:              toInt(firstPresent(u, "inputTokens", "input_tokens")),
		OutputTokens:             toInt(firstPresent(u, "outputTokens", "output_tokens")) + toInt(firstPresent(u, "reasoningOutputTokens", "reasoning_output_tokens")),
		CacheCreationInputTokens: 0,
		CacheReadInputTokens:     toInt(firstPresent(u, "cachedInputTokens", "cached_input_tokens", "cacheReadInputTokens", "cache_read_input_tokens")),
	}
}

func codexBreakdownTotalTokens(v interface{}) int {
	u := mapValue(v)
	if u == nil {
		return 0
	}
	if total := toInt(firstPresent(u, "totalTokens", "total_tokens")); total > 0 {
		return total
	}
	usage := codexUsageBreakdown(u)
	if usage == nil {
		return 0
	}
	return usage.InputTokens + usage.CacheReadInputTokens + usage.OutputTokens
}

func codexThreadContextTokens(v interface{}) int {
	u := mapValue(v)
	if u == nil {
		return 0
	}
	// `total` is lifetime accounting for the resumed Codex thread and grows without bound across
	// turns. `last` is the latest model request: its input + output is the reading that can be
	// compared with modelContextWindow. Using `total` made long sessions report values such as
	// 15M / 272k and pinned the context gauge at 100% even after compaction.
	return codexBreakdownTotalTokens(firstPresent(u, "last"))
}

func codexThreadLastUsage(v interface{}) *TokenUsage {
	u := mapValue(v)
	if u == nil {
		return nil
	}
	return codexUsageBreakdown(firstPresent(u, "last"))
}

func codexText(m map[string]interface{}) string {
	if s := firstString(m, "text", "message", "content", "summary"); s != "" {
		return s
	}
	if arr, ok := m["content"].([]interface{}); ok {
		var b strings.Builder
		for _, part := range arr {
			pm := mapValue(part)
			if pm == nil {
				if s := asString(part); s != "" {
					b.WriteString(s)
				}
				continue
			}
			if s := firstString(pm, "text", "content"); s != "" {
				b.WriteString(s)
			}
		}
		return b.String()
	}
	return ""
}

func firstString(m map[string]interface{}, keys ...string) string {
	for _, k := range keys {
		if s := asString(m[k]); s != "" {
			return s
		}
	}
	return ""
}

func firstPresent(m map[string]interface{}, keys ...string) interface{} {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			return v
		}
	}
	return nil
}

func mapValue(v interface{}) map[string]interface{} {
	if m, ok := v.(map[string]interface{}); ok {
		return m
	}
	return nil
}

func fallbackID(id, typ string) string {
	if id != "" {
		return id
	}
	if typ != "" {
		return typ
	}
	return "codex-item"
}

func codexItemIsError(item map[string]interface{}) bool {
	if b, ok := item["is_error"].(bool); ok {
		return b
	}
	status := strings.ToLower(firstString(item, "status", "outcome"))
	// `declined` is what Codex reports for a command or patch Orbit refused on the user's behalf
	// (CommandExecutionStatus/PatchApplyStatus). Reading only failed/error rendered a refusal as a
	// green success card, so the transcript said the opposite of what the user had just decided.
	return status == "failed" || status == "error" || status == "declined"
}

// codexResultContent is the tool card's body: the item's own output, or — when Orbit refused it
// on the user's behalf — a sentence saying so. A declined item carries no output to explain
// itself, and an empty red card leaves the user guessing why nothing happened.
func codexResultContent(item map[string]interface{}, declinedMessage string) string {
	output := firstString(item, "aggregatedOutput", "output", "stdout", "stderr", "text")
	if output != "" {
		return output
	}
	if strings.ToLower(firstString(item, "status", "outcome")) == "declined" {
		return declinedMessage
	}
	return output
}
