package main

import (
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Only OSC 8 targets are authoritative: the visible URL wraps at terminal columns.
var antigravityGoogleURLRe = regexp.MustCompile(`\x1b\]8;[^;\x07\x1b]*;(https://accounts\.google\.com/o/oauth2/auth\?[^\x07\x1b\s]+)(?:\x07|\x1b\\)`)

// Observed with a deliberately malformed code on official agy 1.2.16, Linux.
const antigravityGoogleInvalidCodeMarker = `oauth2: "invalid_grant" "Malformed auth code."`

// agy 1.5.23 leaves the code prompt once Google refuses a code, malformed or not: it draws
// "Got an error: token exchange failed: oauth2: "invalid_grant" …" over "Press any key to go back.", and
// the link it draws after that key is a new one, which no code from the old link answers (contract
// §16.13). The attempt is over there; 1.2.16 stayed at the prompt and took another code.
const (
	antigravityGoogleRefusedCodeMarker = `oauth2: "invalid_grant"`
	antigravityGoogleErrorPrefix       = "Got an error:"
	antigravityGoogleErrorPageMarker   = "Press any key to go back."
	antigravityGoogleErrorMaxLen       = 300
)

// agy 1.6.4 asks for a plan once Google has taken the code, and waits there for a key (contract §16.14).
// "Your plans" lists the account's plans with the first one selected, then "Other plan options". An
// account with none — refused for its region, not verified, no plan — gets the reason in their place,
// and "Other plan options" is entry 1. A plan that could not be activated brings the page back, with the
// reason above the plans.
const (
	antigravityGooglePlanPageMarker = "Select plan"
	antigravityGooglePlanListMarker = "Your plans"
	antigravityGooglePlanListEnd    = "Other plan options"
	antigravityGooglePlanFirstEntry = "> 1."
)

// After the code agy keeps drawing — its spinner turns ten times a second — until it wants a key. One that
// has drawn nothing for this long is on a page the relay does not know: the sign-in ends there with what
// the page says, instead of waiting out the relay's timeout.
var antigravityGoogleQuietLimit = 20 * time.Second

const antigravityGoogleSigningInMarker = "Signing in..."

var (
	terminalOSCRe    = regexp.MustCompile(`\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`)
	terminalLinkRe   = regexp.MustCompile(`\x1b\]8;[^;\x07\x1b]*;(https://[^\x07\x1b\s]+)(?:\x07|\x1b\\)`)
	visibleURLRe     = regexp.MustCompile(`https?://\S+`)
	brailleSpinnerRe = regexp.MustCompile(`[\x{2800}-\x{28FF}]`)
)

// agy's TUI asks the terminal who it is (secondary Device Attributes, CSI > c) before it draws, and
// on macOS (agy 1.5.16) draws nothing until a terminal answers: no login menu, no link, an agy that
// waits out the relay's timeout. The relay answers it once, as a VT220-class terminal would
// (contract §16.12).
const (
	antigravityGoogleDA2Query = "\x1b[>c"
	antigravityGoogleDA2Reply = "\x1b[>0;95;0c"
)

// A fresh OAuth flow must not reuse the old token. Preserve it privately so a cancelled or failed
// replacement leaves the previous login intact; commit only after the new token passes /usage. dir is
// the Gemini directory the sign-in writes: Default's, or an added account's.
func preserveAntigravityGoogleLogin(dir string) (func(bool), error) {
	path := antigravityTokenFile(dir)
	// A refresh leaves the sign-in under agy's new name as well, where the fresh flow would still find it.
	if err := adoptAntigravityUnifiedToken(dir); err != nil {
		return nil, err
	}
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return func(bool) {}, nil
	} else if err != nil {
		return nil, err
	}
	backup, err := os.CreateTemp(filepath.Dir(path), ".oauth-before-login-")
	if err != nil {
		return nil, err
	}
	_ = backup.Close()
	if err := os.Rename(path, backup.Name()); err != nil {
		_ = os.Remove(backup.Name())
		return nil, err
	}
	return func(success bool) {
		if success {
			_ = os.Remove(backup.Name())
		} else {
			_ = os.Rename(backup.Name(), path)
		}
	}, nil
}

// adoptAntigravityUnifiedToken moves a sign-in agy 1.6.4 saved under its new name to the one every
// reader of the account uses (antigravityTokenFile), where agy 1.6.4 reads it just the same. The empty
// "-session" file beside it only vouches for the new name, so it goes (contract §16.14).
func adoptAntigravityUnifiedToken(dir string) error {
	path := antigravityTokenFile(dir)
	if err := os.Rename(path+"-unified", path); os.IsNotExist(err) {
		return nil // an older agy saved it under path itself
	} else if err != nil {
		return err
	}
	if err := os.Remove(path + "-unified-session"); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func antigravityGoogleLoginProgress(out string) *LoginResultRequest {
	if !strings.Contains(strings.ToLower(stripANSI(out)), "authorization code") {
		return nil
	}
	urls := antigravityGoogleURLRe.FindAllStringSubmatch(out, -1)
	if len(urls) == 0 {
		return nil
	}
	return &LoginResultRequest{Status: loginAwaitingCode, URL: urls[len(urls)-1][1]}
}

// The PTY writer has no logging path. Once a code is about to be written, even String returns
// nothing. A bounded private tail recognizes fixed UI markers; it is never reported or logged.
type antigravityGoogleLoginOutput struct {
	mu        sync.Mutex
	before    bytes.Buffer
	protected bool
	tail      string
	url       string
	submitted bool
	rejected  bool
	refused   bool   // Google refused the code (antigravityGoogleRefusedCodeMarker)
	left      bool   // agy left the code prompt for its error page (antigravityGoogleErrorPageMarker)
	code      string // submitted code, kept private so error extraction never echoes it
	errorText string // sanitized single-line error from agy's error page
	link      string // the page agy asks the person to open; for the sign-in card only, never logged
	drewAt    time.Time
	ready     bool
	planned   bool // the selected plan was taken (antigravityGooglePlanPageMarker)
	answered  bool // the terminal identity query (antigravityGoogleDA2Query)
	actions   []string
	seen      map[string]bool
}

func (o *antigravityGoogleLoginOutput) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.protected {
		o.before.Write(p)
		if o.before.Len() > 128*1024 {
			o.before.Next(o.before.Len() - 128*1024)
		}
	}
	o.tail += string(p)
	o.drewAt = time.Now()
	if !o.answered && strings.Contains(o.tail, antigravityGoogleDA2Query) {
		o.answered = true
		o.actions = append(o.actions, antigravityGoogleDA2Reply)
	}
	text := stripANSI(o.tail)
	if o.protected && strings.Contains(text, "? for shortcuts") {
		o.ready = true
	}
	if o.protected && strings.Contains(text, antigravityGoogleRefusedCodeMarker) {
		o.refused = true
	}
	if o.protected && strings.Contains(text, antigravityGoogleErrorPageMarker) {
		o.left = true
		if o.errorText == "" {
			o.errorText = extractAntigravityGoogleError(text, o.code)
		}
	}
	if o.protected && !o.left {
		if reason, link, hasPlan, drawn := readAntigravityGooglePlanPage(text, o.code); drawn {
			if hasPlan && !o.planned {
				o.planned = true
				o.actions = append(o.actions, "\r")
				o.tail = "" // the page drawn after this key is a new one
			} else {
				o.left, o.errorText, o.link = true, reason, link
			}
		}
	}
	if o.protected && strings.Contains(text, antigravityGoogleInvalidCodeMarker) {
		o.rejected = true
		o.submitted = false
		o.tail = ""
	}
	// First-run pages can precede OAuth or appear just after it, depending on saved settings.
	if o.seen == nil {
		o.seen = map[string]bool{}
	}
	termsKeys := "\t\t\r"
	if strings.Contains(text, "[x]") {
		termsKeys = "\r" + termsKeys
	}
	for _, page := range []struct{ marker, ready, keys string }{
		{"Choose your color scheme", "[Next]", "\r"},
		{"Terms of Service & Data Use", "[Done]", termsKeys},
		{"Do you trust the contents of this project?", "Yes, I trust this folder", "\r"},
		{"Select login method:", "1. Google OAuth", "\r"},
		// agy 1.5.30 renamed the first entry; seen[marker] keeps the page to one Enter either way.
		{"Select login method:", "1. Continue with Google", "\r"},
	} {
		if strings.Contains(text, page.marker) && strings.Contains(text, page.ready) && !o.seen[page.marker] {
			o.seen[page.marker] = true
			o.actions = append(o.actions, page.keys)
		}
	}
	if len(o.tail) > 8192 {
		o.tail = o.tail[len(o.tail)-8192:]
	}
	return len(p), nil
}

func (o *antigravityGoogleLoginOutput) String() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.protected {
		return ""
	}
	return o.before.String()
}

func (o *antigravityGoogleLoginOutput) protect(code string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.url == "" || o.submitted {
		return false
	}
	o.protected, o.submitted = true, true
	o.code = code
	o.drewAt = time.Now()
	o.errorText = ""
	o.before.Reset()
	o.tail = ""
	o.rejected = false
	o.ready = false
	return true
}

// extractAntigravityGoogleError pulls the single-line error agy draws between "Got an error:" and
// "Press any key to go back." on its error page (e.g. a network, proxy, or TLS failure during
// oauth2 token exchange). Raw PTY text never leaves the relay; if the extracted line could echo
// any part of the submitted code, it returns "" instead.
func extractAntigravityGoogleError(text, secret string) string {
	end := strings.Index(text, antigravityGoogleErrorPageMarker)
	if end < 0 {
		return ""
	}
	segment := text[:end]
	start := strings.LastIndex(segment, antigravityGoogleErrorPrefix)
	if start < 0 {
		return ""
	}
	return cleanAntigravityGoogleError(segment[start+len(antigravityGoogleErrorPrefix):], secret)
}

// readAntigravityGooglePlanPage reads agy's plan page once it is drawn: whether it offers a plan, and
// what Google said above the entries. The reason stops at the first label ("Verify:"); the link under it can
// be personal to the account, so it is handed back apart, for the owner's card and no log. The address above
// the list ("Signed in as …") is never read.
func readAntigravityGooglePlanPage(text, secret string) (reason, link string, hasPlan, drawn bool) {
	_, page, ok := strings.Cut(text, antigravityGooglePlanPageMarker)
	if !ok {
		return "", "", false, false
	}
	_, list, ok := strings.Cut(page, antigravityGooglePlanListMarker)
	if !ok {
		return "", "", false, false
	}
	list, _, ok = strings.Cut(list, antigravityGooglePlanListEnd)
	if !ok {
		return "", "", false, false
	}
	list, first, ok := strings.Cut(list, antigravityGooglePlanFirstEntry)
	if !ok {
		return "", "", false, false
	}
	hasPlan = strings.TrimSpace(first) != ""
	var lines []string
	for _, line := range strings.Split(list, "\n") {
		if strings.HasSuffix(strings.TrimSpace(line), ":") {
			break
		}
		lines = append(lines, line)
	}
	return cleanAntigravityGoogleError(strings.Join(lines, "\n"), secret), firstTerminalLink(list), hasPlan, true
}

// firstTerminalLink is the first https page a drawn text links to, or "".
func firstTerminalLink(text string) string {
	if m := terminalLinkRe.FindStringSubmatch(text); m != nil {
		return m[1]
	}
	return ""
}

// readAntigravityGoogleUnknownPage is what agy drew after taking the code, on a page the relay does not
// know, as one line, and the page it links to. Nothing before the "Signing in..." that replaces the code
// prompt is read — the code is echoed there — nor the line naming the account.
func readAntigravityGoogleUnknownPage(text, secret string) (said, link string) {
	i := strings.LastIndex(text, antigravityGoogleSigningInMarker)
	if i < 0 {
		return "", ""
	}
	page := text[i+len(antigravityGoogleSigningInMarker):]
	link = firstTerminalLink(page)
	page = visibleURLRe.ReplaceAllString(terminalOSCRe.ReplaceAllString(page, ""), "")
	var lines []string
	for _, line := range strings.Split(brailleSpinnerRe.ReplaceAllString(page, ""), "\n") {
		if !strings.Contains(line, "Signed in as") {
			lines = append(lines, line)
		}
	}
	return cleanAntigravityGoogleError(strings.Join(lines, "\n"), secret), link
}

// cleanAntigravityGoogleError makes one bounded line of what agy drew, or "" if it could echo the code.
func cleanAntigravityGoogleError(raw, secret string) string {
	var clean strings.Builder
	clean.Grow(len(raw))
	for i := 0; i < len(raw); i++ {
		b := raw[i]
		if b == 0x1b {
			if i+1 < len(raw) {
				i++ // skip single-byte escape such as ESC M (reverse index)
			}
			clean.WriteByte(' ')
			continue
		}
		if b == '\r' || b == '\n' || b == '\t' {
			clean.WriteByte(' ')
			continue
		}
		if b < 0x20 || b == 0x7f {
			continue
		}
		clean.WriteByte(b)
	}
	msg := strings.Join(strings.Fields(clean.String()), " ")
	if msg == "" {
		return ""
	}
	if secret != "" && antigravityErrorContainsSecret(msg, secret) {
		return ""
	}
	if runes := []rune(msg); len(runes) > antigravityGoogleErrorMaxLen {
		msg = strings.TrimSpace(string(runes[:antigravityGoogleErrorMaxLen])) + "…"
	}
	return msg
}

func antigravityErrorContainsSecret(msg, secret string) bool {
	checks := []string{secret}
	if len(secret) >= 8 {
		checks = append(checks, secret[:8], secret[len(secret)-8:])
	}
	if _, after, ok := strings.Cut(secret, "code="); ok {
		if param, _, _ := strings.Cut(after, "&"); len(param) >= 8 {
			checks = append(checks, param, param[:8], param[len(param)-8:])
		}
	}
	for _, needle := range checks {
		if needle != "" && strings.Contains(msg, needle) {
			return true
		}
	}
	return false
}

func (r *loginRelay) submitAntigravityGoogleCode(run *loginRun, code string, report func(LoginResultRequest)) {
	trimmed := strings.TrimSpace(code)
	if !run.google.protect(trimmed) {
		return // duplicate delivery, or the OAuth prompt is not ready yet
	}
	if _, err := io.WriteString(run.stdin, trimmed+"\r"); err != nil {
		report(LoginResultRequest{Status: loginFailed, Message: "could not hand the code to agy — start the sign-in again"})
	}
}

func (r *loginRelay) pumpAntigravityGoogle(run *loginRun, cmd *exec.Cmd, report func(LoginResultRequest)) {
	waited := make(chan error, 1)
	go func() { waited <- cmd.Wait() }()
	exited := false
	defer func() {
		run.cancel()
		_ = cmd.Cancel()
		_ = run.stdin.Close()
		if !exited {
			<-waited
		}
	}()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		o := run.google
		o.mu.Lock()
		actions := o.actions
		o.actions = nil
		rejected, submitted, ready, url := o.rejected, o.submitted, o.ready, o.url
		refused, left, errorText, link := o.refused, o.left, o.errorText, o.link
		quiet := submitted && time.Since(o.drewAt) > antigravityGoogleQuietLimit
		tail, secret := o.tail, o.code
		o.rejected = false
		o.mu.Unlock()
		for _, keys := range actions {
			_, _ = io.WriteString(run.stdin, keys)
		}
		if url == "" {
			if progress := antigravityGoogleLoginProgress(o.String()); progress != nil {
				o.mu.Lock()
				o.url = progress.URL
				o.mu.Unlock()
				report(*progress)
			}
		}
		if left {
			message := "Google sign-in did not complete — start it again"
			if refused {
				message = "That code wasn't accepted — start the sign-in again."
			} else if errorText != "" {
				logln("login: Antigravity Google sign-in error: " + errorText)
				message = "Google sign-in failed — Antigravity answered: " + errorText
			}
			report(LoginResultRequest{Status: loginFailed, Message: message, URL: link})
			return
		}
		if rejected {
			report(LoginResultRequest{Status: loginAwaitingCode, URL: url,
				Message: "That code wasn't accepted — make sure you copied all of it, then try again."})
		}
		if run.ctx.Err() != nil {
			message := "Google sign-in cancelled"
			if run.ctx.Err() == context.DeadlineExceeded {
				message = "Google sign-in timed out — start it again"
			}
			report(LoginResultRequest{Status: loginFailed, Message: message})
			return
		}
		if submitted && ready {
			if err := adoptAntigravityUnifiedToken(run.googleDir); err != nil {
				report(LoginResultRequest{Status: loginFailed, Message: "could not save the Google sign-in: " + firstLine(err.Error())})
				return
			}
			if stat, err := os.Stat(antigravityTokenFile(run.googleDir)); err == nil && stat.Mode().IsRegular() {
				problem, ok := verifyAntigravityGoogleLogin(run)
				if ok {
					run.signedIn = true
					report(LoginResultRequest{Status: loginDone})
					return
				}
				// A saved token with a failing independent probe is not a completed login.
				message := "Google sign-in could not be verified by /usage — start it again"
				if problem != "" {
					message = "Google sign-in could not be verified — Antigravity answered: " + problem
				}
				report(LoginResultRequest{Status: loginFailed, Message: message})
				return
			}
		}
		if quiet && !exited {
			// What agy shows goes to the owner's card alone: nobody has read this page before.
			logln("login: Antigravity Google sign-in stopped at a page this runner does not know")
			message := "Google sign-in stopped at a step Orbit doesn't know — update this runner, then try again."
			said, link := readAntigravityGoogleUnknownPage(stripANSI(tail), secret)
			if ready {
				link = ""
				message = "Google sign-in finished, but this runner can't find what Antigravity saved — update the runner, then try again."
			} else if said != "" {
				message = "Google sign-in stopped at a step Orbit doesn't know. Antigravity shows: " + said
			}
			report(LoginResultRequest{Status: loginFailed, Message: message, URL: link})
			return
		}
		if exited {
			report(LoginResultRequest{Status: loginFailed, Message: "Google sign-in did not complete"})
			return
		}
		select {
		case <-waited:
			exited = true
			// agy's exit can be seen before its last output has come through the PTY. Decide on all
			// of it, but don't wait long for a child of agy that still holds the terminal open.
			select {
			case <-run.googleCopied:
			case <-run.ctx.Done():
			case <-time.After(2 * time.Second):
			}
		case <-run.ctx.Done():
		case <-tick.C:
		}
	}
}

// How long a fresh sign-in has to pass /usage, and how long one /usage may take. A single short probe
// made a valid sign-in fail: agy's first start after OAuth, on a busy machine or a slow network, can
// outlast it, and an unclear answer is not a refusal.
var (
	antigravityGoogleVerifyWindow = 60 * time.Second
	antigravityGoogleProbeTimeout = 30 * time.Second
)

// verifyAntigravityGoogleLogin asks /usage until it answers signed in, the window closes or the
// attempt ends. Each answer is logged (never the token) so a failure can be told apart afterwards;
// problem is agy's last error, for the owner.
func verifyAntigravityGoogleLogin(run *loginRun) (problem string, ok bool) {
	deadline := time.Now().Add(antigravityGoogleVerifyWindow)
	env := envWithValue(os.Environ(), antigravityAccountDirVar, run.googleDir)
	for try := 1; ; try++ {
		ctx, cancel := context.WithTimeout(run.ctx, antigravityGoogleProbeTimeout)
		started := time.Now()
		probe := probeAntigravityGoogle(ctx, run.binPath, env)
		cancel()
		if run.ctx.Err() != nil {
			return "", false
		}
		if probe.auth == authYes {
			return "", true
		}
		if probe.problem != "" {
			problem = probe.problem
		}
		logln("login: Antigravity /usage after sign-in answered " + authWord(probe.auth) + " (try " +
			strconv.Itoa(try) + ", " + time.Since(started).Round(100*time.Millisecond).String() + "): " + probe.problem)
		if time.Now().Add(2 * time.Second).After(deadline) {
			return problem, false
		}
		select {
		case <-run.ctx.Done():
			return "", false
		case <-time.After(2 * time.Second):
		}
	}
}
