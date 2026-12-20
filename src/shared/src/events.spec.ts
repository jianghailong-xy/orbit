import { describe, expect, it } from 'vitest';
import {
  orbitWorkflowLaunchReceipt,
  isApiErrorText,
  isAsyncAgentLaunchAck,
  isAuthErrorText,
  isBenignEngineStderr,
  isConnectionFailureText,
  isRateLimitApiErrorText,
  DROPPED_CONNECTION_ERROR_PREFIX,
  isDroppedConnectionErrorText,
  NETWORK_ISSUE_ERROR_PREFIX,
  isNetworkIssueErrorText,
  ANTIGRAVITY_EXITED_ERROR_PREFIXES,
  isAntigravityExitedErrorText,
  CHECKOUT_INSPECT_ERROR_PREFIX,
  isCheckoutInspectErrorText,
  isRetryableApiErrorText,
  isUsageLimitErrorText,
  quotaLimitModel,
  RATE_LIMIT_ENGINE_ERROR_PREFIX,
  RETRYABLE_ENGINE_ERROR_PREFIXES,
  toolResultText,
  workflowLaunchReceipt,
} from './events';

describe('toolResultText', () => {
  it('passes a plain string through', () => {
    expect(toolResultText('running in background with ID: abc')).toBe(
      'running in background with ID: abc',
    );
  });

  it('flattens an array of text blocks', () => {
    expect(toolResultText([{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }])).toBe(
      'hello world',
    );
  });

  it('is empty for null / non-text content', () => {
    expect(toolResultText(null)).toBe('');
    expect(toolResultText(undefined)).toBe('');
    expect(toolResultText([{ type: 'image' }])).toBe('');
  });
});

describe('isAsyncAgentLaunchAck', () => {
  it('flags the async-agent launch acknowledgement (array form)', () => {
    const ack = [
      {
        type: 'text',
        text: 'Async agent launched successfully. (This tool result is internal metadata …) agentId: a56fe4c708d8c5292',
      },
    ];
    expect(isAsyncAgentLaunchAck(ack)).toBe(true);
  });

  it('does not flag a synchronous sub-agent completion report', () => {
    const report = [{ type: 'text', text: 'I now have a complete picture. Here is my research report.' }];
    expect(isAsyncAgentLaunchAck(report)).toBe(false);
  });

  it('does not flag an ordinary tool result', () => {
    expect(isAsyncAgentLaunchAck('/path/to/file.swift')).toBe(false);
    expect(isAsyncAgentLaunchAck(null)).toBe(false);
  });
});

describe('workflowLaunchReceipt', () => {
  // Verbatim from a production session (claude 2.1.282), transcript dir shortened.
  const RECEIPT =
    'Workflow launched in background. Task ID: w2f3yv1s8\n' +
    'Summary: First-principles + web research on the right artifact form; 3 competing designs; 2 judges\n' +
    'Transcript dir: /root/.claude/projects/x/subagents/workflows/wf_37d4e19e-c97';

  it('reads the task id and summary off a launch receipt', () => {
    expect(workflowLaunchReceipt(RECEIPT)).toEqual({
      taskId: 'w2f3yv1s8',
      summary: 'First-principles + web research on the right artifact form; 3 competing designs; 2 judges',
    });
    expect(workflowLaunchReceipt([{ type: 'text', text: RECEIPT }])?.taskId).toBe('w2f3yv1s8');
  });

  it('is null for anything that is not the receipt itself', () => {
    expect(workflowLaunchReceipt('Error: script must begin with export const meta')).toBeNull();
    expect(workflowLaunchReceipt(`The tool said: ${RECEIPT}`)).toBeNull();
    expect(workflowLaunchReceipt(null)).toBeNull();
  });
});

describe('isApiErrorText', () => {
  it('flags an API Error prefix', () => {
    expect(isApiErrorText('API Error: 500')).toBe(true);
    expect(isApiErrorText('   API Error: overloaded')).toBe(true);
  });
  it('ignores normal text', () => {
    expect(isApiErrorText('all good')).toBe(false);
    expect(isApiErrorText(null)).toBe(false);
  });
});

describe('isRetryableApiErrorText', () => {
  it('flags the provider being briefly unable to answer', () => {
    expect(
      isRetryableApiErrorText(
        'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      ),
    ).toBe(true);
    expect(
      isRetryableApiErrorText(
        'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}',
      ),
    ).toBe(true);
    expect(isRetryableApiErrorText('API Error: 503 Service Unavailable')).toBe(true);
  });

  it('flags a call that never reached a status code', () => {
    // Verbatim from the turn-complete fixture — the stream died mid-reply. All three wordings
    // have been observed on FAILED sessions.
    expect(isRetryableApiErrorText('API Error: Connection closed mid-response.')).toBe(true);
    expect(
      isRetryableApiErrorText(
        'API Error: Connection lost mid-response. The response above may be incomplete.',
      ),
    ).toBe(true);
    expect(
      isRetryableApiErrorText(
        'API Error: Response stalled mid-stream. The response above may be incomplete.',
      ),
    ).toBe(true);
    expect(isRetryableApiErrorText('API Error: Connection error.')).toBe(true);
    expect(isRetryableApiErrorText('API Error: Request timed out.')).toBe(true);
  });

  // Verbatim from a DeepSeek session: the stream stayed silent until the runtime's watchdog gave
  // up, and the non-streaming request it fell back to was answered with something not a reply.
  it('flags the runtime’s non-streaming fallback failing after a dead stream', () => {
    expect(
      isRetryableApiErrorText(
        'API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy ' +
          'or gateway intercepting the request. Response: content-type json, body is JSON but ' +
          'not a Message, size unknown, request-id absent, server other, intermediary headers ' +
          'content-encoding transfer-encoding via x-amz-* x-cache. This was the non-streaming ' +
          'retry of streaming request (no Anthropic request-id), which failed with: watchdog; ' +
          '0 stream events received.',
      ),
    ).toBe(true);
  });

  it('leaves alone the errors a re-send reproduces exactly', () => {
    expect(
      isRetryableApiErrorText(
        'API Error: 400 {"type":"error","error":{"type":"invalid_request_error",' +
          '"message":"prompt is too long: 234523 tokens > 200000 maximum"}}',
      ),
    ).toBe(false);
    expect(
      isRetryableApiErrorText('API Error: 400 Output blocked by content filtering policy'),
    ).toBe(false);
    expect(isRetryableApiErrorText('API Error: 401 Unauthorized')).toBe(false);
  });

  // The status wins over anything the body happens to say: a 400 is a 400.
  it('does not let body wording override the status', () => {
    expect(isRetryableApiErrorText('API Error: 400 the request timed out earlier')).toBe(false);
    // The wrapper shape is equally authoritative.
    expect(
      isRetryableApiErrorText(
        'API Error: Request rejected (400) · Output blocked by content filtering policy',
      ),
    ).toBe(false);
  });

  // Codex words its own and reports it as the turn's error, with no `API Error` prefix.
  it('flags a runtime naming the overload in its own words', () => {
    expect(
      isRetryableApiErrorText('Selected model is at capacity. Please try a different model.'),
    ).toBe(true);
    expect(
      isRetryableApiErrorText('  Selected model is at capacity. Please try a different model.'),
    ).toBe(true);
    // Only as the whole message: a reply that investigates one quotes it mid-paragraph.
    expect(
      isRetryableApiErrorText(
        'The run died on "Selected model is at capacity. Please try a different model." — retrying.',
      ),
    ).toBe(false);
  });

  it('flags Codex exhausting its request retries on a 429', () => {
    const error = 'exceeded retry limit, last status: 429 Too Many Requests';
    expect(
      isRetryableApiErrorText(`${error}, request id: 95e00d6c-68cc-4d64-b4da-01a6252260c2`),
    ).toBe(true);
    expect(isRetryableApiErrorText(error)).toBe(true);
    expect(isRetryableApiErrorText(`  ${error}`)).toBe(true);
    expect(isRetryableApiErrorText(`The run failed with "${error}".`)).toBe(false);
    expect(isRetryableApiErrorText('exceeded retry limit')).toBe(false);
    expect(isRetryableApiErrorText('exceeded retry limit, last status: 400 Bad Request')).toBe(false);
    expect(isRetryableApiErrorText('exceeded retry limit, last status: 401 Unauthorized')).toBe(false);
  });

  it('retries an Antigravity request whose connection dropped before Google answered', () => {
    // Production, 2026-12-04: a runner behind a fake-IP proxy lost the upload of a 387k-token turn.
    const error =
      'agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe';
    expect(isRetryableApiErrorText(error)).toBe(true);
    expect(isRetryableApiErrorText(`  ${error}`)).toBe(true);
    expect(isDroppedConnectionErrorText(error)).toBe(true);
    // Google answered these, with a status: a refusal a re-send reproduces, or a quota with its own card.
    expect(isRetryableApiErrorText('agent executor error: generating and executing: Error 400, Message: API key not valid.')).toBe(false);
    expect(isDroppedConnectionErrorText('agent executor error: generating and executing: Error 429, Message: You exceeded your current quota')).toBe(false);
    // A reply that only mentions the sentence is not one.
    expect(isRetryableApiErrorText(`The run failed with "${error}".`)).toBe(false);
    expect(isDroppedConnectionErrorText(`The run failed with "${error}".`)).toBe(false);
    expect(isDroppedConnectionErrorText(null)).toBe(false);
    // Spelled twice for the parity checks (see the rate-limit case below): the two must stay equal.
    expect(RETRYABLE_ENGINE_ERROR_PREFIXES).toContain(DROPPED_CONNECTION_ERROR_PREFIX);
  });

  it('retries Antigravity saying it could not reach Google’s server', () => {
    // A user's session, 2026-12-16: agy's own sentence, three times in one turn, nothing else stored.
    const error = 'There was a network issue connecting to the server, please try again.';
    expect(isRetryableApiErrorText(error)).toBe(true);
    expect(isRetryableApiErrorText(`  ${error}`)).toBe(true);
    expect(isNetworkIssueErrorText(error)).toBe(true);
    // It is not the dropped-connection wrapper, whose card promises that nothing ran.
    expect(isDroppedConnectionErrorText(error)).toBe(false);
    // A reply that only mentions the sentence is not one.
    expect(isRetryableApiErrorText(`agy said "${error}" twice before it answered.`)).toBe(false);
    expect(isNetworkIssueErrorText(`agy said "${error}"`)).toBe(false);
    expect(isNetworkIssueErrorText(null)).toBe(false);
    // Spelled twice for the parity checks: the two must stay equal.
    expect(RETRYABLE_ENGINE_ERROR_PREFIXES).toContain(NETWORK_ISSUE_ERROR_PREFIX);
    // Runner's unreachable Google sign-in check is also retried as a network issue.
    const googleCheck =
      'Antigravity could not check its Google sign-in: agy could not reach Google (a network error). The sign-in may still be valid — check this runner\'s network, then try again.';
    expect(isRetryableApiErrorText(googleCheck)).toBe(true);
    expect(isNetworkIssueErrorText(googleCheck)).toBe(true);
    expect(isDroppedConnectionErrorText(googleCheck)).toBe(false);
  });

  it('retries Antigravity exiting abnormally before finishing the turn or during ACP startup', () => {
    const code2 = 'Antigravity exited with code 2 before finishing the turn';
    const cleanExit = 'Antigravity exited before finishing the turn';
    const killed = 'Antigravity signal: killed before finishing the turn';
    const acpInit =
      'failed to start Antigravity: initialize agy acp: Antigravity exited with code 2 before finishing the turn';
    const acpAuth =
      'failed to start Antigravity: authenticate agy acp: context deadline exceeded';
    const acpNew =
      'failed to start Antigravity: session/new: context deadline exceeded';
    const acpResume =
      'failed to start Antigravity: session/resume: Antigravity exited with code 2 before finishing the turn';
    const acpSetMode =
      'failed to start Antigravity: session/set_mode(accept-edits): context deadline exceeded';
    const acpSetModel =
      'failed to start Antigravity: session/set_model: context deadline exceeded';
    const acpNoSession =
      'failed to start Antigravity: agy acp returned no sessionId';
    const geminiDir =
      'failed to start Antigravity: prepare the private Gemini directory: input/output error';
    const sendPrompt =
      'send prompt to Antigravity: write |1: broken pipe';
    for (const error of [code2, cleanExit, killed, acpInit, acpAuth, acpNew, acpResume, acpSetMode, acpSetModel, acpNoSession, geminiDir, sendPrompt]) {
      expect(isRetryableApiErrorText(error)).toBe(true);
      expect(isRetryableApiErrorText(`  ${error}`)).toBe(true);
      expect(isAntigravityExitedErrorText(error)).toBe(true);
    }
    // An explicit model rejection is not an abnormal exit or transient timeout.
    expect(isRetryableApiErrorText('failed to start Antigravity: set model "bad-model": unknown model')).toBe(false);
    // Policy refusals, missing binaries and ordinary replies mentioning the sentence are not abnormal exits.
    expect(isAntigravityExitedErrorText('failed to start Antigravity: Antigravity CLI ("agy") not found')).toBe(false);
    expect(isRetryableApiErrorText('failed to start Antigravity: Antigravity CLI ("agy") not found')).toBe(false);
    expect(isAntigravityExitedErrorText('Antigravity requires a newer Orbit runner; update this runner first')).toBe(false);
    expect(isAntigravityExitedErrorText(`Session failed: "${code2}".`)).toBe(false);
    expect(isRetryableApiErrorText(`Session failed: "${code2}".`)).toBe(false);
    expect(isAntigravityExitedErrorText(null)).toBe(false);
    for (const prefix of ANTIGRAVITY_EXITED_ERROR_PREFIXES) {
      expect(RETRYABLE_ENGINE_ERROR_PREFIXES).toContain(prefix);
    }
  });

  it('retries a checkout .agents or project MCP inspection filesystem error, and not a policy refusal', () => {
    const ioError =
      'cannot safely inspect the checkout\'s .agents configuration: inspect "/home/orbit/orbit/.git": stat /home/orbit/orbit/.git: input/output error';
    const pathError = 'cannot safely inspect /home/orbit/orbit/.agents/hooks.json: input/output error';
    for (const error of [ioError, pathError]) {
      expect(isRetryableApiErrorText(error)).toBe(true);
      expect(isRetryableApiErrorText(`  ${error}`)).toBe(true);
      expect(isCheckoutInspectErrorText(error)).toBe(true);
    }
    const refusal =
      "refusing to start Antigravity: the checkout's /repo/.agents/hooks.json may run commands outside Orbit's permission policy (agy runs it in every mode). Switch this session to Bypass permissions, or remove it if you don't need it";
    expect(isRetryableApiErrorText(refusal)).toBe(false);
    expect(isCheckoutInspectErrorText(refusal)).toBe(false);
    expect(isCheckoutInspectErrorText(`Failed with "${ioError}"`)).toBe(false);
    expect(isCheckoutInspectErrorText(null)).toBe(false);
    expect(RETRYABLE_ENGINE_ERROR_PREFIXES).toContain(CHECKOUT_INSPECT_ERROR_PREFIX);
  });

  it('retries Antigravity giving up after the model’s reply failed to generate', () => {
    // The owner's session, 2026-12-13.
    const error =
      'agent executor error: generating and executing: A response attempt was discarded due to a generation error Output retries exhausted after 4 attempts';
    expect(isRetryableApiErrorText(error)).toBe(true);
    expect(isRetryableApiErrorText(`The run failed with "${error}".`)).toBe(false);
  });

  it('retries Antigravity refusing a model and effort that Google’s model list briefly left out', () => {
    // Production, 2026-12-09: the same flags started 12 seconds later.
    const error =
      'invalid model selection (--model "gemini-4-neon" --effort "high"): --effort is not supported for model "gemini-4-neon"';
    expect(isRetryableApiErrorText(error)).toBe(true);
    expect(isRetryableApiErrorText(`The run failed with "${error}".`)).toBe(false);
  });

  it('tells a rate limit apart from the rest of the transient list — the one a pool can answer', () => {
    const error = 'exceeded retry limit, last status: 429 Too Many Requests';
    expect(isRateLimitApiErrorText(`${error}, request id: 95e00d6c-68cc-4d64-b4da-01a6252260c2`)).toBe(true);
    expect(isRateLimitApiErrorText(`  ${error}`)).toBe(true);
    // Still retryable: the pool's answer is preferred where there is one, not the classification replaced.
    expect(isRetryableApiErrorText(error)).toBe(true);
    // An overloaded model is transient too, and says nothing about the credential a session runs on — and
    // an unplaced 429 is not one codex worded this way.
    expect(isRateLimitApiErrorText('selected model is at capacity')).toBe(false);
    expect(isRateLimitApiErrorText('API Error: 529 overloaded_error')).toBe(false);
    expect(isRateLimitApiErrorText('exceeded retry limit')).toBe(false);
    expect(isRateLimitApiErrorText(null)).toBe(false);
    // The prefix is spelled twice on purpose: the list holds the literal so that macos/OrbitKit's
    // EngineErrorsParityTests, which parses that list's own source text, can see it — an entry that is a
    // reference, or one that arrives through a spread, is invisible to it. This is what keeps the two
    // spellings equal; without it, editing one and not the other is a silent drift between what Orbit
    // retries on and what it treats as a rate limit.
    expect(RETRYABLE_ENGINE_ERROR_PREFIXES).toContain(RATE_LIMIT_ENGINE_ERROR_PREFIX);
  });

  it('does not retry what it cannot place', () => {
    expect(isRetryableApiErrorText('API Error: something new nobody has seen')).toBe(false);
    expect(isRetryableApiErrorText('all good')).toBe(false);
    expect(isRetryableApiErrorText(null)).toBe(false);
  });

  // Cloudflare's block page and a dropped socket, verbatim from FAILED sessions' assistant text on
  // 2026-11-13 (two dozen sessions, three machines, every credential intact). Claude Code wraps both
  // in "Failed to authenticate", so the prefix alone would read as a credential rejection — the
  // page, or the socket, is what says otherwise.
  it('retries a failure of the connection, which clears on its own', () => {
    const blocked = 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare';
    expect(isConnectionFailureText(blocked)).toBe(true);
    expect(isRetryableApiErrorText(blocked)).toBe(true);
    expect(isRetryableApiErrorText('API Error: 403 Attention Required! | Cloudflare')).toBe(true);
    const reset =
      'Failed to authenticate. API Error: 403 ECONNRESET: The socket connection was closed unexpectedly. '
      + 'For more information, pass `verbose: true` in the second argument to fetch()';
    expect(isConnectionFailureText(reset)).toBe(true);
    expect(isRetryableApiErrorText(reset)).toBe(true);
    // DashScope's gateway timing out on its upstream, under a 406 that is not about the request.
    const timedOut =
      'API Error: 406 Post "https://dashscope-intl.aliyuncs.com/apps/anthropic/v1/messages": read tcp '
      + '[fdbd:dc53:2a:630::37]:38248->[64:ff9b::2fec:75bf]:443: read: connection timed out';
    expect(isConnectionFailureText(timedOut)).toBe(true);
    expect(isRetryableApiErrorText(timedOut)).toBe(true);
    expect(isRetryableApiErrorText('API Error: 406 Not Acceptable')).toBe(false);
    // The same 403 with neither wording is still a fact about the request: no re-send.
    expect(isRetryableApiErrorText('Failed to authenticate. API Error: 403 Request not allowed')).toBe(false);
    // Anchored like the other classifications: a reply that merely quotes one is an ordinary reply,
    // and re-sending it would send the user's message twice.
    for (const quoted of [
      'The run died on "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare" — retrying.',
      `The run died on "${reset}" — retrying.`,
    ]) {
      expect(isConnectionFailureText(quoted)).toBe(false);
      expect(isRetryableApiErrorText(quoted)).toBe(false);
    }
  });

  // Every distinct `API Error:` reply in the production database, verbatim, with the call this
  // classifier has to make on each. Guessing at wording is what the marker list forbids, so the
  // list of things actually seen in the wild is the test: a new one shows up here first.
  it.each([
    ['API Error: 400 Output blocked by content filtering policy', false],
    ['API Error: Output blocked by content filtering policy', false],
    ['API Error: 402 Insufficient Balance', false],
    ['API Error: an image in the conversation could not be processed and was removed.', false],
    ['API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again', true],
    // The account rate limit (an API key) in the runtime's wrapper shape, where the status sits
    // mid-sentence instead of leading — it is the same 429.
    [
      "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.",
      true,
    ],
    ['API Error: Overloaded', true],
    ['API Error: 500 Internal server error. This is a server-side issue, usually temporary', true],
    // The same failure without a status: the runtime prints one only when it got a response.
    ['API Error: Internal server error', true],
    ['API Error: Connection closed mid-response. The response above may be incomplete.', true],
  ])('%s → retryable: %s', (text, retryable) => {
    expect(isRetryableApiErrorText(text as string)).toBe(retryable);
  });
});

describe('isAuthErrorText', () => {
  it('flags the expired-OAuth text the runtime emits', () => {
    expect(
      isAuthErrorText('Failed to authenticate: OAuth session expired and could not be refreshed'),
    ).toBe(true);
    expect(isAuthErrorText('  Failed to authenticate: invalid API key')).toBe(true);
  });
  it('ignores normal text', () => {
    expect(isAuthErrorText('all good')).toBe(false);
    expect(isAuthErrorText(null)).toBe(false);
  });
  // A 403 Cloudflare answered at the edge, or a socket that dropped, not a credential the API
  // rejected. The prefix is the runtime's; the page and the socket are the connection's. Reading
  // either as a sign-in failure moved sessions off accounts whose credentials were intact
  // (2026-11-13), so both are excluded here and retried instead.
  it('does not read a failure of the connection as a sign-in failure', () => {
    expect(
      isAuthErrorText('Failed to authenticate. API Error: 403 Attention Required! | Cloudflare'),
    ).toBe(false);
    expect(
      isAuthErrorText(
        'Failed to authenticate. API Error: 403 ECONNRESET: The socket connection was closed unexpectedly. '
        + 'For more information, pass `verbose: true` in the second argument to fetch()',
      ),
    ).toBe(false);
  });
  // The two are disjoint: each drives a different UI (bare error line vs sign-in guidance).
  it('does not overlap with isApiErrorText', () => {
    expect(isApiErrorText('Failed to authenticate: OAuth session expired')).toBe(false);
    expect(isAuthErrorText('API Error: 500')).toBe(false);
  });
});

describe('isUsageLimitErrorText', () => {
  // Verbatim from a FAILED session's `error`, the Codex app-server wording.
  const codex =
    "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to " +
    'purchase more credits or try again at Aug 9th, 2026 1:26 PM.';
  it('flags a spent provider quota', () => {
    expect(isUsageLimitErrorText(codex)).toBe(true);
    expect(isUsageLimitErrorText(codex.toUpperCase())).toBe(true);
  });
  // Claude Code 2.1.312 renamed its 5-hour window: "session limit" became "5-hour limit".
  // Read as an ordinary failure, it armed no retry and moved the session to no other account.
  it('flags both names Claude Code has given its 5-hour window', () => {
    expect(isUsageLimitErrorText("You've hit your session limit · resets 6:20pm (Europe/Berlin)")).toBe(true);
    expect(isUsageLimitErrorText("You've hit your 5-hour limit · resets 1:30pm (America/Los_Angeles)")).toBe(
      true,
    );
  });
  it('ignores failures that are about the run itself', () => {
    expect(isUsageLimitErrorText('API Error: 500')).toBe(false);
    expect(isUsageLimitErrorText('run failed')).toBe(false);
    expect(isUsageLimitErrorText(null)).toBe(false);
  });
  // A reply that investigates a quota outage quotes the provider's sentence mid-paragraph.
  // Reading that as the provider refusing to answer replaced the answer, in the transcript,
  // with a card announcing a limit the account had not hit.
  it('does not mistake an answer *about* a quota outage for one', () => {
    expect(
      isUsageLimitErrorText(
        '27 of the 28 runs failed, all with the same error from codex: ' + `"${codex}"`,
      ),
    ).toBe(false);
  });
  it('still reads a reply whose sentence is only led into', () => {
    expect(isUsageLimitErrorText('\n\n' + codex)).toBe(true);
    expect(isUsageLimitErrorText('You have hit your weekly limit · resets 1pm (Europe/Berlin)')).toBe(
      true,
    );
  });
  it('flags Antigravity individual quota and Gemini API-key 429 quota limits, not mid-paragraph quotes', () => {
    const individual =
      'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s.';
    const apiKey429 =
      'agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, ' +
      'Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:40s]]';
    expect(isUsageLimitErrorText(individual)).toBe(true);
    expect(isUsageLimitErrorText('⚠ ' + individual)).toBe(true);
    expect(isUsageLimitErrorText(apiKey429)).toBe(true);
    expect(
      isUsageLimitErrorText(
        'The previous run hit Google quota limits and printed this exact warning line: "' + individual + '"',
      ),
    ).toBe(false);
    expect(
      isUsageLimitErrorText(
        'The previous run hit Google quota limits and printed this exact warning line: "' + apiKey429 + '"',
      ),
    ).toBe(false);
  });
});

// Verbatim from a Claude Code session on 2026-12-04: a limit on one model, not on the account.
const fableLimit =
  "You've hit your Fable limit · resets Dec 9, 6am (Asia/Shanghai). Switch to another model, or " +
  'manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.';

describe('quotaLimitModel', () => {
  // Matched by none of the window markers, it rendered as an ordinary reply: no quota card, no reset.
  it('reads a model’s own limit as a spent quota and names the model', () => {
    expect(isUsageLimitErrorText(fableLimit)).toBe(true);
    // A quote past the opening window is an ordinary reply.
    expect(isUsageLimitErrorText(`The run stopped, and the last thing the CLI printed was: "${fableLimit}"`)).toBe(false);
    expect(quotaLimitModel(fableLimit)).toBe('Fable');
    expect(quotaLimitModel("You've hit your Opus 5.5 limit · resets 1pm (Europe/Berlin)")).toBe('Opus 5.5');
  });
  it('names no model for the account’s own windows', () => {
    expect(quotaLimitModel("You've hit your weekly limit · resets 1pm (Europe/Berlin)")).toBeNull();
    expect(quotaLimitModel("You've hit your 5-hour limit · resets 1:30pm (America/Los_Angeles)")).toBeNull();
    expect(quotaLimitModel("You've hit your session limit · resets 6:20pm (Europe/Berlin)")).toBeNull();
    expect(quotaLimitModel("You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage")).toBeNull();
  });
  it('names none in a reply that only quotes one', () => {
    expect(quotaLimitModel(`The run stopped with this: "${fableLimit}"`)).toBeNull();
    expect(quotaLimitModel('API Error: 500')).toBeNull();
    expect(quotaLimitModel(null)).toBeNull();
  });
});

describe('isBenignEngineStderr', () => {
  // Verbatim from `claude -p` started with ANTHROPIC_BASE_URL/ANTHROPIC_AUTH_TOKEN set — i.e.
  // every turn of every session on a configured provider.
  it('flags the connectors notice Orbit’s own env injection provokes', () => {
    expect(
      isBenignEngineStderr(
        '⚠ claude.ai connectors are disabled because ANTHROPIC_API_KEY or another auth ' +
          'source is set and takes precedence over your claude.ai login · Unset it to load ' +
          "your organization's connectors\n",
      ),
    ).toBe(true);
  });
  // Verbatim from a DeepSeek session's run_event rows: one per request the CLI issues, including
  // the internal one it makes to name its own resume entry. Six sessions here opened on a red row.
  it('flags the unrecognized-model notice a borrowed runtime’s model id provokes', () => {
    expect(
      isBenignEngineStderr(
        '[claude-code:unrecognized_model] {"model":"deepseek-v4-pro","query_source":"sdk"}\n',
      ),
    ).toBe(true);
    expect(
      isBenignEngineStderr(
        '[claude-code:unrecognized_model] ' +
          '{"model":"deepseek-v4-pro","query_source":"generate_session_title"}\n',
      ),
    ).toBe(true);
  });
  it('keeps stderr that explains why a runtime failed', () => {
    expect(isBenignEngineStderr('No conversation found with session ID: abc')).toBe(false);
    // A model the endpoint itself rejects is a real failure, and says so in its own words.
    expect(isBenignEngineStderr('API Error: 400 model "deepseek-v4-pro" not found')).toBe(false);
    expect(isBenignEngineStderr('')).toBe(false);
    expect(isBenignEngineStderr(null)).toBe(false);
  });
});

describe('orbitWorkflowLaunchReceipt', () => {
  it('reads the workflow tool\'s launch receipt, and nothing else', () => {
    const receipt = JSON.stringify({ status: 'running', workflowRunId: 'wf1' }, null, 2);
    expect(orbitWorkflowLaunchReceipt(receipt)).toEqual({ workflowRunId: 'wf1' });
    expect(orbitWorkflowLaunchReceipt([{ type: 'text', text: receipt }])).toEqual({ workflowRunId: 'wf1' });
    expect(orbitWorkflowLaunchReceipt(JSON.stringify({ status: 'DONE', workflowRunId: 'wf1' }))).toBeNull();
    expect(orbitWorkflowLaunchReceipt(JSON.stringify({ status: 'running', runId: 'r1' }))).toBeNull();
    expect(orbitWorkflowLaunchReceipt('workflow failed: no script')).toBeNull();
  });
});
