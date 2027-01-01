package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// serviceTestHelperMain runs as the supervised child process inside service_test.go so tests
// work identically under chroot (as root) and direct mode (as non-root) with no external tools.
func serviceTestHelperMain(args []string) int {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "missing mode")
		return 2
	}
	switch args[0] {
	case "http":
		// args: http <port> <stateFile>
		port, err := strconv.Atoi(args[1])
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
		stateFile := ""
		if len(args) > 2 {
			stateFile = args[2]
		}
		mux := http.NewServeMux()
		mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
			code := 200
			if stateFile != "" {
				if b, err := os.ReadFile(stateFile); err == nil {
					if c, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil {
						code = c
					}
				}
			}
			if code == 302 {
				w.Header().Set("Location", "http://127.0.0.1:1/never-follow")
			}
			w.WriteHeader(code)
			_, _ = fmt.Fprintf(w, "status=%d\n", code)
		})
		mux.HandleFunc("/whoami", func(w http.ResponseWriter, r *http.Request) {
			b, _ := os.ReadFile("/proc/self/status")
			cmdline, _ := os.ReadFile("/proc/self/cmdline")
			resp := map[string]any{
				"public":      os.Getenv("PUBLIC_VAR"),
				"override":    os.Getenv("SHARED_KEY"),
				"secretLen":   len(os.Getenv("API_SECRET")),
				"secretMatch": os.Getenv("API_SECRET") == os.Getenv("EXPECTED_CHECK_NOT_SET"),
				"hasSecret":   os.Getenv("API_SECRET") != "",
				"secretHash":  hex.EncodeToString([]byte(os.Getenv("API_SECRET"))),
				"cwd":         mustGetwd(),
				"cmdline":     string(bytes.ReplaceAll(cmdline, []byte{0}, []byte{' '})),
				"procStatus":  string(b),
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(resp)
		})
		mux.HandleFunc("/hello", func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, "hello-from-service:"+os.Getenv("PUBLIC_VAR"))
		})
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		defer ln.Close()
		_, _ = fmt.Fprintf(os.Stdout, "service-ready port=%d\n", port)
		srv := &http.Server{Handler: mux}
		_ = srv.Serve(ln)
		return 0

	case "peer":
		// args: peer <name> <port> <eventFile>: writes its environment to <eventFile>.<name>.env, listens, and records
		// the first signal it gets before it exits.
		name, events := args[1], args[3]
		_ = os.WriteFile(events+"."+name+".env", []byte(strings.Join(os.Environ(), "\n")), 0o644)
		got := make(chan os.Signal, 4)
		signal.Notify(got, unix.SIGTERM, unix.SIGINT, unix.SIGQUIT)
		ln, err := net.Listen("tcp", "127.0.0.1:"+args[2])
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		go func() {
			for {
				if c, err := ln.Accept(); err == nil {
					_ = c.Close()
				}
			}
		}()
		sig := <-got
		time.Sleep(50 * time.Millisecond)
		if f, err := os.OpenFile(events, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o666); err == nil {
			_, _ = fmt.Fprintf(f, "%s %s\n", name, unix.SignalName(sig.(unix.Signal)))
			_ = f.Close()
		}
		return 0

	case "spy":
		// args: spy <port> <pid> <path>: what another component could try on this one, one result for each line.
		say := func(what string, err error) {
			result := "ALLOWED"
			if err != nil {
				result = "refused"
			}
			_, _ = fmt.Fprintf(os.Stdout, "%s: %s\n", what, result)
		}
		pid, _ := strconv.Atoi(args[2])
		_, err := os.ReadFile(fmt.Sprintf("/proc/%d/environ", pid))
		say("environment", err)
		_, err = os.ReadDir(fmt.Sprintf("/proc/%d/root/", pid))
		say("root", err)
		_, err = os.Stat(args[3])
		say("files", err)
		say("signal", unix.Kill(pid, unix.SIGTERM))
		say("chroot", unix.Chroot("/tmp"))
		say("root user", unix.Setuid(0))
		_, _ = fmt.Fprintf(os.Stdout, "uid %d gid %d\nSPY_DONE\n", os.Getuid(), os.Getgid())
		if args[1] == "none" {
			return 0
		}
		return serviceTestHelperMain([]string{"tcp", args[1], "0"})

	case "tcp", "tcp6":
		// args: tcp|tcp6 <port> <delayMs>
		port, _ := strconv.Atoi(args[1])
		delayMs, _ := strconv.Atoi(args[2])
		if delayMs > 0 {
			time.Sleep(time.Duration(delayMs) * time.Millisecond)
		}
		host, network := "127.0.0.1", "tcp4"
		if args[0] == "tcp6" {
			host, network = "[::1]", "tcp6"
		}
		ln, err := net.Listen(network, fmt.Sprintf("%s:%d", host, port))
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		defer ln.Close()
		_, _ = fmt.Fprintf(os.Stdout, "tcp-listening port=%d\n", port)
		for {
			c, err := ln.Accept()
			if err != nil {
				return 0
			}
			_ = c.Close()
		}

	case "crash":
		// args: crash <exitCode> <counterFile> [stayAliveOnAttempt] [aliveMs]
		code, _ := strconv.Atoi(args[1])
		counterFile := args[2]
		stayAttempt := 0
		aliveMs := 0
		if len(args) > 4 {
			stayAttempt, _ = strconv.Atoi(args[3])
			aliveMs, _ = strconv.Atoi(args[4])
		}
		attempt := 1
		if b, err := os.ReadFile(counterFile); err == nil {
			if n, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil {
				attempt = n + 1
			}
		}
		_ = os.WriteFile(counterFile, []byte(strconv.Itoa(attempt)), 0o600)
		_, _ = fmt.Fprintf(os.Stdout, "attempt=%d\n", attempt)
		if stayAttempt > 0 && attempt == stayAttempt && aliveMs > 0 {
			time.Sleep(time.Duration(aliveMs) * time.Millisecond)
		}
		return code

	case "leak-secrets":
		// Writes API_SECRET in every encoding split across multiple stdout and stderr writes, then exits 0
		// (or sleeps if "stay" is passed).
		secret := os.Getenv("API_SECRET")
		writeSplit := func(w *os.File, prefix, val, suffix string) {
			_, _ = w.Write([]byte(prefix))
			// Split into small chunks with brief pauses so pipe reads observe boundaries.
			for i := 0; i < len(val); i += 3 {
				end := i + 3
				if end > len(val) {
					end = len(val)
				}
				_, _ = w.Write([]byte(val[i:end]))
				time.Sleep(2 * time.Millisecond)
			}
			_, _ = w.Write([]byte(suffix))
		}
		raw := []byte(secret)
		writeSplit(os.Stdout, "OUT_RAW=", secret, "\n")
		writeSplit(os.Stdout, "OUT_B64=", base64.StdEncoding.EncodeToString(raw), "\n")
		writeSplit(os.Stdout, "OUT_B64RAW=", base64.RawStdEncoding.EncodeToString(raw), "\n")
		writeSplit(os.Stdout, "OUT_B64URL=", base64.URLEncoding.EncodeToString(raw), "\n")
		writeSplit(os.Stdout, "OUT_B64URLRAW=", base64.RawURLEncoding.EncodeToString(raw), "\n")
		// Let stdout's pipe reader drain before starting stderr so the two independent OS pipes
		// do not interleave mid-line in the shared ring log.
		time.Sleep(30 * time.Millisecond)
		writeSplit(os.Stderr, "ERR_HEXL=", hex.EncodeToString(raw), "\n")
		writeSplit(os.Stderr, "ERR_HEXU=", strings.ToUpper(hex.EncodeToString(raw)), "\n")
		writeSplit(os.Stderr, "ERR_URLQ=", url.QueryEscape(secret), "\n")
		writeSplit(os.Stderr, "ERR_URLQL=", lowercasePercentHex(url.QueryEscape(secret)), "\n")
		writeSplit(os.Stderr, "ERR_URLP=", url.PathEscape(secret), "\n")
		writeSplit(os.Stderr, "ERR_RFC3986=", percentEncode(raw, isRFC3986Unreserved), "\n")
		writeSplit(os.Stderr, "ERR_RFC3986L=", lowercasePercentHex(percentEncode(raw, isRFC3986Unreserved)), "\n")
		_, _ = os.Stdout.Write([]byte("PUBLIC_OK=" + os.Getenv("PUBLIC_VAR") + "\n"))
		_, _ = os.Stdout.Write([]byte("LEAK_TEST_DONE\n"))
		if len(args) > 1 && args[1] == "stay" {
			select {}
		}
		return 0

	case "flood":
		// args: flood <lines>
		n, _ := strconv.Atoi(args[1])
		secret := os.Getenv("API_SECRET")
		for i := 0; i < n; i++ {
			_, _ = fmt.Fprintf(os.Stdout, "flood-%04d secret=%s ok\n", i, secret)
		}
		_, _ = os.Stdout.Write([]byte("FLOOD_DONE\n"))
		select {}
	}
	return 2
}

func mustGetwd() string {
	wd, _ := os.Getwd()
	return wd
}

// Where freeTCPPort looks next. Two test processes on one machine begin at different ports.
var nextTCPPort atomic.Int64

// freeTCPPort returns a port nothing listens on, and a different one each time. They are below the ports the kernel hands
// out for ":0", where the supervisor's own test listeners are: one of those could take the port before the test's service does.
func freeTCPPort(t *testing.T) int {
	t.Helper()
	for i := 0; i < 10_000; i++ {
		port := 20_000 + int((int64(os.Getpid())*100+nextTCPPort.Add(1))%10_000)
		if ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port)); err == nil {
			_ = ln.Close()
			return port
		}
	}
	t.Fatal("no port is free")
	return 0
}

// singleConfig is the start configuration from before components: one process, at the top level.
type singleConfig struct {
	Release     string            `json:"release,omitempty"`
	Generation  int64             `json:"generation,omitempty"`
	Command     []string          `json:"command"`
	Cwd         string            `json:"cwd,omitempty"`
	Port        int               `json:"port"`
	HealthPath  string            `json:"healthPath,omitempty"`
	Environment map[string]string `json:"environment,omitempty"`
	Env         []string          `json:"env,omitempty"`
	Secrets     map[string]string `json:"secrets,omitempty"`
	EdgeKey     string            `json:"edgeKey,omitempty"`
}

func callConfigureService(t *testing.T, addr, edgeKey string, cfg any) (int, *configureServiceResult, string) {
	t.Helper()
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var out, errw bytes.Buffer
	code := ctlConfigureService(addr, edgeKey, bytes.NewReader(raw), &out, &errw)
	if code != 0 {
		return code, nil, strings.TrimSpace(errw.String())
	}
	var res configureServiceResult
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatalf("configure-service invalid JSON %q: %v", out.String(), err)
	}
	return 0, &res, ""
}

func callServiceLogs(t *testing.T, addr string, req serviceLogsRequest) (int, *serviceLogsResult, string) {
	t.Helper()
	var out, errw bytes.Buffer
	code := ctlServiceLogs(addr, req, &out, &errw)
	if code != 0 {
		return code, nil, strings.TrimSpace(errw.String())
	}
	var res serviceLogsResult
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatalf("service-logs invalid JSON %q: %v", out.String(), err)
	}
	return 0, &res, ""
}

func assertNoSecretOnDisk(t *testing.T, dir string, secrets map[string]string) {
	t.Helper()
	var forbidden [][]byte
	for _, v := range secrets {
		if v == "" {
			continue
		}
		forbidden = append(forbidden, secretVariants(v)...)
	}
	err := filepath.Walk(dir, func(path string, fi os.FileInfo, err error) error {
		if err != nil || fi.IsDir() || !fi.Mode().IsRegular() {
			return nil
		}
		data, rerr := os.ReadFile(path)
		if rerr != nil {
			return nil
		}
		for _, pat := range forbidden {
			if bytes.Contains(data, pat) {
				t.Errorf("secret pattern %q leaked to disk file %s", string(pat), path)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestServiceBackoffDefaultsAndSequence(t *testing.T) {
	if serviceBackoffInitial != 1*time.Second || serviceBackoffMax != 60*time.Second {
		t.Fatalf("defaults = (%v, %v), want (1s, 60s)", serviceBackoffInitial, serviceBackoffMax)
	}
	want := []time.Duration{
		1 * time.Second,
		2 * time.Second,
		4 * time.Second,
		8 * time.Second,
		16 * time.Second,
		32 * time.Second,
		60 * time.Second,
		60 * time.Second,
	}
	var got []time.Duration
	cur := time.Duration(0)
	for range want {
		cur = nextBackoffDelay(cur, serviceBackoffInitial, serviceBackoffMax)
		got = append(got, cur)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("backoff sequence = %v, want %v", got, want)
	}
}

func TestConfigureServiceRefusedBeforeEgressProofAndOnBadConfig(t *testing.T) {
	s, addr := testSupervisor(t, func(s *supervisor) {
		s.state = "proving"
	})
	port := freeTCPPort(t)
	code, _, errMsg := callConfigureService(t, addr, "", singleConfig{
		Command: []string{"true"},
		Port:    port,
		Secrets: map[string]string{"SECRET": "must-never-touch-disk"},
	})
	if code != exitRefused || !strings.Contains(errMsg, "not yet confined") {
		t.Fatalf("before proveEgress: code=%d err=%q", code, errMsg)
	}
	if st := ctlStatus(t, addr); st.Service != nil {
		t.Fatalf("expected no service status before confine, got %+v", st.Service)
	}
	if _, err := os.Stat(s.service.logDir); !os.IsNotExist(err) {
		t.Fatalf("refused configure-service should not create logDir: %v", err)
	}

	// Now confine the supervisor and verify validation errors.
	s.mu.Lock()
	s.state = "confined"
	s.mu.Unlock()

	badCases := []struct {
		name string
		cfg  singleConfig
		want string
	}{
		{"missing command", singleConfig{Port: port}, "needs a command"},
		{"relative cwd", singleConfig{Command: []string{"true"}, Cwd: "rel", Port: port}, "absolute"},
		{"port zero", singleConfig{Command: []string{"true"}, Port: 0}, "invalid port"},
		{"port 7421 reserved", singleConfig{Command: []string{"true"}, Port: ingressPort}, "reserved"},
		{"bad healthPath", singleConfig{Command: []string{"true"}, Port: port, HealthPath: "healthz"}, "start with /"},
		{"whitespace healthPath", singleConfig{Command: []string{"true"}, Port: port, HealthPath: "/a b"}, "whitespace"},
		{"bad secret key", singleConfig{Command: []string{"true"}, Port: port, Secrets: map[string]string{"A=B": "1"}}, "invalid secret"},
		{"nul secret val", singleConfig{Command: []string{"true"}, Port: port, Secrets: map[string]string{"A": "x\x00y"}}, "invalid secret"},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			c, _, msg := callConfigureService(t, addr, "", tc.cfg)
			if c != exitRefused || !strings.Contains(msg, tc.want) {
				t.Errorf("%s: code=%d msg=%q, want %q", tc.name, c, msg, tc.want)
			}
		})
	}
}

func TestServiceChrootInMemorySecretsNonDumpableAnd7421Forwarder(t *testing.T) {
	s, addr, edgePub, edgePriv := testIngressSetup(t, func(s *supervisor) {
		s.service.healthInterval = 30 * time.Millisecond
		s.service.healthTimeout = 500 * time.Millisecond
		s.service.stopGrace = 200 * time.Millisecond
	})

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	port := freeTCPPort(t)
	workDir := t.TempDir()
	secretVal := "s3cr?t/+in-mem-only=99"
	secrets := map[string]string{
		"API_SECRET": secretVal,
		"SHARED_KEY": "from-secret",
	}

	config := singleConfig{
		Release:    "release-1",
		Command:    []string{exe, "__service-test", "http", strconv.Itoa(port)},
		Cwd:        workDir,
		Port:       port,
		HealthPath: "/healthz",
		Env:        []string{"SHARED_KEY=from-image", "IMAGE_VAR=img"},
		Environment: map[string]string{
			"PUBLIC_VAR": "hello-env",
			"SHARED_KEY": "from-env",
		},
		Secrets: secrets,
		EdgeKey: hex.EncodeToString(edgePub),
	}
	code, res, errMsg := callConfigureService(t, addr, "", config)
	if code != 0 {
		t.Fatalf("configure-service failed (%d): %s", code, errMsg)
	}
	if res.Ingress == nil || res.Ingress.Port != port || res.Ingress.ListenPort == 0 || res.Ingress.PubKey == "" {
		t.Fatalf("expected ingress expose result, got %+v", res.Ingress)
	}

	if res.State != "healthy" {
		t.Fatalf("configure-service answered before health: %+v", res)
	}
	pid := ctlStatus(t, addr).Service.Pid
	code, res, errMsg = callConfigureService(t, addr, "", config)
	if code != 0 || res.State != "healthy" || ctlStatus(t, addr).Service.Pid != pid {
		t.Fatalf("retry of a release should keep its healthy process: %d %+v %s", code, res, errMsg)
	}

	// Verify supervisor process is marked non-dumpable.
	dumpable, err := unix.PrctlRetInt(unix.PR_GET_DUMPABLE, 0, 0, 0, 0)
	if err != nil {
		t.Fatalf("PR_GET_DUMPABLE: %v", err)
	}
	if dumpable != 0 {
		t.Fatalf("PR_GET_DUMPABLE = %d, want 0 (non-dumpable)", dumpable)
	}

	// Wait for HTTP health probe to report healthy via ctl status.
	waitFor(t, "service HTTP health", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.State == "running" && st.Service.Health == "healthy"
	})

	// Verify ctl status JSON does not contain any secret value.
	var statusOut, statusErr bytes.Buffer
	if c := ctlQuery(addr, ctlRequest{Op: "status"}, &statusOut, &statusErr); c != 0 {
		t.Fatalf("ctl status failed: %s", statusErr.String())
	}
	if strings.Contains(statusOut.String(), secretVal) || strings.Contains(statusOut.String(), "from-secret") {
		t.Fatalf("ctl status leaked secret: %s", statusOut.String())
	}

	// Verify the child received env + secrets (with Secrets overriding Environment & Env),
	// secrets are absent from /proc/self/cmdline, and privileges were dropped when root.
	resp, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/whoami", port))
	if err != nil {
		t.Fatalf("GET /whoami: %v", err)
	}
	defer resp.Body.Close()
	var who struct {
		Public     string `json:"public"`
		Override   string `json:"override"`
		HasSecret  bool   `json:"hasSecret"`
		SecretHash string `json:"secretHash"`
		Cwd        string `json:"cwd"`
		Cmdline    string `json:"cmdline"`
		ProcStatus string `json:"procStatus"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&who); err != nil {
		t.Fatal(err)
	}
	if who.Public != "hello-env" || who.Override != "from-secret" || !who.HasSecret || who.SecretHash != hex.EncodeToString([]byte(secretVal)) {
		t.Fatalf("unexpected child env: %+v", who)
	}
	if who.Cwd != workDir {
		t.Fatalf("child cwd = %q, want %q", who.Cwd, workDir)
	}
	if strings.Contains(who.Cmdline, secretVal) || strings.Contains(who.Cmdline, "from-secret") {
		t.Fatalf("secret leaked into child cmdline: %q", who.Cmdline)
	}
	if os.Geteuid() == 0 && !s.direct {
		if !strings.Contains(who.ProcStatus, "NoNewPrivs:\t1") {
			t.Fatalf("expected chrooted service to have NoNewPrivs=1:\n%s", who.ProcStatus)
		}
	}

	// Verify TCP 7421 mTLS forwarder reaches the service port with pinned edge key,
	// and refuses wrong key and non-service ports.
	podPub := mustDecodePubKey(t, res.Ingress.PubKey)
	c, br, reply, err := openIngressTunnel(t, res.Ingress.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", port))
	if err != nil || reply != "OK" {
		t.Fatalf("7421 tunnel to service port: reply=%q err=%v", reply, err)
	}
	_, _ = io.WriteString(c, "GET /hello HTTP/1.1\r\nHost: svc.test\r\nConnection: close\r\n\r\n")
	rawResp, err := io.ReadAll(br)
	_ = c.Close()
	if err != nil || !strings.Contains(string(rawResp), "hello-from-service:hello-env") {
		t.Fatalf("7421 forwarded HTTP response: %q err=%v", string(rawResp), err)
	}

	// Disallowed port refused on 7421.
	otherPort := freeTCPPort(t)
	c2, _, reply2, err := openIngressTunnel(t, res.Ingress.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d\n", otherPort))
	if err != nil {
		t.Fatalf("dialing disallowed port: %v", err)
	}
	_ = c2.Close()
	if reply2 != "ERR port not allowed" {
		t.Fatalf("disallowed port reply = %q, want ERR port not allowed", reply2)
	}

	// Wrong edge key refused on 7421.
	_, wrongPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if c3, _, reply3, err := openIngressTunnel(t, res.Ingress.ListenPort, wrongPriv, podPub, fmt.Sprintf("PORT %d\n", port)); err == nil {
		_ = c3.Close()
		t.Fatalf("wrong edge key was accepted: %q", reply3)
	}

	// Reconfiguring to a new port via --edge-key flag unexposes the old port and exposes the new one.
	newPort := freeTCPPort(t)
	code2, res2, errMsg2 := callConfigureService(t, addr, hex.EncodeToString(edgePub), singleConfig{
		Command:    []string{exe, "__service-test", "http", strconv.Itoa(newPort)},
		Cwd:        workDir,
		Port:       newPort,
		HealthPath: "/healthz",
		Environment: map[string]string{
			"PUBLIC_VAR": "reconfigured-env",
		},
		Secrets: secrets,
	})
	if code2 != 0 || res2.Ingress == nil || res2.Ingress.Port != newPort {
		t.Fatalf("reconfigure failed: code=%d res=%+v err=%q", code2, res2, errMsg2)
	}
	waitFor(t, "reconfigured service healthy", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.Port == newPort && st.Service.Health == "healthy"
	})
	cOld, _, replyOld, err := openIngressTunnel(t, res2.Ingress.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d\n", port))
	if err != nil {
		t.Fatalf("dialing old service port: %v", err)
	}
	_ = cOld.Close()
	if replyOld != "ERR port not allowed" {
		t.Fatalf("old port after reconfigure = %q, want ERR port not allowed", replyOld)
	}
	cNew, brNew, replyNew, err := openIngressTunnel(t, res2.Ingress.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", newPort))
	if err != nil || replyNew != "OK" {
		t.Fatalf("new port tunnel: reply=%q err=%v", replyNew, err)
	}
	_, _ = io.WriteString(cNew, "GET /hello HTTP/1.1\r\nHost: svc.test\r\nConnection: close\r\n\r\n")
	rawNewResp, err := io.ReadAll(brNew)
	_ = cNew.Close()
	if err != nil || !strings.Contains(string(rawNewResp), "hello-from-service:reconfigured-env") {
		t.Fatalf("reconfigured 7421 response: %q err=%v", string(rawNewResp), err)
	}

	// Verify zero secrets anywhere on the volume (s.vol).
	assertNoSecretOnDisk(t, s.vol, secrets)
}

func TestServiceHTTPAndTCPHealthProbesViaStatus(t *testing.T) {
	_, addr := testSupervisor(t, func(s *supervisor) {
		s.service.healthInterval = 25 * time.Millisecond
		s.service.healthTimeout = 300 * time.Millisecond
		s.service.stopGrace = 200 * time.Millisecond
	})
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	// 1. HTTP health probe transitions: 503 -> 200 -> 302 (unhealthy, no redirect) -> 500 -> 200.
	httpPort := freeTCPPort(t)
	stateFile := filepath.Join(t.TempDir(), "health-code")
	if err := os.WriteFile(stateFile, []byte("503"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, _, msg := callConfigureService(t, addr, "", singleConfig{
		Command:    []string{exe, "__service-test", "http", strconv.Itoa(httpPort), stateFile},
		Port:       httpPort,
		HealthPath: "/healthz",
	})
	if code != 0 {
		t.Fatalf("configure HTTP service: %d %s", code, msg)
	}

	waitFor(t, "HTTP 503 unhealthy", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.Health == "unhealthy" && strings.Contains(st.Service.HealthDetail, "503")
	})

	_ = os.WriteFile(stateFile, []byte("200"), 0o600)
	waitFor(t, "HTTP 200 healthy", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.Health == "healthy" && st.Service.HealthySince != "" && st.Service.LastHealthCheckAt != ""
	})

	// 302 redirect must NOT be followed and must report unhealthy.
	_ = os.WriteFile(stateFile, []byte("302"), 0o600)
	waitFor(t, "HTTP 302 unhealthy", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.Health == "unhealthy" && st.Service.HealthySince == "" && strings.Contains(st.Service.HealthDetail, "302")
	})

	// 2. Reconfigure to TCP health probe (HealthPath == ""): starts unhealthy while delayed, then healthy.
	tcpPort := freeTCPPort(t)
	code, _, msg = callConfigureService(t, addr, "", singleConfig{
		Command: []string{exe, "__service-test", "tcp", strconv.Itoa(tcpPort), "120"},
		Port:    tcpPort,
	})
	if code != 0 {
		t.Fatalf("configure TCP service: %d %s", code, msg)
	}
	waitFor(t, "TCP unhealthy before listen", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.Port == tcpPort && st.Service.Health == "unhealthy"
	})
	waitFor(t, "TCP healthy after listen", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.Port == tcpPort && st.Service.Health == "healthy" && st.Service.HealthDetail == "tcp ok"
	})
}

func TestServiceExponentialBackoffRestartAndReset(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	t.Run("exponential-growth-and-cap", func(t *testing.T) {
		var mu sync.Mutex
		var delays []time.Duration

		_, addr := testSupervisor(t, func(s *supervisor) {
			s.service.backoffInitial = 30 * time.Millisecond
			s.service.backoffMax = 120 * time.Millisecond
			s.service.backoffResetAfter = 5 * time.Second
			s.service.healthInterval = 200 * time.Millisecond
			s.service.stopGrace = 100 * time.Millisecond
			s.service.onBackoff = func(d time.Duration) {
				mu.Lock()
				delays = append(delays, d)
				mu.Unlock()
			}
		})
		counterFile := filepath.Join(t.TempDir(), "attempts")
		port := freeTCPPort(t)

		code, _, msg := callConfigureService(t, addr, "", singleConfig{
			Command: []string{exe, "__service-test", "crash", "42", counterFile},
			Port:    port,
		})
		if code != 0 {
			t.Fatalf("configure crashing service: %d %s", code, msg)
		}

		waitFor(t, "4 exponential backoff restarts", func() bool {
			mu.Lock()
			defer mu.Unlock()
			return len(delays) >= 4
		})

		mu.Lock()
		got := append([]time.Duration(nil), delays[:4]...)
		mu.Unlock()
		want := []time.Duration{
			30 * time.Millisecond,
			60 * time.Millisecond,
			120 * time.Millisecond,
			120 * time.Millisecond,
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("observed backoff delays = %v, want %v", got, want)
		}

		st := ctlStatus(t, addr)
		if st.Service == nil || st.Service.Restarts < 4 || st.Service.LastExit == nil || st.Service.LastExit.Code == nil || *st.Service.LastExit.Code != 42 {
			t.Fatalf("unexpected crash status: %+v", st.Service)
		}
	})

	t.Run("reset-after-uptime", func(t *testing.T) {
		var mu2 sync.Mutex
		var delays2 []time.Duration
		_, addr2 := testSupervisor(t, func(s *supervisor) {
			s.service.backoffInitial = 25 * time.Millisecond
			s.service.backoffMax = 200 * time.Millisecond
			s.service.backoffResetAfter = 2 * time.Second
			s.service.healthInterval = 200 * time.Millisecond
			s.service.stopGrace = 100 * time.Millisecond
			s.service.onBackoff = func(d time.Duration) {
				mu2.Lock()
				delays2 = append(delays2, d)
				mu2.Unlock()
			}
		})
		counter2 := filepath.Join(t.TempDir(), "attempts2")
		port2 := freeTCPPort(t)
		// Attempt 1 crashes immediately (25ms), attempt 2 crashes immediately (50ms),
		// attempt 3 stays alive 2.2s >= 2s then crashes -> backoff resets to 25ms! A busy machine takes
		// some 100ms to start and end a process that crashes at once, which has to stay well under the 2s.
		code, _, msg := callConfigureService(t, addr2, "", singleConfig{
			Command: []string{exe, "__service-test", "crash", "7", counter2, "3", "2200"},
			Port:    port2,
		})
		if code != 0 {
			t.Fatalf("configure reset test service: %d %s", code, msg)
		}
		waitFor(t, "backoff reset after healthy uptime", func() bool {
			mu2.Lock()
			defer mu2.Unlock()
			return len(delays2) >= 3
		})
		mu2.Lock()
		got2 := append([]time.Duration(nil), delays2[:3]...)
		mu2.Unlock()
		want2 := []time.Duration{25 * time.Millisecond, 50 * time.Millisecond, 25 * time.Millisecond}
		if !reflect.DeepEqual(got2, want2) {
			t.Fatalf("reset backoff delays = %v, want %v", got2, want2)
		}
	})
}

func TestServiceStreamingLogRedactionAndNoSecretOnDisk(t *testing.T) {
	s, addr := testSupervisor(t, func(s *supervisor) {
		s.service.healthInterval = 200 * time.Millisecond
		s.service.stopGrace = 100 * time.Millisecond
	})
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	port := freeTCPPort(t)
	secret := "s3cr?t/+\xff\xfe val=1&2!"
	secrets := map[string]string{"API_SECRET": secret}

	code, _, msg := callConfigureService(t, addr, "", singleConfig{
		Command:     []string{exe, "__service-test", "leak-secrets", "stay"},
		Port:        port,
		Environment: map[string]string{"PUBLIC_VAR": "visible-value"},
		Secrets:     secrets,
	})
	if code != 0 {
		t.Fatalf("configure leak-secrets service: %d %s", code, msg)
	}

	waitFor(t, "LEAK_TEST_DONE in redacted logs", func() bool {
		_, res, _ := callServiceLogs(t, addr, serviceLogsRequest{})
		return res != nil && strings.Contains(res.Data, "LEAK_TEST_DONE")
	})

	// Confirm the log directory is outside s.rootfs (inside s.vol/orbit/service-logs).
	if strings.HasPrefix(s.service.logDir, filepath.Join(s.vol, "rootfs")+string(filepath.Separator)) {
		t.Fatalf("logDir %q must be outside chroot rootfs", s.service.logDir)
	}

	_, logs, errMsg := callServiceLogs(t, addr, serviceLogsRequest{})
	if errMsg != "" {
		t.Fatalf("service-logs error: %s", errMsg)
	}
	for _, wantLine := range []string{
		"OUT_RAW=[REDACTED]",
		"OUT_B64=[REDACTED]",
		"OUT_B64RAW=[REDACTED]",
		"OUT_B64URL=[REDACTED]",
		"OUT_B64URLRAW=[REDACTED]",
		"ERR_HEXL=[REDACTED]",
		"ERR_HEXU=[REDACTED]",
		"ERR_URLQ=[REDACTED]",
		"ERR_URLQL=[REDACTED]",
		"ERR_URLP=[REDACTED]",
		"ERR_RFC3986=[REDACTED]",
		"ERR_RFC3986L=[REDACTED]",
		"PUBLIC_OK=visible-value",
	} {
		if !strings.Contains(logs.Data, wantLine) {
			t.Errorf("missing expected redacted line %q in logs:\n%s", wantLine, logs.Data)
		}
	}

	// Verify ZERO secret variants exist anywhere in the logs or anywhere on s.vol!
	for _, pat := range secretVariants(secret) {
		if strings.Contains(logs.Data, string(pat)) {
			t.Errorf("secret variant %q leaked into ctl service-logs output", string(pat))
		}
	}
	assertNoSecretOnDisk(t, s.vol, secrets)
}

func TestServiceLogRotationAndOffsetTailViaCtl(t *testing.T) {
	s, addr := testSupervisor(t, func(s *supervisor) {
		s.service.logCap = 1024
		s.service.logSegSize = 128
		s.service.healthInterval = 200 * time.Millisecond
		s.service.stopGrace = 100 * time.Millisecond
	})
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	port := freeTCPPort(t)
	secret := "rotate-secret-token-987654321"
	secrets := map[string]string{"API_SECRET": secret}

	code, _, msg := callConfigureService(t, addr, "", singleConfig{
		Command: []string{exe, "__service-test", "flood", "200"},
		Port:    port,
		Secrets: secrets,
	})
	if code != 0 {
		t.Fatalf("configure flood service: %d %s", code, msg)
	}

	waitFor(t, "FLOOD_DONE in rotated logs", func() bool {
		_, res, _ := callServiceLogs(t, addr, serviceLogsRequest{Tail: 5})
		return res != nil && strings.Contains(res.Data, "FLOOD_DONE")
	})

	// Disk usage in service-logs must never exceed logCap (1024 bytes).
	if onDisk := dirTotalBytes(t, filepath.Join(s.service.logDir, "web")); onDisk > 1024 {
		t.Fatalf("rotated service logs on disk = %d, exceeded cap 1024", onDisk)
	}

	// Tail 3 lines via ctl service-logs.
	_, tailRes, _ := callServiceLogs(t, addr, serviceLogsRequest{Tail: 3})
	wantTail := "flood-0198 secret=[REDACTED] ok\nflood-0199 secret=[REDACTED] ok\nFLOOD_DONE\n"
	if tailRes.Data != wantTail {
		t.Fatalf("tail 3 = %q, want %q", tailRes.Data, wantTail)
	}
	if tailRes.OldestOffset <= 0 {
		t.Fatalf("expected rotation oldestOffset > 0, got %+v", tailRes)
	}

	// Stale offset 0 clamps to oldestOffset with Truncated=true.
	zero := int64(0)
	_, offRes, _ := callServiceLogs(t, addr, serviceLogsRequest{Offset: &zero, Limit: 200})
	if !offRes.Truncated || offRes.StartOffset != offRes.OldestOffset || !offRes.HasMore {
		t.Fatalf("stale offset read: %+v", offRes)
	}

	// Follow-up from NextOffset continues cleanly.
	next := offRes.NextOffset
	_, offRes2, _ := callServiceLogs(t, addr, serviceLogsRequest{Offset: &next, Limit: 200})
	if offRes2.Truncated || offRes2.StartOffset != next || len(offRes2.Data) == 0 {
		t.Fatalf("follow-up offset read: %+v", offRes2)
	}

	// Status reports log stats accurately.
	st := ctlStatus(t, addr)
	if st.Service == nil || st.Service.LogBytes > 1024 || st.Service.LogOldestOffset <= 0 || st.Service.LogEndOffset <= st.Service.LogOldestOffset {
		t.Fatalf("status log stats: %+v", st.Service)
	}

	// No secret written to any rotated file on disk.
	assertNoSecretOnDisk(t, s.vol, secrets)
}

func TestParseServiceCtlArgs(t *testing.T) {
	if key, ok := parseConfigureServiceArgs(nil); !ok || key != "" {
		t.Errorf("empty configure-service args: %q %v", key, ok)
	}
	if key, ok := parseConfigureServiceArgs([]string{"--edge-key", "abcd"}); !ok || key != "abcd" {
		t.Errorf("--edge-key: %q %v", key, ok)
	}
	if key, ok := parseConfigureServiceArgs([]string{"--edge-key=ef01"}); !ok || key != "ef01" {
		t.Errorf("--edge-key=: %q %v", key, ok)
	}
	if _, ok := parseConfigureServiceArgs([]string{"--unknown"}); ok {
		t.Errorf("unknown flag should fail")
	}

	if req, ok := parseServiceLogsArgs(nil); !ok || req.Offset != nil || req.Tail != 0 || req.TailBytes != 0 {
		t.Errorf("empty service-logs args: %+v %v", req, ok)
	}
	if req, ok := parseServiceLogsArgs([]string{"--offset", "123", "--limit", "4096"}); !ok || req.Offset == nil || *req.Offset != 123 || req.Limit != 4096 {
		t.Errorf("--offset --limit: %+v %v", req, ok)
	}
	if req, ok := parseServiceLogsArgs([]string{"--tail=50"}); !ok || req.Tail != 50 {
		t.Errorf("--tail=: %+v %v", req, ok)
	}
	if req, ok := parseServiceLogsArgs([]string{"--tail-bytes", "8192"}); !ok || req.TailBytes != 8192 {
		t.Errorf("--tail-bytes: %+v %v", req, ok)
	}
	for _, bad := range [][]string{
		{"--offset", "-1"},
		{"--tail", "0"},
		{"--tail-bytes", "0"},
		{"--limit", "0"},
		{"--offset", "0", "--tail", "10"},
		{"--tail", "10", "--tail-bytes", "100"},
		{"--bogus"},
	} {
		if _, ok := parseServiceLogsArgs(bad); ok {
			t.Errorf("expected %v to be refused", bad)
		}
	}
}

func TestServiceConcurrentStatusAndLogsUnderRace(t *testing.T) {
	_, addr := testSupervisor(t, func(s *supervisor) {
		s.service.healthInterval = 20 * time.Millisecond
		s.service.stopGrace = 100 * time.Millisecond
	})
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	port := freeTCPPort(t)
	code, _, msg := callConfigureService(t, addr, "", singleConfig{
		Command:    []string{exe, "__service-test", "http", strconv.Itoa(port)},
		Port:       port,
		HealthPath: "/healthz",
		Secrets:    map[string]string{"API_SECRET": "race-secret-value"},
	})
	if code != 0 {
		t.Fatalf("configure: %d %s", code, msg)
	}

	var done atomic.Bool
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for !done.Load() {
				_ = ctlStatus(t, addr)
				_, _, _ = callServiceLogs(t, addr, serviceLogsRequest{Tail: 10})
				time.Sleep(5 * time.Millisecond)
			}
		}()
	}
	waitFor(t, "healthy under concurrent polling", func() bool {
		st := ctlStatus(t, addr)
		return st.Service != nil && st.Service.Health == "healthy"
	})
	done.Store(true)
	wg.Wait()
}

func TestSandboxPreviewServiceExcludesCommandsRunningStopsOnUnexposeAndProbesIPv6(t *testing.T) {
	_, addr, edgePub, _ := testIngressSetup(t, func(s *supervisor) {
		s.service.healthInterval = 20 * time.Millisecond
		s.service.stopGrace = 100 * time.Millisecond
	})
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	port := freeTCPPort(t)
	code, res, msg := callConfigureService(t, addr, "", singleConfig{
		Release: "preview-1",
		Command: []string{exe, "__service-test", "http", strconv.Itoa(port)},
		Port:    port,
		EdgeKey: hex.EncodeToString(edgePub),
	})
	if code != 0 || res.State != "healthy" {
		t.Fatalf("configure-service: code=%d res=%+v msg=%s", code, res, msg)
	}

	// A supervised preview app must not count as an active runner command in ctl status (so sandbox idle still fires),
	// and ctl status echoes the running service release.
	st := ctlStatus(t, addr)
	if st.CommandsRunning != 0 || st.Service == nil || st.Service.Release != "preview-1" || st.Service.State != "running" || st.Service.Health != "healthy" {
		t.Fatalf("expected commandsRunning=0 with healthy release preview-1, got commandsRunning=%d service=%+v", st.CommandsRunning, st.Service)
	}

	// Advancing to generation 2 succeeds; a late out-of-order generation 1 configure-service is refused without
	// stopping generation 2, and unexpose --release preview-1 leaves preview-2 untouched.
	code, res, msg = callConfigureService(t, addr, "", singleConfig{
		Release:    "preview-2",
		Generation: 2,
		Command:    []string{exe, "__service-test", "http", strconv.Itoa(port)},
		Port:       port,
		EdgeKey:    hex.EncodeToString(edgePub),
	})
	if code != 0 || res.State != "healthy" {
		t.Fatalf("configure-service gen 2: code=%d res=%+v msg=%s", code, res, msg)
	}
	pidGen2 := ctlStatus(t, addr).Service.Pid
	staleCode, _, staleMsg := callConfigureService(t, addr, "", singleConfig{
		Release:    "preview-stale-1",
		Generation: 1,
		Command:    []string{exe, "__service-test", "http", strconv.Itoa(port)},
		Port:       port,
		EdgeKey:    hex.EncodeToString(edgePub),
	})
	if staleCode == 0 || !strings.Contains(staleMsg, "superseded") {
		t.Fatalf("expected stale generation to be refused, got code=%d msg=%q", staleCode, staleMsg)
	}
	var uOut, uErr bytes.Buffer
	if rc := ctlQuery(addr, ctlRequest{Op: "unexpose", Port: port, Release: "preview-1"}, &uOut, &uErr); rc != 0 {
		t.Fatalf("scoped unexpose wrong release: rc=%d err=%s", rc, uErr.String())
	}
	st = ctlStatus(t, addr)
	if st.Service == nil || st.Service.Release != "preview-2" || st.Service.Pid != pidGen2 || st.Ingress == nil || len(st.Ingress.Ports) != 1 {
		t.Fatalf("expected preview-2 untouched by stale configure/unexpose, got service=%+v ingress=%+v", st.Service, st.Ingress)
	}

	// Scoped ctl unexpose with the active release stops the supervised process and closes the port.
	uOut.Reset()
	uErr.Reset()
	if rc := ctlQuery(addr, ctlRequest{Op: "unexpose", Port: port, Release: "preview-2"}, &uOut, &uErr); rc != 0 {
		t.Fatalf("scoped unexpose active release: rc=%d err=%s", rc, uErr.String())
	}
	st = ctlStatus(t, addr)
	if st.Service != nil || st.CommandsRunning != 0 || (st.Ingress != nil && len(st.Ingress.Ports) != 0) {
		t.Fatalf("expected service and port cleared after active unexpose, got %+v", st)
	}

	// Reconfiguring after unexpose works, including for an IPv6-only ([::1]) listener when IPv6 loopback is available.
	if ln6, err := net.Listen("tcp6", "[::1]:0"); err == nil {
		p6 := ln6.Addr().(*net.TCPAddr).Port
		_ = ln6.Close()
		code, res, msg = callConfigureService(t, addr, "", singleConfig{
			Release: "preview-v6",
			Command: []string{exe, "__service-test", "tcp6", strconv.Itoa(p6), "0"},
			Port:    p6,
			EdgeKey: hex.EncodeToString(edgePub),
		})
		if code != 0 || res.State != "healthy" {
			t.Fatalf("ipv6 configure-service: code=%d res=%+v msg=%s", code, res, msg)
		}
		if st := ctlStatus(t, addr); st.CommandsRunning != 0 {
			t.Fatalf("ipv6 commandsRunning=%d", st.CommandsRunning)
		}
	}
}

// The components of a hosted service reach each other on 127.0.0.1 (componentHosts), so one that listens on [::1] alone
// is not healthy there. A preview app is: only the forwarder has to reach it, and that tries both.
func TestOnlyAPreviewAppIsHealthyOnIPv6LoopbackAlone(t *testing.T) {
	ln, err := net.Listen("tcp6", "[::1]:0")
	if err != nil {
		t.Skip("no IPv6 loopback")
	}
	defer ln.Close()
	s, _ := testSupervisor(t)
	s.service.healthInterval = 10 * time.Millisecond
	for _, tc := range []struct {
		volume *serviceVolume
		want   string
	}{{nil, "healthy"}, {&serviceVolume{component: "db"}, "unhealthy"}} {
		c := &serviceComponent{
			m: s.service, volume: tc.volume, wasHealthy: make(chan struct{}),
			cfg: componentConfig{Name: "db", Port: ln.Addr().(*net.TCPAddr).Port},
		}
		// Cancelled, not timed out: a dial inherits a deadline, and would fail at it.
		ctx, cancel := context.WithCancel(context.Background())
		time.AfterFunc(100*time.Millisecond, cancel)
		c.probeLoop(ctx)
		if c.health != tc.want {
			t.Fatalf("volume %+v: health %q (%s), want %q", tc.volume, c.health, c.healthDetail, tc.want)
		}
	}
}
