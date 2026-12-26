package main

import (
	"context"
	"errors"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func testHost(t *testing.T) *linuxHost {
	t.Helper()
	c, err := newCeph("orbit-proof", "192.0.2.1,192.0.2.2", "192.0.2.1,192.0.2.3")
	if err != nil {
		t.Fatal(err)
	}
	return &linuxHost{c, t.TempDir(), t.TempDir(), t.TempDir()}
}

func TestHostLocks(t *testing.T) {
	h := testHost(t)
	s := start{Runner: runner, Image: image{"kubernetes", "proof", "disk"}}
	unlock, err := h.lock(s)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = h.lock(start{Runner: podUID, Image: s.Image}); err == nil {
		t.Fatal("same image, different runner")
	}
	if _, err = h.lock(start{Runner: s.Runner, Image: image{"kubernetes", "proof", "other"}}); err == nil {
		t.Fatal("same runner, different image")
	}
	unlock()
	again, err := h.lock(s)
	if err != nil {
		t.Fatal(err)
	}
	again()
}

func TestUnit(t *testing.T) {
	h := testHost(t)
	h.root = socketRoot
	s := start{Runner: runner, Generation: 2, Image: image{"kubernetes", "proof", "disk"}}
	args := h.args(&record{Start: s, meta: metadata{identity: identity{UID: "uid"}}})
	for _, want := range []string{
		"--unit=orbit-blk-" + runner + ".service", "--description=Orbit storage uid", "--service-type=exec",
		"DynamicUser=yes", "NoNewPrivileges=yes", "SystemCallFilter=@system-service", "CapabilityBoundingSet=", "AmbientCapabilities=",
		"PrivateTmp=yes", "PrivateDevices=yes", "ProtectSystem=strict", "ProtectControlGroups=yes", "TasksMax=512", "MemoryMax=1G",
		"KillMode=control-group", "SendSIGKILL=yes", "Restart=no", "TimeoutStopSec=15",
		"IPAddressDeny=any", "IPAddressAllow=192.0.2.1 192.0.2.2 192.0.2.3",
		"LoadCredential=ceph-key:/etc/orbit-blk/ceph-key",
		"BindPaths=/var/lib/orbit-blk/" + runner + "/2:/run/orbit-export /var/lib/orbit-blk/" + runner + "/2.control:/run/orbit-control",
		"ReadWritePaths=/run/orbit-export /run/orbit-control",
		"secret,id=key0,file=/run/credentials/" + s.unit() + "/ceph-key,format=base64",
		"socket,id=qmp,path=/run/orbit-control/qmp.sock,server=on,wait=off", "chardev=qmp,mode=control",
	} {
		if !slices.Contains(args, want) {
			t.Errorf("unit missing %s", want)
		}
	}
	if slices.Contains(args, "--blockdev") || slices.Contains(args, "--export") {
		t.Fatal("the initial unit can open an image before its identity is recorded")
	}
	credentials := "/run/credentials/" + s.unit()
	wantOptions := map[string]any{
		"driver": "rbd", "node-name": "vol0", "pool": "kubernetes", "namespace": "proof", "image": "disk",
		"user": "orbit-proof", "key-secret": "key0", "auth-client-required": []string{"cephx"},
		"server":  []map[string]string{{"host": "192.0.2.1", "port": "3300"}, {"host": "192.0.2.2", "port": "3300"}},
		"discard": "unmap", "cache": map[string]any{"direct": false}, "conf": credentials + "/ceph-conf",
	}
	if options := h.blockdevOptions(s.Image, credentials); !reflect.DeepEqual(options, wantOptions) {
		t.Errorf("QMP blockdev options:\n%#v\nwant:\n%#v", options, wantOptions)
	}
	withoutNamespace := h.blockdevOptions(image{"kubernetes", "", "disk"}, "/cred")
	if _, present := withoutNamespace["namespace"]; present {
		t.Fatal("unexpected namespace")
	}
	data, err := os.ReadFile("../../scripts/microvm-spike/host/qsd-librbd.conf")
	if err != nil {
		t.Fatal(err)
	}
	conf := ""
	for line := range strings.Lines(string(data)) {
		if !strings.HasPrefix(line, "#") && strings.TrimSpace(line) != "" {
			conf += strings.TrimSpace(line) + `\n`
		}
	}
	if !slices.Contains(args, "SetCredential=ceph-conf:"+conf) {
		t.Fatal("flush policy differs from spike")
	}
	for _, bad := range []string{"", "0.0.0.0", "::", "192.0.2.0/24", "example.com", "localhost", "127.0.0.1", "192.0.2.1,", "::ffff:127.0.0.1", "192.0.2.2 -p User=root"} {
		if _, err := newCeph("id", bad, "192.0.2.1"); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestHostProcesses(t *testing.T) {
	h := testHost(t)
	s := start{Image: image{"kubernetes", "proof", "disk"}, Daemon: &daemon{PID: 12, StartedAt: time.Unix(1700000001, 230000000).UTC()}}
	for _, cmd := range []string{
		"qemu-storage-daemon\x00--blockdev\x00" + h.blockdev(s.Image, "/cred"),
		"qemu-storage-daemon\x00--blockdev=image=disk,driver=rbd,pool=kubernetes,namespace=proof",
		`{"driver":"rbd","pool":"kubernetes","namespace":"proof","image":"disk"}`,
		"rbd-nbd\x00map\x00kubernetes/proof/disk",
	} {
		if !serves([]byte(cmd), s.Image) || serves([]byte(cmd), image{"kubernetes", "other", "disk"}) || serves([]byte(cmd+"-other"), image{"kubernetes", "proof", "dis"}) {
			t.Errorf("wrong match for %s", cmd)
		}
	}
	write := func(path, v string) {
		t.Helper()
		if err := os.WriteFile(h.proc+"/"+path, []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(h.proc+"/12", 0700); err != nil {
		t.Fatal(err)
	}
	write("stat", "cpu 0 0\nbtime 1700000000\n")
	write("12/stat", "12 (qsd ) alive) S "+strings.Repeat("0 ", 18)+"123 0")
	write("12/cmdline", "qsd\x00"+h.blockdev(s.Image, "/cred"))
	if got := h.processes(s); len(got) != 2 {
		t.Fatal(got)
	}
	write("12/stat", "12 (new) S "+strings.Repeat("0 ", 18)+"124 0")
	write("12/cmdline", "unrelated")
	if got := h.processes(s); len(got) != 0 {
		t.Fatal("reused PID", got)
	}
	write("12/stat", "invalid")
	if got := h.processes(s); len(got) == 0 {
		t.Fatal("unreadable PID was ignored")
	}
	h.proc += "/absent"
	if got := h.processes(s); len(got) == 0 {
		t.Fatal("unreadable proc was ignored")
	}
}

func TestCeph(t *testing.T) {
	for _, id := range []string{"", "admin", "client.admin", "id,user=admin"} {
		if _, err := newCeph(id, "192.0.2.1", "192.0.2.2"); err == nil {
			t.Fatalf("accepted invalid client %q", id)
		}
	}
	h := testHost(t)
	i := image{"kubernetes", "proof", "disk"}
	want := watcher{"192.0.2.10:0/18446744069414584321", "18446744069414584321"}
	result := `{"watchers":[{"address":"192.0.2.10:0/18446744069414584321","cookie":4444}]}`
	var call []string
	h.run = func(ctx context.Context, bin string, args ...string) ([]byte, error) {
		call = append([]string{bin}, args...)
		return []byte(result), nil
	}
	ws, err := h.watchers(t.Context(), i)
	if err != nil || !slices.Equal(ws, []watcher{want}) || call[0] != "rbd" || !slices.Contains(call, "kubernetes/proof/disk") {
		t.Fatal(ws, call, err)
	}
	if err = h.blocklist(t.Context(), want); err != nil || call[0] != "ceph" || strings.Join(call[len(call)-5:], " ") != "osd blocklist add "+want.Address+" 60" {
		t.Fatal(call, err)
	}
	if err = h.blocklist(t.Context(), watcher{want.Address, "1"}); err == nil {
		t.Fatal("ignored mismatched nonce")
	}
	for _, bad := range []string{`{}`, `{"watchers":null}`, `{"watchers":[{}]}`, `{"watchers":[{"address":"192.0.2.1:0"}]}`, `{"watchers":[{"address":"192.0.2.1:0/0"}]}`, `[]`, "garbage"} {
		result = bad
		if _, err = h.watchers(t.Context(), i); err == nil {
			t.Errorf("invalid status passed: %s", result)
		}
	}
	result = `{"watchers":[]}`
	if ws, err = h.watchers(t.Context(), i); err != nil || len(ws) > 0 {
		t.Fatal(ws, err)
	}
	h.run = func(context.Context, string, ...string) ([]byte, error) { return nil, errors.New("down") }
	if _, err = h.watchers(t.Context(), i); err == nil {
		t.Fatal("Ceph error ignored")
	}
}

func TestStaleLock(t *testing.T) {
	h := testHost(t)
	s := start{Image: image{"kubernetes", "proof", "disk"}, Daemon: &daemon{Watcher: &localWatch}}
	var calls []string
	var locks string
	h.run = func(ctx context.Context, bin string, args ...string) ([]byte, error) {
		calls = append(calls, bin+" "+strings.Join(args[8:], " "))
		return []byte(locks), nil
	}
	locks = "[]"
	if err := h.checkLocks(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	own := `{"id":"auto 44","locker":"client.123","address":"` + localWatch.Address + `"}`
	for _, bad := range []string{"null", "{}", "[{}]", "[" + own + "," + own + "]", strings.Replace("["+own+"]", "auto 44", "manual", 1), strings.Replace("["+own+"]", localWatch.Address, remoteWatch.Address, 1)} {
		locks = bad
		calls = nil
		if err := h.checkLocks(t.Context(), s); err == nil || len(calls) != 1 {
			t.Fatal("touched a foreign lock", bad, calls)
		}
	}
	locks = "[" + own + "]"
	calls = nil
	if err := h.checkLocks(t.Context(), start{Image: s.Image}); err == nil || len(calls) != 1 {
		t.Fatal("publish broke an unidentified lock")
	}
	calls = nil
	err := h.checkLocks(t.Context(), s)
	if err == nil || !slices.Equal(calls, []string{
		"rbd lock ls kubernetes/proof/disk --format json",
		"ceph osd blocklist add " + localWatch.Address + " 60",
		"rbd --rbd-blocklist-expire-seconds=60 lock rm kubernetes/proof/disk auto 44 client.123",
	}) {
		t.Fatal(calls, err)
	}
}

func TestUnitCgroup(t *testing.T) {
	h := testHost(t)
	s := start{Runner: runner}
	h.run = func(context.Context, string, ...string) ([]byte, error) {
		return []byte("ActiveState=failed\nMainPID=0\nControlGroup=/system.slice/orbit-blk-test.service\n"), nil
	}
	dir := h.cgroups + "/system.slice/orbit-blk-test.service"
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir+"/cgroup.procs", []byte("123\n456\n"), 0600); err != nil {
		t.Fatal(err)
	}
	u, err := h.inspect(t.Context(), s)
	if err != nil || !reflect.DeepEqual(u.cgroupPIDs, []int{123, 456}) {
		t.Fatalf("unit cgroup: %+v, %v", u, err)
	}
	if err = os.WriteFile(dir+"/cgroup.procs", nil, 0600); err != nil {
		t.Fatal(err)
	}
	if u, err = h.inspect(t.Context(), s); err != nil || len(u.cgroupPIDs) != 0 {
		t.Fatalf("empty unit cgroup: %+v, %v", u, err)
	}
	if err = os.Remove(dir + "/cgroup.procs"); err != nil {
		t.Fatal(err)
	}
	if u, err = h.inspect(t.Context(), s); err != nil || len(u.cgroupPIDs) != 0 {
		t.Fatalf("removed unit cgroup: %+v, %v", u, err)
	}
	h.run = func(context.Context, string, ...string) ([]byte, error) {
		return []byte("ActiveState=inactive\nMainPID=0\nControlGroup=/../escape\n"), nil
	}
	if _, err = h.inspect(t.Context(), s); err == nil {
		t.Fatal("an escaping cgroup path was accepted")
	}
}
