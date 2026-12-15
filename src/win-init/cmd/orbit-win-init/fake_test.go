//go:build linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	picture "image"
	"image/color"
	"image/png"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"orbit/win-init/internal/agent"
	"orbit/win-init/internal/wire"
)

// The supervisor's tests run it against fakes of its helpers: this test binary, linked as qemu-system-x86_64,
// qemu-img, passt and swtpm. The fake QEMU speaks QMP and serves the real agent package on the agent socket, with the
// guest's answers set by fake.json in the scratch directory. SIGUSR1 makes it report a guest panic, and SIGUSR2
// makes its agent go silent. system_powerdown powers it off.

type fakeConfig struct {
	Profile      string  `json:"profile"`
	Root         string  `json:"root"` // the guest's drives and command store
	NoAgent      bool    `json:"noAgent"`
	RestoreFails bool    `json:"restoreFails"`
	EvalDays     float64 `json:"evalDays"`
	EvalFile     string  `json:"evalFile"` // when set, the days left are read from it at each check, so a test can change them
	Breach       bool    `json:"breach"`
	FreeBytes    uint64  `json:"freeBytes"`
	SecureBootOK bool    `json:"secureBootOk"`
	Path         string  `json:"path"`       // put before the guest's PATH: the bake tests' powershell.exe
	DelayMs      int     `json:"delayMs"`    // how long the hook and each guest check take
	PublicLost   int     `json:"publicLost"` // the first n network checks report a public resolver lost
	NetworkLog   string  `json:"networkLog"` // when set, each network check appends what it was asked to probe
	EvalLog      string  `json:"evalLog"`    // when set, each evaluation check appends a line
}

func TestMain(m *testing.M) {
	switch filepath.Base(os.Args[0]) {
	case "qemu-system-x86_64":
		os.Exit(fakeQEMU(os.Args[1:]))
	case "qemu-img":
		// create … PATH [SIZE] and convert … SRC DST: the file it makes is the last path.
		args := os.Args[1:]
		out := args[len(args)-1]
		if !strings.Contains(out, "/") {
			out = args[len(args)-2]
		}
		f, err := os.OpenFile(out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			os.Exit(1)
		}
		f.Close()
		os.Exit(0)
	case "passt", "swtpm":
		os.Exit(fakeHelper(os.Args[1:]))
	}
	os.Exit(m.Run())
}

// fakeHelper listens where passt or swtpm would, and waits to be stopped. A passt-exits file in the scratch directory
// makes passt exit once it listens, leaving its socket, as a passt that cannot sandbox itself does.
func fakeHelper(args []string) int {
	var path string
	passt := false
	for i, a := range args {
		switch {
		case a == "--socket" && i+1 < len(args):
			path, passt = args[i+1], true
		case a == "--ctrl" && i+1 < len(args):
			path = option(args[i+1], "path")
		}
	}
	l, err := net.Listen("unix", path)
	if err != nil {
		return 1
	}
	if passt && exists(filepath.Join(filepath.Dir(filepath.Dir(path)), "passt-exits")) {
		os.Stderr.WriteString("Failed to sandbox process, exiting\n")
		os.Exit(1)
	}
	defer l.Close()
	for {
		c, err := l.Accept()
		if err != nil {
			return 0
		}
		defer c.Close()
	}
}

// option is key's value in a QEMU-style "a,key=value,b" list.
func option(list, key string) string {
	for _, part := range strings.Split(list, ",") {
		if v, ok := strings.CutPrefix(part, key+"="); ok {
			return v
		}
	}
	return ""
}

func fakeQEMU(args []string) int {
	var qmpPath, agentPath, serial string
	for i := 0; i+1 < len(args); i++ {
		switch v := args[i+1]; args[i] {
		case "-qmp":
			qmpPath = strings.TrimPrefix(strings.Split(v, ",")[0], "unix:")
		case "-chardev":
			if strings.HasPrefix(v, "socket,id=agent,") {
				agentPath = option(v, "path")
			}
		case "-serial":
			serial = strings.TrimPrefix(v, "file:")
		}
	}
	var cfg fakeConfig
	b, err := os.ReadFile(filepath.Join(filepath.Dir(filepath.Dir(serial)), "fake.json"))
	if err != nil || json.Unmarshal(b, &cfg) != nil {
		return 1
	}
	ql, err := net.Listen("unix", qmpPath)
	if err != nil {
		return 1
	}
	al, err := net.Listen("unix", agentPath)
	if err != nil {
		return 1
	}
	silence := make(chan os.Signal, 1)
	signal.Notify(silence, syscall.SIGUSR2)
	panics := make(chan os.Signal, 1)
	signal.Notify(panics, syscall.SIGUSR1)
	go fakeGuest(al, cfg, silence)
	fakeQMP(ql, cfg, panics)
	return 0
}

// gate is the agent's channel, which stops reading for good once silenced.
type gate struct {
	net.Conn
	silent chan struct{}
}

func (g *gate) Read(p []byte) (int, error) {
	select {
	case <-g.silent:
		select {}
	default:
	}
	return g.Conn.Read(p)
}

func fakeGuest(l net.Listener, cfg fakeConfig, silence <-chan os.Signal) {
	c, err := l.Accept()
	if err != nil || cfg.NoAgent {
		return
	}
	if cfg.Path != "" {
		_ = os.Setenv("PATH", cfg.Path+":"+os.Getenv("PATH"))
	}
	a := agent.New(cfg.Profile, "test", filepath.Join(cfg.Root, "exec"))
	a.Root = cfg.Root
	a.SetTime = func(time.Time) error { return nil }
	delay := func() { time.Sleep(time.Duration(cfg.DelayMs) * time.Millisecond) }
	a.PostRestore = func(context.Context) string { delay(); return "renewed" }
	a.SecureBoot = func(context.Context) wire.Check {
		delay()
		return wire.Check{OK: cfg.SecureBootOK, Detail: "Secure Boot and TPM 2.0"}
	}
	a.Evaluation = func(context.Context) wire.Check {
		delay()
		if cfg.EvalLog != "" {
			if f, err := os.OpenFile(cfg.EvalLog, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
				fmt.Fprintln(f, "evaluation")
				f.Close()
			}
		}
		days := cfg.EvalDays
		if cfg.EvalFile != "" {
			if b, err := os.ReadFile(cfg.EvalFile); err == nil {
				days, _ = strconv.ParseFloat(strings.TrimSpace(string(b)), 64)
			}
		}
		return wire.Check{OK: true, DaysLeft: &days}
	}
	var netMu sync.Mutex
	netCalls := 0
	a.Network = func(_ context.Context, n wire.NetworkCheck) wire.Check {
		delay()
		netMu.Lock()
		netCalls++
		call := netCalls
		if cfg.NetworkLog != "" {
			if f, err := os.OpenFile(cfg.NetworkLog, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
				fmt.Fprintf(f, "blocked=%d resolvers=%d host=%s url=%s\n", len(n.Blocked)+len(n.BlockedUDP),
					len(n.Resolvers), n.PublicHost, n.PublicURL)
				f.Close()
			}
		}
		netMu.Unlock()
		if cfg.Breach {
			return wire.Check{Breach: true, Detail: n.Blocked[0] + " answered"}
		}
		if call <= cfg.PublicLost {
			return wire.Check{Detail: "the public resolver 8.8.8.8 did not answer: read udp4: i/o timeout"}
		}
		return wire.Check{OK: true, Detail: "confined"}
	}
	a.Df = func(string) (wire.Df, error) { return wire.Df{TotalBytes: 64 << 30, FreeBytes: cfg.FreeBytes}, nil }
	if a.Start() != nil {
		return
	}
	g := &gate{Conn: c, silent: make(chan struct{})}
	go func() {
		<-silence
		close(g.silent)
	}()
	_ = a.Serve(g)
}

func fakeQMP(l net.Listener, cfg fakeConfig, panics <-chan os.Signal) {
	c, err := l.Accept()
	if err != nil {
		return
	}
	var mu sync.Mutex
	enc := json.NewEncoder(c)
	send := func(v any) {
		mu.Lock()
		defer mu.Unlock()
		_ = enc.Encode(v)
	}
	send(map[string]any{"QMP": map[string]any{"version": map[string]any{}, "capabilities": []string{}}})
	go func() {
		for range panics {
			send(map[string]any{"event": "GUEST_PANICKED", "timestamp": map[string]any{"seconds": 0, "microseconds": 0},
				"data": map[string]any{"action": "pause", "info": map[string]any{"type": "hyper-v", "arg1": 0xef}}})
		}
	}()
	dec := json.NewDecoder(c)
	for {
		var cmd struct {
			Execute   string         `json:"execute"`
			Arguments map[string]any `json:"arguments"`
			ID        string         `json:"id"`
		}
		if dec.Decode(&cmd) != nil {
			return
		}
		var ret any = map[string]any{}
		switch cmd.Execute {
		case "query-migrate":
			status := "completed"
			if cfg.RestoreFails {
				status = "failed"
			}
			ret = map[string]any{"status": status, "error-desc": "the checkpoint does not match this machine"}
		case "query-status":
			ret = map[string]any{"running": true, "status": "running"}
		case "screendump":
			img := picture.NewRGBA(picture.Rect(0, 0, 4, 3))
			img.Set(1, 1, color.RGBA{0, 120, 215, 255})
			var b bytes.Buffer
			_ = png.Encode(&b, img)
			_ = os.WriteFile(cmd.Arguments["filename"].(string), b.Bytes(), 0o600)
		case "migrate":
			_ = os.WriteFile(strings.TrimPrefix(cmd.Arguments["uri"].(string), "file:"), []byte("state"), 0o600)
		case "quit", "system_powerdown":
			send(map[string]any{"return": ret, "id": cmd.ID})
			os.Exit(0)
		}
		send(map[string]any{"return": ret, "id": cmd.ID})
	}
}
