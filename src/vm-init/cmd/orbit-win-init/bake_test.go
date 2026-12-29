//go:build linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"orbit/vm-init/internal/qmp"
)

// bakeHarness is a bake against the fakes: a work directory, install media, and a guest whose powershell.exe is a
// script answering the bake's four commands. Files in the guest's root change its answers: provision-fails,
// encrypted and task-enabled.
type bakeHarness struct {
	b    *baker
	work string
	root string
	out  *syncBuffer
}

func newBakeHarness(t *testing.T, profileName string, evalDays float64) *bakeHarness {
	r := setup(t)
	work, iso, root, bin := t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "c", "work"), 0o700); err != nil { // C:\work, where commands start
		t.Fatal(err)
	}
	shell := fmt.Sprintf(`#!/bin/sh
case "$*" in
*orbit-provision.ps1*)
	echo "provisioning"
	[ -e %[1]s/provision-fails ] && exit 3
	exit 0 ;;
*toolchain.json*)
	printf '{"go":"go1.26.11"}' ;;
*Win32_EncryptableVolume*)
	[ -e %[1]s/encrypted ] && { echo "C: is not fully decrypted"; exit 1; }
	echo "C: is fully decrypted." ;;
*tasks-off.txt*)
	[ -e %[1]s/task-enabled ] && { echo "Not disabled: PcaPatchDbTask (Ready)."; exit 1; }
	echo "The 65 tasks are disabled." ;;
*)
	exit 9 ;;
esac
`, root)
	if err := os.WriteFile(filepath.Join(bin, "powershell.exe"), []byte(shell), 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := fakeConfig{Profile: profileName, Root: root, EvalDays: evalDays, FreeBytes: 12 << 30, SecureBootOK: true, Path: bin}
	raw, _ := json.Marshal(cfg)
	vars := filepath.Join(t.TempDir(), "OVMF_VARS.fd")
	for path, body := range map[string]string{filepath.Join(work, "fake.json"): string(raw), vars: "vars",
		filepath.Join(iso, profileName+".iso"): "", filepath.Join(iso, "virtio-win.iso"): "", filepath.Join(work, "cfg.iso"): ""} {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	prof := profiles[profileName]
	prof.ovmfVars = vars
	out := &syncBuffer{}
	b := &baker{img: image{Profile: profileName, Machine: "pc-q35-10.0", CPU: "Skylake-Client-v4", CPUs: guestCPUs, MemoryMiB: guestMemoryMiB},
		prof: prof, p: paths{base: filepath.Join(work, "base"), scratch: work}, iso: iso, r: r,
		log: log.New(testWriter{t}, "bake: ", 0), out: out}
	return &bakeHarness{b: b, work: work, root: root, out: out}
}

type testWriter struct{ t *testing.T }

func (w testWriter) Write(p []byte) (int, error) {
	w.t.Log(strings.TrimRight(string(p), "\n"))
	return len(p), nil
}

func bakeContext(t *testing.T) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	t.Cleanup(cancel)
	return ctx
}

func TestBake(t *testing.T) {
	h := newBakeHarness(t, "win11-dev", 85)
	ctx := bakeContext(t)
	if err := h.b.capture(ctx); err == nil || !strings.Contains(err.Error(), "no provisioned disk") {
		t.Fatalf("a capture before the install: %v", err)
	}
	if err := h.b.install(ctx); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"disk.qcow2", "vars.fd", "run/tpm", "toolchain.json"} {
		if !exists(filepath.Join(h.work, f)) {
			t.Errorf("the install left no %s", f)
		}
	}
	if !strings.Contains(h.out.String(), "provisioning") {
		t.Errorf("the provisioning's output did not reach stdout: %q", h.out.String())
	}
	// A second install finds Windows on the disk and only provisions again.
	if err := os.WriteFile(filepath.Join(h.work, "vars.fd"), []byte("written by the guest"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := h.b.install(ctx); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(h.work, "vars.fd")); string(b) != "written by the guest" {
		t.Errorf("a second install replaced the UEFI variables: %q", b)
	}

	if err := h.b.capture(ctx); err != nil {
		t.Fatal(err)
	}
	img, prof, err := readImage(h.b.p)
	if err != nil {
		t.Fatal(err)
	}
	if !prof.secureBoot || img.Profile != "win11-dev" || img.Machine != "pc-q35-10.0" || img.CPU != "Skylake-Client-v4" ||
		img.CPUs != 4 || img.MemoryMiB != 6144 || img.BakedFreeBytes != 12<<30 || img.AgentVersion != "test" || img.CapturedAt == "" {
		t.Errorf("vm.json: %+v", img)
	}
	if b, _ := os.ReadFile(filepath.Join(h.b.p.base, "toolchain.json")); string(b) != `{"go":"go1.26.11"}` {
		t.Errorf("toolchain.json: %q", b)
	}
	for _, f := range []string{"disk.qcow2", "clean.state", "vars.fd", "tpm", "toolchain.json", "vm.json"} {
		fi, err := os.Stat(filepath.Join(h.b.p.base, f))
		if err != nil {
			t.Errorf("base/%s: %v", f, err)
			continue
		}
		if want := os.FileMode(0o644); fi.IsDir() && fi.Mode().Perm() != 0o755 || !fi.IsDir() && fi.Mode().Perm() != want {
			t.Errorf("base/%s has mode %v", f, fi.Mode())
		}
	}
	if b, _ := os.ReadFile(filepath.Join(h.b.p.base, "vars.fd")); string(b) != "written by the guest" {
		t.Errorf("base/vars.fd is not the captured machine's: %q", b)
	}
}

// A published image's 2-core machine gives the 4-core one: its own vm.json, state, variables and TPM, a disk over the
// image's, and nothing of the image changed. A Pod that names 4 cores restores that one, and any other Pod the base.
func TestBakeSize(t *testing.T) {
	h := newBakeHarness(t, "win11-dev", 85)
	ctx := bakeContext(t)
	if err := h.b.install(ctx); err != nil {
		t.Fatal(err)
	}
	if err := h.b.capture(ctx); err != nil {
		t.Fatal(err)
	}
	from := paths{base: filepath.Join(t.TempDir(), "base"), scratch: h.work}
	if err := os.Rename(h.b.p.base, from.base); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(from.imageConfig())
	if err := h.b.captureSize(ctx, from, otherSizes["4"]); err != nil {
		t.Fatal(err)
	}
	if after, _ := os.ReadFile(from.imageConfig()); !bytes.Equal(before, after) {
		t.Errorf("the image's own vm.json changed: %s", after)
	}
	if err := os.Rename(h.b.p.base, filepath.Join(from.base, "4")); err != nil {
		t.Fatal(err)
	}
	for cores, want := range map[string]guestSize{"": {4, 6144}, "4": {8, 14336}} {
		p := from.ofSize(cores)
		img, _, err := readImage(p)
		if err != nil {
			t.Fatal(err)
		}
		if got := (guestSize{img.CPUs, img.MemoryMiB}); got != want || img.Machine != "pc-q35-10.0" || img.CPU != "Skylake-Client-v4" || img.BakedFreeBytes != 12<<30 {
			t.Errorf("%q cores: %+v", cores, img)
		}
		for _, f := range []string{p.baseDisk(), p.baseState(), p.baseVars(), p.baseTPM()} {
			if !exists(f) {
				t.Errorf("%q cores: no %s", cores, f)
			}
		}
	}
}

func TestBakeRefusals(t *testing.T) {
	h := newBakeHarness(t, "win11-dev", 170)
	ctx := bakeContext(t)
	// Without passt the guest has no network, and the install stops before provisioning.
	if err := os.WriteFile(filepath.Join(h.work, "passt-exits"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := h.b.install(ctx); err == nil || !strings.Contains(err.Error(), "passt exited with code 1 before") {
		t.Fatalf("an install without passt: %v", err)
	}
	if strings.Contains(h.out.String(), "provisioning") {
		t.Error("an install without passt provisioned")
	}
	if err := os.Remove(filepath.Join(h.work, "passt-exits")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.root, "provision-fails"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := h.b.install(ctx); err == nil || !strings.Contains(err.Error(), "provisioning exited with code 3") {
		t.Fatalf("a failed provisioning: %v", err)
	}
	if exists(filepath.Join(h.work, "toolchain.json")) {
		t.Error("a failed provisioning recorded a toolchain")
	}
	if err := os.Remove(filepath.Join(h.root, "provision-fails")); err != nil {
		t.Fatal(err)
	}
	if err := h.b.install(ctx); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.root, "encrypted"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := h.b.capture(ctx); err == nil || !strings.Contains(err.Error(), "decrypted") {
		t.Fatalf("an encrypted C: was captured: %v", err)
	}
	if err := os.Remove(filepath.Join(h.root, "encrypted")); err != nil {
		t.Fatal(err)
	}
	// A task Windows turned back on after the provisioning disabled it, and that stays on.
	if err := os.WriteFile(filepath.Join(h.root, "task-enabled"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := h.b.capture(ctx); err == nil || !strings.Contains(err.Error(), "scheduled tasks the provisioning disabled") {
		t.Fatalf("a capture with a task turned back on: %v", err)
	}
	if !strings.Contains(h.out.String(), `PcaPatchDbTask (Ready)`) {
		t.Errorf("the check's answer did not reach stdout: %q", h.out.String())
	}
	if exists(h.b.p.imageConfig()) {
		t.Error("a capture with a task turned back on wrote vm.json")
	}
	if err := os.Remove(filepath.Join(h.root, "task-enabled")); err != nil {
		t.Fatal(err)
	}

	expired := newBakeHarness(t, "win11-dev", 9.5)
	if err := expired.b.install(ctx); err != nil {
		t.Fatal(err)
	}
	if err := expired.b.capture(ctx); err == nil || !strings.Contains(err.Error(), "was it activated") {
		t.Fatalf("an unactivated evaluation was captured: %v", err)
	}
	if exists(expired.b.p.imageConfig()) {
		t.Error("a refused capture wrote vm.json")
	}
}

// TestPressKeys: Enter goes to the install media's boot prompt until the guest reads boot.wim from the media, and
// stops there, before Setup's pages.
func TestPressKeys(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "qmp.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	var presses atomic.Int32
	go func() {
		c, err := l.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		enc, dec := json.NewEncoder(c), json.NewDecoder(c)
		_ = enc.Encode(map[string]any{"QMP": map[string]any{}})
		for {
			var cmd struct {
				Execute string `json:"execute"`
				ID      string `json:"id"`
			}
			if dec.Decode(&cmd) != nil {
				return
			}
			var ret any = map[string]any{}
			switch cmd.Execute {
			case "send-key":
				presses.Add(1)
			case "query-blockstats":
				read := 2 << 20 // the firmware's, before the prompt takes a key
				if presses.Load() >= 2 {
					read = bootRead
				}
				ret = []map[string]any{{"device": "disk0", "stats": map[string]any{"rd_bytes": 1 << 30}},
					{"device": "cd0", "stats": map[string]any{"rd_bytes": read}}}
			}
			_ = enc.Encode(map[string]any{"return": ret, "id": cmd.ID})
		}
	}()
	ctx := bakeContext(t)
	q, err := qmp.Dial(ctx, sock)
	if err != nil {
		t.Fatal(err)
	}
	defer q.Close()
	pressKeys(ctx, &machine{qmp: q})
	if n := presses.Load(); n != 2 {
		t.Errorf("Enter was pressed %d times, not twice: it went on after the guest read boot.wim", n)
	}
}

func TestCdrom(t *testing.T) {
	got := strings.Join(cdrom(cdrom(nil, 0, "/iso/win11-dev.iso", true), 1, "/iso/virtio-win.iso", false), " ")
	want := "-drive file=/iso/win11-dev.iso,if=none,id=cd0,media=cdrom,readonly=on -device ide-cd,drive=cd0,bus=ide.0,bootindex=1 " +
		"-drive file=/iso/virtio-win.iso,if=none,id=cd1,media=cdrom,readonly=on -device ide-cd,drive=cd1,bus=ide.1"
	if got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	var b bytes.Buffer
	c := &capped{w: &b, n: 4}
	if _, err := c.Write([]byte("abc")); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Write([]byte("de")); err == nil {
		t.Error("capped took more than its limit")
	}
}
