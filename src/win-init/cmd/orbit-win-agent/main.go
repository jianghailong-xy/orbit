// Command orbit-win-agent is the Windows guest's agent (docs/windows-sandbox-design.md §7). The image starts it at
// logon, as a scheduled task with highest privileges in the autologon user's session, and it serves PID 1 over the
// virtio-serial port org.orbit.agent.0 for the machine's life. When the port has no host on the other side (PID 1
// restarting, or the moment after a restore), it opens the port again every second.
//
// Build it for the guest with: GOOS=windows go build -ldflags=-H=windowsgui ./cmd/orbit-win-agent
package main

import (
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"orbit/win-init/internal/agent"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "dev"

const logCap = 4 << 20

func main() {
	execRoot, logPath := `C:\orbit\exec`, `C:\orbit\agent.log`
	if runtime.GOOS != "windows" {
		execRoot, logPath = "/var/lib/orbit-win-agent/exec", "/var/log/orbit-win-agent.log"
	}
	profile := flag.String("profile", "", "the profile this image was baked as: win2025-dev or win11-dev")
	port := flag.String("port", agent.DefaultPort, "the agent channel's virtio-serial port")
	root := flag.String("root", "/", "Linux test guests only: the directory a drive-absolute path C:\\x is under")
	flag.StringVar(&execRoot, "exec-root", execRoot, "where commands keep their output")
	flag.StringVar(&logPath, "log", logPath, "the agent's log file")
	flag.Parse()
	if *profile == "" {
		fmt.Fprintln(os.Stderr, "orbit-win-agent: --profile is required")
		os.Exit(2)
	}
	logger := log.New(openLog(logPath), "", log.LstdFlags|log.LUTC)

	a := agent.New(*profile, version, execRoot)
	a.Root = *root
	a.Log = logger
	if err := a.Start(); err != nil {
		logger.Fatalf("starting: %v", err)
	}
	logger.Printf("orbit-win-agent %s for %s on %s", version, *profile, *port)
	var lastErr string
	for {
		rw, err := agent.OpenPort(*port)
		if err != nil {
			if msg := err.Error(); msg != lastErr {
				logger.Printf("opening the port: %v", err)
				lastErr = msg
			}
			time.Sleep(time.Second)
			continue
		}
		lastErr = ""
		logger.Printf("the channel is open")
		err = a.Serve(rw)
		rw.Close()
		logger.Printf("the channel ended: %v", err)
		time.Sleep(time.Second)
	}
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
