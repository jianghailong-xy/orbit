//go:build linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"orbit/vm-init/internal/agentlink"
	"orbit/vm-init/internal/wire"
)

// The bake (§2) makes what a profile image carries under /opt/orbit/base. bake.sh runs it twice in the baker image, in
// a Pod on the KVM node, with the bake's disk under /work (NVMe) and the verified installation media under /iso:
//
//	bake install PROFILE MACHINE CPU
//	    Windows Setup from /iso/PROFILE.iso onto /work/disk.qcow2, unattended from /work/cfg.iso. The first logon
//	    starts the agent, the cfg ISO's orbit-provision.ps1 runs through it, and the guest shuts down. On a disk that
//	    already has Windows (a provisioning that failed), only the provisioning runs again.
//	bake capture PROFILE MACHINE CPU
//	    A cold boot of that disk, timed to the agent's hello, the checks, the capture of clean with mapped-ram, and
//	    /work/base: the compressed backing disk, clean.state, vars.fd, tpm/, toolchain.json and vm.json.
//	bake size PROFILE CORES
//	    In a published image, whose base is the 2-core size's: that machine restored and shut down, a cold boot of its
//	    disk at the other size, the same checks and capture, and /work/base: that size's clean.state, vars.fd, tpm/ and
//	    vm.json, and a disk.qcow2 of only what changed, backed by the image's own.
//
// Progress goes to stderr, the guest's output to stdout, and screenshots of the install to /work/shots.

const (
	bakeDiskSize   = "64G"
	installLimit   = 2 * time.Hour // Setup to the agent's hello: W1b's took 26 minutes
	bootLimit      = 20 * time.Minute
	provisionLimit = 3 * time.Hour
	powerOffLimit  = 15 * time.Minute
	keyPresses     = 40 * time.Second // Windows Setup's "Press any key to boot from CD or DVD", at most
	bootRead       = 64 << 20         // read from the install media once its boot prompt took a key: boot.wim
	shotEvery      = 2 * time.Minute
	settleTime     = 3 * time.Minute // after the cold boot's logon, before the capture
	convertLimit   = 2 * time.Hour
	maxToolchain   = 1 << 20
	minBakedDays   = 60 // an evaluation that was never activated has only its 10-day grace left
)

// provisionScript finds the cfg ISO by the script it carries and runs it with the profile.
const provisionScript = `$ErrorActionPreference = 'Stop'
$d = Get-PSDrive -PSProvider FileSystem | Where-Object { Test-Path (Join-Path $_.Root 'orbit-provision.ps1') } | Select-Object -First 1
if (-not $d) { throw 'No drive carries orbit-provision.ps1.' }
& (Join-Path $d.Root 'orbit-provision.ps1') -Profile '%s'
exit $LASTEXITCODE`

// decryptedScript fails unless C: is fully decrypted with protection off. Without the BitLocker feature (Server) the
// class does not exist, and nothing can be encrypted.
const decryptedScript = `$v = Get-CimInstance -Namespace root/cimv2/Security/MicrosoftVolumeEncryption -ClassName Win32_EncryptableVolume -Filter "DriveLetter='C:'" -ErrorAction SilentlyContinue
if ($v -and ($v.ConversionStatus -ne 0 -or $v.ProtectionStatus -ne 0)) { "C: is not fully decrypted: conversion $($v.ConversionStatus), protection $($v.ProtectionStatus)."; exit 1 }
'C: is fully decrypted.'`

// tasksOffScript disables again every scheduled task the provisioning disabled (orbit-provision.ps1 lists them in
// C:\orbit\tasks-off.txt) that Windows has turned back on, through SYSTEM where an administrator may not, and fails
// unless all of them are then Disabled. A guest restored from the 2026-12-19 image had three of them enabled again, and
// the 2026-12-25 bake had PcaPatchDbTask back on at the capture, so it runs as late as it can, before the snapshot.
const tasksOffScript = `$ErrorActionPreference = 'Stop'
$off = @(Get-Content -LiteralPath 'C:\orbit\tasks-off.txt' -Encoding UTF8)
function On { @(Get-ScheduledTask | Where-Object { ($_.TaskPath + $_.TaskName) -in $off -and $_.State -ne 'Disabled' }) }
$denied = @()
foreach ($t in On) {
    "Back on, disabling again: $($t.TaskPath)$($t.TaskName) ($($t.State))"
    try { Disable-ScheduledTask -InputObject $t -ErrorAction Stop | Out-Null } catch { $denied += $t.TaskPath + $t.TaskName }
}
if ($denied) {
    $cmd = ($denied | ForEach-Object { 'schtasks.exe /Change /TN "' + $_ + '" /Disable' }) -join ' & '
    Register-ScheduledTask -TaskName 'OrbitTasksOff' -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $cmd") -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
    Start-ScheduledTask -TaskName 'OrbitTasksOff'
    $until = (Get-Date).AddMinutes(1)
    while ((Get-ScheduledTask -TaskName 'OrbitTasksOff').State -eq 'Running' -and (Get-Date) -lt $until) { Start-Sleep -Seconds 1 }
    Unregister-ScheduledTask -TaskName 'OrbitTasksOff' -Confirm:$false
}
$on = On
if ($on) { "Not disabled: $(($on | ForEach-Object { "$($_.TaskPath)$($_.TaskName) ($($_.State))" }) -join ', ')."; exit 1 }
"The $($off.Count) tasks in C:\orbit\tasks-off.txt are disabled."`

type baker struct {
	img    image
	prof   profile
	p      paths  // scratch: the work directory; base: the output under it
	iso    string // the verified installation media
	r      *reaper
	log    *log.Logger
	out    io.Writer // the guest's output
	settle time.Duration
}

func bakeMain(args []string) int {
	if len(args) == 3 && args[0] == "size" {
		return bakeSizeMain(args[1], args[2])
	}
	if len(args) != 4 || (args[0] != "install" && args[0] != "capture") {
		fmt.Fprintln(os.Stderr, "Expected bake install|capture PROFILE MACHINE CPU, or bake size PROFILE CORES.")
		return 2
	}
	prof, ok := profiles[args[1]]
	if !ok {
		fmt.Fprintf(os.Stderr, "Unknown profile %q.\n", args[1])
		return 2
	}
	b := newBaker(image{Profile: args[1], Machine: args[2], CPU: args[3], CPUs: guestCPUs, MemoryMiB: guestMemoryMiB}, prof)
	if args[0] == "capture" {
		return b.main(b.capture)
	}
	return b.main(b.install)
}

func bakeSizeMain(profileName, cores string) int {
	from := paths{base: baseDir, scratch: "/work"}
	size, ok := otherSizes[cores]
	img, prof, err := readImage(from)
	if err != nil || !ok || img.Profile != profileName {
		fmt.Fprintf(os.Stderr, "Expected a size besides 2 in an image of %s; got %q in one of %q (%v).\n", profileName, cores, img.Profile, err)
		return 2
	}
	b := newBaker(img, prof)
	return b.main(func(ctx context.Context) error { return b.captureSize(ctx, from, size) })
}

func newBaker(img image, prof profile) *baker {
	return &baker{img: img, prof: prof, p: paths{base: "/work/base", scratch: "/work"}, iso: "/iso", r: newReaper(),
		log: log.New(os.Stderr, "bake: ", log.LstdFlags|log.LUTC), out: os.Stdout, settle: settleTime}
}

func (b *baker) main(run func(context.Context) error) int {
	syscall.Umask(0o022) // the image build and the Pod's user read base/
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	if err := run(ctx); err != nil {
		b.log.Printf("failed: %v", err)
		return 1
	}
	return 0
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// machine starts the bake's machine: the work disk itself, its variables and TPM state, and media.
func (b *baker) machine(ctx context.Context, media []string) (*machine, error) {
	p := b.p
	if err := os.MkdirAll(p.run(), 0o700); err != nil {
		return nil, err
	}
	if err := removeSockets(p); err != nil {
		return nil, err
	}
	spec := machineSpec{img: b.img, prof: b.prof, p: p, disk: p.overlay(), vars: p.vars(), extra: media}
	return startMachine(ctx, b.r, spec, newSession())
}

// cdrom adds a read-only CD on the q35 AHCI port n.
func cdrom(a []string, n int, path string, boot bool) []string {
	dev := fmt.Sprintf("ide-cd,drive=cd%d,bus=ide.%d", n, n)
	if boot {
		dev += ",bootindex=1"
	}
	return append(a, "-drive", fmt.Sprintf("file=%s,if=none,id=cd%d,media=cdrom,readonly=on", path, n), "-device", dev)
}

func (b *baker) install(ctx context.Context) error {
	p := b.p
	fresh := !exists(p.overlay())
	if fresh {
		for _, old := range []string{p.vars(), p.tpm(), filepath.Join(p.scratch, "toolchain.json")} {
			if err := os.RemoveAll(old); err != nil {
				return err
			}
		}
		if err := os.MkdirAll(p.run(), 0o700); err != nil {
			return err
		}
		if err := b.r.run("qemu-img", []string{qemuImgBin, "create", "-q", "-f", "qcow2", "-o", "cluster_size=65536", p.overlay(), bakeDiskSize},
			p.log("qemu-img"), time.Minute); err != nil {
			return err
		}
		if err := copyFile(b.prof.ovmfVars, p.vars()); err != nil {
			return err
		}
		if b.prof.secureBoot {
			if err := os.Mkdir(p.tpm(), 0o700); err != nil {
				return err
			}
		}
	}
	var media []string
	if fresh {
		media = cdrom(media, 0, filepath.Join(b.iso, b.img.Profile+".iso"), true)
	}
	media = cdrom(media, 1, filepath.Join(b.iso, "virtio-win.iso"), false)
	media = cdrom(media, 2, filepath.Join(p.scratch, "cfg.iso"), false)
	m, err := b.machine(ctx, media)
	if err != nil {
		return err
	}
	defer m.stop()
	stopShots := b.screenshots(ctx, m)
	defer stopShots()
	limit := bootLimit
	if fresh {
		limit = installLimit
		kctx, stopKeys := context.WithCancel(ctx)
		defer stopKeys()
		go pressKeys(kctx, m)
		b.log.Printf("installing Windows from %s.iso", b.img.Profile)
	}
	hello, err := b.waitAgent(ctx, m, limit)
	if err != nil {
		return err
	}
	b.log.Printf("agent %s answered %s after the launch; provisioning", hello.AgentVersion, time.Since(m.launched).Round(time.Second))
	code, err := guestRun(ctx, m.link, powershell(fmt.Sprintf(provisionScript, b.img.Profile)), b.out, b.out, provisionLimit)
	if err != nil {
		return fmt.Errorf("provisioning: %w", err)
	}
	if code != 0 {
		return fmt.Errorf("provisioning exited with code %d", code)
	}
	var tc bytes.Buffer
	code, err = guestRun(ctx, m.link, powershell(`Get-Content -Raw -LiteralPath C:\orbit\toolchain.json`), &capped{w: &tc, n: maxToolchain}, b.out, time.Minute)
	if err != nil || code != 0 || !json.Valid(tc.Bytes()) {
		return fmt.Errorf("reading C:\\orbit\\toolchain.json: exit %d, %v", code, err)
	}
	if err := os.WriteFile(filepath.Join(p.scratch, "toolchain.json"), tc.Bytes(), 0o644); err != nil {
		return err
	}
	b.log.Printf("provisioned in %s; powering off", time.Since(m.launched).Round(time.Second))
	return b.powerOff(ctx, m)
}

func (b *baker) capture(ctx context.Context) error {
	p := b.p
	toolchain, err := os.ReadFile(filepath.Join(p.scratch, "toolchain.json"))
	if err != nil {
		return fmt.Errorf("the work directory has no provisioned disk: %w", err)
	}
	if b.prof.secureBoot && !exists(p.tpm()) {
		return errors.New("the work directory has no TPM state")
	}
	if err := b.snapshot(ctx); err != nil {
		return err
	}
	if err := b.convert(); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(p.base, "toolchain.json"), toolchain, 0o644); err != nil {
		return err
	}
	return b.finish()
}

// captureSize captures another size of the machine in from, over its disk.
func (b *baker) captureSize(ctx context.Context, from paths, size guestSize) error {
	// The 2-core disk was taken from a running guest. Windows shuts that guest down itself, so that the new size
	// starts from a clean disk and not from one that lost its power.
	if err := prepareScratch(b.r, from, b.prof); err != nil {
		return err
	}
	if err := b.shutDownRestored(ctx, from); err != nil {
		return fmt.Errorf("shutting down the 2-core guest: %w", err)
	}
	b.img.CPUs, b.img.MemoryMiB = size.cpus, size.memoryMiB
	if err := b.snapshot(ctx); err != nil {
		return err
	}
	if err := b.convert("-F", "qcow2", "-B", from.baseDisk()); err != nil {
		return err
	}
	return b.finish()
}

func (b *baker) shutDownRestored(ctx context.Context, from paths) error {
	m, err := startMachine(ctx, b.r, machineSpec{img: b.img, prof: b.prof, p: from, disk: from.overlay(), vars: from.vars(), incoming: true}, newSession())
	if err != nil {
		return err
	}
	defer m.stop()
	rctx, cancel := context.WithTimeout(ctx, bootLimit)
	defer cancel()
	if err := m.restore(rctx, from.baseState()); err != nil {
		return err
	}
	if _, err := m.link.Greet(rctx, b.img.Profile, true); err != nil {
		return err
	}
	return b.powerOff(ctx, m)
}

// snapshot boots the work disk cold at the baker's size, checks the guest and captures it into a new base/.
func (b *baker) snapshot(ctx context.Context) error {
	p := b.p
	if err := os.RemoveAll(p.base); err != nil {
		return err
	}
	if err := os.Mkdir(p.base, 0o755); err != nil {
		return err
	}
	m, err := b.machine(ctx, nil)
	if err != nil {
		return err
	}
	defer m.stop()
	hello, err := b.waitAgent(ctx, m, bootLimit)
	if err != nil {
		return err
	}
	b.img.AgentVersion = hello.AgentVersion
	b.img.ColdBootMs = time.Since(m.launched).Milliseconds()
	b.log.Printf("cold boot: agent %s answered %d ms after the launch; settling for %s", hello.AgentVersion, b.img.ColdBootMs, b.settle)
	select {
	case <-time.After(b.settle):
	case <-m.link.Done():
		return failureOf(m.link.Classify())
	case <-ctx.Done():
		return ctx.Err()
	}
	cctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	if code, err := guestRun(cctx, m.link, powershell(decryptedScript), b.out, b.out, time.Minute); err != nil || code != 0 {
		return fmt.Errorf("checking that C: is decrypted: exit %d, %v", code, err)
	}
	r, err := m.link.Call(cctx, wire.Agent{Check: &wire.Check{Name: wire.CheckEvaluation}})
	if err != nil || r.Check == nil || !r.Check.OK || r.Check.DaysLeft == nil {
		return fmt.Errorf("reading the evaluation clock: %s", checkDetail(r, err))
	}
	if *r.Check.DaysLeft < minBakedDays {
		return fmt.Errorf("the evaluation ends in %.1f days: was it activated?", *r.Check.DaysLeft)
	}
	r, err = m.link.Call(cctx, wire.Agent{Df: &wire.Df{Path: `C:\`}})
	if err != nil || r.Df == nil || r.Df.FreeBytes == 0 {
		return fmt.Errorf("reading C: free space: %s", checkDetail(r, err))
	}
	b.img.BakedFreeBytes = r.Df.FreeBytes
	if code, err := guestRun(cctx, m.link, powershell(tasksOffScript), b.out, b.out, 3*time.Minute); err != nil || code != 0 {
		return fmt.Errorf("disabling again the scheduled tasks the provisioning disabled: exit %d, %v", code, err)
	}
	time.Sleep(2 * time.Second) // nothing in flight on the channel: a restore must start from a quiet one
	start := time.Now()
	if err := m.capture(cctx, p.baseState()); err != nil {
		return fmt.Errorf("capturing: %w", err)
	}
	b.img.CapturedAt = time.Now().UTC().Format(time.RFC3339)
	b.log.Printf("captured in %s with %d bytes free on C:; converting the disk", time.Since(start).Round(time.Millisecond), b.img.BakedFreeBytes)
	return nil
}

// convert compresses the stopped machine's disk into base/; backing are qemu-img's options for a disk that holds only
// what differs from another. Out-of-order writes let the 8 requests compress in parallel; W1b's in-order convert took
// 36 minutes.
func (b *baker) convert(backing ...string) error {
	argv := []string{qemuImgBin, "convert", "-m", "8", "-W", "-c", "-O", "qcow2", "-o", "compression_type=zstd,cluster_size=65536"}
	argv = append(append(argv, backing...), b.p.overlay(), b.p.baseDisk())
	return b.r.run("qemu-img", argv, b.p.log("qemu-img"), convertLimit)
}

// finish completes base/ with the captured machine's UEFI variables, TPM state and vm.json.
func (b *baker) finish() error {
	p := b.p
	if err := copyFile(p.vars(), p.baseVars()); err != nil {
		return err
	}
	if b.prof.secureBoot {
		if err := copyDir(p.tpm(), p.baseTPM()); err != nil {
			return err
		}
	}
	vm, err := json.MarshalIndent(b.img, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(p.imageConfig(), append(vm, '\n'), 0o644); err != nil {
		return err
	}
	if err := readable(p.base); err != nil {
		return err
	}
	b.log.Printf("wrote %s: %s", p.base, vm)
	return nil
}

// readable makes base/ readable by the image's user: files 0644, directories 0755.
func readable(dir string) error {
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		mode := os.FileMode(0o644)
		if d.IsDir() {
			mode = 0o755
		}
		return os.Chmod(path, mode)
	})
}

// waitAgent waits for the hello of an agent that has just started.
func (b *baker) waitAgent(ctx context.Context, m *machine, limit time.Duration) (wire.Hello, error) {
	wctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	hello, err := m.link.Greet(wctx, b.img.Profile, false)
	if err != nil {
		select {
		case <-m.qemu.exited():
			return hello, fmt.Errorf("%s before the agent answered", m.qemu.describe())
		default:
		}
		if wctx.Err() != nil && ctx.Err() == nil {
			return hello, fmt.Errorf("the agent did not answer within %s", limit)
		}
		return hello, err
	}
	if hello.Proto != wire.Proto || hello.Profile != b.img.Profile {
		return hello, fmt.Errorf("the agent speaks protocol %d for profile %q, not %d for %q", hello.Proto, hello.Profile, wire.Proto, b.img.Profile)
	}
	// Without passt the guest has no network: the provisioning's downloads and activation would fail, and a capture
	// would hold a NIC with no backend.
	select {
	case <-m.passt.exited():
		return hello, fmt.Errorf("%s before the agent answered; see %s", m.passt.describe(), b.p.log("passt"))
	default:
	}
	return hello, nil
}

// powerOff presses the ACPI power button, again each minute, until QEMU exits.
func (b *baker) powerOff(ctx context.Context, m *machine) error {
	deadline := time.After(powerOffLimit)
	for {
		if err := m.qmp.Execute(ctx, "system_powerdown", nil, nil); err != nil {
			select {
			case <-m.qemu.exited():
			default:
				return err
			}
		}
		select {
		case <-m.qemu.exited():
			if !m.qemu.status.Exited() || m.qemu.status.ExitStatus() != 0 {
				return errors.New(m.qemu.describe())
			}
			return nil
		case <-deadline:
			return fmt.Errorf("the guest did not power off within %s", powerOffLimit)
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Minute):
		}
	}
}

// pressKeys presses Enter each second for the install media's boot prompt, until the guest has read bootRead from the
// media (Windows Boot Manager loading boot.wim, which only a key starts), and for keyPresses at most. No key may
// reach Setup: its pages take Enter for their focused button, which is Cancel on the progress page.
func pressKeys(ctx context.Context, m *machine) {
	key := map[string]any{"keys": []map[string]string{{"type": "qcode", "data": "ret"}}}
	for end := time.Now().Add(keyPresses); time.Now().Before(end) && mediaRead(ctx, m) < bootRead; {
		_ = m.qmp.Execute(ctx, "send-key", key, nil)
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

// mediaRead is how many bytes the guest has read from the install media (cd0), or 0 when QMP does not say.
func mediaRead(ctx context.Context, m *machine) int64 {
	var stats []struct {
		Device string `json:"device"`
		Stats  struct {
			RdBytes int64 `json:"rd_bytes"`
		} `json:"stats"`
	}
	if m.qmp.Execute(ctx, "query-blockstats", nil, &stats) != nil {
		return 0
	}
	for _, s := range stats {
		if s.Device == "cd0" {
			return s.Stats.RdBytes
		}
	}
	return 0
}

// screenshots saves the screen to /work/shots every shotEvery until stopped, to show where an install stands.
func (b *baker) screenshots(ctx context.Context, m *machine) (stop func()) {
	dir := filepath.Join(b.p.scratch, "shots")
	_ = os.MkdirAll(dir, 0o755)
	sctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTicker(shotEvery)
		defer t.Stop()
		for {
			select {
			case <-sctx.Done():
				return
			case now := <-t.C:
				qctx, cancel := context.WithTimeout(sctx, 30*time.Second)
				png, err := m.screenshot(qctx)
				cancel()
				if err == nil {
					_ = os.WriteFile(filepath.Join(dir, now.UTC().Format("20060102T150405Z")+".png"), png, 0o644)
				}
			}
		}
	}()
	return func() { cancel(); <-done }
}

func powershell(script string) []string {
	return []string{"powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script}
}

// guestRun runs argv in the guest through the agent, with no stdin, and copies its output; it returns the command's
// exit code.
func guestRun(ctx context.Context, l *agentlink.Link, argv []string, stdout, stderr io.Writer, limit time.Duration) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	st, err := l.Open(wire.Request{Op: "run", Argv: argv})
	if err != nil {
		return 0, err
	}
	defer st.Close()
	for {
		ev, err := st.Recv(ctx)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return 0, errors.New("the agent ended the call without an exit")
			}
			return 0, err
		}
		switch ev.Kind {
		case wire.KindStdout:
			_, _ = stdout.Write(ev.Data)
		case wire.KindStderr:
			_, _ = stderr.Write(ev.Data)
		case wire.KindControl:
			c := ev.Control
			switch {
			case c.Started != nil:
				if err := st.Write(ctx, wire.KindStdin, nil); err != nil {
					return 0, err
				}
			case c.Exit != nil:
				if c.Exit.Code == nil {
					return 0, fmt.Errorf("the command ended without a code (killed %q, signal %d)", c.Exit.Killed, c.Exit.Signal)
				}
				return *c.Exit.Code, nil
			case c.Error != "":
				return 0, errors.New(c.Error)
			}
		}
	}
}

// capped keeps the first n bytes written to it and fails past them.
type capped struct {
	w io.Writer
	n int
}

func (c *capped) Write(b []byte) (int, error) {
	if len(b) > c.n {
		return 0, errors.New("the output is too long")
	}
	c.n -= len(b)
	return c.w.Write(b)
}
