//go:build linux

package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"orbit/emu-init/internal/emulator"
	"orbit/emu-init/internal/probe"
)

const (
	baseDir    = "/opt/orbit/base"
	keyFile    = "/run/orbit/adb-key/adbkey"
	runDir     = "/scratch/run"
	socketPath = runDir + "/control.sock"
	termFile   = "/dev/termination-log"
)

type failure struct {
	Reason  string `json:"reason"`
	Message string `json:"message"`
}

func (f *failure) Error() string          { return f.Reason + ": " + f.Message }
func failed(reason, message string) error { return &failure{reason, message} }
func failureOf(err error) *failure {
	var f *failure
	if errors.As(err, &f) {
		return f
	}
	return &failure{"INIT_FAILED", err.Error()}
}

func mountedKey(path, fingerprint string) (*rsa.PrivateKey, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(b)
	if block == nil {
		return nil, errors.New("invalid ADB key PEM")
	}
	var key *rsa.PrivateKey
	switch block.Type {
	case "PRIVATE KEY":
		k, e := x509.ParsePKCS8PrivateKey(block.Bytes)
		if e != nil {
			return nil, e
		}
		key, _ = k.(*rsa.PrivateKey)
	case "RSA PRIVATE KEY":
		key, err = x509.ParsePKCS1PrivateKey(block.Bytes)
	}
	if err != nil || key == nil || key.N.BitLen() != 2048 {
		return nil, errors.New("expected a 2048-bit ADB RSA key")
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return nil, err
	}
	if fmt.Sprintf("%x", sha256.Sum256(der)) != fingerprint {
		return nil, errors.New("ADB key does not match this snapshot")
	}
	return key, key.Validate()
}

func tokenFile(home string) error {
	token := make([]byte, 32)
	if _, err := rand.Read(token); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(home, ".emulator_console_auth_token"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(f, hex.EncodeToString(token))
	return errors.Join(err, f.Close())
}

func prepare(ctx context.Context) (*rsa.PrivateKey, error) {
	dev, err := os.OpenFile("/dev/kvm", os.O_RDWR, 0)
	if err != nil {
		return nil, failed("KVM_UNAVAILABLE", "Cannot open the assigned KVM device.")
	}
	dev.Close()
	fingerprint, err := readValue("key.sha256")
	if err != nil {
		return nil, err
	}
	key, err := mountedKey(keyFile, fingerprint)
	if err != nil {
		return nil, failed("ADB_AUTH_FAILED", "The mounted ADB key does not match the profile.")
	}
	const home = "/scratch/home"
	for _, dir := range []string{home, home + "/.android", "/scratch/tmp"} {
		if err = os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
	}
	// The emulator may read a public key to populate its boot properties.
	// Supply only the same public identity that was baked into clean.
	if err = os.Symlink(baseDir+"/adbkey.pub", home+"/.android/adbkey.pub"); err != nil {
		return nil, err
	}
	if err = tokenFile(home); err != nil {
		return nil, err
	}
	// seed contains only writable metadata, thin qcow2 tops with a clean
	// internal snapshot, and links to big immutable files in the image.
	if err = exec.CommandContext(ctx, "cp", "-a", "--no-preserve=ownership", "--sparse=always", baseDir+"/seed/avd", "/scratch").Run(); err != nil {
		return nil, failed("SNAPSHOT_LOAD_FAILED", "Cannot prepare the thin AVD in scratch.")
	}
	return key, nil
}
func readValue(name string) (string, error) {
	b, e := os.ReadFile(filepath.Join(baseDir, name))
	return strings.TrimSpace(string(b)), e
}

// PID 1 is the only waiter once the emulator starts. wait4(-1) also reaps
// crashpad, netsim and any other grandchildren orphaned into the Pod.
type child struct {
	pid            int
	exited, reaped chan struct{}
	snapshotFailed atomic.Bool
}

func launch() (*child, error) {
	r, w, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer w.Close()
	stdin, err := os.Open(os.DevNull)
	if err != nil {
		r.Close()
		return nil, err
	}
	defer stdin.Close()
	proc, err := os.StartProcess("/.orbit/launch", []string{"launch", "-snapshot", "clean", "-force-snapshot-load", "-no-direct-adb", "-adb-path", "/bin/false"}, &os.ProcAttr{
		Env: os.Environ(), Files: []*os.File{stdin, w, w}, Sys: &syscall.SysProcAttr{Setpgid: true},
	})
	if err != nil {
		r.Close()
		return nil, err
	}
	ch := &child{pid: proc.Pid, exited: make(chan struct{}), reaped: make(chan struct{})}
	proc.Release()
	go func() {
		defer r.Close()
		// Never forward emulator output: discovery and authentication details
		// belong only to the Pod. Keep just the snapshot failure classification.
		br := bufio.NewReader(r)
		for {
			b, _, err := br.ReadLine()
			if err != nil {
				return
			}
			line := strings.ToLower(string(b))
			if strings.Contains(line, "snapshot") && (strings.Contains(line, "failed to load") || strings.Contains(line, "could not load")) {
				ch.snapshotFailed.Store(true)
			}
		}
	}()
	go func() {
		defer close(ch.reaped)
		for {
			var status syscall.WaitStatus
			pid, err := syscall.Wait4(-1, &status, 0, nil)
			if err == syscall.EINTR {
				continue
			}
			if err != nil {
				return
			}
			if pid == ch.pid {
				close(ch.exited)
			}
		}
	}()
	return ch, nil
}
func (c *child) stop() {
	_ = syscall.Kill(-c.pid, syscall.SIGTERM)
	select {
	case <-c.reaped:
		return
	case <-time.After(10 * time.Second):
	}
	_ = syscall.Kill(-c.pid, syscall.SIGKILL)
	select {
	case <-c.reaped:
	case <-time.After(2 * time.Second):
	}
}

func pod(ctx context.Context, canary bool) error {
	profile, err := readValue("profile")
	if err != nil {
		return err
	}
	if profile != "api36-phone" && profile != "api36-tablet" {
		return errors.New("unknown image profile")
	}
	if err = os.MkdirAll(runDir, 0700); err != nil {
		return err
	}
	server := newSupervisor(ctx, profile)
	l, err := net.Listen("unix", socketPath)
	if err != nil {
		return err
	}
	defer l.Close()
	if err = os.Chmod(socketPath, 0600); err != nil {
		return err
	}
	go server.listen(l)
	defer server.stop()
	netCfg, err := probe.Parse(os.Getenv("ORBIT_SANDBOX_PROBE_TARGETS"), os.Getenv("ORBIT_SANDBOX_CLUSTER_DNS"), os.Getenv("ORBIT_SANDBOX_RESOLVERS"))
	if err != nil {
		return failed("PROBE_FAILED", err.Error())
	}
	budget := 120 * time.Second
	if raw := os.Getenv("ORBIT_ANDROID_BOOT_TIMEOUT_SECONDS"); raw != "" {
		seconds, e := strconv.Atoi(raw)
		if e != nil || seconds < 1 || seconds > int((time.Duration(1<<63-1))/time.Second) {
			return errors.New("invalid Android boot timeout")
		}
		budget = time.Duration(seconds) * time.Second
	}
	// Do not start guest code while the CNI is still attaching its policy.
	proofCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	clean := 0
	for clean < 2 {
		err = netCfg.Private(proofCtx)
		if err == nil {
			clean++
		} else {
			clean = 0
		}
		if clean == 2 {
			break
		}
		select {
		case <-proofCtx.Done():
			cancel()
			return failed("NETWORK_UNCONFINED", "Outer Pod egress proof did not pass before launch.")
		case <-time.After(200 * time.Millisecond):
		}
	}
	cancel()
	server.key, err = prepare(ctx)
	if err != nil {
		return err
	}
	client, err := emulator.New()
	if err != nil {
		return err
	}
	defer client.Close()
	probeHash, err := readValue("probe.sha256")
	if err != nil {
		return err
	}
	if b, e := hex.DecodeString(probeHash); e != nil || len(b) != 32 {
		return errors.New("bad image guest probe digest")
	}
	d := &device{key: server.key, rpc: client, network: netCfg, probeHash: probeHash}
	server.screenshot = client.Screenshot
	ch, err := launch()
	if err != nil {
		return err
	}
	defer ch.stop()
	live, stop := context.WithCancel(ctx)
	defer stop()
	go func() {
		select {
		case <-ch.exited:
			stop()
		case <-live.Done():
		}
	}()
	err = server.watch(live, d, canary, budget)
	if ctx.Err() != nil {
		server.stop()
		return nil
	}
	select {
	case <-ch.exited:
		if ch.snapshotFailed.Load() {
			err = failed("SNAPSHOT_LOAD_FAILED", "The emulator could not load clean.")
		} else {
			err = failed("QEMU_EXIT", "The emulator process exited unexpectedly.")
		}
	default:
	}
	if err != nil {
		server.fail(failureOf(err).Reason)
	}
	return err
}

func main() {
	if len(os.Args) >= 2 && os.Args[1] == "ctl" {
		if err := ctl(os.Args[2:], os.Stdin, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) != 2 || (os.Args[1] != "serve" && os.Args[1] != "canary") {
		fmt.Fprintln(os.Stderr, "Expected serve, canary or ctl.")
		os.Exit(2)
	}
	syscall.Umask(0077)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	if err := pod(ctx, os.Args[1] == "canary"); err != nil && ctx.Err() == nil {
		f := failureOf(err)
		b, _ := json.Marshal(f)
		if len(b) > 2048 {
			b, _ = json.Marshal(&failure{f.Reason, "The Android supervisor failed."})
		}
		_ = os.WriteFile(termFile, b, 0644)
		fmt.Fprintln(os.Stderr, string(b))
		os.Exit(1)
	}
}
