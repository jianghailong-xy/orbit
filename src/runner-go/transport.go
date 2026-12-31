package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	runnerCapabilitiesHeader = "X-Orbit-Runner-Capabilities"
	overCapacityCapabilityV1 = "over-capacity/v1"
	// The operating system this binary was built for (runtime.GOOS). The control plane offers a
	// sign-in only where it works — Antigravity's Google login is Linux-only for now.
	runnerOSHeader                   = "X-Orbit-Runner-Os"
	sessionOrchestrationCredentialV1 = "session-orchestration-credential-v1"
	sessionTerminalHandoffV1         = "session-terminal-handoff-v1"
	sessionWorktreeOpsV1             = "session-worktree-ops-v1"
	sessionMergeRecoveryV1           = "session-merge-recovery-v1"
	// A merge runs whether or not a turn holds the session's checkout, and holds no turn back
	// (heartbeatMerge); a commit runs beside a live background job.
	sessionMergeBesideTurnV1 = "session-merge-beside-turn-v1"
	// CURRENT_WORK v1 guarantees startup-envelope support and flushes its runtime-authored USER
	// receipt before any completion/finalization that can terminalize an unacknowledged delivery.
	sessionCurrentWorkRoutingV1 = "session-current-work-routing-v1"
	// This runner's claude loop takes a `withdraw` turn: it asks the CLI to drop a steer it has
	// not read yet and answers with what the CLI said (claude_withdraw.go). Without it the control
	// plane refuses every withdrawal of a steer this runner holds, as it always has.
	sessionClaudeSteerWithdrawV1 = "session-claude-steer-withdraw-v1"
	// These runtimes expose an authoritative history-compaction boundary. The control plane may
	// therefore attach full project-coordinator context once per engine/compaction epoch instead
	// of spending it on every user message. Kimi/OpenCode intentionally do not claim this yet.
	sessionClaudeCoordinatorContextV1 = "session-claude-coordinator-context-v1"
	sessionCodexCoordinatorContextV1  = "session-codex-coordinator-context-v1"
	// The SOURCE handshake (docs/project-source-contract.md §6.3). Declaring it is what makes the
	// control plane willing to dispatch a session whose baseline is a pinned project commit: a
	// runner that does not is REFUSED those rows outright rather than sent them to ignore (SR35),
	// because ignoring the field means forking from the workDir's HEAD — the silent baseline the
	// whole contract exists to remove. So this token must be added in the same change that
	// implements the handshake, and never before it.
	sessionSourcePinV1 = "source-pin/v1"
	// Mid-turn delivery for the codex runtime (`turn/steer`). Declared from the runtime table
	// rather than listed here — see declaredSteerCapabilities — because a runner that names
	// it is telling the control plane to file codex steers for this machine, and one whose
	// loop still refuses them would make every mid-turn message fail instead of queue.
	sessionCodexSteerV1 = "session-codex-steer-v1"
	// Mid-turn delivery for the Antigravity runtime (`agy acp` concurrent `session/prompt`).
	// Declared from the runtime table via declaredSteerCapabilities, same as codex.
	sessionAntigravitySteerV1 = "session-antigravity-steer-v1"
	// Mid-turn delivery for the Kimi runtime (`kimi server` `POST /api/v1/sessions/{id}/steer`).
	// Declared from the runtime table via declaredSteerCapabilities, same as codex.
	sessionKimiSteerV1 = "session-kimi-steer-v1"
	// Mid-turn delivery for DeepSeek Harness (`orbit-steer` Cordis plugin calling `agent.steer()`).
	// Declared from the runtime table via declaredSteerCapabilities, same as codex.
	sessionDshSteerV1 = "session-dsh-steer-v1"
	// Mid-turn delivery for PI (`steer` on `pi --mode rpc`, acknowledged by orbit-gate.ts's claim receipt).
	// Declared from the runtime table via declaredSteerCapabilities, same as codex.
	sessionPiSteerV1 = "session-pi-steer-v1"
	// A cold session's supervisor takes its config from its claim: the job service's env and job, and the Claude
	// transcript watcher's directory, follow the claim's (runInteractiveSession), and nothing before the claim reads
	// the reclaim row's env, tools or prompts (ClaimedSession.configOnClaim). The control plane then reclaims such a
	// row with its scalars alone, and none of its secrets.
	reclaimColdConfigOnClaimV1 = "reclaim-cold-config-on-claim/v1"
	// This runner supervises by need (docs/design/runner-sync-at-scale.md §5.2, §5.3): its startup reclaim reads the
	// sessions a supervisor is needed for (scope=needed) and the ones only it knows need one (ids=), and nothing else,
	// so a dormant session has no supervisor here until its claim. A full heartbeat reconcile then names the needed
	// sessions this process does not supervise (attachSessionIds), which the claim loop attaches by id.
	sessionAttachV1                = "session-attach/v1"
	orchestrationCredentialMissing = "ORCHESTRATION_CREDENTIAL_MISSING"
	orchestrationCredentialInvalid = "ORCHESTRATION_CREDENTIAL_INVALID"

	// This runner reads a link refusal of SESSION_CLOSED_REVIVABLE: the session is closed and will be open again (a
	// retry armed, or revived and waiting for its claim), so it keeps the session's events in its spool for the revived
	// session's supervisor rather than drop them (link_events.go failLocked). The control plane answers it only to a
	// runner that declares this: an older one would send such a batch again until it gave the stream up.
	linkEventsRevivableV1 = "link-events-revivable-v1"

	// This runner reads the heartbeat's releasedSessionIds: of the sessions whose lease it lost, those released by the
	// control plane because a replacement run took their place (an auto-run task's run held for its lost runner,
	// apiserver sessions/lost-runner-run.ts). It WIP-commits such a session's checkout onto its branch before its
	// supervisor detaches, where a takeover by a newer process still commits nothing (session_pool.go
	// detachExpectedForRelease). The control plane names the field only to a runner that declares this.
	sessionReleasedV1 = "session-released-v1"
)

// runnerCapabilitiesV1 is what this binary declares on every call it makes: the fixed set of
// runner-wide features, plus one token per runtime it can steer mid-turn. Sent on every
// request rather than only on the heartbeat, so the control plane can answer both questions
// it has to ask — what this machine could do when it last reported (which decides how a
// message is filed) and what the process polling right now can do (which decides whether that
// message is handed over).
//
// Built in init() rather than as a var initializer because the runtime table it reads holds
// the session drivers, and those reach this header back through the transport: written as one
// expression it is a package initialization cycle. Cursor CLI's account operations are declared only
// where this runner keeps Cursor CLI accounts (cursorAccountCapabilities).
var runnerCapabilitiesV1 string

func init() {
	runnerCapabilitiesV1 = strings.Join(append(append([]string{
		sessionOrchestrationCredentialV1,
		sessionTerminalHandoffV1,
		sessionWorktreeOpsV1,
		sessionMergeRecoveryV1,
		sessionMergeBesideTurnV1,
		sessionCurrentWorkRoutingV1,
		sessionClaudeSteerWithdrawV1,
		sessionClaudeCoordinatorContextV1,
		sessionCodexCoordinatorContextV1,
		sessionSourcePinV1,
		codexRateLimitResetCapabilityV1,
		codexRateLimitResetCapabilityV2,
		integrationJobCapabilityV1,
		integrationObserveCapabilityV1,
		integrationProgressV2Capability,
		promotionAutomaticLandCapabilityV1,
		integrationPullRequestCapabilityV1,
		landingStepSandboxCapabilityV1,
		landingStepSandboxMountCapabilityV1,
		landingStepSandboxKindsCapabilityV1,
		landingFastCarryCapabilityV1,
		sessionMergePullRequestCapabilityV1,
		mergePinnedCommitCapabilityV1,
		pushAsMeCapabilityV1,
		codexAccountLoginCapabilityV1,
		antigravityGoogleLoginCapabilityV1,
		antigravityGoogleLoginMacOSCapabilityV1,
		antigravityGoogleLoginWindowsCapabilityV1,
		codexAccountRemoveCapabilityV1,
		codexAccountMoveCapabilityV1,
		claudeAccountLoginCapabilityV1,
		claudeAccountRemoveCapabilityV1,
		claudeAccountMoveCapabilityV1,
		claudeAccountSwapCapabilityV1,
		claudeScheduledCheckOnlyAsksCapabilityV1,
		conditionRunHeldCapabilityV1,
		antigravityAccountLoginCapabilityV1,
		antigravityAccountRemoveCapabilityV1,
		kimiLoginRegionCapabilityV1,
		kimiAccountLoginCapabilityV1,
		kimiAccountRemoveCapabilityV1,
		kimiAccountMoveCapabilityV1,
		sessionMoveCapabilityV1,
		sessionHandoffCapabilityV1,
		sessionMachineMoveCapabilityV1,
		wikiRepoOpCapabilityV1,
		wikiRepoOpReadCapabilityV1,
		wikiRepoOpFolderCapabilityV1,
		wikiRepoOpProbeCapabilityV1,
		wikiRepoOpGrepCapabilityV1,
		cursorKeyCheckCapabilityV1,
		dirProbeCapabilityV1,
		worktreeReclaimCapabilityV1,
		guideProbeCapabilityV1,
		createWorkDirCapabilityV1,
		cloneWorkDirCapabilityV1,
		cloneWorkDirCapabilityV2,
		conditionProbeCapabilityV1,
		createWorkDirCapabilityV2,
		claudeRegionCapabilityV1,
		mainCheckoutGitCapabilityV1,
		mainCheckoutDiscardCapabilityV1,
		gitIdentityCapabilityV1,
		selfUpdatePostponeCapabilityV1,
		selfUpdateNowCapabilityV1,
		taskForkCapabilityV1,
		codelessCheckoutCapabilityV1,
		workspaceFreshBaseCapabilityV1,
		machineResourcesCapabilityV1,
		helpAskCapabilityV1,
		driveChatCwdCapabilityV1,
		subagentRemoteResumeCapabilityV1,
		subagentRemoteInPlaceCapabilityV1,
		workspaceMachineSyncCapabilityV1,
		bgOwnerStopCapabilityV1,
		bgOutputTailCapabilityV1,
		overCapacityCapabilityV1,
		reclaimColdConfigOnClaimV1,
		sessionAttachV1,
		linkEventsRevivableV1,
		sessionReleasedV1,
		noMachineLoginCapabilityV1,
	}, append(cursorAccountCapabilities(), defaultSignOutCapabilities()...)...), declaredSteerCapabilities()...), ",")
	// Where 0600 means something (secret_file_unix.go); a Windows runner is never handed a secret.
	if secretFilesSupported {
		runnerCapabilitiesV1 += "," + ownerSecretCapabilityV1
	}
	// Only a runner the managed image's entrypoint started has the browser (browser_supervisor.go).
	if declaresBrowserClear(os.LookupEnv) {
		runnerCapabilitiesV1 += "," + browserClearCapabilityV1 + "," + browserOpenCapabilityV1 + "," + loginRunnerBrowserCapabilityV1 +
			"," + loginCloudBrowserCapabilityV1
	}
}

type transportHTTPError struct {
	method     string
	path       string
	statusCode int
	body       string
	// retryAfter is the answer's Retry-After header, as sent: when a 429 says to come back (wiki_retry.go).
	retryAfter string
	// explained is what the answer means and what to do about it, said in place of the raw answer: a
	// personal access token's 401, which every command acting as the person words the same way.
	explained string
	// permanent is a refusal the runner link says sending the call again will not change (linkFailureAnswer): its
	// status is the far side's, 502, but no caller retries it.
	permanent bool
}

func (e *transportHTTPError) Error() string {
	if e.explained != "" {
		return e.explained
	}
	// Unit L7: a refusal that carries a stable code and an executable next step says both of them
	// FIRST, on their own lines, and keeps the raw body underneath.
	//
	// The body has always contained them; what a person got was one line of JSON with the two
	// fields that matter buried in the middle of it. The control plane's whole refusal discipline
	// — one frozen code per event, one sentence naming what to do — is worth nothing at a terminal
	// if reading it means parsing JSON by eye. The raw body stays because a code this build has
	// never heard of, and every field neither of these names, is still in there.
	if refusal := e.refusal(); refusal != "" {
		return fmt.Sprintf("%s %s -> %d\n%s%s", e.method, e.path, e.statusCode, refusal, e.body)
	}
	return fmt.Sprintf("%s %s -> %d %s", e.method, e.path, e.statusCode, e.body)
}

// refusal is the "code / what / do" block for a body that carries a code, and "" for one that does
// not — a validation error listing field messages, an upstream 502, an HTML error page. The name is
// historical: an ADVISORY is deliberately labelled as advice, never as a hard refusal.
func (e *transportHTTPError) refusal() string {
	var body struct {
		Code           string `json:"code"`
		Kind           string `json:"kind"`
		Advisory       bool   `json:"advisory"`
		Message        any    `json:"message"`
		RequiredAction string `json:"requiredAction"`
		Owner          string `json:"owner"`
	}
	if err := json.Unmarshal([]byte(e.body), &body); err != nil || body.Code == "" {
		return ""
	}
	label := "refused"
	if body.Advisory || body.Kind == "ADVISORY" {
		label = "advice"
	}
	out := "  " + label + ": " + body.Code + "\n"
	if message, ok := body.Message.(string); ok && message != "" {
		out += "  what:    " + message + "\n"
	}
	if body.Owner != "" {
		out += "  owner:   " + body.Owner + "\n"
	}
	if body.RequiredAction != "" {
		out += "  do:      " + body.RequiredAction + "\n"
	}
	return out
}

// code is the control plane's own machine-readable name for this refusal, when the body carried
// one, and "" otherwise.
//
// Read rather than inferred from the status, because one status means several different things: the
// run door answers 409 for `TASK_RUN_REQUEST_IN_PROGRESS` (ask again with the same id) and 409 for
// `TASK_RUN_REQUEST_MISMATCH` (that id already names something else), and only one of them may ever
// be retried. Branching on the prose instead would break the first time somebody reworded it.
func (e *transportHTTPError) code() string {
	var body struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal([]byte(e.body), &body); err != nil {
		return ""
	}
	return body.Code
}

// requiredAction is the executable next step the control plane named for this refusal, and "" for
// a body that named none.
//
// Read beside the code rather than folded into it because one code covers several rules:
// `PROJECT_SCOPE_MISMATCH` is both "you wrote into somebody else's project" and "you crossed
// without saying so", and what a client can usefully add is a function of the ACTION the server
// named, not of the code alone. Keying on the pair also means the day a new rule answers with this
// code and a different action, advice written for this one does not follow it there.
func (e *transportHTTPError) requiredAction() string {
	var body struct {
		RequiredAction string `json:"requiredAction"`
	}
	if err := json.Unmarshal([]byte(e.body), &body); err != nil {
		return ""
	}
	return body.RequiredAction
}

// Transport is an outbound-only HTTP client to the control plane.
type Transport struct {
	baseURL    string
	token      string
	client     *http.Client
	leaseOwner string
	// direct is Drive's direct chunk transfer of this process (drive_direct.go).
	direct driveDirect
	// wiki is the client the wiki door's calls go out on (wiki_conn.go): made by the first of them, and
	// made again when one fails on its way.
	wikiMu sync.Mutex
	wiki   *http.Client
	// caller marks a transport that is not the runner daemon's: what every request it makes with the
	// runner credential says in runnerCallerHeader. Empty on the daemon's own transport, which never
	// sends the header.
	caller string
	// link is the runner link, which carries the daemon's work (link_mode.go). Set only on the daemon's
	// transport, by startLink; nil everywhere else, where every call goes over HTTPS: `orbit mcp`, the CLI
	// verbs and the approval hook, which name themselves (runnerCallerHeader), and the release check.
	link *linkMode
	// noTakeoverBatch is set once the control plane has answered the batch takeover 404 or 405: it
	// predates it, and every takeover from then on is one request per session, as before it.
	noTakeoverBatch atomic.Bool
	// releaseOffered is what the latest successful heartbeat answer said of the session-release protocol
	// (session_release.go): false until one says it, and on the first that does not.
	releaseOffered atomic.Bool
	// draining is whether this runner's pool drains for an update (sessionPool.isDrainingForUpdate), which every
	// inbox fetch says (draining=1, docs/runner-update-drain-design.md §7.2). Set by runLoop once it has a pool,
	// before any session starts; nil on every other transport, whose fetches say nothing.
	draining func() bool
	// returnHeldSlot gives back, while the pool drains for an update, the slot a session holds with no turn running
	// under it (sessionPool.returnHeldSlot, §7.3), waiting for the control plane's answer, so its callers run it on a
	// goroutine of their own. Set by runLoop with draining; nil on every other transport.
	returnHeldSlot func(sessionID string)
	// fullClaimScope is, on a full runner, the claim scope its next claim sends (sessionPool.claimScope); ok is false
	// while a slot is free or for an older control plane. Set by runLoop; nil on every other transport.
	fullClaimScope func() (scope []string, ok bool)
	// fullClaimRefused is told that a claim sent with a full scope came back empty (sessionPool.claimRefusedForCapacity).
	fullClaimRefused func()
	// residentEngines are the sessions whose engine runs in this process now (sessionPool.residentEngineSessionIDs),
	// which a claim and a reclaim name to the control plane. Set by runLoop; nil on every other transport.
	residentEngines func() []string
	// observer hears about every request and card of the tool call it was set for (transport_observe.go).
	observerMu sync.Mutex
	observer   func(transportEvent)
	// approvalReaders counts, by session, the readers in this process waiting on one of its approval cards
	// (awaitApprovalDecision). A supervisor whose session has one is not retired (sessionPool.retireCold).
	approvalReadersMu sync.Mutex
	approvalReaders   map[string]int
}

// readingApproval counts one reader of the session's approval card until the func it returns is called.
func (t *Transport) readingApproval(sessionID string) func() {
	key := decodeSessionID(sessionID)
	t.approvalReadersMu.Lock()
	if t.approvalReaders == nil {
		t.approvalReaders = map[string]int{}
	}
	t.approvalReaders[key]++
	t.approvalReadersMu.Unlock()
	return func() {
		t.approvalReadersMu.Lock()
		if t.approvalReaders[key]--; t.approvalReaders[key] <= 0 {
			delete(t.approvalReaders, key)
		}
		t.approvalReadersMu.Unlock()
	}
}

// readsApproval reports whether a reader in this process waits on one of the session's approval cards.
func (t *Transport) readsApproval(sessionID string) bool {
	t.approvalReadersMu.Lock()
	defer t.approvalReadersMu.Unlock()
	return t.approvalReaders[decodeSessionID(sessionID)] > 0
}

// eventStreams is the sessions' event streams of the daemon's transport (link_events.go). Nil on any
// other transport.
func (t *Transport) eventStreams() *linkEvents {
	if t.link != nil {
		return t.link.events
	}
	return nil
}

// runnerCallerHeader names the process making a request with the runner credential when it is not
// the runner daemon: `orbit mcp`, the Antigravity approval hook, or a CLI verb. The control plane
// refuses the daemon routes over HTTPS with UPGRADE_REQUIRED only to calls that carry no marker,
// because those processes share some of the daemon's routes (the approvals, an orchestration
// credential's refresh) and hold no link of their own. Marking them rather than the daemon means a
// daemon too old to know the link carries no marker either, and is refused like any other daemon.
// The daemon's transport never sets it (TestTheDaemonNeverSaysWhoIsCalling).
const runnerCallerHeader = "X-Orbit-Runner-Caller"

// callerSessionHeader names the Orbit session that process runs in, on every call it makes: in a team, what an agent may
// read is what the people who read its session see (docs/team-design.md §7.1). It says who reads and nothing more. A call
// that acts for its session says so in X-Orbit-Session-Id, which some leave out on purpose and some guards refuse by.
const callerSessionHeader = "X-Orbit-Caller-Session"

// The callers runnerCallerHeader names.
const (
	runnerCallerMCP             = "mcp"
	runnerCallerAntigravityHook = "antigravity-hook"
	runnerCallerCLI             = "cli"
)

// newCallerTransport is NewTransport for a process that is not the runner daemon: every request it
// makes with the runner credential names caller in runnerCallerHeader.
func newCallerTransport(baseURL, token, caller string) *Transport {
	t := NewTransport(baseURL, token)
	t.caller = caller
	return t
}

// setCaller marks a request made with the runner credential as this transport's caller's, and as made from the session
// the caller runs in, when it is not the daemon's.
func (t *Transport) setCaller(h http.Header) {
	if t.caller == "" {
		return
	}
	h.Set(runnerCallerHeader, t.caller)
	if sessionID := strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")); sessionID != "" {
		h.Set(callerSessionHeader, sessionID)
	}
}

func isTransportHTTPStatus(err error, status int) bool {
	httpErr, ok := err.(*transportHTTPError)
	return ok && httpErr.statusCode == status
}

// Only failures that can plausibly clear without changing the request are retried.
// Retrying authorization/validation failures can wedge startup reclaim forever.
func isRetryableTransportError(err error) bool {
	httpErr, ok := err.(*transportHTTPError)
	if !ok {
		return true // network/timeout failures
	}
	if httpErr.permanent {
		return false
	}
	return httpErr.statusCode == http.StatusRequestTimeout ||
		httpErr.statusCode == http.StatusTooManyRequests ||
		httpErr.statusCode >= http.StatusInternalServerError
}

func isLeaseOwnershipError(err error) bool {
	return isTransportHTTPStatus(err, http.StatusConflict) ||
		isTransportHTTPStatus(err, http.StatusForbidden) ||
		isTransportHTTPStatus(err, http.StatusNotFound)
}

// Sent on claim/reclaim from the first release that safely understands OpenCode. The server uses
// this positive capability advertisement instead of trusting a stale heartbeat version during a
// rolling upgrade. Older control planes ignore the header. The same header rides every runner
// request, so the heartbeat persists it as the provider:<name> capabilities the dsh gate also reads.
// It states protocol support only: whether dsh is installed on this machine is its health report's
// (dsh_health.go), and a session started without it fails with that report's repair, not as Claude.
// Cursor CLI is added to it only while this runner can run its sessions (supportedProvidersHeader).
const runnerSupportedProviders = "claude,codex,opencode,antigravity,dsh,grok,pi"

func NewTransport(baseURL, token string) *Transport {
	leaseOwner, err := newLeaseGeneration()
	if err != nil {
		panic(fmt.Sprintf("create runner lease owner: %v", err))
	}
	client := &http.Client{
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) == 0 {
				return nil
			}
			first := via[0].URL
			if via[0].Header.Get("X-Orbit-Session-Token") != "" &&
				(req.URL.Scheme != first.Scheme || !strings.EqualFold(req.URL.Host, first.Host)) {
				// Go's default redirect policy protects Authorization across hosts, but it
				// copies unknown headers. Refuse the redirect before a session credential
				// in X-Orbit-Session-Token can reach another origin. Calls without that
				// credential retain the transport's historical redirect behavior.
				return fmt.Errorf("refusing cross-origin redirect to %s", req.URL.Redacted())
			}
			return nil
		},
	}
	return &Transport{baseURL: baseURL, token: token, client: client, leaseOwner: leaseOwner}
}

func (t *Transport) do(ctx context.Context, method, path string, body, out interface{}, timeout time.Duration) error {
	return t.doHeaders(ctx, method, path, body, out, timeout, nil)
}

func (t *Transport) doHeaders(ctx context.Context, method, path string, body, out interface{}, timeout time.Duration, headers map[string]string) error {
	return t.doVia(ctx, t.client, method, path, body, out, timeout, headers)
}

// doVia is doHeaders sent through client: t.client for every call but the wiki door's
// (wiki_conn.go). On the daemon's transport a daemon route's call goes over the runner link
// instead (linkMode.doVia); every other call is doHTTP's.
func (t *Transport) doVia(ctx context.Context, client *http.Client, method, path string, body, out interface{}, timeout time.Duration, headers map[string]string) (err error) {
	// What this process sent and how it ended, for the failure it may have to report (recovery_render.go).
	noteTransportAttempt()
	defer func() { noteTransportResultHeaders(method, err, headers, body) }()
	if t.link != nil {
		err = t.link.doVia(ctx, method, path, body, out, timeout, headers, func(ctx context.Context) error {
			return t.doHTTP(ctx, client, method, path, body, out, timeout, headers)
		})
	} else {
		err = t.doHTTP(ctx, client, method, path, body, out, timeout, headers)
	}
	t.observe(transportEvent{Kind: transportEventRequest, Method: method, Path: path, Err: err})
	return err
}

// doHTTP is one call over HTTPS, as every call went before the runner link.
func (t *Transport) doHTTP(ctx context.Context, client *http.Client, method, path string, body, out interface{}, timeout time.Duration, headers map[string]string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(cctx, method, t.baseURL+"/api"+path, rdr)
	if err != nil {
		return err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set(runnerCapabilitiesHeader, declaredRunnerCapabilities())
	req.Header.Set(runnerOSHeader, runtime.GOOS)
	req.Header.Set("X-Orbit-Supported-Providers", supportedProvidersHeader())
	req.Header.Set(runnerWriteCapabilityRevisionHeader, strconv.Itoa(runnerWriteCapabilityRevision))
	req.Header.Set(runnerWriteSchemaRevisionHeader, strconv.Itoa(runnerWriteSchemaRevision))
	req.Header.Set(runnerWriteContractDigestHeader, runnerWriteContractDigest)
	req.Header.Set(runnerCLIVersionHeader, version)
	if t.token != "" {
		req.Header.Set("authorization", "Bearer "+t.token)
		// A managed runner's credential is accepted only from the instance it was issued to.
		setManagedInstanceHeaders(req.Header)
		t.setCaller(req.Header)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	// A read that fails is a TRANSPORT failure, not an empty answer. `Do` returns as soon as the
	// status line and headers arrive, so a connection that dies while the body is still streaming
	// lands HERE — with a 2xx already received and the work behind it very possibly committed.
	// Discarding this error made that case indistinguishable from a legitimately empty 200: the
	// caller was told its request had succeeded, having been handed nothing that says so. Every
	// caller is better served by the truth, and the one that can ACT on it — `startTask`, whose
	// request carries a name — resends under that name rather than guessing.
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("%s %s: reading response body: %w", method, path, err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &transportHTTPError{method: method, path: path, statusCode: resp.StatusCode, body: string(data), retryAfter: resp.Header.Get("Retry-After")}
	}
	if out != nil && len(data) > 0 {
		return json.Unmarshal(data, out)
	}
	return nil
}

func (t *Transport) deviceStart(b DeviceStartRequest) (*DeviceStartResponse, error) {
	var r DeviceStartResponse
	if err := t.do(nil, "POST", "/runner/device/start", b, &r, 35*time.Second); err != nil {
		return nil, err
	}
	return &r, nil
}

func (t *Transport) devicePoll(deviceCode string) (*DevicePollResponse, error) {
	var r DevicePollResponse
	body := map[string]string{"deviceCode": deviceCode}
	if err := t.do(nil, "POST", "/runner/device/poll", body, &r, 15*time.Second); err != nil {
		return nil, err
	}
	return &r, nil
}

func (t *Transport) register(b RegisterRequest) (*RegisterResponse, error) {
	var r RegisterResponse
	if err := t.do(nil, "POST", "/runner/register", b, &r, 35*time.Second); err != nil {
		return nil, err
	}
	return &r, nil
}

func (t *Transport) deregister() error {
	return t.do(nil, "POST", "/runner/deregister", nil, nil, 15*time.Second)
}

// gitCredential is POST /runner/git-credential: Orbit's GitHub App token for one workspace's repository
// (github_credential.go). Never logged.
func (t *Transport) gitCredential(ctx context.Context, request RunnerGitCredentialRequest) (*RunnerGitCredentialAnswer, error) {
	var answer RunnerGitCredentialAnswer
	if err := t.do(ctx, "POST", "/runner/git-credential", request, &answer, orbitGitCredentialTimeout); err != nil {
		return nil, err
	}
	return &answer, nil
}

func (t *Transport) heartbeat(b HeartbeatRequest) (*HeartbeatResponse, error) {
	timeout := 15 * time.Second
	if t.link != nil {
		t.link.supervising(b.SupervisedSessionIDs)
		// Over the link a beat waits for its answer as long as the gateway may take to give one (link_heartbeat.go).
		timeout = linkHeartbeatTimeout
	}
	var r HeartbeatResponse
	if err := t.do(nil, "POST", "/runner/heartbeat", b, &r, timeout); err != nil {
		return nil, err
	}
	if t.link != nil {
		t.link.afterHeartbeat(&r)
	}
	return &r, nil
}

func (t *Transport) me() (*MeResponse, error) {
	var r MeResponse
	if err := t.do(nil, "GET", "/runner/me", nil, &r, 10*time.Second); err != nil {
		return nil, err
	}
	return &r, nil
}

// fetchCallTimeout bounds one claim or inbox fetch, the wait for a connection included. A variable only so that tests
// can shorten it.
var fetchCallTimeout = 35 * time.Second

// claimSession is the session the control plane hands this runner, nil for none. It is asked once a hint says a session
// waits (link_hints.go), and nil is the hint not coming as well. ids is the claim loop's request id over the link
// (linkRequestIDs): a claim that got no answer goes again under it, as soon as the loop asks again.
//
// scope, when given, names the only sessions the claim may take (drainClaimScope); only a control
// plane that says it honours it (HeartbeatResponse.DrainScopedClaims) is sent one.
func (t *Transport) claimSession(ctx context.Context, ids *linkRequestIDs, scope ...string) (*ClaimedSession, error) {
	if t.link != nil {
		if due, err := t.link.gates.takeClaim(ctx, linkHintWait); !due {
			return nil, err
		}
	}
	var r ClaimedSession
	path := "/runner/sessions/claim"
	sentFullScope := false
	if len(scope) > 0 {
		path = linkWithQuery(path, "drainScope", strings.Join(scope, ","))
	} else if t.fullClaimScope != nil {
		// A full runner says which claims it can still start (sessionPool.claimScope), so that it is never handed one it
		// cannot: an empty scope takes only a Run now claim.
		if full, ok := t.fullClaimScope(); ok {
			path = linkWithQuery(path, "fullScope", strings.Join(full, ","))
			sentFullScope = true
		}
	}
	path = t.withResidentEngines(path)
	err := t.do(ids.with(ctx), "GET", path, nil, &r, fetchCallTimeout)
	ids.settle(err)
	if ids.kept() {
		t.link.gates.markClaim() // the question the claim asked is still open, which no hint may say
	}
	if err != nil {
		return nil, err
	}
	if r.SessionID == "" {
		if sentFullScope && t.fullClaimRefused != nil {
			t.fullClaimRefused() // the next slot to free asks again, without waiting for a heartbeat's HintState
		}
		return nil, nil
	}
	if t.link != nil {
		// One gate stands for every ClaimHint that came while it was due, so a claim that was handed a session asks
		// again: the queue may hold more, and only a claim answered with none says it does not.
		t.link.gates.markClaim()
	}
	return &r, nil
}

// waitForWake is true once the control plane has something this runner's heartbeat carries waiting for it (see
// runWakeLoop), false when nothing said so for a while. The wake is a CommandsHint, or a new connection, whose first
// heartbeat is owed at once; nothing is asked. Only the daemon waits for it, on the transport that has the link.
func (t *Transport) waitForWake(ctx context.Context) (bool, error) {
	return t.link.gates.takeWake(ctx, linkHintWait)
}

// reclaim lists every open session assigned to this runner so its lightweight
// supervisor and checkout survive a runner restart. Only entries whose status is
// RUNNING start active; other open states stay cold until a normal claim arrives.
//
// The snapshot is read in pages of reclaimPageSize sessions, in ascending id order, joined here into one: over the
// runner link an answer is at most one frame, 8 MiB, and on 2026-11-29 the whole snapshot of a runner holding 1692 open
// sessions was 8.4 MB, which the gateway refused to relay. A page that is still too large is asked for again in
// halves. A control plane that pages nothing answers the whole snapshot with no nextAfter, which ends the reading.
func (t *Transport) reclaim(ctx context.Context) (*ReclaimResponse, error) {
	return t.reclaimWhere(ctx, nil)
}

// reclaimWhere is reclaim of the open sessions whose status is one of statuses, every open session when there are none.
// A restart reads the RUNNING and PENDING rows before its claim loop opens and the rest in the background, and the
// check for a late claim reads the RUNNING rows alone: on 2026-11-29 the whole snapshot of 65,535 sessions took four
// minutes to read, and a restart read it twice before it could claim. A control plane older than the filter ignores it
// and answers every open session, so a caller judges each row's status itself as well.
func (t *Transport) reclaimWhere(ctx context.Context, statuses []string) (*ReclaimResponse, error) {
	base := t.withResidentEngines("/runner/sessions/reclaim")
	if len(statuses) > 0 {
		base = linkWithQuery(base, "status", strings.Join(statuses, ","))
	}
	return t.reclaimPages(ctx, base, nil)
}

// errReclaimUnfiltered is a reclaim read answered without the filter it asked for: a control plane older than the filter
// ignores the word and answers every open row (docs/design/runner-sync-at-scale.md §6), and during a rolling upgrade one
// page can come from such a replica. Nothing more of the read is read. Sending it again asks the same question, so it is
// never retried as a transport failure is; what to read instead is the caller's.
var errReclaimUnfiltered = errors.New("the control plane answered the reclaim without the filter it was asked for")

// reclaimNeeded reads the open sessions a supervisor is needed for (scope=needed): the startup reclaim of a runner that
// supervises by need. Every page must echo the scope; one that does not ends the read with errReclaimUnfiltered.
func (t *Transport) reclaimNeeded(ctx context.Context) (*ReclaimResponse, error) {
	base := linkWithQuery(t.withResidentEngines("/runner/sessions/reclaim"), "scope", reclaimScopeNeeded)
	return t.reclaimPages(ctx, base, func(page *ReclaimResponse) bool { return page.Scope == reclaimScopeNeeded })
}

// reclaimNamed reads exactly the named sessions (ids=), those still open and assigned to this runner: reclaimIDsMax of
// them a request, each request paged as the snapshot is, in public ids, which keep the request line short. The control
// plane echoes nothing for ids, so a row that was not named is what says it ignored the filter, and ends the read with
// errReclaimUnfiltered. No ids reads nothing.
func (t *Transport) reclaimNamed(ctx context.Context, ids []string) (*ReclaimResponse, error) {
	var all ReclaimResponse
	for start := 0; start < len(ids); start += reclaimIDsMax {
		chunk := ids[start:min(start+reclaimIDsMax, len(ids))]
		named := make(map[string]bool, len(chunk))
		spelled := make([]string, len(chunk))
		for k, id := range chunk {
			named[decodeSessionID(id)] = true
			spelled[k] = publicID(id)
		}
		base := linkWithQuery(t.withResidentEngines("/runner/sessions/reclaim"), "ids", strings.Join(spelled, ","))
		rec, err := t.reclaimPages(ctx, base, func(page *ReclaimResponse) bool {
			for _, row := range page.Sessions {
				if !named[decodeSessionID(row.SessionID)] {
					return false
				}
			}
			return true
		})
		if err != nil {
			return nil, err
		}
		all.Sessions = append(all.Sessions, rec.Sessions...)
	}
	return &all, nil
}

// reclaimScopeNeeded is the reclaim's scope=needed, and the echo a control plane that honours it answers with.
const reclaimScopeNeeded = "needed"

// reclaimIDsMax is the most sessions one ids= of the reclaim names: the control plane's RECLAIM_IDS_MAX.
const reclaimIDsMax = 200

// reclaimPages reads base in pages and joins them. honoured, if set, judges each page, and a page it refuses ends the
// read with errReclaimUnfiltered.
func (t *Transport) reclaimPages(ctx context.Context, base string, honoured func(*ReclaimResponse) bool) (*ReclaimResponse, error) {
	limit := reclaimPageSize
	var all ReclaimResponse
	after := ""
	for pages := 0; ; pages++ {
		if pages == reclaimMaxPages {
			return nil, reclaimRefused(fmt.Sprintf("the reclaim snapshot still names a next page after %d of them", pages))
		}
		path := linkWithQuery(base, "limit", strconv.Itoa(limit))
		if after != "" {
			path = linkWithQuery(path, "after", after)
		}
		var page ReclaimResponse
		err := t.do(ctx, "GET", path, nil, &page, 15*time.Second)
		if err != nil && limit > 1 && linkAnswerTooLarge(err) {
			limit /= 2
			continue
		}
		if err != nil {
			return nil, err
		}
		if honoured != nil && !honoured(&page) {
			return nil, errReclaimUnfiltered
		}
		all.Sessions = append(all.Sessions, page.Sessions...)
		all.Scope = page.Scope
		if page.NextAfter == "" {
			return &all, nil
		}
		if page.NextAfter == after {
			return nil, reclaimRefused("the reclaim page after " + after + " names itself as the next")
		}
		after = page.NextAfter
	}
}

// reclaimPageSize is how many sessions one page of the reclaim snapshot asks for: about 1 MB of a snapshot's ~5 KB a
// session, well inside the 8 MiB one link frame carries.
const reclaimPageSize = 200

// reclaimMaxPages bounds the pages of one snapshot: 200,000 sessions at reclaimPageSize, past anything one runner holds.
// A control plane that names next pages without end is refused rather than followed.
const reclaimMaxPages = 1000

// reclaimRefused is a snapshot the reading will not follow. It is permanent: a bare error reads as a network failure,
// which reclaimSessions retries forever without a word, and asking again asks the same broken question.
func reclaimRefused(why string) error {
	return &transportHTTPError{method: "GET", path: "/runner/sessions/reclaim", permanent: true, explained: why}
}

// withResidentEngines is path naming the sessions whose engine runs in this process now (residentEngines), so the
// control plane does not record a claim's mode over the mode such an engine reported. Nothing is added when there are
// none; an older control plane ignores the parameter.
func (t *Transport) withResidentEngines(path string) string {
	if t.residentEngines == nil {
		return path
	}
	if ids := t.residentEngines(); len(ids) > 0 {
		return linkWithQuery(path, "residentEngines", strings.Join(ids, ","))
	}
	return path
}

// pinSessionSource reports this machine's resolution and receives what is frozen (§6.3 step 3).
//
// The answer is authoritative even when this runner lost the compare-and-set: a loser is handed the
// winner's pin, because a worktree already stands on it and one session may only have one baseline
// (SR30). The caller therefore uses the RESPONSE's BaseSha, never the SHA it computed.
func (t *Transport) pinSessionSource(ctx context.Context, sessionID string, req SourcePinRequest) (*SourcePinResponse, error) {
	var r SourcePinResponse
	path := "/runner/sessions/" + sessionID + "/source/pin"
	if err := t.do(ctx, "POST", path, req, &r, 30*time.Second); err != nil {
		return nil, err
	}
	return &r, nil
}

// postEvents posts a batch of a session's events as a request of its own, on a transport with no link: the session
// loops' unit tests run on one. The daemon's session supervisors hand their events to their streams on the runner link
// (session.go, link_events.go).
func (t *Transport) postEvents(ctx context.Context, sessionID string, batch RunEventBatch) error {
	batch.LeaseOwner = t.leaseOwner
	return t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/events", batch, nil, 35*time.Second)
}

// finalizeRun finalizes the current run server-side and reports back whether the isolated worktree
// checkout should be kept (resumable end) or removed (the session is Completed/in Trash).
// This runner lifecycle endpoint is intentionally distinct from completeSession below, which is
// the user-facing action that moves a Session to Completed.
// Defaults to keep on any transport error, so an unreachable server never destroys a checkout.
func (t *Transport) finalizeRun(ctx context.Context, sessionID string, b RunFinalizeRequest) (bool, error) {
	var r RunFinalizeResponse
	b.LeaseOwner = t.leaseOwner
	b = scrubRunFinalize(b, sessionID)
	path := "/runner/sessions/" + sessionID + "/finalize"
	// The finalize carries the run's last worktree state: no sample scanned before it is newer.
	worktreeReports.reported(sessionID)
	if err := t.do(ctx, "POST", path, b, &r, 35*time.Second); err != nil {
		return true, err
	}
	return r.KeepCheckout, nil
}

// worktreesRemovable asks the control plane which of the given session ids (leftover worktree
// checkouts) may be garbage-collected. Ids absent from the reply belong to still-resumable
// sessions and must be kept.
func (t *Transport) worktreesRemovable(ids []string) ([]string, error) {
	r, err := t.worktreesJudgement(ids)
	if err != nil {
		return nil, err
	}
	return r.Removable, nil
}

// worktreesJudgement is the whole answer both halves of a sweep read: which checkouts no longer
// have a use, and which sessions are at rest here.
func (t *Transport) worktreesJudgement(ids []string) (WorktreesRemovableResponse, error) {
	var r WorktreesRemovableResponse
	if len(ids) == 0 {
		return r, nil
	}
	err := t.do(nil, "POST", "/runner/sessions/worktrees-removable",
		map[string][]string{"ids": ids}, &r, 15*time.Second)
	return r, err
}

// inbox fetches the next user turn of an interactive session; returns nil when there is none
// (turnId == ""). Every session loop fetches through its inboxPoller (inbox_poller.go), which decides when.
//
// `acceptsSteer` says this binary knows the `steer` kind — a message written into the turn
// already running. It is a property of the runner, not of the session: every session loop
// here either folds a steer into the running turn (claude) or refuses it where the sender
// can see it (refuseUnsupportedSteer). A runner that predates the kind sends no such flag
// and is handed no steer, so the message waits and becomes an ordinary turn when the
// running one ends, instead of being leased by a poller with no case for it.
func (t *Transport) inbox(ctx context.Context, sessionID, leaseGeneration string) (*RunInboxResponse, error) {
	var r RunInboxResponse
	path := "/runner/sessions/" + sessionID + "/inbox?acceptsSteer=1"
	if leaseGeneration != "" {
		path += "&leaseGeneration=" + url.QueryEscape(leaseGeneration)
	}
	// While the pool drains for an update the control plane hands this fetch no new message, shell or reload, and
	// still hands it every control turn. A control plane that predates the field ignores it, and the runner's own
	// hold (heldForUpdate, and the poller's wait for a held turn's permit) is the backstop.
	if t.draining != nil && t.draining() {
		path += "&draining=1"
	}
	if err := t.do(ctx, "GET", path, nil, &r, fetchCallTimeout); err != nil {
		return nil, err
	}
	if r.TurnID == "" {
		return nil, nil
	}
	// The end of a coordinator handing over leaves the session's background work running; noted before any loop
	// acts on the turn, whichever engine's loop that is (session_keep_work.go).
	if r.Kind == "end" && keepBackgroundWorkRequested(r.Content) {
		markSessionKeepsWork(sessionID)
	}
	r.Content = withExternalSenderBlock(r.Kind, r.Content, r.ExternalSender)
	return &r, nil
}

const (
	idempotentRetryInitialDelay = 100 * time.Millisecond
	idempotentRetryMaxDelay     = 2 * time.Second
)

// retryIdempotent keeps retrying an idempotent control-plane operation until it
// succeeds or its owner goes away. A capped backoff avoids both losing a
// committed response and hammering an unavailable server.
func retryIdempotent(ctx context.Context, op func(context.Context) error) error {
	return retryIdempotentWhile(ctx, op, func(error) bool { return true })
}

func retryIdempotentWhile(
	ctx context.Context,
	op func(context.Context) error,
	shouldRetry func(error) bool,
) error {
	if ctx == nil {
		ctx = context.Background()
	}
	delay := idempotentRetryInitialDelay
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := op(ctx); err == nil {
			return nil
		} else if !shouldRetry(err) {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}

		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-ctx.Done():
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			return ctx.Err()
		}
		if delay < idempotentRetryMaxDelay {
			delay *= 2
			if delay > idempotentRetryMaxDelay {
				delay = idempotentRetryMaxDelay
			}
		}
	}
}

type takeoverResponse struct {
	Status string `json:"status"`
	// Only a same-workspace machine switch asks the releasing runner to publish code.
	MoveSyncID string `json:"moveSyncId,omitempty"`
}

// takeoverTurnLeases revokes the process identity observed in a claim/reclaim snapshot.
// expectedLeaseOwner is a CAS predecessor; empty means the session has never had a modern owner.
func (t *Transport) takeoverTurnLeases(ctx context.Context, sessionID, expectedLeaseOwner string) (takeoverResponse, error) {
	body := map[string]interface{}{
		"leaseOwner":         t.leaseOwner,
		"expectedLeaseOwner": nil,
	}
	if expectedLeaseOwner != "" {
		body["expectedLeaseOwner"] = expectedLeaseOwner
	}
	var response takeoverResponse
	err := t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/takeover-leases", body, &response, 15*time.Second)
	return response, err
}

func retryTakeoverTurnLeases(ctx context.Context, takeover func(context.Context) error) error {
	failing := newPersistentFailure("reclaim", "POST /runner/sessions/{id}/takeover-leases")
	return retryIdempotentWhile(ctx, takeover, func(err error) bool {
		retry := isRetryableTransportError(err)
		if retry {
			failing.note(err)
		}
		return retry
	})
}

// takeoverBatchMax is the most sessions one batch takeover names: the control plane's
// BATCH_TAKEOVER_TURN_LEASES_MAX.
const takeoverBatchMax = 500

// errTakeoverBatchUnsupported is a batch takeover refused for want of the route: a control plane older
// than it. Nothing was taken over; the caller takes the same sessions over one request at a time.
var errTakeoverBatchUnsupported = errors.New("the control plane has no batch takeover")

// takeoverRow is one session's answer to a batch takeover: the status the single takeover answers
// with, or the refusal it would have answered with, as the *transportHTTPError that call returns.
type takeoverRow struct {
	status string
	err    error
}

// takeoverBatchSize is how many sessions a reclaim phase takes over per request: takeoverBatchMax, or
// one once the control plane has said it has no batch takeover.
func (t *Transport) takeoverBatchSize() int {
	if t.noTakeoverBatch.Load() {
		return 1
	}
	return takeoverBatchMax
}

// takeoverTurnLeasesBatch is takeoverTurnLeases for every one of jobs in one request
// (POST /runner/sessions/takeover-leases), each against its own snapshot owner. It answers a row
// per job, in the jobs' order, or errTakeoverBatchUnsupported when the route is not there.
func (t *Transport) takeoverTurnLeasesBatch(ctx context.Context, jobs []*ClaimedSession) ([]takeoverRow, error) {
	type row struct {
		SessionID          string  `json:"sessionId"`
		ExpectedLeaseOwner *string `json:"expectedLeaseOwner"`
	}
	rows := make([]row, len(jobs))
	for i, job := range jobs {
		rows[i] = row{SessionID: job.SessionID}
		if job.LeaseOwner != "" {
			owner := job.LeaseOwner
			rows[i].ExpectedLeaseOwner = &owner
		}
	}
	var response struct {
		Results []struct {
			SessionID string `json:"sessionId"`
			Status    string `json:"status"`
			Error     *struct {
				StatusCode int    `json:"statusCode"`
				Message    string `json:"message"`
				Code       string `json:"code"`
			} `json:"error"`
		} `json:"results"`
	}
	err := t.do(ctx, "POST", "/runner/sessions/takeover-leases",
		map[string]interface{}{"leaseOwner": t.leaseOwner, "sessions": rows}, &response, 30*time.Second)
	if isTransportHTTPStatus(err, http.StatusNotFound) || isTransportHTTPStatus(err, http.StatusMethodNotAllowed) {
		t.noTakeoverBatch.Store(true)
		return nil, errTakeoverBatchUnsupported
	}
	if err != nil {
		return nil, err
	}
	// An answer this build cannot line up with what it asked is taken as no batch takeover at all: the
	// sessions are taken over one at a time, which is safe whatever the batch did, since a session
	// already taken over by this process answers its own takeover with its status.
	if len(response.Results) != len(jobs) {
		logln(fmt.Sprintf("reclaim: batch takeover answered %d rows for %d sessions; taking them over one at a time", len(response.Results), len(jobs)))
		t.noTakeoverBatch.Store(true)
		return nil, errTakeoverBatchUnsupported
	}
	out := make([]takeoverRow, len(jobs))
	for i, r := range response.Results {
		if !strings.EqualFold(r.SessionID, jobs[i].SessionID) {
			logln(fmt.Sprintf("reclaim: batch takeover answered row %d for %s, not %s; taking them over one at a time", i, r.SessionID, jobs[i].SessionID))
			t.noTakeoverBatch.Store(true)
			return nil, errTakeoverBatchUnsupported
		}
		if r.Error != nil {
			body, _ := json.Marshal(map[string]interface{}{"statusCode": r.Error.StatusCode, "message": r.Error.Message, "code": r.Error.Code})
			out[i].err = &transportHTTPError{
				method: "POST", path: "/runner/sessions/" + jobs[i].SessionID + "/takeover-leases",
				statusCode: r.Error.StatusCode, body: string(body),
			}
			continue
		}
		out[i].status = r.Status
	}
	return out, nil
}

// takeoverClaimedSessions is takeoverClaimedSession for many sessions in one request, retried whole as
// that one is. A row taken over has its job's lease owner moved to this process; a refused row keeps
// its own. errTakeoverBatchUnsupported says to take the same sessions over one at a time instead.
func takeoverClaimedSessions(ctx context.Context, t *Transport, jobs []*ClaimedSession) ([]takeoverRow, error) {
	if t.noTakeoverBatch.Load() {
		return nil, errTakeoverBatchUnsupported
	}
	var rows []takeoverRow
	failing := newPersistentFailure("reclaim", "POST /runner/sessions/takeover-leases")
	err := retryIdempotentWhile(ctx, func(attemptCtx context.Context) error {
		var err error
		rows, err = t.takeoverTurnLeasesBatch(attemptCtx, jobs)
		return err
	}, func(err error) bool {
		retry := !errors.Is(err, errTakeoverBatchUnsupported) && isRetryableTransportError(err)
		if retry {
			failing.note(err)
		}
		return retry
	})
	if err != nil {
		return nil, err
	}
	for i, row := range rows {
		if row.err == nil {
			jobs[i].LeaseOwner = t.leaseOwner
		}
	}
	return rows, nil
}

// takeoverChunk takes jobs over in one batch request, or — against a control plane without the batch
// takeover, which a reclaim phase then asks for one job at a time — with the single takeover, its
// refusal as the job's row. Any other failure of the request is returned as the reclaim's.
func takeoverChunk(ctx context.Context, t *Transport, jobs []*ClaimedSession) ([]takeoverRow, error) {
	if len(jobs) == 1 && t.noTakeoverBatch.Load() {
		status, err := takeoverClaimedSession(ctx, t, jobs[0])
		return []takeoverRow{{status: status, err: err}}, nil
	}
	return takeoverClaimedSessions(ctx, t, jobs)
}

// takeoverClaimedSession always confirms even a matching snapshot owner with the server.
// A claim/reclaim response can be stale by the time this process handles it, so a local
// equality check cannot substitute for the Session row lock in takeover-leases.
func takeoverClaimedSession(ctx context.Context, t *Transport, job *ClaimedSession) (string, error) {
	var response takeoverResponse
	err := retryTakeoverTurnLeases(ctx, func(attemptCtx context.Context) error {
		var err error
		response, err = t.takeoverTurnLeases(attemptCtx, job.SessionID, job.LeaseOwner)
		return err
	})
	if err == nil {
		job.LeaseOwner = t.leaseOwner
	}
	return response.Status, err
}

// turnCompleteShellOutputCap is how much of a shell turn's output, its end, goes with the turn's completion. The whole
// of it is the transcript's: the control plane keeps the last 16 KiB of an acceptance command's, for its round's record,
// and reads nothing more. Sent whole, an output of some 8 MB made the completion more than the link carries in one call,
// so an acceptance command that had passed was never settled and was handed out and run again without end.
const turnCompleteShellOutputCap = 64 << 10

func (t *Transport) turnComplete(ctx context.Context, sessionID string, b TurnCompleteRequest) (string, error) {
	var r TurnCompleteResponse
	b.LeaseOwner = t.leaseOwner
	// A turn that ends while the pool drains for an update keeps no slot for a follow-up (§7.3): the control plane
	// answers PENDING, and the permit is parked below rather than held for the update. An older control plane ignores
	// the field and answers RUNNING, which the hold (holdFollowUpForUpdate) still covers.
	b.Draining = t.draining != nil && t.draining()
	// Every path a completion is sent by, a kept one an earlier process journaled included (secret_wire.go).
	b = scrubTurnComplete(b, sessionID)
	// Cut after the scrub, so that no held value is cut in two and missed by it.
	if b.ShellOutput != nil && len(*b.ShellOutput) > turnCompleteShellOutputCap {
		tail := string(cappedUTF8Tail([]byte(*b.ShellOutput), turnCompleteShellOutputCap))
		b.ShellOutput = &tail
	}
	// What this completion reports of the worktree is newer than any heartbeat sample scanned before
	// now (worktreeReportClock). Recorded before the send: one still in flight already outranks them.
	worktreeReports.reported(sessionID)
	send := func() error {
		return retryIdempotentWhile(ctx, func(attemptCtx context.Context) error {
			r = TurnCompleteResponse{}
			return t.do(attemptCtx, "POST", "/runner/sessions/"+sessionID+"/turn-complete", b, &r, 35*time.Second)
		}, isRetryableTransportError)
	}
	err := send()
	if b.ShellOutput != nil && isTransportHTTPStatus(err, http.StatusRequestEntityTooLarge) {
		// The exit code is what settles the turn, and the output only illustrates it.
		logln("the completion of shell turn", b.TurnID, "of", sessionID, "is too large; sending it without its output:", err)
		b.ShellOutput = nil
		err = send()
	}
	if err != nil {
		return "", err
	}
	if t.link != nil {
		t.link.turnDone(sessionID, b.TurnID)
	}
	status := r.Status
	if status == "" {
		status = r.SessionStatus
	}
	if status == "" {
		// Backward compatibility: before active-turn permits the server always
		// parked a successful ack and returned only {ok:true}.
		status = stAwaitingInput
	}
	return status, nil
}

// turnSuggestion asks the control plane for its guess at the person's next message after a
// turn an engine without native suggestions finished (docs/prompt-suggestions-design.md §8
// P2). One shot, deliberately not retried: the guess is worth something only while the person
// is still looking at the answer it was predicted from, and the next turn asks again.
func (t *Transport) turnSuggestion(ctx context.Context, sessionID, turnID string) (string, bool) {
	var r struct {
		Suggestion string `json:"suggestion"`
	}
	err := t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/turns/"+turnID+"/suggestion", map[string]string{}, &r, 40*time.Second)
	if err != nil {
		return "", false
	}
	text := strings.TrimSpace(r.Suggestion)
	if text == "" || utf8.RuneCountInString(text) > maxPromptSuggestionRunes {
		return "", false
	}
	return text, true
}

// releaseTurnLeases expires any inbox leases held by an engine that was
// silently recycled. The next cold process may then pull the turn immediately
// instead of waiting for the normal lease deadline.
func (t *Transport) releaseTurnLeases(ctx context.Context, sessionID, leaseGeneration string) error {
	body := map[string]string{"leaseOwner": t.leaseOwner}
	if leaseGeneration != "" {
		body["leaseGeneration"] = leaseGeneration
	}
	return t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/release-leases", body, nil, 15*time.Second)
}

// returnFullSlot gives back the claim of a session this full runner cannot start (POST
// /runner/sessions/:id/return-slot, reason runner_full): the control plane puts the session back in its queue, where it
// reads queued behind a full runner, unless a turn was already handed out under the claim. The answer is the session's
// status after it, and whether the slot was given back.
func (t *Transport) returnFullSlot(ctx context.Context, sessionID string) (string, bool, error) {
	var r struct {
		Status   string `json:"status"`
		Returned bool   `json:"returned"`
	}
	err := t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/return-slot",
		map[string]string{"leaseOwner": t.leaseOwner, "reason": returnSlotReasonRunnerFull}, &r, 15*time.Second)
	return r.Status, r.Returned, err
}

// returnSlotReasonRunnerFull is the reason a full runner gives back a claim for (returnFullSlot).
const returnSlotReasonRunnerFull = "runner_full"

// returnSlot gives back the slot this process holds for a session under which no turn runs, while its pool drains
// for an update (POST /runner/sessions/:id/return-slot, docs/runner-update-drain-design.md §7.3). The answer is the
// session's status after it: PENDING or AWAITING_INPUT when the slot was given back (or the session no longer held
// one), RUNNING when a turn in flight keeps it.
func (t *Transport) returnSlot(ctx context.Context, sessionID string) (string, error) {
	var r struct {
		Status string `json:"status"`
	}
	err := t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/return-slot", map[string]string{"leaseOwner": t.leaseOwner}, &r, 15*time.Second)
	return r.Status, err
}

// activateTurnLeases makes a freshly reserved process generation the only inbox consumer.
// The server accepts an idempotent retry for the same generation and rejects a different
// generation until its predecessor has been released.
// activateTurnLeases makes this engine generation the session's sole inbox consumer, and returns
// what the generation it replaces left behind: mid-turn messages that were leased by a process
// which then died. The control plane cannot answer for those itself — a steer's whole outcome is
// reported on the session's event stream, which only a live runner writes to — so it hands them
// over here, to the one process that has both a stream and a reason to be looking.
func (t *Transport) activateTurnLeases(ctx context.Context, sessionID, leaseGeneration string) (ActivateTurnLeasesResponse, error) {
	body := map[string]string{"leaseGeneration": leaseGeneration, "leaseOwner": t.leaseOwner}
	var out ActivateTurnLeasesResponse
	err := t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/activate-leases", body, &out, 15*time.Second)
	return out, err
}

// retryReleaseTurnLeases is kept separate from process spawning so the ordering
// guarantee (reset succeeds before a replacement engine exists) is easy to test.
func retryReleaseTurnLeases(ctx context.Context, release func(context.Context) error) error {
	return retryIdempotentWhile(ctx, release, isRetryableTransportError)
}

func retryActivateTurnLeases(ctx context.Context, activate func(context.Context) error) error {
	return retryIdempotentWhile(ctx, activate, isRetryableTransportError)
}

// mergeResult reports the outcome of a heartbeat-delivered MergeCommand back to the server.
func (t *Transport) mergeResult(sessionID string, b MergeResultRequest) error {
	return t.do(nil, "POST", "/runner/sessions/"+sessionID+"/merge-result", b, nil, 15*time.Second)
}

// integrationJobProgress renews a claimed job's lease and records the step it reached, and answers
// what the control plane said (§2.2 J-T4). The answer is the stop signal in the other direction:
// cancelRequested is a stop request, and a 409 or 404 is a claim that is no longer this process's.
// A legacy claim's calls are best effort and ignore both, as they always have.
func (t *Transport) integrationJobProgress(ctx context.Context, jobID string, b IntegrationJobProgressRequest) (*IntegrationJobProgressResponse, error) {
	var out IntegrationJobProgressResponse
	if err := t.do(ctx, "POST", "/runner/integration-jobs/"+jobID+"/progress", b, &out, 15*time.Second); err != nil {
		return nil, err
	}
	return &out, nil
}

// integrationJobOutput uploads one chunk of a running check's output (contract §2.2 J-T4's output
// route, §2.9 LS2). The answer matters only when it is a refusal: a 409 STALE_CLAIM / ALREADY_FINAL
// or a 404 says the claim can never be written into again, and the uploader stops sending.
func (t *Transport) integrationJobOutput(ctx context.Context, jobID string, b IntegrationJobOutputRequest) error {
	var out IntegrationJobOutputResponse
	return t.do(ctx, "POST", "/runner/integration-jobs/"+jobID+"/output", b, &out, 15*time.Second)
}

// integrationJobFastCarryAttest has the control plane record the candidate a LAND_CANDIDATE carried onto its moved
// target (landing_fast_carry.go). Asked again with the same carry it answers the same, and a 409 is a refusal: the claim
// moved on, or the candidate may not be carried any more.
func (t *Transport) integrationJobFastCarryAttest(ctx context.Context, jobID string, b IntegrationFastCarryAttestRequest) error {
	return t.do(ctx, "POST", "/runner/integration-jobs/"+jobID+"/fast-carry-attest", b, nil, 15*time.Second)
}

// integrationJobRelease hands a claimed job back (contract §2.2 J-T11): released, it is queued for the
// next heartbeat that asks for work. A 409 is a claim that had already moved on or a job already
// written down; a 200 that did not release says what the job ended as instead.
func (t *Transport) integrationJobRelease(ctx context.Context, jobID string, b IntegrationJobReleaseRequest) (*IntegrationJobReleaseResponse, error) {
	var out IntegrationJobReleaseResponse
	if err := t.do(ctx, "POST", "/runner/integration-jobs/"+jobID+"/release", b, &out, 15*time.Second); err != nil {
		return nil, err
	}
	return &out, nil
}

// integrationJobResult reports what a claimed job came to. The answer says whether the control
// plane took it; a 409 means this process's claim had already moved on and it must stop. It takes a
// context because the report is retried until it is settled (integration_result_spool.go): a runner
// that is stopping abandons the send it is in, and the copy that waits on disk is sent by the next one.
func (t *Transport) integrationJobResult(ctx context.Context, jobID string, b IntegrationJobResultRequest) (*IntegrationJobResultResponse, error) {
	var out IntegrationJobResultResponse
	if err := t.do(ctx, "POST", "/runner/integration-jobs/"+jobID+"/result", b, &out, 30*time.Second); err != nil {
		return nil, err
	}
	return &out, nil
}

// wikiRepoOpProgress renews a claimed repository operation's lease. A 409 means this process's claim
// had already moved on and it must stop working on the operation.
func (t *Transport) wikiRepoOpProgress(opID string, b WikiRepoOpProgressRequest) error {
	return t.do(nil, "POST", "/runner/wiki/repo-ops/"+opID+"/progress", b, nil, 15*time.Second)
}

// wikiRepoOpFragment uploads one piece of a snapshot too large for one request body. Idempotent by its
// ordinal, so a piece that has to be sent again is the same piece. Deliberately no caller's context: a
// send goes out while the runner is stopping too, and only this route's own timeout bounds it
// (wiki_repo_op_retry.go).
func (t *Transport) wikiRepoOpFragment(opID string, b WikiRepoOpFragmentRequest) (*WikiRepoOpFragmentResponse, error) {
	var out WikiRepoOpFragmentResponse
	if err := t.do(nil, "POST", "/runner/wiki/repo-ops/"+opID+"/fragments", b, &out, 60*time.Second); err != nil {
		return nil, err
	}
	return &out, nil
}

// wikiRepoOpResult reports what a claimed repository operation came to. The answer says whether the
// control plane took it; a 409 means this process's claim had already moved on. The fragment route's
// no-context rule is this one's too, for the same reason.
func (t *Transport) wikiRepoOpResult(opID string, b WikiRepoOpResultRequest) (*WikiRepoOpResultResponse, error) {
	var out WikiRepoOpResultResponse
	if err := t.do(nil, "POST", "/runner/wiki/repo-ops/"+opID+"/result", b, &out, wikiRepoOpResultTimeout); err != nil {
		return nil, err
	}
	return &out, nil
}

// importResult settles a session's pending transcript import; the receipt says whether the
// ok applied (a retried ok after a lost reply applies nothing) or the session went to Trash.
func (t *Transport) importResult(sessionID string, b ImportResultRequest) (*ImportResultResponse, error) {
	b.LeaseOwner = t.leaseOwner
	var out ImportResultResponse
	if err := t.do(nil, "POST", "/runner/sessions/"+sessionID+"/import-result", b, &out, 15*time.Second); err != nil {
		return nil, err
	}
	return &out, nil
}

// sessionNaming reports the title an engine gave its session. Cosmetic and one-shot: a failure is
// the caller's to log, and the session keeps the title it has.
func (t *Transport) sessionNaming(sessionID string, b SessionNamingRequest) error {
	return t.do(nil, "POST", "/runner/sessions/"+sessionID+"/naming", b, nil, 15*time.Second)
}

// cursorKeyCheck reports what `agent models` answered when asked with the Cursor API key a session was
// dispatched with (cursor_launch.go checkCursorSessionKey), which the control plane keeps on the key. The
// key goes by its fingerprint only.
func (t *Transport) cursorKeyCheck(sessionID string, b CursorKeyCheckReport) error {
	return t.do(nil, "POST", "/runner/sessions/"+sessionID+"/cursor-key-check", b, nil, 15*time.Second)
}

// cursorKeyCheckResult answers a heartbeat-delivered CursorKeyCheckCommand: what Cursor said of the key,
// by the check it answers and the key's fingerprint.
func (t *Transport) cursorKeyCheckResult(b CursorKeyCheckResult) error {
	return t.do(nil, "POST", "/runner/cursor-key-check-result", b, nil, 15*time.Second)
}

// claudeHistoryResult answers a heartbeat-delivered ClaudeHistoryCommand: what Claude Code
// conversations this machine holds for that directory. The path is echoed inside the body, so a
// late answer about a directory the user has since retyped can be recognised and dropped.
func (t *Transport) claudeHistoryResult(b RunnerClaudeHistoryResult) error {
	return t.do(nil, "POST", "/runner/claude-history-result", b, nil, 15*time.Second)
}

// dirProbeResult answers a heartbeat-delivered DirProbeCommand: what is at that path on this machine,
// under the path as it was asked, so an answer about a path since retyped is dropped.
func (t *Transport) dirProbeResult(b RunnerDirProbeResult) error {
	return t.do(nil, "POST", "/runner/dir-probe-result", b, nil, 15*time.Second)
}

// guideProbeResult answers a heartbeat-delivered GuideProbeCommand: the checks it asked for, redacted here
// (guide_probe.go), under the collection's id.
func (t *Transport) guideProbeResult(b RunnerGuideProbeResult) error {
	return t.do(nil, "POST", "/runner/guide-probe-result", b, nil, 15*time.Second)
}

// loginResult reports one step of the browser-less sign-in relay: the URL to approve, then
// whether this machine ended up signed in.
func (t *Transport) loginResult(b LoginResultRequest) error {
	return t.do(nil, "POST", "/runner/login-result", b, nil, 15*time.Second)
}

// cloudBrowserSignInResult answers on another runner's sign-in finished in this runner's browser (login_cloud_browser.go).
func (t *Transport) cloudBrowserSignInResult(b CloudBrowserSignInResult) error {
	return t.do(nil, "POST", "/runner/browser/sign-in-result", b, nil, 15*time.Second)
}

// claudeAccountSwapResult reports where a heartbeat-delivered Claude account swap stands
// (claude-account-swap/v1).
func (t *Transport) claudeAccountSwapResult(b ClaudeAccountSwapResult) error {
	return t.do(nil, "POST", "/runner/claude-account-swap-result", b, nil, 15*time.Second)
}

// codexAccountRemoveResult reports what a heartbeat-delivered account removal came to, on the route
// a control plane older than accounts-per-engine reads — the one that handed the request over.
func (t *Transport) codexAccountRemoveResult(b AccountRemoveResultRequest) error {
	return t.do(nil, "POST", "/runner/codex-account-remove-result", b, nil, 15*time.Second)
}

// accountRemoveResult reports one on the engine-tagged route: the same body, with the engine named.
func (t *Transport) accountRemoveResult(b AccountRemoveResultRequest) error {
	return t.do(nil, "POST", "/runner/account-remove-result", b, nil, 15*time.Second)
}

// installResult reports one step of a browser-requested engine install: the command being run,
// then whether it worked.
func (t *Transport) installResult(b InstallResultRequest) error {
	return t.do(nil, "POST", "/runner/install-result", b, nil, 15*time.Second)
}

// repoCleanupResult reports whether a heartbeat-delivered checkout repair worked, and where the
// content it was holding was saved.
func (t *Transport) repoCleanupResult(b RepoCleanupResultRequest) error {
	return t.do(nil, "POST", "/runner/repo-cleanup-result", b, nil, 15*time.Second)
}

func (t *Transport) worktreeReclaimResult(b WorktreeReclaimResult) error {
	return t.do(nil, "POST", "/runner/worktree-reclaim-result", b, nil, 30*time.Second)
}

// mainCheckoutSnapshot answers a heartbeat-delivered main checkout read (contract §10.2).
func (t *Transport) mainCheckoutSnapshot(id string, b MainCheckoutSnapshotAnswer) error {
	return t.do(nil, "POST", "/runner/main-checkout/"+url.PathEscape(id)+"/snapshot", b, nil, 15*time.Second)
}

// mainCheckoutResult reports how a heartbeat-delivered main checkout action went (contract §10.2).
func (t *Transport) mainCheckoutResult(id string, b MainCheckoutActionResult) error {
	return t.do(nil, "POST", "/runner/main-checkout/"+url.PathEscape(id)+"/result", b, nil, 15*time.Second)
}

// commitResult reports the outcome of a heartbeat-delivered CommitCommand back to the server.
func (t *Transport) commitResult(sessionID string, b CommitResultRequest) error {
	return t.do(nil, "POST", "/runner/sessions/"+sessionID+"/commit-result", b, nil, 15*time.Second)
}

// codexRateLimitResetResult posts one Codex rate-limit reset result, already encoded, and returns the
// control plane's receipt. A refusal (400/404/409 with a result rejection code) comes back as
// *codexResetResultRefused, and a 2xx answer that is not a receipt as *codexResetReceiptInvalid; any
// other failure is the transport's own error.
func (t *Transport) codexRateLimitResetResult(ctx context.Context, body []byte) (CodexRateLimitResetResultResponse, error) {
	var answer json.RawMessage
	if err := t.do(ctx, "POST", codexResetResultPath, json.RawMessage(body), &answer, 30*time.Second); err != nil {
		var httpErr *transportHTTPError
		if errors.As(err, &httpErr) && (httpErr.statusCode == http.StatusBadRequest ||
			httpErr.statusCode == http.StatusNotFound || httpErr.statusCode == http.StatusConflict) {
			if refusal, decodeErr := decodeCodexResetWire([]byte(httpErr.body), codexResetResultRefusalViolations); decodeErr == nil {
				return CodexRateLimitResetResultResponse{}, &codexResetResultRefused{code: refusal.Code}
			}
		}
		return CodexRateLimitResetResultResponse{}, err
	}
	receipt, err := decodeCodexResetWire([]byte(answer), codexResetResultResponseViolations)
	if err != nil {
		return CodexRateLimitResetResultResponse{}, &codexResetReceiptInvalid{err: err}
	}
	return receipt, nil
}

func (t *Transport) artifactResult(sessionID string, b ArtifactResultRequest) error {
	return t.do(nil, "POST", "/runner/sessions/"+sessionID+"/artifacts/result", b, nil, 15*time.Second)
}

// diffResult pushes a freshly recomputed live worktree diff to the server: in response to an inbox
// 'diff' refresh request (the web opened a file whose stored patch lagged), and when a turn the
// engine ran on its own ends, which has no /turn-complete to carry it.
func (t *Transport) diffResult(sessionID string, b DiffResultRequest) error {
	return t.diffResultContext(nil, sessionID, b)
}

func (t *Transport) diffResultContext(ctx context.Context, sessionID string, b DiffResultRequest) error {
	worktreeReports.reported(sessionID)
	return t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/diff", b, nil, 35*time.Second)
}

// fetchAttachment GETs one image's raw bytes (runner-scoped, by session+attachment id),
// for the inbox poller to base64-encode into a claude `image` content block. Returns the
// raw body — not JSON — so it bypasses `do`.
func (t *Transport) fetchAttachment(ctx context.Context, sessionID, attID string) ([]byte, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	url := t.baseURL + "/api/runner/sessions/" + sessionID + "/attachments/" + attID
	req, err := http.NewRequestWithContext(cctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	if t.token != "" {
		req.Header.Set("authorization", "Bearer "+t.token)
		setManagedInstanceHeaders(req.Header)
		t.setCaller(req.Header)
	}
	resp, err := t.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("GET attachment %s -> %d %s", attID, resp.StatusCode, string(data))
	}
	return data, nil
}

const maxSessionAttachmentBytes = 25 << 20

var errAttachmentTooLarge = errors.New("File exceeds the 25 MiB limit")

func (t *Transport) uploadSessionAttachmentFile(ctx context.Context, sessionID string, file *os.File, mimeType, filename string) (id string, err error) {
	return t.uploadSessionAttachmentFileWithin(ctx, 35*time.Second, sessionID, file, mimeType, filename)
}

// uploadSessionAttachmentFileWithin is uploadSessionAttachmentFile with the time the request may take.
func (t *Transport) uploadSessionAttachmentFileWithin(ctx context.Context, timeout time.Duration, sessionID string, file *os.File, mimeType, filename string) (id string, err error) {
	noteTransportAttempt()
	defer func() { noteTransportResult(http.MethodPost, err) }()
	return t.uploadSessionAttachmentFileOnce(ctx, timeout, sessionID, file, mimeType, filename)
}

func (t *Transport) uploadSessionAttachmentFileOnce(ctx context.Context, timeout time.Duration, sessionID string, file *os.File, mimeType, filename string) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() == 0 {
		return "", errors.New("File is empty or is not a regular file")
	}
	if info.Size() > maxSessionAttachmentBytes {
		return "", errAttachmentTooLarge
	}
	// Every door that sends a file's bytes comes through here or uploadFile: none sends one holding an
	// owner-request secret (local_file.go).
	if err := refuseFileHoldingSecret(file, file.Name()); err != nil {
		return "", err
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, escapeMultipartFilename(filename)))
	if mimeType != "" {
		header.Set("Content-Type", mimeType)
	}
	part, err := writer.CreatePart(header)
	if err != nil {
		return "", err
	}
	// The file may grow after Stat; read at most one byte beyond the upload limit.
	n, err := io.Copy(part, io.LimitReader(file, maxSessionAttachmentBytes+1))
	if err != nil {
		return "", err
	}
	if n > maxSessionAttachmentBytes {
		return "", errAttachmentTooLarge
	}
	if n == 0 {
		return "", errors.New("File is empty")
	}
	if err := writer.Close(); err != nil {
		return "", err
	}

	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, "POST", t.baseURL+"/api/runner/sessions/"+sessionID+"/attachments", &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("content-type", writer.FormDataContentType())
	if t.token != "" {
		req.Header.Set("authorization", "Bearer "+t.token)
		setManagedInstanceHeaders(req.Header)
		t.setCaller(req.Header)
	}
	resp, err := t.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("POST attachment %s -> %d %s", filename, resp.StatusCode, string(data))
	}
	var out AttachmentCreateResponse
	if err := json.Unmarshal(data, &out); err != nil {
		return "", err
	}
	if out.ID == "" {
		return "", fmt.Errorf("POST attachment %s returned empty id", filename)
	}
	return out.ID, nil
}

func escapeMultipartFilename(name string) string {
	return strings.NewReplacer("\\", "\\\\", `"`, "\\\"").Replace(name)
}

// createApproval registers a pending tool-permission request (from the orbit MCP
// permission-prompt tool) and returns its id. Idempotent server-side on toolUseId.
func (t *Transport) createApproval(ctx context.Context, sessionID string, body interface{}) (string, error) {
	r, err := t.registerApproval(ctx, sessionID, body)
	return r.ID, err
}

type approvalRegistration struct {
	ID                     string `json:"id"`
	SupportsNewCoordinator bool   `json:"supportsNewCoordinator"`
}

func (t *Transport) registerApproval(ctx context.Context, sessionID string, body interface{}) (approvalRegistration, error) {
	var r approvalRegistration
	// A SubAgent's engine asks under its parent's session, and its card names the run (subagentApprovalBody).
	body = subagentApprovalBody(ctx, body)
	if err := t.do(ctx, "POST", "/runner/sessions/"+sessionID+"/approvals", body, &r, 20*time.Second); err != nil {
		return approvalRegistration{}, err
	}
	t.observe(transportEvent{Kind: transportEventApprovalFiled, ApprovalID: r.ID, ToolName: approvalToolName(body)})
	return r, nil
}

// pollApproval reads one approval; a "PENDING" status means it is still undecided and the caller should
// ask again. `orbit mcp` and the approval hook, which hold no link, long-poll it over HTTPS: the server
// holds the read. On the daemon's transport the read answers at once, so it is paced instead: asked when
// an ApprovalHint or a HeartbeatAck says the approval was decided, and at most every linkApprovalRecheck
// otherwise.
func (t *Transport) pollApproval(ctx context.Context, sessionID, approvalID string) (*ApprovalDecisionResponse, error) {
	if t.link != nil {
		if _, err := t.link.gates.takeApproval(ctx, approvalID, linkApprovalRecheck); err != nil {
			return nil, err
		}
	}
	var r ApprovalDecisionResponse
	if err := t.do(ctx, "GET", "/runner/sessions/"+sessionID+"/approvals/"+approvalID, nil, &r, 35*time.Second); err != nil {
		return nil, err
	}
	if t.link != nil && r.Status != "PENDING" {
		t.link.gates.forgetApproval(approvalID)
	}
	return &r, nil
}

// ── Task/TaskList ops for the `orbit mcp` server ───────────────────────────
// These hit the runner-token-authenticated endpoints under /runner; the server
// scopes everything to the runner's owner. Creating work passes X-Orbit-Agent-Id
// so the task/comment is attributed to the acting agent. Each returns the raw
// JSON response so the MCP layer can hand it back verbatim.

const taskOpTimeout = 20 * time.Second

func agentHeader(agentID string) map[string]string {
	if agentID == "" {
		return nil
	}
	return map[string]string{"X-Orbit-Agent-Id": agentID}
}

func sessionHeader(sessionID string) map[string]string {
	if sessionID == "" {
		return nil
	}
	return map[string]string{"X-Orbit-Session-Id": sessionID}
}

// taskCreateHeaders attributes a created task to the acting agent and records the
// session it was created from, so the task detail page can link back to that run.
// callingSessionHeader names the Orbit session this process runs in, on the task writes whose callers hold
// no session of their own to pass: `orbit mcp` and the CLI both run inside it, under ORBIT_SESSION_ID. The
// control plane reads it to tell a run from the account owner, and a process in no session sends nothing,
// which reads as the owner: that is the owner's own terminal, and every runner older than this header.
func callingSessionHeader() map[string]string {
	return sessionHeader(strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")))
}

func taskCreateHeaders(agentID, sessionID string) map[string]string {
	h := agentHeader(agentID)
	if sessionID != "" {
		if h == nil {
			h = map[string]string{}
		}
		h["X-Orbit-Session-Id"] = sessionID
	}
	return h
}

type SessionMetaResponse struct {
	// Engine is the engine the session runs on, the one its conversation belongs to. Provider carries
	// the same engine for an older orbit resume, and is the only one a control plane older than
	// engines sends (resumeMetaFromServer).
	Engine           string  `json:"engine,omitempty"`
	Provider         string  `json:"provider,omitempty"`
	SessionUUID      string  `json:"sessionUuid"`
	RuntimeSessionID string  `json:"runtimeSessionId,omitempty"`
	WorkDir          *string `json:"workDir"`
	Title            string  `json:"title"`
}

func (t *Transport) sessionMeta(sessionID string) (*SessionMetaResponse, error) {
	var out SessionMetaResponse
	if err := t.do(nil, "GET", "/runner/sessions/"+sessionID+"/meta", nil, &out, 10*time.Second); err != nil {
		return nil, err
	}
	return &out, nil
}

// StoredEvent is one persisted run_event as the control plane hands it back for a
// transcript rebuild — payloads untruncated, oldest-first.
type StoredEvent struct {
	Seq     int                    `json:"seq"`
	Type    string                 `json:"type"`
	Payload map[string]interface{} `json:"payload"`
	Ts      time.Time              `json:"ts"`
}

type StoredEventsResponse struct {
	Events  []StoredEvent `json:"events"`
	HasMore bool          `json:"hasMore"`
}

// sessionEvents pulls one page of the session's stored transcript (seq > after). Used only by
// the transcript rebuild, so the timeout is generous: pages carry whole tool payloads. Over the
// runner link an answer is at most one frame, 8 MiB, which a page of whole tool payloads can pass:
// such a page is asked for again in halves, and the rebuild reads on from where it ends.
func (t *Transport) sessionEvents(ctx context.Context, sessionID string, after, limit int) (*StoredEventsResponse, error) {
	for {
		var out StoredEventsResponse
		path := fmt.Sprintf("/runner/sessions/%s/events?after=%d&limit=%d", sessionID, after, limit)
		err := t.do(ctx, "GET", path, nil, &out, 60*time.Second)
		if err != nil && limit > 1 && linkAnswerTooLarge(err) {
			limit /= 2
			continue
		}
		if err != nil {
			return nil, err
		}
		return &out, nil
	}
}

// listTasks filters and caps server-side. Fetching every task to filter here means downloading
// the owner's whole task history — descriptions included — on each call, which is slow enough to
// time out mid-body on a large account and lands in an agent's context as tens of megabytes.
func (t *Transport) listTasks(status, listID, projectID string, labels []string, limit int, minPriority *int) (json.RawMessage, error) {
	q := taskListQuery(status, listID, projectID, labels, limit, "", minPriority)
	path := "/runner/tasks"
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	var out json.RawMessage
	err := t.do(nil, "GET", path, nil, &out, taskOpTimeout)
	return out, err
}

// labelSummary returns every label in scope with its own status breakdown, in one call. The
// point of asking the server rather than listing tasks and tallying here is that the tally is
// over every task carrying the label, not over the page the caller could afford to download.
func (t *Transport) labelSummary(listID string) (json.RawMessage, error) {
	q := url.Values{}
	if listID != "" {
		q.Set("listId", listID)
	}
	path := "/runner/tasks/labels"
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	var out json.RawMessage
	err := t.do(nil, "GET", path, nil, &out, taskOpTimeout)
	return out, err
}

// listProviders returns the provider slugs this owner may pass as `provider` — the built-in
// engines plus their configured ones. Plain runner auth, like the task routes whose `provider`
// field it answers for, so it works outside an orchestration-enabled session too.
//
// With workspace (a workspace of the owner's, by name or id) the server answers instead which provider ×
// engine that workspace's runner can run, each usable or not with the reason, and the workspace's default.
func (t *Transport) listProviders(workspace string) (json.RawMessage, error) {
	path := "/runner/providers"
	if workspace != "" {
		path += "?" + url.Values{"workspace": {workspace}}.Encode()
	}
	var out json.RawMessage
	err := t.do(nil, "GET", path, nil, &out, taskOpTimeout)
	return out, err
}

// The provider writes reach the runner owner's own providers, keyed by the slug the list above
// shows. The owner's part is the confirmation card the caller raises before reaching these
// (askBeforeCreate); what comes back is the row with its key reduced to `hasApiKey`.
func (t *Transport) createProvider(body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, "POST", "/runner/providers", body, &out, taskOpTimeout)
	return out, err
}

func (t *Transport) updateProvider(slug string, body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, "PATCH", "/runner/providers/"+url.PathEscape(slug), body, &out, taskOpTimeout)
	return out, err
}

// testProvider tests one of the owner's own keys, by slug and turned off or not, with the key it holds
// (docs/mocks/provider-connect-fix-with-agent). The key stays on the server: what comes back is the
// endpoint's verdict with any copy of the key taken out. It changes nothing, so no card asks first.
func (t *Transport) testProvider(slug string, body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, "POST", "/runner/providers/"+url.PathEscape(slug)+"/test", body, &out, taskOpTimeout)
	return out, err
}

func (t *Transport) deleteProvider(slug string) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, "DELETE", "/runner/providers/"+url.PathEscape(slug), nil, &out, taskOpTimeout)
	return out, err
}

// notify pushes one line the agent wrote to its owner's devices. Plain runner auth like the task
// routes: the recipient is the runner's owner either way, so there is nobody else it could reach.
// sessionID (when running inside a session) gives the alert that session's title and makes a tap
// on it open the session; headless it is empty and the runner's name titles the alert instead.
// The response says whether anything was actually delivered — the caller reports it verbatim
// rather than assuming a 200 means somebody's phone rang.
func (t *Transport) notify(sessionID, message string) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/notify", map[string]string{"message": message},
		&out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// sessionNotify is notify's alert sent by the daemon itself, about one of its own sessions: a background job that
// ended while no engine was there to read it (session.go). The daemon's own route names the session in its path, so
// the runner link carries it, which cannot carry notify's X-Orbit-Session-Id header (linkMode.call).
func (t *Transport) sessionNotify(sessionID, message string) error {
	return t.do(nil, "POST", "/runner/sessions/"+sessionID+"/notify", map[string]string{"message": message}, nil, taskOpTimeout)
}

// backgroundWakeReceipt is what the control plane did with a wake: filed it as a new turn of the
// session, or written into the turn it is running (ENQUEUED), onto a wake turn nobody has been handed
// yet (MERGED), or nowhere (DROPPED) — because the session has ended, or because it is output its
// job's exit, already filed, reports too. None of them is retried.
type backgroundWakeReceipt struct {
	Outcome string `json:"outcome"`
	TurnID  string `json:"turnId,omitempty"`
}

// backgroundWake asks the control plane to wake a session for one of its runner-hosted jobs.
func (t *Transport) backgroundWake(sessionID string, wake bgWake) (backgroundWakeReceipt, error) {
	var receipt backgroundWakeReceipt
	err := t.do(nil, "POST", "/runner/sessions/"+sessionID+"/background-wake", wake, &receipt, 15*time.Second)
	return receipt, err
}

// acceptancePreflightReceipt is what the control plane did with a preflight's missing names: WARNED when it told the
// task's owner and coordinator and holds the warning for the run's opening message, ALREADY_WARNED for a report it
// had, IGNORED when the session is no task run with an acceptance command.
type acceptancePreflightReceipt struct {
	Outcome string `json:"outcome"`
}

// acceptancePreflight reports the programs a task's acceptance command calls that this runner's login shell cannot
// find (acceptance_preflight.go).
func (t *Transport) acceptancePreflight(sessionID string, missing []string) (acceptancePreflightReceipt, error) {
	var receipt acceptancePreflightReceipt
	err := t.do(nil, "POST", "/runner/sessions/"+sessionID+"/acceptance-preflight",
		map[string][]string{"missing": missing}, &receipt, 15*time.Second)
	return receipt, err
}

// replyFileWakeReceipt is what the control plane did with a reply-file wake: queued a turn of the session, whose id
// it names (ENQUEUED), or nothing (DROPPED) — the session has ended, or the reply was itself a correction's.
type replyFileWakeReceipt struct {
	Outcome string `json:"outcome"`
	TurnID  string `json:"turnId,omitempty"`
}

// replyFileWake asks the control plane to queue a turn telling the agent which files turnID's reply linked that
// could not be attached (requestReplyFileSelfFix).
func (t *Transport) replyFileWake(sessionID, turnID, message string) (replyFileWakeReceipt, error) {
	var receipt replyFileWakeReceipt
	err := t.do(nil, "POST", "/runner/sessions/"+sessionID+"/reply-file-wake",
		map[string]string{"turnId": turnID, "message": message}, &receipt, 15*time.Second)
	return receipt, err
}

// scheduledWakeupReceipt is what the control plane did with a schedule_wakeup call: holds a wakeup for
// the session until dueAt, or a loop whose first tick is due then (SCHEDULED), or cancelled what was
// waiting (CANCELLED). The shapes are docs/long-running-loop-contract.md §1.1's.
type scheduledWakeupReceipt struct {
	Outcome      string `json:"outcome"`
	DueAt        string `json:"dueAt,omitempty"`
	DelaySeconds int    `json:"delaySeconds,omitempty"`
	Clamped      bool   `json:"clamped,omitempty"`
	// A wakeup's: it replaced the one-shot wakeup waiting. A loop's: it replaced the loop running.
	Replaced  bool `json:"replaced,omitempty"`
	Cancelled int  `json:"cancelled,omitempty"`
	// A loop's. Only a control plane that holds loops sets recurring: one that predates them strips the
	// fields it does not know and answers a loop request as one wakeup, without it.
	Recurring    bool                       `json:"recurring,omitempty"`
	LoopID       string                     `json:"loopId,omitempty"`
	EverySeconds int                        `json:"everySeconds,omitempty"`
	Until        string                     `json:"until,omitempty"`
	ClampedFrom  scheduledWakeupClampedFrom `json:"clampedFrom"`
	// A stop's: the loops it ended, 0 or 1. Absent from a control plane that predates loops.
	LoopsStopped int `json:"loopsStopped,omitempty"`
}

// scheduledWakeupClampedFrom is what a loop request asked for, of each field the control plane clamped.
// The numbers are the agent's own, rounded, so they need not fit an int.
type scheduledWakeupClampedFrom struct {
	EverySeconds *float64 `json:"everySeconds,omitempty"`
	DelaySeconds *float64 `json:"delaySeconds,omitempty"`
	Until        string   `json:"until,omitempty"`
}

// scheduleWakeup asks the control plane to wake the session later — or, with body["stop"], not to.
func (t *Transport) scheduleWakeup(sessionID string, body map[string]interface{}) (scheduledWakeupReceipt, error) {
	var receipt scheduledWakeupReceipt
	err := t.do(nil, "POST", "/runner/sessions/"+sessionID+"/scheduled-wakeup", body, &receipt, taskOpTimeout)
	return receipt, err
}

func (t *Transport) rateSubagentRun(sessionID, runID string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(runID); err != nil {
		return nil, fmt.Errorf("runId: %w", err)
	}
	var out json.RawMessage
	path := "/runner/sessions/" + url.PathEscape(sessionID) + "/subagents/" + url.PathEscape(runID) + "/rating"
	err := t.do(nil, "POST", path, body, &out, taskOpTimeout)
	return out, err
}

// listTaskPage returns one page of tasks plus the cursor that continues it — an empty cursor
// means this was the last page. listTasks above can only ever answer with the newest `limit`
// rows, so this is what makes walking an entire account possible.
func (t *Transport) listTaskPage(status, listID, projectID string, labels []string, limit int, cursor string, minPriority *int) (json.RawMessage, string, error) {
	q := taskListQuery(status, listID, projectID, labels, limit, cursor, minPriority)
	path := "/runner/tasks/page"
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	var out taskPage
	if err := t.do(nil, "GET", path, nil, &out, taskOpTimeout); err != nil {
		return nil, "", err
	}
	items, next := out.parts()
	return items, next, nil
}

// taskPage is one page of tasks as the task page routes answer it, runner's and user's alike.
type taskPage struct {
	Items      json.RawMessage `json:"items"`
	NextCursor *string         `json:"nextCursor"`
}

// parts is the page's rows and the cursor that continues it — "" on the last page.
func (p taskPage) parts() (json.RawMessage, string) {
	if p.NextCursor == nil {
		return p.Items, ""
	}
	return p.Items, *p.NextCursor
}

// taskListQuery is the filters a task list asks with — one page or every page of a walk, through the
// runner's routes or the person's.
func taskListQuery(status, listID, projectID string, labels []string, limit int, cursor string, minPriority *int) url.Values {
	q := url.Values{}
	if status != "" {
		q.Set("status", status)
	}
	if listID != "" {
		q.Set("listId", listID)
	}
	// Every filter has to ride every page, not just the first: a scope dropped after page one
	// silently widens a walk to the whole account, which reads as "the project has 27k tasks".
	if projectID != "" {
		q.Set("projectId", projectID)
	}
	// Repeated rather than comma-joined: a label may legitimately contain a comma, and the
	// server accepts both forms.
	for _, label := range labels {
		q.Add("labels", label)
	}
	// A pointer because 0 is a floor a caller can mean; nil is "no floor", and sends nothing.
	if minPriority != nil {
		q.Set("minPriority", strconv.Itoa(*minPriority))
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	return q
}

func validatePathSegmentID(id string) error {
	if id == "" || id == "." || id == ".." || strings.ContainsAny(id, "/\\?#%\r\n") {
		return fmt.Errorf("id must be a single safe path segment")
	}
	return nil
}

func (t *Transport) getTask(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "GET", "/runner/tasks/"+url.PathEscape(id), nil, &out, taskOpTimeout)
	return out, err
}

// Completion evidence has one transport shape for both native CLI and MCP. The source Session
// and acting workspace are authenticated headers, not caller-editable fields in the evidence.
func (t *Transport) submitTaskEvidence(id, agentID, sessionID string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if sessionID == "" {
		return nil, fmt.Errorf("source session id is required")
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/"+url.PathEscape(id)+"/evidence",
		body, &out, taskOpTimeout, taskCreateHeaders(agentID, sessionID))
	return out, err
}

// The decision door. Same transport shape as submission and for the same reason: the DECIDING
// Session is an authenticated header, never a caller-editable field. A decision whose author could
// be typed into the body would be a decision anybody could attribute to a session that never made
// it, and "an independent session made this" is the entire value of the row.
func (t *Transport) decideTaskEvidence(id, agentID, sessionID string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if sessionID == "" {
		return nil, fmt.Errorf("deciding session id is required")
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/"+url.PathEscape(id)+"/evidence/decision",
		body, &out, taskOpTimeout, taskCreateHeaders(agentID, sessionID))
	return out, err
}

func (t *Transport) listTaskEvidence(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "GET", "/runner/tasks/"+url.PathEscape(id)+"/evidence", nil, &out, taskOpTimeout)
	return out, err
}

// getProject reads one project's durable context: its goal, acceptance criteria, instructions,
// status, coordinator ids and task tallies. Tallies rather than task rows — the tasks themselves
// are what the task routes above are for.
//
// Ids arrive in whichever spelling the caller holds (base62 short form or raw UUID); the server
// decodes both, and an id belonging to somebody else is its 404, not a check made here.
func (t *Transport) getProject(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "GET", "/runner/projects/"+url.PathEscape(id), nil, &out, taskOpTimeout)
	return out, err
}

// getProjectIntegration reads a project's integration line as a session in the project (contract
// §2.2 J-T4, §2.9 LS6): the queue, the three job kinds, why each waits, each task's newest landing
// and each merge candidate's newest check and merge. READ ONLY.
//
// The session header is the authority the server checks against project membership; jobId names one
// attempt and serves its check output under `log` (continued by cursor) and its timeline (continued
// by timelineCursor), narrowed by claim, round and check (§2.9 LS2). This is the door that replaces
// a coordinator querying the production database: the alternative to calling it is not a smaller
// answer, it is an ungoverned one.
func (t *Transport) getProjectIntegration(sessionID, id, jobID, claim, round, check, cursor, timelineCursor string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if sessionID == "" {
		return nil, fmt.Errorf("reading a project's integration line needs a session: it is read as a session in the project")
	}
	if jobID != "" {
		if err := validatePathSegmentID(jobID); err != nil {
			return nil, err
		}
	}
	query := url.Values{}
	for name, value := range map[string]string{
		"jobId": jobID, "claim": claim, "round": round, "check": check,
		"cursor": cursor, "timelineCursor": timelineCursor,
	} {
		if value != "" {
			query.Set(name, value)
		}
	}
	path := "/runner/projects/" + url.PathEscape(id) + "/integration"
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "GET", path, nil, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// getTaskAttribution reads unit L7's attribution boundary for one task: the project the work
// counts towards (title, Base62 id, status), where it was NOTICED (evidence, and labelled as
// evidence — §3 SC7 is explicit that finding work somewhere grants no authority to write there),
// the declared crossing that touches it, and the attribution blocker holding it up. The acceptance
// lane went with migration 0229, which removed the project acceptance judgment.
//
// The read a coordinator most needs before it writes anywhere. Without it, the only way to learn
// where a write lands is to be refused by the gate that decides it, which is after the decision has
// been made.
func (t *Transport) getTaskAttribution(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "GET", "/runner/tasks/"+url.PathEscape(id)+"/attribution", nil, &out, taskOpTimeout)
	return out, err
}

// getTaskProgress and reportTaskProgress are the runner's progress door (docs/watch-contract.md §12.1),
// behind task_progress_report and `orbit task progress`. Owner-scoped like every task route here. A read
// needs no session; a report names the one it comes from, since a verifier's progress is its own run's.
func (t *Transport) getTaskProgress(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "GET", "/runner/tasks/"+url.PathEscape(id)+"/progress", nil, &out, taskOpTimeout)
	return out, err
}

// reportTaskProgress sends exactly the fields in body; a nil value is the JSON null that clears one.
func (t *Transport) reportTaskProgress(id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/"+url.PathEscape(id)+"/progress", body, &out, taskOpTimeout, callingSessionHeader())
	return out, err
}

// getProjectHandoffs reads what has been asked and answered about work crossing into or out of one
// project, in both directions.
//
// Read only, and there is deliberately no companion that answers one: §7 RB2 puts the answer with
// the USER, because an agent signing for another goal is the incident this whole unit exists for
// with one more actor in it. What a coordinator gets is the ability to SEE that it is waiting on a
// person, which is the difference between a blocked project and a silent one.
func (t *Transport) getProjectHandoffs(id, state string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	path := "/runner/projects/" + url.PathEscape(id) + "/handoffs"
	if state != "" {
		path += "?state=" + url.QueryEscape(state)
	}
	var out json.RawMessage
	err := t.do(nil, "GET", path, nil, &out, taskOpTimeout)
	return out, err
}

// resolveProjectBlocker ends one open blocker on a project, with the reason it no longer blocks.
//
// The write half of what `getProject` has always shown. The server records it as resolved by the
// COORDINATOR rather than by a person, because the reason travelling with it is the agent's: the
// owner's part is the confirmation card the caller raises before reaching this (`askBeforeCreate`),
// and their yes authorizes the write without putting their name on the sentence.
func (t *Transport) resolveProjectBlocker(projectID, blockerID string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(projectID); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(blockerID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "POST",
		"/runner/projects/"+url.PathEscape(projectID)+"/blockers/"+url.PathEscape(blockerID)+"/resolve",
		body, &out, taskOpTimeout)
	return out, err
}

// recordProjectMergeEvidence records what a target branch was observed to CONTAIN.
//
// The runner is the side that can actually look — it has the checkout. contentHash is a sha256 of
// the content, never `git branch --contains`: after a squash that answer is a guaranteed false
// negative. Since migration 0229 nothing reads these rows to decide anything.
func (t *Transport) recordProjectMergeEvidence(id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/acceptance/merge-evidence", body, &out, taskOpTimeout)
	return out, err
}

// createProject records a new project under the runner's owner — the same tenant every task write
// here lands in, since the credential names a machine rather than a person.
//
// The body goes as the caller built it. Length bounds, the blank-is-null rule and which fields
// exist at all are the server's CreateProjectDto to decide; a second opinion held here would be
// one that drifts.
//
// sessionID travels in the header rather than the body, exactly as it does for a created task —
// and for a stronger reason: the server reads it to bind the calling session as this project's
// coordinator, along with the workspace that session runs in. A session or workspace in the BODY
// would be this process's claim about which conversation coordinates the project; the header is a
// claim about which session is calling, which the server checks against the session it has. Empty
// (headless) sends no header at all, and the project is created bound to nothing — see
// sessionHeader.
// createProject records a project.
//
// The session header is CONTEXT: it makes the calling conversation the new project's coordinator,
// and it needs no credential because the session it names is the caller's own.
//
// A `workspaceId` in the body says the opposite — that this project's coordinator belongs to a
// conversation somewhere else, opened for it — which is a choice the caller made rather than a
// fact about where it is running. The server checks that choice against the calling session's
// orchestration grant, so that body, and only that body, travels through doOrchestration: it
// carries the session-bound credential and refreshes it once if it has expired. A create without
// the field is byte-identical to what it always sent.
//
// requestID names this create (create_request.go): sent again under the same id, the server answers with
// the project the first delivery created instead of creating another. Empty sends no id.
func (t *Transport) createProject(sessionID, orchestrationToken, requestID string, body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	if _, named := body["workspaceId"]; named {
		err := t.doOrchestrationWith("POST", "/runner/projects", body, &out, sessionID, orchestrationToken, taskOpTimeout,
			createRequestHeaders(nil, requestID))
		return out, err
	}
	err := t.doHeaders(nil, "POST", "/runner/projects", body, &out, taskOpTimeout,
		createRequestHeaders(sessionHeader(sessionID), requestID))
	return out, err
}

// updateProject changes a project's title, goal, acceptance criteria, instructions or status.
//
// Only the keys the caller put in `body` are sent, and a key holding nil is sent AS null — that is
// how a field gets cleared, so nothing here may prune it. Deciding locally which fields are worth
// forwarding is the one thing that would turn "clear the goal" into "leave the goal alone".
//
// The session header goes with it, for the same reason it goes with createProject and for a
// different purpose: not to bind a coordinator — the server settles that when the project is
// recorded and reads nothing here to move it — but to say WHOSE edit this is. A project's
// acceptance criteria are the exam it is judged against, and the server records the authoring
// conversation of every criterion version and names the principal behind every loosening proposal
// it holds. With no header those facts can only be written one way, as the account owner's own,
// and a rule about a session writing its own exam has nothing left to compare. Omitted when there
// is no session, which is the headless `orbit project update` path: that one really is the owner
// at a terminal, and an empty header would be a session id the server cannot resolve.
func (t *Transport) updateProject(sessionID, id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "PATCH", "/runner/projects/"+url.PathEscape(id), body, &out,
		taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// deleteProject permanently removes one empty project. The server owns the destructive guard:
// a project with any tasks is refused atomically rather than having those tasks deleted or
// detached. Keeping the rule there makes the CLI, MCP and user-facing doors identical.
func (t *Transport) deleteProject(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "DELETE", "/runner/projects/"+url.PathEscape(id), nil, &out, taskOpTimeout)
	return out, err
}

// ensureProjectCoordinator answers "which conversation coordinates this project, and can it take a
// message" — and opens the next one only when the answer to the second half is no.
//
// The one door on the machine side that may rotate a coordinator (POST
// /runner/projects/:id/coordinator/ensure), and it exists for the agent that has just been refused
// a delivery to its own project's coordinator: the pointer is not a mailbox, and the owner's
// `replace` is behind a confirmation card, so without this the only way out was telling a person.
// What it will NOT do is displace a conversation that can still receive — alive, or ended with a
// revival that would work, comes back as `created: false` with that same id and not one row
// written. So `created: false` means the conversation it names is the one to send to, and
// `created: true` carries `replacedSessionId` / `replaceReason` saying what it left behind.
//
// It spends the orchestration gate, unlike the other project routes here: a live session plus its
// credential, exactly as createProject does when it names a workspace, because a replacement it
// may not open is a conversation this caller was never allowed to open. Headless there is no
// session to act for, and an empty sessionID sends no header rather than an empty one — the server
// refuses that rather than reading it as the owner.
//
// COORDINATOR_UNAVAILABLE is left to travel as the server raised it: its `requiredAction` names the
// account owner, because where a project's coordination lives is theirs to decide, so the caller
// hands it to a person instead of retrying.
func (t *Transport) ensureProjectCoordinator(sessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	// No body: §7.5 freezes a rotation as "the SESSION is replaced; the agent and the workspace are
	// not", so there is nothing to name here that the server's delegation does not already decide.
	err := t.doOrchestration("POST", "/runner/projects/"+url.PathEscape(id)+"/coordinator/ensure",
		nil, &out, sessionID, orchestrationToken)
	return out, err
}

// sendProjectCoordinator hands one message to whichever conversation coordinates this project. The
// project is the ADDRESS (POST /runner/projects/:id/coordinator/messages) and never a session id
// in the body: the conversation is resolved at the moment of DELIVERY, which is the whole of what
// this door adds to ensureProjectCoordinator above — between that call's answer and a
// sendSessionMessage the coordinator can rotate, and the id the caller holds then names a
// conversation that no longer coordinates anything.
//
// Same gate, same credential, no headless form (the server refuses an empty session header rather
// than reading it as the owner), and COORDINATOR_UNAVAILABLE travels as the server raised it: its
// `requiredAction` names the account owner, so the caller hands it to a person instead of retrying.
func (t *Transport) sendProjectCoordinator(sessionID, orchestrationToken, id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/projects/"+url.PathEscape(id)+"/coordinator/messages",
		body, &out, sessionID, orchestrationToken)
	return out, err
}

// askOwner files a coordinator's question for the account owner and returns at once: the answer
// arrives later as a turn, not as this call's result.
//
// The session header is the authority, not decoration — the server checks it against the project's
// own coordinator pointer and refuses ASK_OWNER_COORDINATOR_ONLY for anything else. It is sent the
// same way every other acting-session call sends it, which means an empty one sends no header at
// all and is refused there rather than being mistaken here for a headless owner.
func (t *Transport) askOwner(sessionID, id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/owner-questions", body,
		&out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// fileOwnerRequest files a request that the account owner do or provide something, and returns at
// once. The session header names who is asking: any session this runner hosts may file one.
func (t *Transport) fileOwnerRequest(sessionID string, body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/owner-requests", body, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// withdrawOwnerRequest withdraws a request this session filed: a PENDING one of any kind, or a DONE SECRET one whose
// key is in use, which ends that key's grant (secret_store.go).
func (t *Transport) withdrawOwnerRequest(sessionID, id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/owner-requests/"+url.PathEscape(id)+"/withdraw", body, &out,
		taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// secretGrantTimeout bounds each of the three secret-grant calls. They are small, and a reconcile makes them one
// after another.
const secretGrantTimeout = 15 * time.Second

// fetchSecretGrant asks for one grant's value. The answer is never logged, and an error never carries it: a non-2xx
// answer has no value in its body.
func (t *Transport) fetchSecretGrant(id string) (*SecretGrantFetch, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out SecretGrantFetch
	if err := t.do(nil, "POST", "/runner/secret-grants/"+url.PathEscape(id)+"/fetch", map[string]interface{}{},
		&out, secretGrantTimeout); err != nil {
		return nil, err
	}
	return &out, nil
}

// ackSecretGrant reports whether a fetched grant was materialised.
func (t *Transport) ackSecretGrant(id string, ack SecretGrantAck) error {
	if err := validatePathSegmentID(id); err != nil {
		return err
	}
	return t.do(nil, "POST", "/runner/secret-grants/"+url.PathEscape(id)+"/ack", ack, nil, secretGrantTimeout)
}

// removedSecretGrant reports a grant gone from this machine; note says what was found, never the value.
func (t *Transport) removedSecretGrant(id, note string) error {
	if err := validatePathSegmentID(id); err != nil {
		return err
	}
	body := map[string]interface{}{}
	if note != "" {
		body["note"] = note
	}
	return t.do(nil, "POST", "/runner/secret-grants/"+url.PathEscape(id)+"/removed", body, nil, secretGrantTimeout)
}

// requestProjectStart files a coordinator's request that the account owner start its project, and
// returns at once: the owner answers on the start card, and the coordinator is told when the project
// starts, as a turn of its own.
//
// The session header is the authority, as it is for askOwner — the server checks it against the
// project's own coordinator pointer and refuses START_REQUEST_COORDINATOR_ONLY for anything else. A
// plan that is not ready is a 409 START_REQUEST_NOT_READY carrying every finding, which travels as
// the server raised it; `projectStartRequestRefusal` is what renders it.
func (t *Transport) requestProjectStart(sessionID, id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/start-requests", body,
		&out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// requestProjectDone files a coordinator's request that the account owner record its project done,
// and returns at once: the owner answers on the "Is this project done?" card.
//
// The session header is the authority, as it is for requestProjectStart — the server checks it
// against the project's own coordinator pointer and refuses DONE_REQUEST_COORDINATOR_ONLY for
// anything else. A project that is not ready is a 409 DONE_REQUEST_NOT_READY carrying every finding,
// which travels as the server raised it; `projectDoneRequestRefusal` is what renders it.
func (t *Transport) requestProjectDone(sessionID, id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/done-requests", body,
		&out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// requestProjectReopen files a session's request that the account owner reopen a DONE or CANCELLED
// project, and returns at once: the owner answers on the card. Any session may ask; the session
// header names the asker. A project already OPEN is 409 PROJECT_ALREADY_OPEN and an ask the owner
// declined is 409 REOPEN_REQUEST_DECLINED, both travelling as the server raised them.
func (t *Transport) requestProjectReopen(sessionID, id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/reopen-requests", body,
		&out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// criterionConfirmationCall is the coordinator's confirm, withdraw or start-a-check on one of its
// project's CONFIRMATION criteria (migration 0545). The session header is the authority: the server
// checks it against the project's own coordinator pointer.
func (t *Transport) criterionConfirmationCall(sessionID, id, criterionID, path string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(criterionID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/criteria/"+
		url.PathEscape(criterionID)+path, body, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// reportCriterionCheck is an Agent check's verdict, from the session running it: the server finds
// the attempt through that session's task.
func (t *Transport) reportCriterionCheck(sessionID string, body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/criterion-checks/report", body, &out, taskOpTimeout,
		sessionHeader(sessionID))
	return out, err
}

// resolveOpenItem closes one of the project's exception items, with the reason the assignee gives
// (contract §4.7's "标记已处理").
//
// The session header is the authority, not decoration — the server checks it against the project's
// own coordinator pointer and refuses anything else, so an item can only be closed by the
// conversation it is assigned to (or by the account owner, through the door that takes their own
// credential). The reason is a required argument rather than an optional one for the same reason it
// is required on the server: a hand-closed item is one the platform could not verify.
func (t *Transport) resolveOpenItem(sessionID, id, itemID, note string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(itemID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST",
		"/runner/projects/"+url.PathEscape(id)+"/open-items/"+url.PathEscape(itemID)+"/resolve",
		map[string]interface{}{"note": note}, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// recordProjectRuling records an owner ruling on the project (`project_ruling_record`, coordinator
// handoff v2 §2). The session header is the authority: the server checks it against the project's
// coordinator pointer and the quote against the named turn's owner text.
func (t *Transport) recordProjectRuling(sessionID, id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/rulings",
		body, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// retryIntegration asks for the next generation of a DONE task's failed landing, as the acting
// session (contract §2.3 J-T1b). The session header is the authority the server checks against the
// project's coordinator pointer; the reason travels as the body and is kept on the new generation and
// on every item it handles. A refusal — in flight, the owner's, not this project's — travels as the
// server raised it.
func (t *Transport) retryIntegration(sessionID, id, taskID, reason string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(taskID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST",
		"/runner/projects/"+url.PathEscape(id)+"/tasks/"+url.PathEscape(taskID)+"/integration/retry",
		map[string]interface{}{"reason": reason}, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// abandonIntegrationJob ends a running job whose runner has stopped reporting (contract §2.2
// J-T10), as the project's coordinating session. The session header is the authority the server
// checks against the project's own coordinator pointer; the reason travels as the body and stays on
// the job's error_detail. The server's gate is the claim's lease expiry — a job still inside it is
// refused — and a refusal travels as the server raised it.
func (t *Transport) abandonIntegrationJob(sessionID, id, jobID, reason string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(jobID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST",
		"/runner/projects/"+url.PathEscape(id)+"/integration/jobs/"+url.PathEscape(jobID)+"/abandon",
		map[string]interface{}{"reason": reason}, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// observeIntegration asks for the project's line to be looked at again (contract §10.8, O-T5), as the
// acting session. The session header is the authority the server checks against the project's
// coordinator pointer; the reason travels as the body and is kept on every item the observation
// handles. The server queues one observation or folds into the one already queued, and a refusal —
// not the coordinator, no repository bound — travels as the server raised it.
func (t *Transport) observeIntegration(sessionID, id, reason string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST",
		"/runner/projects/"+url.PathEscape(id)+"/integration/observe",
		map[string]interface{}{"reason": reason}, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// requestPromotion records a K7 request as the project's current coordinator conversation.
func (t *Transport) requestPromotion(sessionID, id, reason string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/projects/"+url.PathEscape(id)+"/promotions/request",
		map[string]interface{}{"reason": reason}, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// skipIntegrationMergeCheck queues one of a DONE task's landings again with the project's merge
// check NOT RUN (contract §2.4 J-S5), as the acting session — which the server checks against the
// project's coordinator pointer exactly as it does for a rerun.
//
// The approval id travels with it and is the whole reason this door is not the retry door: the
// server reads that card back, and queues nothing unless it is an ALLOWED one raised by this same
// conversation about this same landing. Empty means the caller had no card, which the server refuses
// on this channel — the account owner's own channel is the user route, which takes none.
func (t *Transport) skipIntegrationMergeCheck(sessionID, id, taskID, reason, approvalID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(taskID); err != nil {
		return nil, err
	}
	body := map[string]interface{}{"reason": reason}
	if approvalID != "" {
		body["approvalId"] = approvalID
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST",
		"/runner/projects/"+url.PathEscape(id)+"/tasks/"+url.PathEscape(taskID)+"/integration/skip-merge-check",
		body, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

// retryPromotionCheck asks for a blocked candidate's check to run again, as the acting session
// (contract §4.7 H1) — retryIntegration's door for an item that names no task. The session header is
// the authority the server checks against the project's coordinator pointer; the reason travels as
// the body and is kept on the new check and on every item it handles. A refusal travels as the server
// raised it.
func (t *Transport) retryPromotionCheck(sessionID, id, promotionID, reason string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(promotionID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST",
		"/runner/projects/"+url.PathEscape(id)+"/promotions/"+url.PathEscape(promotionID)+"/integration/retry",
		map[string]interface{}{"reason": reason}, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

func (t *Transport) taskDependencyGraph(id string, maxDepth, maxNodes int) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	q := url.Values{}
	if maxDepth > 0 {
		q.Set("maxDepth", strconv.Itoa(maxDepth))
	}
	if maxNodes > 0 {
		q.Set("maxNodes", strconv.Itoa(maxNodes))
	}
	path := "/runner/tasks/" + url.PathEscape(id) + "/dependency-graph"
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	var out json.RawMessage
	err := t.do(nil, "GET", path, nil, &out, taskOpTimeout)
	return out, err
}

func (t *Transport) addTaskDependency(id, dependsOnTaskID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, fmt.Errorf("task id: %w", err)
	}
	if err := validatePathSegmentID(dependsOnTaskID); err != nil {
		return nil, fmt.Errorf("prerequisite task id: %w", err)
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/"+url.PathEscape(id)+"/dependencies",
		map[string]string{"dependsOnTaskId": dependsOnTaskID}, &out, taskOpTimeout, callingSessionHeader())
	return out, err
}

func (t *Transport) removeTaskDependency(id, dependsOnTaskID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, fmt.Errorf("task id: %w", err)
	}
	if err := validatePathSegmentID(dependsOnTaskID); err != nil {
		return nil, fmt.Errorf("prerequisite task id: %w", err)
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "DELETE", "/runner/tasks/"+url.PathEscape(id)+"/dependencies/"+url.PathEscape(dependsOnTaskID), nil, &out, taskOpTimeout, callingSessionHeader())
	return out, err
}

func (t *Transport) createTask(agentID, sessionID string, body interface{}) (json.RawMessage, error) {
	return resendKeyedCreate(body, func() (json.RawMessage, error) {
		var out json.RawMessage
		err := t.doHeaders(nil, "POST", "/runner/tasks", body, &out, taskOpTimeout, taskCreateHeaders(agentID, sessionID))
		return out, err
	})
}

// createTasksBatch writes several tasks in one atomic call; body is {"tasks":[...]}.
func (t *Transport) createTasksBatch(agentID, sessionID string, body interface{}) (json.RawMessage, error) {
	return resendKeyedCreate(body, func() (json.RawMessage, error) {
		var out json.RawMessage
		err := t.doHeaders(nil, "POST", "/runner/tasks/batch-create", body, &out, taskOpTimeout, taskCreateHeaders(agentID, sessionID))
		return out, err
	})
}

// resendKeyedCreate sends a create and, when — and only when — the body carries the caller's
// idempotencyKey, sends it again under that same key while the answer is lost: a dropped connection,
// a timeout, a body cut off after the status line. The key is what makes that safe (the server answers
// the second delivery with what the first one wrote), so a create without one is sent exactly once and
// a lost answer is handed back for the caller to re-read before it decides (docs/orbit-agent-contract.md
// §5.2). A refusal the server answered is the result and is never resent. Bounded like startTask's.
func resendKeyedCreate(body interface{}, send func() (json.RawMessage, error)) (json.RawMessage, error) {
	out, err := send()
	if !bodyCarriesIdempotencyKey(body) {
		return out, err
	}
	delay := runRequestResendDelay
	for attempt := 1; attempt < runRequestResendAttempts && err != nil && createAnswerWasLost(err); attempt++ {
		time.Sleep(delay)
		delay *= 2
		out, err = send()
	}
	return out, err
}

func bodyCarriesIdempotencyKey(body interface{}) bool {
	m, ok := body.(map[string]interface{})
	if !ok {
		return false
	}
	key, _ := m["idempotencyKey"].(string)
	return strings.TrimSpace(key) != ""
}

// createAnswerWasLost says whether a create's attempt ended without the server's answer.
func createAnswerWasLost(err error) bool {
	var answered *transportHTTPError
	return !errors.As(err, &answered)
}

// pinTasksBatch re-pins many tasks in one request — the door for "change the model of every task
// in this project", which one PATCH per task can only spell as a hundred thousand round trips, each
// one a non-HOT rewrite of a row whose model did not change. The server applies the selection, so
// the caller never has to hold the id list.
func (t *Transport) pinTasksBatch(agentID, sessionID string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/batch-pin", body, &out, taskOpTimeout,
		taskCreateHeaders(agentID, sessionID))
	return out, err
}

// updateTask carries the acting session, which the server reads for decisions that turn on WHO is
// writing, including independent verification. Direct DONE is refused for every actor; retaining
// the header keeps the refusal attributable and preserves the separate verdict-independence rule.
func (t *Transport) updateTask(sessionID, id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "PATCH", "/runner/tasks/"+url.PathEscape(id), body, &out, taskOpTimeout,
		sessionHeader(sessionID))
	return out, err
}

func (t *Transport) deleteTask(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "DELETE", "/runner/tasks/"+url.PathEscape(id), nil, &out, taskOpTimeout, callingSessionHeader())
	return out, err
}

// runRequestEntropy is the CSPRNG run-request names are drawn from. A variable only so a test can
// substitute a source that fails — see `newRunRequestToken`, whose whole contract is what happens
// then.
var runRequestEntropy io.Reader = rand.Reader

// newRunRequestToken draws the name of ONE task_start — one MCP tool call, one `orbit task start`.
//
// The server keys that request's receipt on it, so a delivery it has already answered is answered
// from its answer instead of starting a second run. What the server cannot decide for itself is
// which of two identical POSTs is a retry and which is a fresh invocation: the bytes are the same,
// and no property of the database tells them apart. So the identity is CARRIED, and it is drawn
// HERE — at the invocation, above every resend of it — rather than inside `do`, which would give
// each attempt its own name and defeat the whole point.
//
// Base62, the spelling every id above this API line is written in: `@IsPublicId` decodes it to the
// UUID the receipt is keyed on, so this and a raw UUID reach the same row.
//
// FAILS CLOSED. No entropy is an ERROR and the invocation stops, rather than falling back to the
// bodiless POST an older runner sends. The server still accepts that wire and always will — that is
// what keeps deployed runners working — but a binary that CAN name its request and quietly does not
// is a different thing: it silently gives up the idempotency this exists for, at exactly the moment
// something is already wrong with the machine. A refusal the caller can see is the honest answer.
func newRunRequestToken() (string, error) {
	id, err := randomUUID()
	if err != nil {
		return "", fmt.Errorf("cannot name this run request (no entropy): %w", err)
	}
	return publicID(id), nil
}

// randomUUID is a version 4 UUID drawn from runRequestEntropy.
func randomUUID() (string, error) {
	var id [16]byte
	if _, err := io.ReadFull(runRequestEntropy, id[:]); err != nil {
		return "", err
	}
	id[6] = (id[6] & 0x0f) | 0x40 // UUID v4
	id[8] = (id[8] & 0x3f) | 0x80 // RFC 4122 variant
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[0:4], id[4:6], id[6:8], id[8:10], id[10:16]), nil
}

// How far a named run request is resent, and how long it waits between attempts: three resends
// after the first delivery, backing off 250ms -> 500ms -> 1s, or longer when the server's
// retryAfter asks for it (each wait capped at keyedResendCap, so ~15s at worst). Then the
// invocation fails and says exactly why, keeping its id. Bounded because this is for a dropped
// connection and a lease being handed over, not for an outage.
const (
	runRequestResendAttempts = 4
	runRequestResendDelay    = 250 * time.Millisecond
)

// taskRunRequestInProgress is the control plane's name for "somebody is answering this exact
// request right now" — the first delivery still holds the lease. It is the one HTTP answer at this
// door that is not a result: the request was not evaluated a second time and nothing was changed,
// and asking again with the SAME triggerId reads back the first delivery's answer.
const taskRunRequestInProgress = "TASK_RUN_REQUEST_IN_PROGRESS"

// The two answers a task's project MOVE can come back with that are a question rather than a
// verdict: nobody has been asked yet, and somebody has been asked and has not answered. Both are
// about a declared crossing — a row somebody can read — and neither is a refusal the caller can
// fix by rewording the request.
const (
	crossProjectApprovalRequired = "CROSS_PROJECT_APPROVAL_REQUIRED"
	crossProjectApprovalPending  = "APPROVAL_PENDING"
)

// And the refusal that comes BEFORE either of them: a write that named another project and said
// nothing about crossing. Its own requiredAction names the remedy — file it at home, or REQUEST the
// handoff — and the request half is a `handoff` on the write itself, which is what the guidance
// below spells out. Matched as a pair: this code is R6 and R7 together, and only the action says
// that asking is on the table at all.
const (
	projectScopeMismatch         = "PROJECT_SCOPE_MISMATCH"
	requestHandoffRequiredAction = "FILE_IN_OWN_PROJECT_OR_REQUEST_HANDOFF"
)

// crossProjectCrossingGuidance is the two things the server's refusal cannot say: WHERE the crossing
// it names can be read, and — one refusal earlier — HOW to declare one at all. Appended to the
// refusal, never in place of it: the code and the body are what a caller matches on, and a client
// that replaced them with prose of its own would be a second vocabulary for a boundary that already
// has one.
//
// Neither line is a retry hint. R7 names the remedy in its own requiredAction
// (FILE_IN_OWN_PROJECT_OR_REQUEST_HANDOFF) and a caller that cannot see how to REQUEST one reads it
// as "give up or retry", which is how a boundary with a legal door ends up being met by neither.
// And the approver on the far side of that door is the account owner, with no tool that answers for
// them — so both lines end at a person, and say so.
func crossProjectCrossingGuidance(err error) string {
	httpErr, answered := err.(*transportHTTPError)
	if !answered {
		return ""
	}
	switch httpErr.code() {
	case crossProjectApprovalRequired, crossProjectApprovalPending:
		return "\n  where:   this names one row of project_crossings " +
			"(orbit project crossings PROJECT_ID) — read it to see whether the crossing has been " +
			"asked, is still waiting, or was already answered. Only the ACCOUNT OWNER can answer " +
			"it: no tool does, by design, so point them at the project page. A request to MOVE a " +
			"task that already exists is done by their confirmation: once they confirm it, the " +
			"task is in the target project and nothing has to be sent again."
	case projectScopeMismatch:
		// Only when the server itself named asking as the remedy. The code alone would decorate
		// refusals whose answer is something else entirely.
		if httpErr.requiredAction() != requestHandoffRequiredAction {
			return ""
		}
		return "\n  how:     to ASK rather than retry, send this same write again with a handoff " +
			"declaration beside the projectId it names — {\"handoff\":{\"reason\":\"why this " +
			"belongs over there\"}} over MCP, --handoff-reason TEXT at a terminal. The declaration " +
			"carries no authority: it files the crossing as a question the ACCOUNT OWNER answers, " +
			"which orbit project crossings PROJECT_ID reads back. New work (task_create, " +
			"task_create_batch) is filed by sending the write again once that says APPROVED. A " +
			"move of a task that already exists (task_update) can be asked for when this " +
			"session's own project is the move's source or its target, and the owner's " +
			"confirmation moves the task: nothing has to be sent again."
	}
	return ""
}

// isResendableRunFailure says whether this attempt left the request unanswered.
//
// Two cases and no others. A non-HTTP error means the answer never arrived — the POST may well have
// been delivered and the run committed, which is the whole reason a named request exists. And
// `TASK_RUN_REQUEST_IN_PROGRESS` means the answer exists but is not ready, which is exactly the
// window a resend lands in. Every other refusal — a 400, a 403, a 409 `TASK_RUN_REQUEST_MISMATCH` —
// IS the result, and asking again can only repeat it.
func isResendableRunFailure(err error) bool {
	httpErr, answered := err.(*transportHTTPError)
	if !answered {
		return true
	}
	return httpErr.statusCode == http.StatusConflict && httpErr.code() == taskRunRequestInProgress
}

// startTask runs an owned task now, under the name its caller drew for this invocation.
//
// `triggerID` is threaded in rather than drawn here because "the same request" is a property of the
// INVOCATION, not of the HTTP attempt: a 307 replays this body verbatim (net/http replays a
// *bytes.Reader for us), and every attempt below reuses the token it was handed.
//
// An unnamed start does not leave this runner. The guard is here rather than only at the two call
// sites so the property belongs to the transport: every task_start this binary makes is named.
//
// AND THE NAME IS WHAT LICENSES THE RESEND. The case this exists for is the one a caller cannot
// see: the POST is delivered, the server commits the run, and the ANSWER is lost — a dropped
// connection, a killed proxy, a timeout. Without a resend the invocation fails, and the next
// `orbit task start` draws a NEW name and starts a SECOND run for work that is already running.
// With one, the retry carries the same name and the server answers it from the first delivery's
// receipt. That reasoning applies to this endpoint because it is idempotent UNDER THIS TOKEN, and
// to nothing else here — `do` is deliberately left without a retry of its own.
//
// What is resent, and what is not, is `isResendableRunFailure`: a missing answer, and the one
// refusal that means the answer is not ready yet. Every other refusal — 400, 403, 409
// `TASK_RUN_REQUEST_MISMATCH` — is the result, not a fault to paper over.
func (t *Transport) startTask(id, triggerID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if triggerID == "" {
		return nil, fmt.Errorf("refusing to start task %s unnamed: a run request without a triggerId cannot be retried safely", id)
	}
	// Built once, outside the loop, so every attempt is byte-identical by construction rather than
	// by two encoders agreeing.
	body := map[string]string{"triggerId": triggerID}
	path := "/runner/tasks/" + url.PathEscape(id) + "/execute"
	// The session asking, for the MCP tool and the CLI alike: the server holds what a session may start
	// to the session's own mode, and a person's shell has none to name.
	headers := sessionHeader(strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")))
	return deliverRunRequest(func() (json.RawMessage, error) {
		var out json.RawMessage
		err := t.doHeaders(nil, "POST", path, body, &out, taskOpTimeout, headers)
		return out, err
	})
}

// deliverRunRequest sends one named run request until it is answered, resending only what
// `isResendableRunFailure` says left it unanswered — the runner's door and the person's alike. The
// waits honour the server's retryAfter (deliverKeyed). Once the attempts are spent it returns the
// real last answer, not a summary of it: a caller that ran out of attempts while the control plane
// kept saying "being answered right now" needs to be told that.
func deliverRunRequest(send func() (json.RawMessage, error)) (json.RawMessage, error) {
	return deliverKeyed(send, isResendableRunFailure)
}

// A comment names the session it was written from, so the control plane can record which run of
// the task (and which attempt) it came from; with no session it is the author's alone.
func (t *Transport) commentTask(id, agentID, sessionID, bodyText string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/"+url.PathEscape(id)+"/comments",
		map[string]string{"body": bodyText}, &out, taskOpTimeout, taskCreateHeaders(agentID, sessionID))
	return out, err
}

// The declaration that this run's task is finished — the one thing that asks the account owner to
// confirm an OWNER_CONFIRMED task. Both attribution headers ride along: the session is the
// declaration's SUBJECT (the control plane takes it only from the task's own execution session,
// while that session is in a turn), so it is an authenticated header rather than a body field, for
// the same reason the evidence doors send one.
func (t *Transport) claimOwnerConfirmation(id, agentID, sessionID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if sessionID == "" {
		return nil, fmt.Errorf("session id is required to declare a task finished")
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/"+url.PathEscape(id)+"/owner-confirmation/claim",
		nil, &out, taskOpTimeout, taskCreateHeaders(agentID, sessionID))
	return out, err
}

// The reviewer's two answers to a confirmation request (docs/owner-confirmation-review-contract.md
// §3.5, §8). The reviewing session is the authenticated header, like a declaration's: whoever may
// review a request is decided by the control plane against the session the request was handed to,
// never by a field of the body.
func (t *Transport) reviewOwnerConfirmation(id, agentID, sessionID string, body interface{}) (json.RawMessage, error) {
	return t.answerOwnerConfirmationReview(id, agentID, sessionID, "review", body)
}

func (t *Transport) returnOwnerConfirmation(id, agentID, sessionID string, body interface{}) (json.RawMessage, error) {
	return t.answerOwnerConfirmationReview(id, agentID, sessionID, "return", body)
}

func (t *Transport) answerOwnerConfirmationReview(id, agentID, sessionID, verb string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	if sessionID == "" {
		return nil, fmt.Errorf("session id is required to review a confirmation request")
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/"+url.PathEscape(id)+"/owner-confirmation/"+verb,
		body, &out, taskOpTimeout, taskCreateHeaders(agentID, sessionID))
	return out, err
}

func (t *Transport) listTaskLists() (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, "GET", "/runner/task-lists", nil, &out, taskOpTimeout)
	return out, err
}

func (t *Transport) createTaskList(title string) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, "POST", "/runner/task-lists", map[string]string{"title": title}, &out, taskOpTimeout)
	return out, err
}

func (t *Transport) getTaskList(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "GET", "/runner/task-lists/"+url.PathEscape(id), nil, &out, taskOpTimeout)
	return out, err
}

// updateTaskList sends only the fields the caller set, so an agent adjusting one knob cannot
// blank the rest.
//
// Both attribution headers, via taskCreateHeaders: the agent alone is not enough. A policy
// revision records which run made it so a human reading the history months later can open that
// run and see the reasoning; with only the agent id the entry says "wikova changed this" of a
// workspace that has had thousands of sessions.
func (t *Transport) updateTaskList(id, agentID, sessionID string, body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	err := t.doHeaders(nil, "PATCH", "/runner/task-lists/"+url.PathEscape(id), body, &out, taskOpTimeout,
		taskCreateHeaders(agentID, sessionID))
	return out, err
}

// batchPreview asks what a batch create would do. Writes nothing; it fills the approval card.
func (t *Transport) batchPreview(agentID, sessionID string, body map[string]interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/tasks/batch-preview", body, &out, taskOpTimeout,
		taskCreateHeaders(agentID, sessionID))
	return out, err
}

// dagPreview asks what a batch of dependency edits would do. Writes nothing; the answer is what
// fills the approval card.
func (t *Transport) dagPreview(id string, body map[string]interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "POST", "/runner/task-lists/"+url.PathEscape(id)+"/dag-preview", body, &out, taskOpTimeout)
	return out, err
}

// dagApply commits that batch, after a human allowed it. The server re-validates rather than
// trusting the preview: approval happens at human speed and the graph may have moved.
//
// The session is passed rather than re-read from the environment: the caller already holds the
// identity it acts for (`orbit mcp` knows its session, the CLI resolves it once), and the server
// reads this header as WHO is writing — the rule that a restructure from a session needs the
// answered card hangs off it, so it must not depend on a second read that can disagree.
func (t *Transport) dagApply(id string, body map[string]interface{}, sessionID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/task-lists/"+url.PathEscape(id)+"/dag-apply", body, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

func (t *Transport) deleteTaskList(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "DELETE", "/runner/task-lists/"+url.PathEscape(id), nil, &out, taskOpTimeout, callingSessionHeader())
	return out, err
}

// ── Session orchestration ops for the `orbit mcp` server (L3) ──────────────
// Owner-scoped, runner-token-authenticated. Each call also carries the current session id
// and its signed credential so the server can prove which claimed process made the request.

// createSession spawns a session. requestID names this create (create_request.go): sent again under the
// same id, the server answers with the session the first delivery created. Empty sends no id.
func (t *Transport) createSession(parentSessionID, orchestrationToken, requestID string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestrationWith("POST", "/runner/sessions", body, &out, parentSessionID, orchestrationToken, taskOpTimeout,
		createRequestHeaders(nil, requestID))
	return out, err
}

// importSession is `orbit session import`'s create: record a PENDING session that imports the
// named Claude transcript off THIS machine's disk, and let the runner's import step (inside one
// claim, before the spawn) do the rest. A calling session goes through the orchestration gate
// with its credential, as create does; without one the machine's credential, or a service
// token, authenticates the process instead.
func (t *Transport) importSession(callerSessionID, orchestrationToken string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/sessions/import", body, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) listSessions(callerSessionID, orchestrationToken, query string) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestration("GET", "/runner/sessions"+query, nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) searchSessions(callerSessionID, orchestrationToken, query string) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestration("GET", "/runner/sessions/search"+query, nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) getSession(callerSessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("GET", "/runner/sessions/"+url.PathEscape(id), nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

// sessionTurns reads a bounded page of one of the owner's sessions' turns (`session_turns`). The query
// is sessionTurnsQuery's; the server bounds the page and every text whatever it says.
func (t *Transport) sessionTurns(callerSessionID, orchestrationToken, id, query string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("GET", "/runner/sessions/"+url.PathEscape(id)+"/turns"+query, nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) sendSessionMessage(callerSessionID, orchestrationToken, id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/sessions/"+url.PathEscape(id)+"/turns", body, &out, callerSessionID, orchestrationToken)
	return out, err
}

// sendSessionReply answers a session request this session was sent (`session_reply`,
// docs/session-request-reply-contract.md §3.2). Only the session the request was sent to may answer
// it, which the server reads off the same orchestration credential every session verb carries.
func (t *Transport) sendSessionReply(callerSessionID, orchestrationToken, requestID string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(requestID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/session-requests/"+url.PathEscape(requestID)+"/reply", body, &out, callerSessionID, orchestrationToken)
	return out, err
}

// interruptSession stops a session's current turn. A non-nil body carrying `message` makes
// it the atomic "stop that and do this instead" the browser sends: one transaction, so the
// follow-up cannot be deleted by the interrupt it travels with. nil is a plain interrupt.
func (t *Transport) interruptSession(callerSessionID, orchestrationToken, id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/sessions/"+url.PathEscape(id)+"/interrupt", body, &out, callerSessionID, orchestrationToken)
	return out, err
}

// mergeCallTimeout is how long the client waits for a merge request. Without a wait it is the
// ordinary op deadline; with one, the server is holding the response deliberately, so the client
// budget is the wait plus that same slack for the round trip.
func mergeCallTimeout(waitSeconds int) time.Duration {
	if waitSeconds <= 0 {
		return taskOpTimeout
	}
	return time.Duration(waitSeconds)*time.Second + taskOpTimeout
}

func (t *Transport) mergeSession(callerSessionID, orchestrationToken, id string, body interface{}, timeout time.Duration) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestrationTimeout("POST", "/runner/sessions/"+url.PathEscape(id)+"/merge", body, &out, callerSessionID, orchestrationToken, timeout)
	return out, err
}

// queuedMerge acts on a merge that waits behind a hold: "cancel" takes it out of the line, "include-newer"
// lets it take in the commits made since it was queued.
func (t *Transport) queuedMerge(callerSessionID, orchestrationToken, id, action string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/sessions/"+url.PathEscape(id)+"/queued-merge/"+action, nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

// recordMergeReceipt files one merge of a session's branch (§13.7). Plain runner credential, no
// orchestration header: it records work that already happened rather than asking another session's
// runner to do anything, so requiring an orchestration grant would mean the deployments that most
// need the audit are the ones that cannot write it.
func (t *Transport) recordMergeReceipt(id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, "POST", "/runner/sessions/"+url.PathEscape(id)+"/merge-receipts", body, &out, 20*time.Second)
	return out, err
}

func (t *Transport) listMergeReceipts(id string, limit int) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	path := "/runner/sessions/" + url.PathEscape(id) + "/merge-receipts"
	if limit > 0 {
		path += "?limit=" + strconv.Itoa(limit)
	}
	var out json.RawMessage
	err := t.do(nil, "GET", path, nil, &out, 20*time.Second)
	return out, err
}

func (t *Transport) endSession(callerSessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/sessions/"+url.PathEscape(id)+"/end", nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

// moveSession files a session in a folder of its workspace (or in none), or moves an ended one to
// another workspace: the Move panel's rules, refusals as a 409 with the reason.
func (t *Transport) moveSession(callerSessionID, orchestrationToken, id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/sessions/"+url.PathEscape(id)+"/move", body, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) completeSession(callerSessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	// /runner/sessions/:id/finalize is reserved for a runner reporting process teardown.
	// The explicit suffix keeps the user-facing Complete action unambiguous.
	path := "/runner/sessions/" + url.PathEscape(id) + "/complete-session"
	err := t.doOrchestration("POST", path, nil, &out, callerSessionID, orchestrationToken)
	if err == nil || !strings.Contains(err.Error(), "POST "+path+" -> 404 ") {
		return out, err
	}
	// New runners can overlap an older API replica that still exposes only /archive.
	out = nil
	legacyPath := "/runner/sessions/" + url.PathEscape(id) + "/archive"
	err = t.doOrchestration("POST", legacyPath, nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) deleteSession(callerSessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration(http.MethodDelete, "/runner/sessions/"+url.PathEscape(id), nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

// ── Watches for `orbit mcp` and `orbit watch` (docs/watch-contract.md §13) ─────────────────
// Each call carries the calling session and its signed credential, as the orchestration ops do: the
// server makes that session the observer of what it creates, confines every read and edit to that
// session's watches, and asks for the credential when a watch names sessions.

func (t *Transport) createWatch(callerSessionID, orchestrationToken string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestration(http.MethodPost, "/runner/watches", body, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) listWatches(callerSessionID, orchestrationToken, state string) (json.RawMessage, error) {
	path := "/runner/watches"
	if state != "" {
		path += "?state=" + url.QueryEscape(state)
	}
	var out json.RawMessage
	err := t.doOrchestration(http.MethodGet, path, nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) getWatch(callerSessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration(http.MethodGet, "/runner/watches/"+url.PathEscape(id), nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) updateWatch(callerSessionID, orchestrationToken, id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration(http.MethodPatch, "/runner/watches/"+url.PathEscape(id), body, &out, callerSessionID, orchestrationToken)
	return out, err
}

func (t *Transport) cancelWatch(callerSessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration(http.MethodPost, "/runner/watches/"+url.PathEscape(id)+"/cancel", nil, &out, callerSessionID, orchestrationToken)
	return out, err
}

// watchReleaseReceipt is what taking a watch back came to; contracts/watch.contract.json names the
// outcomes under agentSurface.release.
type watchReleaseReceipt struct {
	Outcome string          `json:"outcome"`
	Watch   json.RawMessage `json:"watch,omitempty"`
}

// releaseWatch takes back what a watch still owes the calling session once that session got its answer
// another way: session_create(wait) calls it when the new session settled inline.
func (t *Transport) releaseWatch(callerSessionID, orchestrationToken, id string) (watchReleaseReceipt, error) {
	var receipt watchReleaseReceipt
	if err := validatePathSegmentID(id); err != nil {
		return receipt, err
	}
	err := t.doOrchestration(http.MethodPost, "/runner/watches/"+url.PathEscape(id)+"/release", nil, &receipt, callerSessionID, orchestrationToken)
	return receipt, err
}

// ── Wiki ops for the `orbit mcp` server and `orbit wiki` (wiki_tools.go) ────────────────────────
//
// The runner wiki door (`/api/runner/wiki/*`) is reached with the calling session's header and the
// machine's runner token, and deliberately NOT with an orchestration credential: what a session may
// read is what its bound workspace shares, and proposing is not a power over anybody else's session,
// so a session without the orchestration grant still reads the wiki and proposes to it. The server
// resolves the space from the session header alone, which is why no request here carries one.
//
// Every call goes out through doWiki (wiki_retry.go): a read, or a write the server records at most once,
// is sent again through a deploy's 502s or a reset stream; any other write is sent once.

func (t *Transport) searchWiki(sessionID string, query wikiSearchQuery) (json.RawMessage, error) {
	values := url.Values{}
	if query.Q != "" {
		values.Set("q", query.Q)
	}
	for _, kind := range query.Kinds {
		values.Add("kind", kind)
	}
	if query.Topic != "" {
		values.Set("topic", query.Topic)
	}
	for _, path := range query.Paths {
		values.Add("paths", path)
	}
	if query.Limit > 0 {
		values.Set("limit", strconv.Itoa(query.Limit))
	}
	if query.IncludeChallenged {
		values.Set("includeChallenged", "true")
	}
	path := "/runner/wiki/search"
	if encoded := values.Encode(); encoded != "" {
		path += "?" + encoded
	}
	var out json.RawMessage
	_, err := t.doWiki(http.MethodGet, path, nil, &out, taskOpTimeout, sessionHeader(sessionID), true)
	return out, err
}

// getWikiEntry reads one entry. include is the door's own parameter: "" (its default) carries the
// entry with its sources, "none" carries it alone, and "all" adds its history.
func (t *Transport) getWikiEntry(sessionID, id, include string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	path := "/runner/wiki/entries/" + url.PathEscape(id)
	if include != "" {
		path += "?include=" + url.QueryEscape(include)
	}
	var out json.RawMessage
	_, err := t.doWiki(http.MethodGet, path, nil, &out, taskOpTimeout, sessionHeader(sessionID), true)
	return out, err
}

// proposeWikiChangeset is the one write an agent has. Its answer is per op, and a batch none of
// whose ops was recorded comes back as a 4xx carrying that answer — wikiProposeAnswerIn reads it.
func (t *Transport) proposeWikiChangeset(sessionID string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	_, err := t.doWiki(http.MethodPost, "/runner/wiki/changesets", body, &out, taskOpTimeout, sessionHeader(sessionID), wikiRecordsOnce(body))
	return out, err
}

// writeWikiNote keeps what the calling session tells the wiki (`wiki_note`). A note is kept by its content and what it
// corrects is filed under a key of the note's, so a request that lands twice records once: it is sent again like a read.
func (t *Transport) writeWikiNote(sessionID string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	_, err := t.doWiki(http.MethodPost, "/runner/wiki/notes", body, &out, taskOpTimeout, sessionHeader(sessionID), true)
	return out, err
}

// draftWiki makes a card in the calling wiki chat (`wiki_draft`, contract `agentSurface.chat.draft`). It is made under the
// call's idempotency key, so a request that lands twice answers with the card the first made: it is sent again like a read.
func (t *Transport) draftWiki(sessionID string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	_, err := t.doWiki(http.MethodPost, "/runner/wiki/drafts", body, &out, taskOpTimeout, sessionHeader(sessionID), wikiRecordsOnce(body))
	return out, err
}

// readWiki is a wiki chat's read of its space (`wiki_read`, contract `chat.read`). Only a read: it is sent again like one.
func (t *Transport) readWiki(sessionID string, query wikiReadQueryArgs) (json.RawMessage, error) {
	values := url.Values{}
	for name, value := range map[string]string{"q": query.Q, "doc": query.Doc, "section": query.Section, "draft": query.Draft, "more": query.More} {
		if value != "" {
			values.Set(name, value)
		}
	}
	path := "/runner/wiki/read"
	if encoded := values.Encode(); encoded != "" {
		path += "?" + encoded
	}
	var out json.RawMessage
	_, err := t.doWiki(http.MethodGet, path, nil, &out, taskOpTimeout, sessionHeader(sessionID), true)
	return out, err
}

// listWikiVerifications reads one page of the ops the calling session proposed that wait for their
// verification in a space (`orbit wiki verify`, contract `reviewModes.verification.list`). route is the
// path after the space.
func (t *Transport) listWikiVerifications(route, sessionID, spaceID, after string, limit int) (json.RawMessage, error) {
	if err := validatePathSegmentID(spaceID); err != nil {
		return nil, err
	}
	values := url.Values{}
	values.Set("limit", strconv.Itoa(limit))
	if after != "" {
		values.Set("after", after)
	}
	var out json.RawMessage
	path := "/runner/wiki/spaces/" + url.PathEscape(spaceID) + "/" + route + "?" + values.Encode()
	_, err := t.doWiki(http.MethodGet, path, nil, &out, taskOpTimeout, sessionHeader(sessionID), true)
	return out, err
}

// requestWikiVerification asks the server to verify the ops the calling session proposed in a space
// (contract `reviewModes.verification.routes.request`, `servedBy`): what `orbit wiki verify` calls where
// the list answered that this deployment verifies on the server, before it waits for the verdicts. One
// queued job per session and space, so asking twice while one is queued is one job; the answer names it,
// and answers `servedBy: runner` with no job where the server does not run for the account.
func (t *Transport) requestWikiVerification(sessionID, spaceID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(spaceID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	path := "/runner/wiki/spaces/" + url.PathEscape(spaceID) + "/verifications/request"
	_, err := t.doWiki(http.MethodPost, path, nil, &out, taskOpTimeout, sessionHeader(sessionID), true)
	return out, err
}

// ── Service tokens for headless processes (`orbit token`) ──────────────────
// Runner-token authenticated on purpose: a service token can never mint another, so a leaked
// bridge credential cannot renew itself or widen its own scope.

func (t *Transport) mintServiceToken(body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, http.MethodPost, "/runner/service-tokens", body, &out, taskOpTimeout)
	return out, err
}

func (t *Transport) listServiceTokens() (json.RawMessage, error) {
	var out json.RawMessage
	err := t.do(nil, http.MethodGet, "/runner/service-tokens", nil, &out, taskOpTimeout)
	return out, err
}

func (t *Transport) revokeServiceToken(id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.do(nil, http.MethodDelete, "/runner/service-tokens/"+url.PathEscape(id), nil, &out, taskOpTimeout)
	return out, err
}

// ── Agent management ops for the `orbit mcp` server (L3 orchestration) ──────
// Owner-scoped via the runner token; gated server-side on the CALLING session's agent
// having orchestration enabled (proved by the session id plus its signed credential).

func orchestratorHeaders(sessionID, orchestrationToken string) map[string]string {
	if sessionID == "" && orchestrationToken == "" {
		return nil
	}
	headers := make(map[string]string, 2)
	if sessionID != "" {
		headers["X-Orbit-Session-Id"] = sessionID
	}
	if orchestrationToken != "" {
		headers["X-Orbit-Session-Token"] = orchestrationToken
	}
	return headers
}

func isRefreshableOrchestrationCredentialError(err error) bool {
	var httpErr *transportHTTPError
	if !errors.As(err, &httpErr) || httpErr.statusCode != http.StatusForbidden {
		return false
	}
	var response struct {
		Code string `json:"code"`
	}
	if json.Unmarshal([]byte(httpErr.body), &response) == nil {
		switch strings.ToUpper(strings.TrimSpace(response.Code)) {
		case orchestrationCredentialMissing, orchestrationCredentialInvalid:
			return true
		}
	}
	// Message fallback keeps a new runner compatible with a server being rolled
	// from the pre-code credential protocol. New servers return the stable code.
	message := strings.ToLower(httpErr.body)
	message = strings.NewReplacer("_", " ", "-", " ").Replace(message)
	return strings.Contains(message, "orchestration") &&
		(strings.Contains(message, "credential") || strings.Contains(message, "token")) &&
		(strings.Contains(message, "missing") || strings.Contains(message, "invalid"))
}

func credentialForOrchestrationRequest(sessionID, fallback string) (string, error) {
	token, err := loadOrchestrationCredential(sessionID)
	if err == nil {
		return token, nil
	}
	if !os.IsNotExist(err) {
		return "", fmt.Errorf("read session orchestration credential: %w", err)
	}
	return strings.TrimSpace(fallback), nil
}

func (t *Transport) refreshOrchestrationCredential(sessionID string) (string, error) {
	if err := validatePathSegmentID(sessionID); err != nil {
		return "", fmt.Errorf("session %w", err)
	}
	var response struct {
		OrchestrationToken string `json:"orchestrationToken"`
	}
	path := "/runner/sessions/" + url.PathEscape(sessionID) + "/orchestration-credential"
	if err := t.do(nil, http.MethodPost, path, nil, &response, taskOpTimeout); err != nil {
		return "", err
	}
	token := strings.TrimSpace(response.OrchestrationToken)
	if token == "" {
		return "", fmt.Errorf("server returned an empty session orchestration credential")
	}
	if err := storeOrchestrationCredential(sessionID, token); err != nil {
		return "", fmt.Errorf("store refreshed session orchestration credential: %w", err)
	}
	return token, nil
}

// doOrchestration reads the credential dynamically, then refreshes and retries
// exactly once only when the server explicitly identifies it as missing/invalid.
func (t *Transport) doOrchestration(method, path string, body, out interface{}, sessionID, fallbackToken string) error {
	return t.doOrchestrationTimeout(method, path, body, out, sessionID, fallbackToken, taskOpTimeout)
}

// doOrchestrationTimeout is doOrchestration for the one request that is allowed to take longer than
// an ordinary op: a merge the caller asked the server to WAIT for. The client deadline has to
// outlast the server's wait, or every successful wait comes back as a transport error and the
// answer the caller asked for is the one thing they never see.
func (t *Transport) doOrchestrationTimeout(method, path string, body, out interface{}, sessionID, fallbackToken string, timeout time.Duration) error {
	return t.doOrchestrationWith(method, path, body, out, sessionID, fallbackToken, timeout, nil)
}

// doOrchestrationWith is doOrchestrationTimeout with headers of the request's own beside the credential.
func (t *Transport) doOrchestrationWith(method, path string, body, out interface{}, sessionID, fallbackToken string, timeout time.Duration, extra map[string]string) error {
	// A headless caller (launchd/cron) has no calling session, so there is no session-bound
	// credential to read or refresh: the runner token alone authenticates, and the server
	// narrows the request to this runner's own sessions.
	if strings.TrimSpace(sessionID) == "" {
		return t.doHeaders(nil, method, path, body, out, timeout, extra)
	}
	token, err := credentialForOrchestrationRequest(sessionID, fallbackToken)
	if err != nil {
		return err
	}
	err = t.doHeaders(nil, method, path, body, out, timeout, createRequestMerge(orchestratorHeaders(sessionID, token), extra))
	if !isRefreshableOrchestrationCredentialError(err) {
		return err
	}
	token, refreshErr := t.refreshOrchestrationCredential(sessionID)
	if refreshErr != nil {
		return fmt.Errorf("refresh session orchestration credential: %w", refreshErr)
	}
	return t.doHeaders(nil, method, path, body, out, timeout, createRequestMerge(orchestratorHeaders(sessionID, token), extra))
}

func (t *Transport) listAgents(sessionID, orchestrationToken string) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestration("GET", "/runner/agents", nil, &out, sessionID, orchestrationToken)
	return out, err
}

// listRunners is the account's runners, for the runnerId createAgent and updateAgent take.
func (t *Transport) listRunners(sessionID, orchestrationToken string) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestration("GET", "/runner/runners", nil, &out, sessionID, orchestrationToken)
	return out, err
}

// requestEngineInstall asks one of the account's runners to install an engine CLI, or (mode "update")
// to update the CLIs on it: the web's Install, relayed on that runner's next heartbeat.
func (t *Transport) requestEngineInstall(sessionID, orchestrationToken, runnerID, engine, mode string) (json.RawMessage, error) {
	if err := validatePathSegmentID(runnerID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/runners/"+url.PathEscape(runnerID)+"/engine-install",
		map[string]string{"engine": engine, "mode": mode}, &out, sessionID, orchestrationToken)
	return out, err
}

// engineInstallState is that runner's engine relay as the web's runner page reads it.
func (t *Transport) engineInstallState(sessionID, orchestrationToken, runnerID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(runnerID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("GET", "/runner/runners/"+url.PathEscape(runnerID)+"/engine-install", nil, &out, sessionID, orchestrationToken)
	return out, err
}

func (t *Transport) requestWorktreeReclaim(sessionID, orchestrationToken, runnerID string, includeIdle bool) (json.RawMessage, error) {
	if err := validatePathSegmentID(runnerID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/runners/"+url.PathEscape(runnerID)+"/worktree-reclaim",
		map[string]bool{"includeIdle": includeIdle}, &out, sessionID, orchestrationToken)
	return out, err
}

func (t *Transport) worktreeReclaimState(sessionID, orchestrationToken, runnerID, operationID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(runnerID); err != nil {
		return nil, err
	}
	if err := validatePathSegmentID(operationID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	path := "/runner/runners/" + url.PathEscape(runnerID) + "/worktree-reclaim?operationId=" + url.QueryEscape(operationID)
	err := t.doOrchestration("GET", path, nil, &out, sessionID, orchestrationToken)
	return out, err
}

func (t *Transport) createAgent(sessionID, orchestrationToken string, body interface{}) (json.RawMessage, error) {
	var out json.RawMessage
	err := t.doOrchestration("POST", "/runner/agents", body, &out, sessionID, orchestrationToken)
	return out, err
}

func (t *Transport) updateAgent(sessionID, orchestrationToken, id string, body interface{}) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("PATCH", "/runner/agents/"+url.PathEscape(id), body, &out, sessionID, orchestrationToken)
	return out, err
}

// deleteRunner deletes one of the account's runners, with the workspaces bound to it, and deleteAgent one
// of its workspaces: each on the confirmation card the account owner answered in this session, which the
// caller raises first (askBeforeCreate). The server reads that card back and deletes nothing without it.
func (t *Transport) deleteRunner(sessionID, orchestrationToken, runnerID string) (json.RawMessage, error) {
	if err := validatePathSegmentID(runnerID); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("DELETE", "/runner/runners/"+url.PathEscape(runnerID), nil, &out, sessionID, orchestrationToken)
	return out, err
}

func (t *Transport) deleteAgent(sessionID, orchestrationToken, id string) (json.RawMessage, error) {
	if err := validatePathSegmentID(id); err != nil {
		return nil, err
	}
	var out json.RawMessage
	err := t.doOrchestration("DELETE", "/runner/workspaces/"+url.PathEscape(id), nil, &out, sessionID, orchestrationToken)
	return out, err
}
