package main

// Default sign-out (docs/default-sign-out-design.md): the login of an engine's Default account comes
// off this machine, and nothing else does. Default is the directory the runner's own environment
// selects, so the account itself stays — history, transcripts, settings and the rest of the engine's
// directory are left exactly as they were — and the row reads Signed out until someone signs in again.
//
// The request rides on the account-remove relay (AccountRemoveCommand with Action "sign-out", account
// "default") and is answered with an AccountRemoveResultRequest, as a removal is. Every engine's sign-out
// is idempotent: the request is redelivered until this runner reports, and a Default already signed out
// is what was asked for.
//
// An added account is signed out the same way, in its own directory, and so is Grok, which keeps one login
// and no accounts: on a team's runner a login is one member's, and it goes when they leave the team
// (docs/team-design.md §6.2). Nobody is there to answer for what still runs on it, so it is stopped first
// (endAccountUse).

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// What each engine's runner declares when it signs that engine's Default out on request.
const (
	claudeDefaultSignOutCapabilityV1      = "claude-default-sign-out/v1"
	codexDefaultSignOutCapabilityV1       = "codex-default-sign-out/v1"
	kimiDefaultSignOutCapabilityV1        = "kimi-default-sign-out/v1"
	cursorDefaultSignOutCapabilityV1      = "cursor-default-sign-out/v1"
	antigravityDefaultSignOutCapabilityV1 = "antigravity-default-sign-out/v1"
)

// accountSignOutCapabilityV1 is declared by a runner that signs out whichever account a request names: an
// added one, by its id, and Grok's one login, as "default".
const accountSignOutCapabilityV1 = "account-sign-out/v1"

// accountRemoveActionSignOut is the AccountRemoveCommand.Action of a sign-out. Anything else ("remove", or
// empty from a control plane older than sign-out) is a removal.
const accountRemoveActionSignOut = "sign-out"

// defaultSignOutTimeout bounds one engine's sign-out: a `codex logout` or `kimi acp` logout that hangs, or a
// Keychain dialog nobody answers, fails the request rather than holding it.
var defaultSignOutTimeout = 60 * time.Second

// signOutUseWait is how long a sign-out waits for the engines on its account to stop. An idle one does at once;
// a turn in progress runs to its end, which nothing here waits out.
var signOutUseWait = 20 * time.Second

// defaultSignOutCapabilities is every engine whose Default this runner signs out, and that it signs any other
// account out. Cursor CLI's is declared only where its account operations are (cursorAccountCapabilities).
func defaultSignOutCapabilities() []string {
	out := []string{claudeDefaultSignOutCapabilityV1, codexDefaultSignOutCapabilityV1, kimiDefaultSignOutCapabilityV1, antigravityDefaultSignOutCapabilityV1, accountSignOutCapabilityV1}
	if cursorAccountsSupported() {
		out = append(out, cursorDefaultSignOutCapabilityV1)
	}
	return out
}

// defaultAccountSessions is every session in sessionIDs running on kind's Default account: the ones the
// kind's own liveDirs files under Default's directory (Codex records its shared CODEX_HOME whichever account
// it is), and the ones of this engine whose record names no added account at all, which is how a session on
// Default is recorded by every other engine. A session on a key of its own uses no login, Default's least.
func defaultAccountSessions(kind accountSlotKind, sessionIDs []string) []string {
	var out []string
	seen := map[string]bool{}
	add := func(id string) {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	if slot, err := defaultAccountSlot(kind); err == nil {
		for _, id := range kind.liveDirs(sessionIDs)[filepath.Clean(slot.Dir)] {
			add(id)
		}
	}
	for _, id := range sessionIDs {
		meta := readSessionMeta(filepath.Join(runDir(id), "meta.json"))
		if meta != nil && sessionMetaOnDefault(kind.engine, meta) {
			add(id)
		}
	}
	return out
}

// sessionMetaOnDefault is whether a session's record says it runs on engine's Default account and records no
// directory for it. A record older than the provider field is a Claude session's (runtimeProvider).
func sessionMetaOnDefault(engine string, meta *sessionMeta) bool {
	provider := meta.Provider
	if provider == "" {
		provider = providerClaude
	}
	if provider != engine {
		return false
	}
	switch engine {
	case providerClaude:
		return meta.ClaudeConfigDir == ""
	case providerKimi:
		return meta.KimiCodeHome == ""
	case providerCursor:
		return meta.CursorAccountDir == "" && !strings.HasPrefix(meta.CursorIdentity, "key:")
	case providerAntigravity:
		return meta.AntigravityGoogleDir == ""
	}
	// Codex records the CODEX_HOME it runs in, Default's included, so liveDirs has already answered.
	return false
}

// accountSessions is every session in sessionIDs running on one account of engine.
func accountSessions(engine, id string, sessionIDs []string) []string {
	kind, ok := accountSlotKindFor(engine)
	if !ok {
		return grokLoginSessions(sessionIDs)
	}
	if id == accountSlotDefaultID {
		return defaultAccountSessions(kind, sessionIDs)
	}
	dir, err := kind.home(id)
	if err != nil {
		return nil
	}
	return kind.liveDirs(sessionIDs)[filepath.Clean(dir)]
}

// signOutAccount deletes the login credential of one account of engine from this machine. liveSessions are the
// sessions running on it (accountSessions): without force the sign-out is refused naming them, since each would
// fail on its next turn; with force — the person confirmed, or is no longer there to — it goes ahead.
func signOutAccount(engine, id string, force bool, liveSessions []string) error {
	if len(liveSessions) > 0 && !force {
		return &accountInUseError{engine: engine, id: id, Sessions: liveSessions, signOut: true}
	}
	ctx, cancel := context.WithTimeout(context.Background(), defaultSignOutTimeout)
	defer cancel()
	if id != accountSlotDefaultID {
		return signOutAdded(ctx, engine, id)
	}
	return signOutDefault(ctx, engine)
}

// signOutAdded signs added account id out in its own directory, which stays with everything else in it. One that
// is not on this machine any more is signed out already.
func signOutAdded(ctx context.Context, engine, id string) error {
	kind, ok := accountSlotKindFor(engine)
	if !ok {
		return fmt.Errorf("%s has no account %s to sign out", engine, id)
	}
	dir, err := kind.home(id)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	switch engine {
	case providerClaude:
		return signOutClaude(ctx, claudeCredentialStoreForOS(), claudeLoginFolder{label: id, dir: dir, envDir: dir})
	case providerCodex:
		return signOutCodex(ctx, id, kind.loginEnv(dir))
	case providerKimi:
		return signOutKimi(ctx, id, dir)
	case providerCursor:
		return removeCredentialFile("Cursor CLI", id, cursorStoredLoginPath(dir))
	case providerAntigravity:
		if err := removeAntigravityToken(dir); err != nil {
			return fmt.Errorf("could not sign Antigravity's %s out: %w", id, err)
		}
		return nil
	}
	return fmt.Errorf("this runner cannot sign %s account %s out", engine, id)
}

// signOutDefault signs engine's Default out.
func signOutDefault(ctx context.Context, engine string) error {
	switch engine {
	case providerClaude:
		return signOutClaudeDefault(ctx, claudeCredentialStoreForOS())
	case providerCodex:
		return signOutCodex(ctx, "Default", nil)
	case providerKimi:
		return signOutKimiDefault(ctx)
	case providerCursor:
		return removeCredentialFile("Cursor CLI", "Default", cursorStoredLoginPath(cursorDefaultAccountDir()))
	case providerAntigravity:
		if err := removeAntigravityToken(antigravityGoogleDir()); err != nil {
			return fmt.Errorf("could not sign Antigravity's Default out: %w", err)
		}
		return nil
	case providerGrok:
		return signOutGrokDefault(ctx)
	}
	return fmt.Errorf("this runner cannot sign %s's Default account out", engine)
}

// signOutClaudeDefault deletes Default's Claude Code login from store — <dir>/.credentials.json, and on a Mac
// the login-Keychain item too — and leaves .claude.json and the rest of the directory as they are.
func signOutClaudeDefault(ctx context.Context, store claudeCredentialStore) error {
	f, err := claudeDefaultLoginFolder()
	if err != nil {
		return err
	}
	return signOutClaude(ctx, store, f)
}

func signOutClaude(ctx context.Context, store claudeCredentialStore, f claudeLoginFolder) error {
	if err := store.remove(ctx, f); err != nil {
		return fmt.Errorf("could not sign Claude Code's %s out: %w", f.label, err)
	}
	return nil
}

// signOutCodex runs `codex logout` in env, whose CODEX_HOME `codex login status` answers the account's sign-in
// from (nil: the runner's own, Default's), which clears whichever store Codex keeps the login in.
func signOutCodex(ctx context.Context, account string, env []string) error {
	bin, ok := lookLoginEngine(providerCodex)
	if !ok {
		return fmt.Errorf("Codex CLI is not installed on this runner, so it cannot sign %s out", account)
	}
	return runEngineLogout(ctx, "Codex", account, bin, env, func() authState { return codexLoginStatus(ctx, bin, env) })
}

// signOutKimiDefault signs Default out, in the KIMI_CODE_HOME of the runner's own environment.
func signOutKimiDefault(ctx context.Context) error {
	cwd, _ := os.Getwd()
	home, err := effectiveKimiHome(os.Environ(), cwd)
	if err != nil {
		return err
	}
	return signOutKimi(ctx, "Default", home)
}

// signOutKimi signs an account out through `kimi acp`'s `logout` RPC in its KIMI_CODE_HOME, which removes
// the OAuth credentials and the managed provider the sign-in added. Kimi Code CLI has no `kimi logout`
// subcommand.
func signOutKimi(ctx context.Context, account, home string) error {
	bin, ok := lookLoginEngine(providerKimi)
	if !ok {
		return fmt.Errorf("Kimi Code is not installed on this runner, so it cannot sign %s out", account)
	}
	if _, err := os.Stat(home); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	env := envWithValue(os.Environ(), "KIMI_CODE_HOME", home)
	logoutErr := kimiACPLogout(ctx, bin, env)
	switch kimiSlotLoginStatus(ctx, bin, home) {
	case authNo:
		return nil
	case authYes:
		if logoutErr != nil {
			return fmt.Errorf("Kimi Code could not sign %s out: %w", account, logoutErr)
		}
		return fmt.Errorf("Kimi Code still reports %s signed in after `logout`", account)
	}
	if logoutErr != nil {
		return fmt.Errorf("Kimi Code could not sign %s out: %w", account, logoutErr)
	}
	return nil
}

// runEngineLogout runs `<bin> logout` with env (nil: this process's own) and then asks the CLI again: signed
// out is done whatever logout's own exit said — a CLI already signed out may refuse to log out — and still
// signed in is a failure, however cleanly logout exited.
func runEngineLogout(ctx context.Context, name, account, bin string, env []string, status func() authState) error {
	cmd := engineCommandContext(ctx, bin, "logout")
	cmd.Env = env
	out, runErr := cmd.CombinedOutput()
	switch status() {
	case authNo:
		return nil
	case authYes:
		return fmt.Errorf("%s still reports %s signed in after `logout`", name, account)
	}
	if runErr != nil {
		detail := firstLine(strings.TrimSpace(string(out)))
		if detail == "" {
			detail = firstLine(runErr.Error())
		}
		return fmt.Errorf("%s could not sign %s out: %s", name, account, detail)
	}
	return nil
}

// removeCredentialFile deletes one engine's saved login file, and only that file.
func removeCredentialFile(name, account, path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("could not sign %s's %s out: %w", name, account, err)
	}
	return nil
}

// signOutResult carries out one sign-out request against the sessions this runner is running, and is what to
// report for it.
func signOutResult(rr AccountRemoveCommand, sessionIDs []string) AccountRemoveResultRequest {
	res := AccountRemoveResultRequest{Engine: rr.Engine, Account: rr.Account, Attempt: rr.Attempt, Status: "done"}
	if _, ok := accountSlotKindFor(rr.Engine); !ok && rr.Engine != providerGrok {
		res.Status, res.Message = "failed", fmt.Sprintf("this runner has no %s accounts to sign out", rr.Engine)
		return res
	}
	if err := signOutAccount(rr.Engine, rr.Account, rr.Force, accountSessions(rr.Engine, rr.Account, sessionIDs)); err != nil {
		res.Status, res.Message, res.SessionIDs = "failed", firstLine(err.Error()), accountInUseSessions(err)
	}
	return res
}

// endsUse is whether a sign-out also stops what still runs on the account: a forced one of a login that is one
// person's. Default is the machine's own, where a person who signs out anyway is told their sessions fail on
// their next turn, and is left to sign in again under them.
func (rr AccountRemoveCommand) endsUse() bool {
	_, accounts := accountSlotKindFor(rr.Engine)
	return rr.Force && (rr.Account != accountSlotDefaultID || !accounts)
}

// endAccountUse stops what this runner has running on an account that was signed out — a sign-in under way, and
// every engine as soon as it is idle — and answers the sessions whose engine is there still. Any of these may save
// a refreshed login back into the account.
func endAccountUse(pool *sessionPool, login *loginRelay, engine, account string) []string {
	login.cancelLogin(LoginCommand{Engine: engine, Account: account})
	deadline := time.After(signOutUseWait)
	for {
		changed := pool.changedChan()
		using := pool.retireEngines(accountSessions(engine, account, pool.sessionIDs()))
		if len(using) == 0 {
			return nil
		}
		select {
		case <-changed:
		case <-deadline:
			return using
		}
	}
}

// accountSignOuts keeps one sign-out per engine in flight: the request is redelivered every heartbeat while
// a `logout` may still be running, and a second one beside it would only race the first.
type accountSignOuts struct {
	mu      sync.Mutex
	running map[string]bool
}

// begin claims engine's sign-out, false while one is already under way.
func (s *accountSignOuts) begin(engine string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running[engine] {
		return false
	}
	if s.running == nil {
		s.running = map[string]bool{}
	}
	s.running[engine] = true
	return true
}

func (s *accountSignOuts) end(engine string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.running, engine)
}

// handle carries out rr off the heartbeat's goroutine, reports it, and on a sign-out done re-probes the
// engine (refresh) and beats at once, so the row reads Signed out now rather than at the next probe.
//
// One that also ends the account's use (endsUse) deletes the credential once more after what ran on it has
// stopped. While a turn still runs on it, it is reported failed, though the credential is gone for now: the
// control plane keeps the login on record and asks again later, until there is nothing left to stop.
func (s *accountSignOuts) handle(rr AccountRemoveCommand, ops *countedOps, pool *sessionPool, login *loginRelay, report func(AccountRemoveResultRequest) error, refresh func(engine string), beat func()) {
	if !s.begin(rr.Engine) {
		return
	}
	ops.Add(1)
	go func() {
		defer ops.Done()
		defer s.end(rr.Engine)
		res := signOutResult(rr, pool.sessionIDs())
		signedOut := res.Status == "done"
		if signedOut && rr.endsUse() {
			using := endAccountUse(pool, login, rr.Engine, rr.Account)
			// Again: what has stopped since may have saved its login on the way out.
			if res = signOutResult(rr, nil); res.Status == "done" && len(using) > 0 {
				res.Status, res.SessionIDs = "failed", using
				res.Message = fmt.Sprintf("Signed out, but work still running on the %s login may save it again. Sign out again once it ends.", engineDisplayName(rr.Engine))
			}
		}
		if err := report(res); err != nil {
			logln("account-sign-out result POST failed:", err)
		}
		if signedOut {
			refresh(rr.Engine)
			beat()
		}
	}()
}
