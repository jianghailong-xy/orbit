package main

import (
	"strings"
	"testing"
	"time"
)

const (
	// testdata/antigravity/error-invalid-key/stderr.txt: real agy 1.2.15 against mockgemini, 2026-10-03; the real API
	// answers an invalid key with the same 400 (docs/antigravity-runtime-contract.md §15).
	agyInvalidKey = "agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com reason:API_KEY_INVALID]]"
	// testdata/antigravity/error-quota-429/stderr.txt: the same recording's 429 with a 40 s RetryInfo.
	agyQuota429 = "agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:40s]]"
	// docs/antigravity-runtime-contract.md §15 (2026-10-03, measured on runner workstation): a spent Gemini
	// prepayment, every model 402 RESOURCE_EXHAUSTED; the session's error is "agent executor error: generating and
	// executing: Error 402, Message: …" with Google's "Your prepayment credits are depleted…" as its message.
	agyPrepaymentDepleted = "agent executor error: generating and executing: Error 402, Message: Your prepayment credits are depleted…"
	// Production, 2026-12-07: agy acp inline warning when a Google account's individual quota runs out.
	agyIndividualQuota = "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s."
	// Production, 2026-12-04: the session's error event after a runner's fake-IP proxy cut a six-minute upload.
	agyBrokenPipe = `agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe`
	// Production ACP restart, 2026-12-21: Google's availableModels refresh failed, so agy rejected the catalog's model.
	agyUnknownModel = `failed to start Antigravity: set model "gemini-4-neon": Unknown model ID: gemini-4-neon`
)

// antigravityFailureSamples is one recorded error per row of antigravityFailureRules.
var antigravityFailureSamples = []failureSample{
	{where: "testdata/antigravity/error-invalid-key", said: agyInvalidKey, code: "INVALID_ARGUMENT",
		kind: failureCredentialRefused, text: "Failed to authenticate: " + agyInvalidKey},
	{where: "antigravity-runtime-contract.md §15 prepayment depleted", said: agyPrepaymentDepleted,
		kind: failureAccountAction, text: agyPrepaymentDepleted},
	{where: "testdata/antigravity/error-quota-429", said: agyQuota429, code: "RESOURCE_EXHAUSTED",
		kind: failureUsageLimit, text: agyQuota429},
	{where: "production agy acp individual quota, 2026-12-07", said: agyIndividualQuota,
		kind: failureUsageLimit, text: agyIndividualQuota},
	{where: "production session error, 2026-12-04", said: agyBrokenPipe, kind: failureTransport, text: agyBrokenPipe},
	{where: "production ACP restart, 2026-12-21", said: agyUnknownModel, kind: failureCapacity, scope: failureScopeModel, text: agyUnknownModel},
}

func classifyAntigravitySample(s failureSample) engineFailure {
	return antigravityTurnFailureOf(&agyErrorReport{ShortError: s.said, Status: s.code}, "", time.Now())
}

func TestAntigravityFailureRulesFromRecordedReports(t *testing.T) {
	assertEveryRuleSampled(t, antigravityFailureRules, antigravityFailureSamples, classifyAntigravitySample)
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.UTC)
	if got := antigravityTurnFailureOf(&agyErrorReport{ShortError: agyQuota429}, "", now); !got.Until.Equal(now.Add(40 * time.Second)) {
		t.Fatalf("until = %v, want RetryInfo's 40 s after now", got.Until)
	}
	if got := antigravityTurnFailureOf(nil, agyIndividualQuota, now); got.Kind != failureUsageLimit || !got.Until.Equal(now.Add(40*time.Minute+27*time.Second)) {
		t.Fatalf("individual quota = %+v, want USAGE_LIMIT with Until +40m27s", got)
	}
	if got := antigravityTurnFailureOf(nil, "Individual quota reached. Resets in 1d 2h 30m.", now); !got.Until.Equal(now.Add(26*time.Hour + 30*time.Minute)) {
		t.Fatalf("multi-unit resets in = %v, want +26h30m", got.Until)
	}
	if got := antigravityTurnFailureOf(nil, "Individual quota reached. Resets in 500ms.", now); !got.Until.IsZero() {
		t.Fatalf("500ms should not parse as minutes: %v", got.Until)
	}
	if got := antigravityTurnFailureOf(nil, "Individual quota reached. Resets in 0s.", now); !got.Until.IsZero() {
		t.Fatalf("0s should leave Until zero: %v", got.Until)
	}
	// result.error is read when there is no report, as antigravityErrorText reads it.
	if got := antigravityTurnFailureOf(nil, agyInvalidKey, now); got.Kind != failureCredentialRefused || got.Text != "Failed to authenticate: "+agyInvalidKey {
		t.Fatalf("got %+v", got)
	}
	// A 401 without a recorded report keeps today's sign-in sentence and stays unclassified.
	if got := antigravityTurnFailureOf(&agyErrorReport{ShortError: "Request had invalid authentication credentials.", ErrorCode: 401, Status: "UNAUTHENTICATED"}, "", now); got.Kind != "" || !isAuthError(got.Text) {
		t.Fatalf("got %+v", got)
	}
	// Google's mid-turn 404 (production 2026-12-09) reads as what happened and what to do, with Google's words kept,
	// from the report and from the ACP path's bare error alike; it stays unclassified and is no sign-in failure.
	for _, got := range []engineFailure{
		antigravityTurnFailureOf(&agyErrorReport{ShortError: agyEntityNotFound, ErrorCode: 404, Status: "NOT_FOUND"}, "", now),
		antigravityTurnFailureOf(nil, " "+agyEntityNotFound+"\n", now),
	} {
		if got.Kind != "" || got.Text != agyEntityNotFoundText || !strings.Contains(got.Text, agyEntityNotFound) || isAuthError(got.Text) {
			t.Fatalf("404 = %+v", got)
		}
	}
	// agy with no model list from Google (production 2026-12-16) says so in English and what to do, with agy's words
	// kept; it stays unclassified, as it says nothing of the account.
	const noCatalog = "failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found"
	for _, got := range []engineFailure{
		antigravityTurnFailureOf(&agyErrorReport{ShortError: noCatalog}, "", now),
		antigravityTurnFailureOf(nil, " "+noCatalog+"\n", now),
	} {
		if got.Kind != "" || !strings.HasPrefix(got.Text, "Antigravity couldn't load its model list from Google") ||
			!strings.Contains(got.Text, noCatalog) || isAuthError(got.Text) {
			t.Fatalf("no model list = %+v", got)
		}
	}
}

// The recorded samples, replayed through the driver: the failed turn's completion carries the classification and an
// admission; a turn that answered carries neither.
func TestAntigravityTurnCarriesFailureAndAdmission(t *testing.T) {
	_, completions := agyReplay(t, "error-invalid-key", nil)
	got := completions[0]
	if got.Failure == nil || got.Failure.Kind != failureCredentialRefused || got.Failure.Said != agyInvalidKey {
		t.Fatalf("failure = %+v", got.Failure)
	}
	if got.Admission == nil || !*got.Admission {
		t.Fatalf("admission = %v, want true", got.Admission)
	}
	_, completions = agyReplay(t, "error-quota-429", nil)
	if got := completions[0]; got.Failure == nil || got.Failure.Kind != failureUsageLimit || got.Failure.Until == "" {
		t.Fatalf("failure = %+v", got.Failure)
	}
	_, completions = agyReplay(t, "text-multiturn", nil)
	for _, c := range completions {
		if c.Status == stSucceeded && (c.Failure != nil || c.Admission != nil) {
			t.Fatalf("a turn that answered carried %+v / %v", c.Failure, c.Admission)
		}
	}
}

// agy giving up after the model's reply failed on every attempt (owner, 2026-12-13) is reported in agy's whole
// sentence, which the server retries on, even when only the bare one arrived; its bare stderr echo is held back so
// the transcript says it once.
func TestAntigravityOutputRetriesExhausted(t *testing.T) {
	const said = "agent executor error: generating and executing: A response attempt was discarded due to a generation error Output retries exhausted after 4 attempts"
	want := said
	for _, got := range []engineFailure{
		antigravityTurnFailureOf(nil, said, time.Now()),
		antigravityTurnFailureOf(nil, "Output retries exhausted after 4 attempts", time.Now()),
	} {
		if got.Kind != "" || got.Text != want {
			t.Fatalf("got %+v", got)
		}
	}

	var emitted []string
	w := &agyACPStderrWriter{client: &agyACPClient{}, emit: func(_ string, p map[string]interface{}) {
		emitted = append(emitted, p["stderr"].(string))
	}}
	_, _ = w.Write([]byte("Output retries exhausted after 4 attempts\nsomething else\n"))
	if len(emitted) != 1 || emitted[0] != "something else\n" {
		t.Fatalf("stderr emitted %q", emitted)
	}
}
