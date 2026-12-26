package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// Same assertions for the deterministic model and the owner-approved rig.
// The production CSI handlers and Kubernetes HTTP client run in both cases.
// Only the test binary contains the adapter to the spike's test VM.
var scratch = flag.String("scratch-namespace", "", "approved fresh blk-csi-proof-<hex> namespace on the spike rig")

type scratchHost struct{ *linuxHost }

func (h scratchHost) bind(s start) error    { return bindDirectory(h.dir(s), h.root+"/target") }
func (h scratchHost) cleanup(s start) error { return cleanupDirectory(h.dir(s), h.root+"/target") }

func (h scratchHost) verifyExport(t *testing.T, s start) error {
	t.Helper()
	ctx := t.Context()
	out, err := command(ctx, "systemctl", "show", "-p", "MainPID,User,DynamicUser,NoNewPrivileges,CapabilityBoundingSet,AmbientCapabilities,IPAddressDeny,IPAddressAllow,SystemCallFilter,PrivateDevices,ProtectSystem,MemoryMax,TasksMax", s.unit())
	if err != nil {
		return err
	}
	t.Log(string(out))
	values := map[string]string{}
	for line := range strings.Lines(string(out)) {
		key, value, _ := strings.Cut(strings.TrimSpace(line), "=")
		values[key] = value
	}
	allow, deny := strings.Fields(values["IPAddressAllow"]), strings.Fields(values["IPAddressDeny"])
	if values["DynamicUser"] != "yes" || values["NoNewPrivileges"] != "yes" ||
		!slices.Contains(deny, "0.0.0.0/0") || !slices.Contains(deny, "::/0") || len(allow) != len(h.allowed) {
		return errors.New("unexpected sandbox or IP policy")
	}
	for _, ip := range h.allowed {
		if !slices.Contains(allow, ip+"/32") && !slices.Contains(allow, ip) {
			return fmt.Errorf("expected only the deployment Ceph addresses, got %v", allow)
		}
	}
	out, err = os.ReadFile(fmt.Sprintf("/proc/%d/status", s.Daemon.PID))
	if err != nil {
		return err
	}
	for line := range strings.Lines(string(out)) {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		switch fields[0] {
		case "Uid:":
			if slices.Contains(fields[1:], "0") {
				return errors.New("daemon has a root UID")
			}
		case "CapEff:", "CapPrm:", "CapBnd:", "CapInh:", "CapAmb:":
			if strings.Trim(fields[1], "0") != "" {
				return errors.New("daemon has capabilities")
			}
		case "NoNewPrivs:":
			if fields[1] != "1" {
				return errors.New("daemon may gain privileges")
			}
		default:
			continue
		}
		t.Log(strings.TrimSpace(line))
	}
	target := h.root + "/target"
	var fs unix.Statfs_t
	if err := unix.Statfs(target, &fs); err != nil {
		return err
	}
	entries, err := os.ReadDir(target)
	if err != nil || len(entries) != 1 || entries[0].Name() != "blk.sock" || fs.Flags&unix.ST_RDONLY == 0 {
		return errors.New("expected a read-only directory containing only blk.sock")
	}
	for path, want := range map[string]uint32{target: unix.S_IFDIR | 0710, target + "/blk.sock": unix.S_IFSOCK | 0660} {
		var st unix.Stat_t
		if err := unix.Lstat(path, &st); err != nil {
			return err
		}
		t.Logf("read-only export %s uid=%d gid=%d mode=%o", path, st.Uid, st.Gid, st.Mode)
		if st.Uid != 0 || st.Gid != 10001 || st.Mode != want {
			return errors.New("incorrect socket export permissions")
		}
	}
	return nil
}

func proofNode(t *testing.T, f *fixture) (host, func(string) error) {
	t.Helper()
	if *scratch == "" {
		t.Log("MODEL ONLY: simulated systemd, processes and Ceph")
		h := &fakeHost{linuxHost: testHost(t), f: f, u: unit{state: "inactive"}}
		return h, func(action string) error {
			switch action {
			case "inspect":
				h.procs = []string{"pid 123 is alive"}
			case "duplicate":
				if h.u.active() {
					return errors.New("unit exists")
				}
			case "freeze":
				h.u.freezer = "frozen"
				h.procs = []string{"pid 123 is alive"}
				h.ws = nil
			case "thaw":
				h.u.freezer = "running"
				h.procs = nil
				h.ws = []watcher{localWatch}
			case "open":
				h.ws = []watcher{remoteWatch}
			case "close":
				h.ws = nil
			case "kill":
				h.u = unit{state: "failed"}
				h.procs = nil
			case "expire":
				if !slices.Equal(h.blocked, []watcher{localWatch}) {
					return fmt.Errorf("unexpected blocklist: %v", h.blocked)
				}
				h.blocked = nil
				h.ws = nil
			case "check":
				if len(h.blocked) != 0 {
					return errors.New("unexpired blocklist")
				}
			}
			return nil
		}
	}

	if !regexp.MustCompile(`^blk-csi-proof-[0-9a-f]{8}$`).MatchString(*scratch) {
		t.Fatal("invalid scratch namespace")
	}
	ctx := t.Context()
	ip, err := command(ctx, "ip", "-4", "-o", "addr", "show", "wg1")
	if err != nil || !strings.Contains(string(ip), " 10.66.0.2/24 ") {
		t.Fatal("expected the verified HPC host")
	}
	client := "orbit-" + *scratch
	c, err := newCeph(client, "192.168.1.12,192.168.1.11,10.66.0.4", "192.168.1.12")
	if err != nil {
		t.Fatal(err)
	}
	root := "/var/lib/" + client
	c.keyPath = "/etc/" + client + "/ceph-key"
	c.run = func(ctx context.Context, bin string, args ...string) ([]byte, error) {
		out, err := command(ctx, bin, args...)
		switch {
		case bin == "rbd" && slices.Contains(args, "lock"):
			t.Logf("RBD lock %s: %s (error %v)", args[slices.Index(args, "lock")+1], strings.TrimSpace(string(out)), err)
		case bin == "ceph" && slices.Contains(args, "add"):
			t.Logf("blocklisting %s for %s seconds (error %v)", args[len(args)-2], args[len(args)-1], err)
		}
		return out, err
	}
	if err = os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	h := scratchHost{&linuxHost{c, root, "/proc", "/sys/fs/cgroup"}}
	f.scope.pool, f.scope.namespace = "kubernetes", *scratch
	attrs := f.source["volumeAttributes"].(object)
	attrs["pool"], attrs["radosNamespace"] = f.scope.pool, f.scope.namespace
	s, err := f.resolve(ctx, f.request)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("LIVE host and Ceph, fixture Kubernetes API, image %s, socket directory %s/target", s.Image, root)
	owned := func(ctx context.Context) bool {
		u, err := h.inspect(ctx, s)
		if err != nil || !u.active() {
			return false
		}
		for _, cm := range f.cm {
			if r, err := f.decode(cm); err == nil && u.description == r.description() && (r.Start.Daemon == nil || u.id == r.Start.Daemon.InvocationID) {
				return true
			}
		}
		return false
	}
	t.Cleanup(func() {
		ctx := context.Background()
		if owned(ctx) {
			_, _ = command(ctx, "systemctl", "thaw", s.unit())
			if err := h.halt(ctx, s); err != nil {
				t.Error(err)
			}
		}
		for _, gen := range []int64{1, 2} {
			s.Generation = gen
			if err := h.cleanup(s); err != nil {
				t.Error(err)
			}
		}
	})
	var addresses []string
	return h, func(action string) error {
		switch action {
		case "open", "close", "guest":
			// The rig starts a second Ceph client and the VM on HPC.
			// The test never receives an admin credential.
			fmt.Printf("PROOF %s\n", action)
			var answer string
			if _, err := fmt.Scanln(&answer); err != nil || answer != action {
				return fmt.Errorf("missing acknowledgement for %s", action)
			}
			return nil
		case "expire":
			return nil // Wait for the real OSD maps in the retry below.
		case "check":
			return eventually(t, func() bool {
				out, err := c.cli(ctx, "ceph", "osd", "blocklist", "ls")
				if err != nil {
					t.Fatal(err)
				}
				for _, addr := range addresses {
					if strings.Contains(string(out), addr) {
						return false
					}
				}
				return true
			})
		}
		if !owned(ctx) {
			t.Fatal("refusing to act on another invocation")
		}
		switch action {
		case "duplicate":
			_, err := command(ctx, "systemd-run", "--unit="+s.unit(), "--quiet", "/bin/true")
			return err
		case "freeze", "thaw":
			_, err := command(ctx, "systemctl", action, s.unit())
			return err
		case "kill":
			locks, err := c.cli(ctx, "rbd", "lock", "ls", s.Image.String(), "--format", "json")
			if err != nil || !strings.Contains(string(locks), addresses[len(addresses)-1]) {
				return fmt.Errorf("expected the guest's recorded daemon to hold the image lock before kill (error %v)", err)
			}
			if _, err := command(ctx, "systemctl", "kill", "-s", "KILL", s.unit()); err != nil {
				return err
			}
			return eventually(t, func() bool { u, err := h.inspect(ctx, s); return err == nil && !u.active() })
		case "inspect":
			u, err := h.inspect(ctx, s)
			if err != nil {
				return err
			}
			for _, cm := range f.cm {
				r, err := f.decode(cm)
				if err != nil {
					return err
				}
				if r.description() != u.description {
					continue
				}
				addresses = append(addresses, r.Start.Daemon.Watcher.Address)
				t.Log(cm.Data["daemon.json"])
				return h.verifyExport(t, r.Start)
			}
			return errors.New("no record for this invocation")
		}
		return fmt.Errorf("unexpected action %s", action)
	}
}

func eventually(t *testing.T, ok func() bool) error {
	t.Helper()
	deadline := time.Now().Add(120 * time.Second)
	for !ok() {
		if *scratch == "" || time.Now().After(deadline) {
			return errors.New("condition not met")
		}
		time.Sleep(time.Second)
	}
	return nil
}

// The 28 expectations in scripts/microvm-spike/stop-proof/probe.sh. A direct
// judgement observes a live or frozen unit without asking it to stop.
func TestStopProof28(t *testing.T) {
	ctx := t.Context()
	f := setup(t, false)
	h, action := proofNode(t, f)
	d := &driver{k: f.kube, host: h}
	count := 0
	expect := func(ok bool, what string) {
		t.Helper()
		count++
		if !ok {
			t.Fatalf("%02d FAIL %s", count, what)
		}
		t.Logf("%02d PASS %s", count, what)
	}
	step := func(name string) {
		t.Helper()
		if err := action(name); err != nil {
			t.Fatal(name, err)
		}
	}
	_, err := d.NodePublishVolume(ctx, f.request)
	expect(err == nil, fmt.Sprintf("generation 1 starts (error %v)", err))
	r := f.read(t, 1)
	step("inspect")
	watched := func(w watcher) bool {
		ws, err := h.watchers(ctx, r.Start.Image)
		return err == nil && slices.Equal(ws, []watcher{w})
	}
	waitCount := func(n int) bool {
		return eventually(t, func() bool {
			ws, err := h.watchers(ctx, r.Start.Image)
			return err == nil && len(ws) == n
		}) == nil
	}
	gate := func(want *record) bool {
		// The gate reads only the serialized, bound record from the API.
		got := f.read(t, int(want.Start.Generation))
		return got.final() && got.Start.Runner == runner && got.Start.Pod.UID == podUID && got.Start.Node == f.node &&
			got.Start.PVCUID == pvcUID && got.Start.VolumeHandle == "handle" && got.Start.Image == want.Start.Image &&
			reflect.DeepEqual(got.Stop.Daemon, want.Start.Daemon)
	}
	judge := func() error {
		unlock, err := h.lock(r.Start)
		if err != nil {
			t.Fatal(err)
		}
		defer unlock()
		err = d.judge(ctx, r)
		t.Logf("judgement %+v", r.Stop)
		return err
	}
	retire := func() bool {
		return eventually(t, func() bool {
			_, err := d.NodeUnpublishVolume(ctx, f.unpublish())
			if err != nil && status.Code(err) != codes.Unavailable {
				t.Fatal(err)
			}
			return err == nil
		}) == nil
	}
	named := func(err error, words ...string) bool {
		if err == nil {
			return false
		}
		for _, w := range words {
			if !strings.Contains(err.Error(), w) {
				return false
			}
		}
		return true
	}
	expect(watched(*r.Start.Daemon.Watcher), "Ceph lists just the recorded watcher")
	expect(!gate(r), "no stop judgement yet")
	err = judge()
	expect(status.Code(err) == codes.Unavailable && r.Stop.Verdict == notStopped, "live daemon is NOT_STOPPED")
	expect(named(err, "unit ", "pid ", "ceph watcher"), "unit, PID and watcher named")
	expect(!gate(r), "gate refuses a live daemon")
	f.generation("2")
	_, err = d.NodePublishVolume(ctx, f.request)
	expect(status.Code(err) == codes.Unavailable, "second daemon refused")
	expect(named(err, "unit ", "ceph watcher"), "second start names unit and watcher")
	expect(action("duplicate") != nil, "systemd refuses the same unit name")
	expect(watched(*r.Start.Daemon.Watcher), "first watcher remains alone")
	_, err = f.get(ctx, "blk-"+runner+"-2")
	expect(errors.Is(err, missing), "no record for generation 2")
	step("freeze")
	expect(waitCount(0), "frozen daemon loses its watch")
	err = judge()
	expect(status.Code(err) == codes.Unavailable && r.Stop.Verdict == notStopped, "frozen daemon is NOT_STOPPED")
	expect(named(err, "freezer frozen", "pid ") && !named(err, "ceph watcher"), "node alone proves a holder")
	expect(!gate(r), "gate refuses a frozen daemon")
	step("thaw")
	expect(eventually(t, func() bool { return watched(*r.Start.Daemon.Watcher) }) == nil, "same client returns after thaw")
	f.request.VolumeId = "inline"
	expect(retire(), "generation 1 stops")
	expect(gate(r), "gate accepts generation 1")
	step("open")
	expect(waitCount(1), "remote client holds image")
	f.generation("2")
	_, err = d.NodePublishVolume(ctx, f.request)
	expect(status.Code(err) == codes.Unavailable, "generation 2 refused while held remotely")
	expect(named(err, "ceph watcher") && !named(err, "unit ") && !named(err, "process "), "only Ceph sees the remote client")
	step("close")
	if !waitCount(0) {
		t.Fatal("remote client did not close")
	}
	_, err = d.NodePublishVolume(ctx, f.request)
	expect(err == nil, fmt.Sprintf("generation 2 starts after release (error %v)", err))
	r = f.read(t, 2)
	step("inspect")
	step("guest")
	killed := time.Now()
	step("kill")
	err = judge()
	expect(status.Code(err) == codes.Unavailable && r.Stop.Verdict == notStopped, "killed daemon is NOT_STOPPED")
	expect(named(err, "ceph watcher") && len(r.Stop.Holders) == 1, "only the dead client's watch remains")
	step("expire")
	expect(retire(), "STOPPED after Ceph drops the dead watch")
	t.Logf("from kill request to STOPPED with no watcher or lock: %s", time.Since(killed))
	expect(gate(r), "gate accepts generation 2")
	if *scratch != "" {
		t.Log(f.cm[r.Start.name()].Data["daemon.json"])
	}
	expect(len(d.holders(ctx, r.Start)) == 0, "no unit, process, lock or watcher remains")
	expect(action("check") == nil, "no lingering blocklist entry for either client")
	if count != 28 {
		t.Fatal(count)
	}
}
