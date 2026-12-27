//go:build !windows

// Command orbit-mac-agent is a macOS guest's agent (docs/macos-sandbox-plan.md §1).
//
// `serve` is the shared agent (internal/agent) on a unix socket. The image runs it as a LaunchAgent of the autologin user
// (org.orbit.mac-agent.plist), so that windows its commands open appear in screenshots, and commands outlive the call
// that started them. `ctl <verb>` is the shared client (internal/ctl): the Mac host's driver runs it in the guest
// through `tart exec -i`, once for each call.
//
// Build it for the guest with: GOOS=darwin GOARCH=arm64 go build ./cmd/orbit-mac-agent
package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"time"

	"orbit/vm-init/internal/agent"
	"orbit/vm-init/internal/ctl"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "dev"

const logCap = 4 << 20

const usage = `usage:
  orbit-mac-agent serve --profile NAME
  orbit-mac-agent ctl VERB …`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	home, err := homeDir()
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-mac-agent:", err)
		os.Exit(1)
	}
	state := filepath.Join(home, ".orbit-mac-agent") // short: a socket's path has at most 103 bytes on macOS
	socket := filepath.Join(state, "ctl.sock")
	redrawing := filepath.Join(state, "redrawing")
	switch args := os.Args[2:]; os.Args[1] {
	case "ctl":
		if len(args) == 1 && args[0] == "screenshot" {
			os.Exit(screenshot(redrawing, os.Stdout, os.Stderr))
		}
		os.Exit(ctl.Mac(socket).Main(args, os.Stdin, os.Stdout, os.Stderr))
	case "serve":
		f := flag.NewFlagSet("serve", flag.ExitOnError)
		profile := f.String("profile", "", "the profile this image was baked as: macos26-dev")
		workDir := f.String("work-dir", filepath.Join(home, "work"), "where a command starts when its request names no directory")
		_ = f.Parse(args)
		if *profile == "" || f.NArg() > 0 {
			fmt.Fprintln(os.Stderr, usage)
			os.Exit(2)
		}
		logger := log.New(openLog(filepath.Join(state, "agent.log")), "", log.LstdFlags|log.LUTC)
		a := agent.New(*profile, version, filepath.Join(state, "exec"))
		a.Name, a.Log = "orbit-mac-agent", logger
		a.Posix, a.HomeDir, a.WorkDir, a.Shell = true, home, *workDir, []string{"/bin/zsh", "-il"}
		if err := serve(a, socket, redrawing); err != nil {
			logger.Fatal(err)
		}
	default:
		if setClock(os.Args[1], args) {
			return
		}
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
}

// homeDir is the user's own, also when the caller's environment names none.
func homeDir() (string, error) {
	u, err := user.Current()
	if err == nil && u.HomeDir != "" {
		return u.HomeDir, nil
	}
	return os.UserHomeDir()
}

var screenCapturePath = "/usr/sbin/screencapture"

// screenshot runs in ctl, not in serve: macOS lets a program capture the screen by who started it, and the image grants
// that to Tart's guest agent, which starts ctl.
func screenshot(redrawing string, out, errw io.Writer) int {
	fail := func(err error) int {
		fmt.Fprintln(errw, "orbit-mac-agent: the screenshot failed:", err)
		return ctl.ExitRefused
	}
	dir, err := os.MkdirTemp("", "orbit-shot")
	if err != nil {
		return fail(err)
	}
	defer os.RemoveAll(dir)
	if !awaitDesktop(redrawing) {
		fmt.Fprintf(errw, "orbit-mac-agent: the desktop may be incomplete in this screenshot: its wallpaper and Dock were not seen whole within %s of the sandbox starting\n", redrawLimit)
	}
	file := filepath.Join(dir, "screen.png")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// -D 1 is the first active display, whatever its ID. Without it screencapture takes the main display, which macOS does not
	// have after some restores.
	cmd := exec.CommandContext(ctx, screenCapturePath, "-x", "-t", "png", "-D", "1", file)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if detail := strings.Join(strings.Fields(stderr.String()), " "); detail != "" {
			err = fmt.Errorf("%w: %s", err, detail)
		}
		return fail(err)
	}
	_, _ = errw.Write(stderr.Bytes())
	png, err := os.ReadFile(file)
	if err == nil && len(png) > ctl.MaxScreen {
		err = errors.New("it is over 32 MiB")
	}
	if err != nil {
		return fail(err)
	}
	if _, err := out.Write(png); err != nil {
		return ctl.ExitLost
	}
	return 0
}

// openLog appends to path, keeping one older file once it passes logCap. Without a log the agent still serves.
func openLog(path string) io.Writer {
	if fi, err := os.Stat(path); err == nil && fi.Size() > logCap {
		_ = os.Rename(path, path+".1")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return io.Discard
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return io.Discard
	}
	return f
}
