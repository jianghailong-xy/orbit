package main

import (
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
)

// The runner as a systemd user unit: what `orbit register` installs on Linux when the system unit
// it would rather write needs a root this account cannot get, no sudo, or one that refuses it. The
// account's own service manager runs it, so nothing here needs root. It comes back at boot and
// outlives a logout only when the account lingers (`loginctl enable-linger`), which register asks
// for and, when refused, says how to get.

// userUnitDir is where the account's own service manager reads units from.
func userUnitDir(home string) string {
	if dir := os.Getenv("XDG_CONFIG_HOME"); dir != "" {
		return filepath.Join(dir, "systemd", "user")
	}
	return filepath.Join(home, ".config", "systemd", "user")
}

// userServiceInstead installs the user unit after the system unit could not be: rootErr says why
// not. Not under a hand-off from sudo, whose caller had root and asked for the system unit, and not
// beside a system unit of this account's that only root can take down, which would be a second
// runner on a stale credential. When the user unit cannot be started either, both reasons are given.
func userServiceInstead(exe, orbitHome, svc string, u *user.User, pathEnv string, proxyVars []envVar, rootErr error) (*runnerService, error) {
	if handedOffBySudo() {
		return nil, rootErr
	}
	if fileExists(filepath.Join(serviceUnitDir, svc+".service")) {
		return nil, fmt.Errorf("%w; %s already has a system unit, %s, that only root can replace", rootErr, u.Username, svc)
	}
	fmt.Printf("\nNo root for a system service: installing %s as a user service of %s instead.\n", svc, u.Username)
	svcUnit, err := installUserSystemd(exe, orbitHome, svc, u, pathEnv, proxyVars)
	if err != nil {
		return nil, fmt.Errorf("%w; a user service could not be started either: %v", rootErr, err)
	}
	return svcUnit, nil
}

// installUserSystemd writes svc into the account's user unit directory, then enables and
// (re)starts it with `systemctl --user`, and asks for lingering so it runs without a login.
func installUserSystemd(exe, orbitHome, svc string, u *user.User, pathEnv string, proxyVars []envVar) (*runnerService, error) {
	// A binary in a root-owned directory cannot be replaced by the runner when it updates itself.
	if rootOwnedDir(filepath.Dir(exe)) {
		uid, _ := strconv.Atoi(u.Uid)
		gid, _ := strconv.Atoi(u.Gid)
		if to, err := copyToUserBin(exe, u.HomeDir, uid, gid, false); err == nil {
			exe = to
		}
	}
	dir := userUnitDir(u.HomeDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	unit := renderRunnerUnit(u.Username, "", "default.target", exe, u.HomeDir, orbitHome, pathEnv, proxyVars)
	if err := os.WriteFile(filepath.Join(dir, svc+".service"), []byte(unit), 0o644); err != nil {
		return nil, err
	}
	if err := run("systemctl", "--user", "daemon-reload"); err != nil {
		return nil, errors.New("`systemctl --user` cannot reach this account's service manager — log in as " + u.Username + " directly, not through su or sudo -u")
	}
	if err := run("systemctl", "--user", "enable", svc); err != nil {
		return nil, errors.New("systemctl --user enable failed")
	}
	// restart, as for the system unit: a re-register's new credential needs a new process.
	if err := run("systemctl", "--user", "restart", svc); err != nil {
		return nil, errors.New("systemctl --user restart failed")
	}
	svcUnit := &runnerService{unit: svc + ".service", userUnit: true, how: "runs at boot"}
	if !lingers(u.Username) {
		runQuiet("loginctl", "--no-ask-password", "enable-linger", u.Username)
	}
	if !lingers(u.Username) {
		svcUnit.how = "runs while " + u.Username + " is logged in"
		svcUnit.notes = []string{"To keep it running after logout and start it at boot, an admin runs: sudo loginctl enable-linger " + u.Username}
	}
	return svcUnit, nil
}

// lingers reports whether logind keeps the account's service manager running without a login.
func lingers(username string) bool {
	out, err := serviceQuery("loginctl", "show-user", username, "--property=Linger", "--value")
	return err == nil && strings.TrimSpace(out) == "yes"
}

// removeUserUnit takes the account's user unit down, when it has one: at unregister, and once a
// system unit or the broker's instance runs the account's runner in its place.
func removeUserUnit(svc string) {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	path := filepath.Join(userUnitDir(home), svc+".service")
	if !fileExists(path) {
		return
	}
	disabled := run("systemctl", "--user", "disable", "--now", svc) == nil
	if err := os.Remove(path); err != nil {
		fmt.Fprintf(os.Stderr, "note: could not remove %s (%v)\n", path, err)
		return
	}
	_ = run("systemctl", "--user", "daemon-reload")
	if !disabled {
		fmt.Fprintf(os.Stderr, "note: removed %s, but could not stop it — run: systemctl --user stop %s\n", path, svc)
		return
	}
	fmt.Printf("✓ removed the %s user service\n", svc)
}
