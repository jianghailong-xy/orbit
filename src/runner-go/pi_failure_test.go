package main

import (
	"testing"
)

// piLoginHelpSample is the help Pi 1.9.1 ends its credential refusals with (core/auth-guidance.js getProviderLoginHelp),
// its doc paths as one runner had them.
const piLoginHelpSample = "Use /login to log into a provider via OAuth or API key. See:\n" +
	"  /root/.orbit/engines/pi/1.9.1/node_modules/@earendil-works/pi-coding-agent/docs/providers.md\n" +
	"  /root/.orbit/engines/pi/1.9.1/node_modules/@earendil-works/pi-coding-agent/docs/models.md"

// piFailureSamples is one sentence per row of piFailureRules, and the refusals left unclassified, each as Pi 1.9.1's auth-guidance.js writes it.
var piFailureSamples = []failureSample{
	{
		// Seen 2026-12-17: a Pi session whose model had no key ("Pi did not take the prompt: Pi prompt failed: …").
		where: "auth-guidance.js formatNoApiKeyFoundMessage (unknown provider)",
		said:  "No API key found for the selected model.\n\n" + piLoginHelpSample,
		kind:  failureCredentialRefused,
		text:  "Failed to authenticate: Pi has no API key for the selected model. Connect a model provider key for Pi in Orbit, or configure ~/.pi/agent on this runner.",
	},
	{
		where: "auth-guidance.js formatNoModelSelectedMessage",
		said:  "No model selected.\n\n" + piLoginHelpSample + "\n\nThen use /model to select a model.",
		text:  "Pi did not take the prompt: No model selected. Connect a model provider key for Pi in Orbit, or configure ~/.pi/agent on this runner.",
	},
	{
		where: "auth-guidance.js formatNoModelsAvailableMessage",
		said:  "No models available. " + piLoginHelpSample,
		text:  "Pi did not take the prompt: No models available. Connect a model provider key for Pi in Orbit, or configure ~/.pi/agent on this runner.",
	},
}

func classifyPiSample(s failureSample) engineFailure {
	return piTurnFailureOf(piTurnError(&piCommandError{Command: "prompt", Message: s.said}))
}

func TestPiFailureRulesFromAuthGuidance(t *testing.T) {
	assertEveryRuleSampled(t, piFailureRules, piFailureSamples, classifyPiSample)
	// A refusal the table does not know keeps Pi's words, wrapped as before.
	if got := classifyPiSample(failureSample{said: "Agent is already processing"}); got.Kind != "" ||
		got.Text != "Pi did not take the prompt: Pi prompt failed: Agent is already processing" {
		t.Errorf("unknown refusal = %+v", got)
	}
}

func TestPiSettleShowsAMissingKeyAsASignIn(t *testing.T) {
	m, _ := piTestMapper()
	m.begin("turn-1")
	req, _ := m.settle("turn-1", false, piTurnError(&piCommandError{Command: "prompt", Message: piFailureSamples[0].said}))
	if req.Status != stFailed || req.Error != piFailureSamples[0].text || !isAuthError(req.Error) {
		t.Errorf("settle = %s %q", req.Status, req.Error)
	}
	if req.Failure == nil || req.Failure.Kind != failureCredentialRefused {
		t.Errorf("failure = %+v", req.Failure)
	}
}
