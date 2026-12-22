//go:build linux

package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"orbit/vm-init/internal/agentlink"
	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/qmp"
)

// The machine (§6): swtpm for win11-dev, then passt, then QEMU, all children of PID 1 with their sockets in
// /scratch/run.

// The helpers, from the image (tests run fakes).
var (
	qemuBin    = "/usr/bin/qemu-system-x86_64"
	qemuImgBin = "/usr/bin/qemu-img"
	passtBin   = "/usr/bin/passt"
	swtpmBin   = "/usr/bin/swtpm"
)

const (

	// The D1 Hyper-V enlightenments, and hv_crash so that a bugcheck reaches QMP as GUEST_PANICKED without a driver.
	hvFlags      = "hv_relaxed,hv_vapic,hv_spinlocks=0x1fff,hv_time,hv_synic,hv_stimer,hv_vpindex,hv_runtime,hv_frequencies,hv_crash"
	guestMAC     = "52:54:00:12:34:56"
	migrationFDs = 4
)

// machineSpec is one QEMU machine. A restore and the capture it restores must agree on everything here but the
// files.
type machineSpec struct {
	img      image
	prof     profile
	p        paths
	disk     string   // the writable top of the disk
	vars     string   // the writable UEFI variables
	incoming bool     // -incoming defer: a restore follows
	extra    []string // bake install only: the install media
}

func qemuArgs(m machineSpec) []string {
	machine := m.img.Machine + ",accel=kvm"
	if m.prof.secureBoot {
		machine += ",smm=on"
	}
	a := []string{qemuBin,
		"-name", "orbit-win",
		"-machine", machine,
		"-cpu", m.img.CPU + "," + hvFlags,
		"-smp", strconv.Itoa(m.img.CPUs), "-m", strconv.Itoa(m.img.MemoryMiB),
		"-nodefaults", "-no-user-config",
		"-device", "VGA,xres=1920,yres=1080", // OVMF takes the EDID's preferred mode, and Windows the firmware's (§2)
		"-display", "none", "-vnc", "none", "-monitor", "none",
		"-serial", "file:" + m.p.serial(),
		"-qmp", "unix:" + m.p.qmp() + ",server=on,wait=off",
		"-action", "panic=pause",
		"-device", "pvpanic",
		"-rtc", "base=utc",
		"-chardev", "socket,id=agent,path=" + m.p.agent() + ",server=on,wait=off",
		"-device", "virtio-serial-pci,id=vser0",
		"-device", "virtserialport,bus=vser0.0,chardev=agent,name=org.orbit.agent.0",
		"-drive", "file=" + m.disk + ",if=none,id=disk0,format=qcow2,discard=unmap,detect-zeroes=unmap",
		// discard_granularity 64K: the overlay's qcow2 cluster size. Windows' defragsvc since the 2026-05
		// updates builds its retrim bitmap cluster by cluster and its multi-range TRIMs fail at the device
		// (event 264, 0x80070017) when the device reports the default 512-byte granularity; at or above the
		// NTFS cluster size the ranges go through (virtio-win #1574).
		"-device", "virtio-blk-pci,drive=disk0,bootindex=0,discard_granularity=64K",
		"-netdev", "stream,id=n0,server=off,addr.type=unix,addr.path=" + m.p.passt(),
		"-device", "virtio-net-pci,netdev=n0,romfile=,mac=" + guestMAC,
		"-drive", "if=pflash,format=raw,unit=0,readonly=on,file=" + m.prof.ovmfCode,
		"-drive", "if=pflash,format=raw,unit=1,file=" + m.vars,
	}
	if m.prof.secureBoot {
		a = append(a,
			"-global", "driver=cfi.pflash01,property=secure,value=on",
			"-chardev", "socket,id=chrtpm,path="+m.p.swtpm(),
			"-tpmdev", "emulator,id=tpm0,chardev=chrtpm",
			"-device", "tpm-crb,tpmdev=tpm0")
	}
	a = append(a, m.extra...)
	a = append(a, "-sandbox", "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny")
	if m.incoming {
		a = append(a, "-incoming", "defer")
	}
	return a
}

// passtArgs is §5's invocation: no gateway mapping and no inbound forwarding.
func passtArgs(p paths) []string {
	return []string{passtBin, "-f", "-q", "-4", "--socket", p.passt(), "-a", "10.0.2.15", "-n", "24", "-g", "10.0.2.2",
		"--no-map-gw", "-t", "none", "-u", "none", "--no-dhcpv6", "--no-ndp", "--no-ra"}
}

func swtpmArgs(p paths) []string {
	return []string{swtpmBin, "socket", "--tpm2", "--tpmstate", "dir=" + p.tpm() + ",mode=0600",
		"--ctrl", "type=unixio,path=" + p.swtpm() + ",mode=0600", "--terminate"}
}

// prepareScratch is §6 steps 3–5: the run directory, a copy of the UEFI variables and of the TPM state, and a thin
// overlay on the image's read-only disk. Whatever a previous machine left is discarded first, its sockets too, so
// that a socket the next machine waits for is its own.
func prepareScratch(r *reaper, p paths, prof profile) error {
	for _, old := range []string{p.overlay(), p.vars(), p.tpm()} {
		if err := os.RemoveAll(old); err != nil {
			return err
		}
	}
	if err := removeSockets(p); err != nil {
		return err
	}
	if err := os.MkdirAll(p.run(), 0o700); err != nil {
		return err
	}
	if err := os.Chmod(p.run(), 0o700); err != nil {
		return err
	}
	if err := copyFile(p.baseVars(), p.vars()); err != nil {
		return fmt.Errorf("copying the UEFI variables: %w", err)
	}
	if prof.secureBoot {
		if err := copyDir(p.baseTPM(), p.tpm()); err != nil {
			return fmt.Errorf("copying the TPM state: %w", err)
		}
	}
	return r.run("qemu-img", []string{qemuImgBin, "create", "-q", "-f", "qcow2", "-F", "qcow2", "-b", p.baseDisk(), p.overlay()},
		p.log("qemu-img"), time.Minute)
}

// removeSockets removes the helpers' sockets a previous machine left, so that a socket the next machine waits for is
// its own.
func removeSockets(p paths) error {
	for _, old := range []string{p.qmp(), p.agent(), p.passt(), p.swtpm()} {
		if err := os.RemoveAll(old); err != nil {
			return err
		}
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func copyDir(src, dst string) error {
	if err := os.Mkdir(dst, 0o700); err != nil {
		return err
	}
	ents, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, e := range ents {
		if !e.Type().IsRegular() {
			continue
		}
		if err := copyFile(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name())); err != nil {
			return err
		}
	}
	return nil
}

// scratchBytes is the disk the emptyDir holds: allocated blocks, so the overlay counts as the kubelet counts it.
func scratchBytes(dir string) (uint64, error) {
	var total uint64
	err := filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		fi, err := d.Info()
		if err != nil {
			return nil // gone between the listing and here
		}
		if st, ok := fi.Sys().(*syscall.Stat_t); ok {
			total += uint64(st.Blocks) * 512
		}
		return nil
	})
	return total, err
}

// machine is one running VM.
type machine struct {
	spec     machineSpec
	qemu     *child
	passt    *child
	swtpm    *child
	qmp      *qmp.Client
	link     *agentlink.Link
	launched time.Time
	shots    int
	// When swtpm and passt opened their sockets and when PID 1 had connected to QEMU's: the proof's steps.
	swtpmUp, passtUp, connected time.Time
}

// waitSocket waits for a child's socket to appear, then makes it 0600.
func waitSocket(path string, c *child, limit time.Duration) error {
	deadline := time.Now().Add(limit)
	for {
		if fi, err := os.Stat(path); err == nil && fi.Mode()&fs.ModeSocket != 0 {
			return os.Chmod(path, 0o600)
		}
		select {
		case <-c.done:
			return failed("HELPER_EXIT", fmt.Sprintf("%s before it opened its socket.", c.describe()))
		default:
		}
		if time.Now().After(deadline) {
			return failed("HELPER_EXIT", fmt.Sprintf("%s did not open its socket within %s.", c.name, limit))
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// startMachine is §6 step 6: swtpm (win11-dev), passt, then QEMU, then its QMP and agent sockets.
func startMachine(ctx context.Context, r *reaper, spec machineSpec, session string) (*machine, error) {
	m := &machine{spec: spec}
	ok := false
	defer func() {
		if !ok {
			m.stop()
		}
	}()
	p := spec.p
	var err error
	if spec.prof.secureBoot {
		if m.swtpm, err = r.start("swtpm", swtpmArgs(p), p.log("swtpm")); err != nil {
			return nil, err
		}
		if err := waitSocket(p.swtpm(), m.swtpm, 10*time.Second); err != nil {
			return nil, err
		}
		m.swtpmUp = time.Now()
	}
	if m.passt, err = r.start("passt", passtArgs(p), p.log("passt")); err != nil {
		return nil, err
	}
	if err := waitSocket(p.passt(), m.passt, 10*time.Second); err != nil {
		return nil, err
	}
	m.passtUp = time.Now()
	m.launched = m.passtUp
	if m.qemu, err = r.start("qemu", qemuArgs(spec), p.log("qemu")); err != nil {
		return nil, err
	}
	for _, s := range []string{p.qmp(), p.agent()} {
		if err := waitSocket(s, m.qemu, 30*time.Second); err != nil {
			return nil, failed("QEMU_EXIT", lastLine(p.log("qemu"), "QEMU did not start."))
		}
	}
	qctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if m.qmp, err = qmp.Dial(qctx, p.qmp()); err != nil {
		return nil, failed("QEMU_EXIT", "QEMU's machine protocol did not answer: "+err.Error())
	}
	conn, err := net.DialTimeout("unix", p.agent(), 10*time.Second)
	if err != nil {
		return nil, failed("QEMU_EXIT", "QEMU's agent channel did not accept PID 1: "+err.Error())
	}
	m.link = agentlink.New(conn, session)
	m.connected = time.Now()
	ok = true
	return m, nil
}

// migrationCaps is the capture's format: mapped-RAM to a file, written and read by multifd channels.
func migrationCaps(ctx context.Context, q *qmp.Client) error {
	caps := []map[string]any{{"capability": "mapped-ram", "state": true}, {"capability": "multifd", "state": true}}
	if err := q.Execute(ctx, "migrate-set-capabilities", map[string]any{"capabilities": caps}, nil); err != nil {
		return err
	}
	return q.Execute(ctx, "migrate-set-parameters", map[string]any{"multifd-channels": migrationFDs}, nil)
}

// waitMigration polls query-migrate until the migration completes or fails.
func waitMigration(ctx context.Context, q *qmp.Client) error {
	for {
		var st struct {
			Status    string `json:"status"`
			ErrorDesc string `json:"error-desc"`
		}
		if err := q.Execute(ctx, "query-migrate", nil, &st); err != nil {
			return err
		}
		switch st.Status {
		case "completed":
			return nil
		case "failed", "cancelled":
			if st.ErrorDesc != "" {
				return errors.New(st.ErrorDesc)
			}
			return fmt.Errorf("the migration %s", st.Status)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// restore is §6 step 7: load clean.state into the waiting QEMU and run it.
func (m *machine) restore(ctx context.Context, state string) error {
	if err := migrationCaps(ctx, m.qmp); err != nil {
		return err
	}
	if err := m.qmp.Execute(ctx, "migrate-incoming", map[string]any{"uri": "file:" + state}, nil); err != nil {
		return err
	}
	if err := waitMigration(ctx, m.qmp); err != nil {
		return err
	}
	var st struct {
		Running bool `json:"running"`
	}
	if err := m.qmp.Execute(ctx, "query-status", nil, &st); err != nil {
		return err
	}
	if !st.Running {
		return m.qmp.Execute(ctx, "cont", nil, nil)
	}
	return nil
}

// capture stops the machine and writes its RAM and device state to out, as clean.state.
func (m *machine) capture(ctx context.Context, out string) error {
	if err := m.qmp.Execute(ctx, "stop", nil, nil); err != nil {
		return err
	}
	if err := migrationCaps(ctx, m.qmp); err != nil {
		return err
	}
	if err := m.qmp.Execute(ctx, "migrate", map[string]any{"uri": "file:" + out}, nil); err != nil {
		return err
	}
	return waitMigration(ctx, m.qmp)
}

// screenshot is QMP screendump to a PNG in the run directory, read back and removed.
func (m *machine) screenshot(ctx context.Context) ([]byte, error) {
	m.shots++
	path := filepath.Join(m.spec.p.run(), fmt.Sprintf("screen-%d.png", m.shots))
	defer os.Remove(path)
	if err := m.qmp.Execute(ctx, "screendump", map[string]any{"filename": path, "format": "png"}, nil); err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, ctl.MaxScreen+1))
	if err != nil {
		return nil, err
	}
	if len(b) > ctl.MaxScreen {
		return nil, errors.New("the screenshot is over 32 MiB")
	}
	return b, nil
}

// stop ends the machine: QEMU quits (or is killed), then the helpers.
func (m *machine) stop() {
	if m.qmp != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = m.qmp.Execute(ctx, "quit", nil, nil)
		cancel()
	}
	m.qemu.stop(10 * time.Second)
	if m.link != nil {
		m.link.Close()
	}
	if m.qmp != nil {
		m.qmp.Close()
	}
	m.swtpm.stop(5 * time.Second)
	m.passt.stop(5 * time.Second)
}

// lastLine is the last line of a log, for a termination message, or fallback.
func lastLine(path, fallback string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return fallback
	}
	lines := splitLines(string(b))
	if len(lines) == 0 {
		return fallback
	}
	s := lines[len(lines)-1]
	if len(s) > 300 {
		s = s[:300]
	}
	return fallback + " " + s
}

func splitLines(s string) []string {
	var out []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			if i > start {
				out = append(out, s[start:i])
			}
			start = i + 1
		}
	}
	if start < len(s) {
		out = append(out, s[start:])
	}
	return out
}
