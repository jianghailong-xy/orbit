package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// Another runner's sign-in finished in this runner's browser (docs/runner-browser-engine-sign-in-design.md §9).

type cloudSignInRig struct {
	*runnerBrowserRig
	browser *fakeLoginBrowser
	signIns *cloudSignIns
	mu      sync.Mutex
	answers []CloudBrowserSignInResult
}

func newCloudSignInRig(t *testing.T) *cloudSignInRig {
	t.Helper()
	rig := &cloudSignInRig{runnerBrowserRig: newRunnerBrowserRig(t, providerClaude, LoginResultRequest{}), browser: &fakeLoginBrowser{}}
	oldEvery := loginKeptTabCheckEvery
	loginKeptTabCheckEvery = time.Hour
	t.Cleanup(func() { loginKeptTabCheckEvery = oldEvery })
	rig.signIns = newCloudSignIns(func() loginBrowser { return rig.browser }, func(res CloudBrowserSignInResult) error {
		rig.mu.Lock()
		defer rig.mu.Unlock()
		rig.answers = append(rig.answers, res)
		return nil
	})
	return rig
}

func (rig *cloudSignInRig) answered() []CloudBrowserSignInResult {
	rig.mu.Lock()
	defer rig.mu.Unlock()
	return append([]CloudBrowserSignInResult(nil), rig.answers...)
}

func TestCloudBrowserOpensAnotherRunnersClaudeSignInAndTakesItsCode(t *testing.T) {
	rig := newCloudSignInRig(t)
	waiting := CloudBrowserSignIn{RunnerID: "R1", Attempt: "A1", Engine: providerClaude, URL: runnerBrowserClaudeURL}
	rig.signIns.apply([]CloudBrowserSignIn{waiting})
	eventually(t, "opened", func() bool { return len(rig.answered()) == 1 })
	if got := rig.answered()[0]; got != (CloudBrowserSignInResult{RunnerID: "R1", Attempt: "A1", Browser: loginBrowserOpened}) {
		t.Fatalf("answer: %+v", got)
	}
	if _, opened := rig.snapshot(); len(opened) != 1 || opened[0] != runnerBrowserClaudeURL {
		t.Fatalf("opened: %v", opened)
	}
	if got := rig.browser.reservation(); got != "cloud:R1\x00A1" {
		t.Fatalf("reservation: %q", got)
	}
	// A beat that lists it again opens nothing more.
	rig.signIns.apply([]CloudBrowserSignIn{waiting})
	// Another attempt's callback is not this one's.
	rig.showPage("https://platform.claude.com/oauth/code/callback?code=OTHER&state=STATE-2")
	rig.showPage("https://platform.claude.com/oauth/code/callback?code=THE-CODE&state=STATE-1")
	eventually(t, "code taken", func() bool { return len(rig.answered()) == 2 })
	if got := rig.answered()[1]; got != (CloudBrowserSignInResult{RunnerID: "R1", Attempt: "A1", Browser: loginBrowserCodeTaken, Code: "THE-CODE#STATE-1"}) {
		t.Fatalf("answer: %+v", got)
	}
	if _, opened := rig.snapshot(); len(opened) != 1 {
		t.Fatalf("opened again: %v", opened)
	}
	// That runner signed in: the tab closes and the browser is free again.
	done := waiting
	done.URL, done.Done = "", true
	rig.signIns.apply([]CloudBrowserSignIn{done})
	eventually(t, "tab closed", func() bool { return len(rig.closedTabs()) == 1 })
	if rig.closedTabs()[0] != "TAB1" || rig.browser.reservation() != "" {
		t.Fatalf("closed %v, reservation %q", rig.closedTabs(), rig.browser.reservation())
	}
	rig.signIns.apply(nil)
	if len(rig.answered()) != 2 {
		t.Fatalf("answered after done: %+v", rig.answered())
	}
}

func TestCloudBrowserKeepsTheTabOfASignInThatLeftTheList(t *testing.T) {
	rig := newCloudSignInRig(t)
	rig.signIns.apply([]CloudBrowserSignIn{{RunnerID: "R2", Attempt: "A2", Engine: providerCodex, URL: "https://auth.openai.com/codex/device"}})
	eventually(t, "opened", func() bool { return len(rig.answered()) == 1 })
	rig.signIns.apply([]CloudBrowserSignIn{})
	eventually(t, "reservation ended", func() bool { return rig.browser.reservation() == "" })
	eventually(t, "tab kept", func() bool { return rig.browser.KeepsSignInTab("TAB1") })
	if len(rig.closedTabs()) != 0 {
		t.Fatalf("closed: %v", rig.closedTabs())
	}
	// A device flow has no code to take.
	if got := rig.answered(); len(got) != 1 || got[0].Browser != loginBrowserOpened {
		t.Fatalf("answers: %+v", got)
	}
}

func TestCloudBrowserFailsWhatItCannotOpen(t *testing.T) {
	rig := newCloudSignInRig(t)
	rig.signIns.apply([]CloudBrowserSignIn{{RunnerID: "R3", Attempt: "A3", Engine: providerClaude, URL: "http://claude.com/x"}})
	eventually(t, "refused", func() bool { return len(rig.answered()) == 1 })
	rig.browser.refuse = errors.New("no browser")
	rig.signIns.apply([]CloudBrowserSignIn{{RunnerID: "R4", Attempt: "A4", Engine: providerClaude, URL: runnerBrowserClaudeURL}})
	eventually(t, "refused again", func() bool { return len(rig.answered()) == 2 })
	for _, got := range rig.answered() {
		if got.Browser != loginBrowserFailed {
			t.Fatalf("answer: %+v", got)
		}
	}
	if _, opened := rig.snapshot(); len(opened) != 0 {
		t.Fatalf("opened: %v", opened)
	}
	// One this runner never opened is let go of without a word.
	rig.signIns.apply(nil)
	if len(rig.answered()) != 2 {
		t.Fatalf("answers: %+v", rig.answered())
	}
}

func TestLoginCloudBrowserWireNames(t *testing.T) {
	shared, err := os.ReadFile(filepath.Join("..", "shared", "src", "dto.ts"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"LOGIN_CLOUD_BROWSER_V1 = '" + loginCloudBrowserCapabilityV1 + "'",
		"cloudBrowserSignIns?: CloudBrowserSignIn[];",
	} {
		if !strings.Contains(string(shared), want) {
			t.Errorf("@orbit/shared does not say %s", want)
		}
	}
}
