//go:build linux

package main

import (
	"bytes"
	"context"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestRealQEMU runs the image's own QEMU, passt and swtpm with a Pod's arguments, for each profile, on a machine
// with no OS (the firmware alone): the helpers start, QMP answers, the bake's install media attach, a screenshot is
// a 1920 × 1080 PNG, and a mapped-ram capture restores into a new machine as a Pod restores. It needs /dev/kvm and
// the image's helpers, so it runs only alone and with ORBIT_WIN_INIT_REAL_QEMU=1, in the baker image (README).
func TestRealQEMU(t *testing.T) {
	if os.Getenv("ORBIT_WIN_INIT_REAL_QEMU") != "1" {
		t.Skip("needs the image's helpers and /dev/kvm: run it alone in the baker image with ORBIT_WIN_INIT_REAL_QEMU=1")
	}
	if shared != nil {
		t.Fatal("the fakes are linked: run TestRealQEMU alone")
	}
	r := newReaper()
	for _, name := range []string{"win2025-dev", "win11-dev"} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
			defer cancel()
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			prof := profiles[name]
			dir := t.TempDir()
			p := paths{base: filepath.Join(dir, "base"), scratch: filepath.Join(dir, "scratch")}
			for _, d := range []string{p.base, p.scratch} {
				must(os.Mkdir(d, 0o700))
			}
			t.Cleanup(func() {
				if t.Failed() {
					for _, helper := range []string{"qemu", "passt", "swtpm", "qemu-img"} {
						b, _ := os.ReadFile(p.log(helper))
						t.Logf("%s.log:\n%s", helper, b)
					}
				}
			})
			img := image{Profile: name, Machine: "pc-q35-10.0", CPU: "Skylake-Client-v4", CPUs: 2, MemoryMiB: 1024, BakedFreeBytes: 1}
			must(r.run("qemu-img", []string{qemuImgBin, "create", "-q", "-f", "qcow2", p.baseDisk(), "1G"}, "", time.Minute))
			must(copyFile(prof.ovmfVars, p.baseVars()))
			if prof.secureBoot {
				must(os.Mkdir(p.baseTPM(), 0o700))
			}
			screen := func(m *machine) {
				t.Helper()
				b, err := m.screenshot(ctx)
				must(err)
				cfg, err := png.DecodeConfig(bytes.NewReader(b))
				must(err)
				if cfg.Width != 1920 || cfg.Height != 1080 {
					t.Errorf("the screen is %d × %d", cfg.Width, cfg.Height)
				}
			}

			// The bake's install media, on the q35 AHCI ports.
			media := filepath.Join(dir, "media.iso")
			must(os.WriteFile(media, make([]byte, 1<<20), 0o600))
			must(prepareScratch(r, p, prof))
			m, err := startMachine(ctx, r, machineSpec{img: img, prof: prof, p: p, disk: p.overlay(), vars: p.vars(),
				extra: cdrom(cdrom(cdrom(nil, 0, media, true), 1, media, false), 2, media, false)}, newSession())
			must(err)
			must(m.qmp.Execute(ctx, "send-key", map[string]any{"keys": []map[string]string{{"type": "qcode", "data": "ret"}}}, nil))
			m.stop()

			// A capture of the firmware's machine, then a restore of it into a new one.
			must(prepareScratch(r, p, prof))
			m, err = startMachine(ctx, r, machineSpec{img: img, prof: prof, p: p, disk: p.overlay(), vars: p.vars()}, newSession())
			must(err)
			time.Sleep(5 * time.Second) // into the firmware's boot manager
			screen(m)
			start := time.Now()
			must(m.capture(ctx, p.baseState()))
			t.Logf("captured in %s", time.Since(start).Round(time.Millisecond))
			m.stop()
			must(prepareScratch(r, p, prof))
			start = time.Now()
			m, err = startMachine(ctx, r, machineSpec{img: img, prof: prof, p: p, disk: p.overlay(), vars: p.vars(), incoming: true}, newSession())
			must(err)
			defer m.stop()
			must(m.restore(ctx, p.baseState()))
			t.Logf("launched and restored in %s", time.Since(start).Round(time.Millisecond))
			screen(m)
		})
	}
}
