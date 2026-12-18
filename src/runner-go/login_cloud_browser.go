package main

import (
	"context"
	"net/url"
	"sync"
	"time"
)

// Another runner's engine sign-in, finished in this runner's browser (docs/runner-browser-engine-sign-in-design.md §9):
// the owner pressed In the Orbit Cloud browser on the sign-in card of one of the account's other runners, and every
// heartbeat of this, the account's Orbit Cloud runner, lists those sign-ins (HeartbeatResponse.CloudBrowserSignIns).
//
//   - A new one waiting on its link: the browser is reserved for the owner as for this runner's own sign-in, the link
//     opens as a new tab, and the answer is `opened` or `failed`. For Claude Code and Antigravity the callback is
//     watched for as login_runner_browser.go watches it, and its code goes back as `code-taken`; the control plane
//     hands it to the other runner as a pasted code.
//   - One that turns done (that runner is signed in): its tab closes and the reservation ends.
//   - One that leaves the list (it failed, was cancelled or started again): the reservation ends and the tab stays,
//     as a failed sign-in's does.
//   - The link, the code and the state are never logged.

// loginCloudBrowserCapabilityV1 declares that this runner honours HeartbeatResponse.CloudBrowserSignIns: @orbit/shared's
// LOGIN_CLOUD_BROWSER_V1. Declared beside login-runner-browser/v1, by the runners that have a browser.
const loginCloudBrowserCapabilityV1 = "login-cloud-browser/v1"

// CloudBrowserSignIn is one of the account's other runners' sign-ins: URL while its link waits, Done once it landed.
type CloudBrowserSignIn struct {
	RunnerID string `json:"runnerId"`
	Attempt  string `json:"attempt"`
	Engine   string `json:"engine"`
	URL      string `json:"url,omitempty"`
	Done     bool   `json:"done,omitempty"`
}

// CloudBrowserSignInResult is POST /runner/browser/sign-in-result: what became of one CloudBrowserSignIn.
type CloudBrowserSignInResult struct {
	RunnerID string `json:"runnerId"`
	Attempt  string `json:"attempt"`
	Browser  string `json:"browser"`
	Code     string `json:"code,omitempty"`
}

// cloudSignIns follows the CloudBrowserSignIns this runner was handed.
type cloudSignIns struct {
	browser func() loginBrowser
	report  func(CloudBrowserSignInResult) error

	mu   sync.Mutex
	runs map[string]*cloudSignIn
}

// cloudSignIn is one sign-in this runner opened. opened closes once opening it is over, whatever came of it.
type cloudSignIn struct {
	in     CloudBrowserSignIn
	ctx    context.Context
	cancel context.CancelFunc
	opened chan struct{}
	done   bool

	// Set by open before opened closes.
	b        loginBrowser
	endpoint string
	tab      string
}

// cloudSignInReportTries is how often an answer is sent before it is given up (logged, nothing more).
var cloudSignInReportTries = 3

// cloudSignInReportSpacing is the wait between those tries. A var for tests.
var cloudSignInReportSpacing = 2 * time.Second

func newCloudSignIns(browser func() loginBrowser, report func(CloudBrowserSignInResult) error) *cloudSignIns {
	return &cloudSignIns{browser: browser, report: report, runs: map[string]*cloudSignIn{}}
}

func (in CloudBrowserSignIn) key() string { return in.RunnerID + "\x00" + in.Attempt }

// apply takes one beat's list: opens what is new, closes what landed, lets go of what left it.
func (c *cloudSignIns) apply(list []CloudBrowserSignIn) {
	c.mu.Lock()
	defer c.mu.Unlock()
	listed := map[string]bool{}
	for _, in := range list {
		k := in.key()
		listed[k] = true
		run, ok := c.runs[k]
		switch {
		case !ok && !in.Done && in.URL != "":
			ctx, cancel := context.WithCancel(context.Background())
			run = &cloudSignIn{in: in, ctx: ctx, cancel: cancel, opened: make(chan struct{})}
			c.runs[k] = run
			go c.open(run)
		case ok && in.Done && !run.done:
			run.done = true
			go c.finish(run, true)
		}
	}
	for k, run := range c.runs {
		if listed[k] {
			continue
		}
		delete(c.runs, k)
		if !run.done {
			run.done = true
			go c.finish(run, false)
		}
	}
}

// reservation names the sign-in to the browser, apart from any attempt of this runner's own.
func (run *cloudSignIn) reservation() string { return "cloud:" + run.in.key() }

func (c *cloudSignIns) answer(run *cloudSignIn, browser, code string) {
	res := CloudBrowserSignInResult{RunnerID: run.in.RunnerID, Attempt: run.in.Attempt, Browser: browser, Code: code}
	for try := 1; ; try++ {
		err := c.report(res)
		if err == nil {
			return
		}
		if try >= cloudSignInReportTries || run.ctx.Err() != nil {
			logln("login: another runner's sign-in could not be answered:", err)
			return
		}
		time.Sleep(cloudSignInReportSpacing)
	}
}

func (c *cloudSignIns) open(run *cloudSignIn) {
	defer close(run.opened)
	fail := func(why string) {
		logln("login: another runner's sign-in page could not be opened in this browser:", why)
		c.answer(run, loginBrowserFailed, "")
	}
	if u, err := url.Parse(run.in.URL); err != nil || u.Scheme != "https" || u.Host == "" {
		fail("its link is not an https page")
		return
	}
	b := c.browser()
	if b == nil {
		fail("this runner has no browser")
		return
	}
	if err := b.ReserveForEngineSignIn(run.reservation()); err != nil {
		fail(err.Error())
		return
	}
	endpoint := b.DevToolsEndpoint()
	openCtx, cancel := context.WithTimeout(run.ctx, browserOpenNavigateWait)
	defer cancel()
	browserDevToolsReady(endpoint)
	tab, err := loginBrowserOpenTab(openCtx, endpoint, run.in.URL)
	if err != nil {
		b.EndEngineSignIn(run.reservation())
		fail(err.Error())
		return
	}
	run.b, run.endpoint, run.tab = b, endpoint, tab
	logln("login: another runner's sign-in page was opened in this browser")
	c.answer(run, loginBrowserOpened, "")
	if callback, state, paste, ok := codeCallback(run.in.Engine, run.in.URL); ok {
		go func() {
			code, ok := waitForCallbackCode(run.ctx, endpoint, tab, callback, state)
			if !ok {
				return
			}
			logln("login: code taken from this browser for another runner's sign-in")
			c.answer(run, loginBrowserCodeTaken, paste(code))
		}()
	}
}

// finish ends one sign-in: signedIn closes its tab, anything else keeps it for what the page said.
func (c *cloudSignIns) finish(run *cloudSignIn, signedIn bool) {
	run.cancel()
	<-run.opened
	if run.b == nil {
		return // it never opened
	}
	run.b.EndEngineSignIn(run.reservation())
	if run.tab == "" {
		return
	}
	if !signedIn {
		run.b.KeepSignInTab(run.tab)
		watchKeptSignInTab(run.b, run.endpoint, run.tab)
		return
	}
	run.b.ReleaseSignInTabs()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := loginBrowserCloseTab(ctx, run.endpoint, run.tab); err != nil {
		logln("login: another runner's sign-in tab could not be closed:", err)
		return
	}
	logln("login: another runner's sign-in tab was closed")
}
