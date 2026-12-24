//go:build !windows

package macchannel

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"orbit/vm-init/internal/macvm"
)

func TestEveryRouteNeedsTheToken(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.create(row1)
	before := len(r.d.calls)
	for _, req := range [][2]string{{"GET", "/v1/info"}, {"GET", "/v1/machines"}, {"PUT", "/v1/machines/ms-" + row2}, {"GET", "/v1/machines/ms-" + row1},
		{"DELETE", "/v1/machines/ms-" + row1 + "?uid=" + row1}, {"GET", "/v1/machines/ms-" + row1 + "/exec?command=status"},
		{"POST", "/v1/images/" + digest1 + "/bake"}, {"GET", "/nothing/here"}} {
		for _, bearer := range []string{"", "wrong", token + "x", token[:len(token)-1], strings.ToUpper(token)} {
			if status, code, _ := r.call(bearer, req[0], req[1], ""); status != 401 || code != "UNAUTHENTICATED" {
				t.Errorf("%s %s with %q: %d %s", req[0], req[1], bearer, status, code)
			}
		}
	}
	for _, header := range []string{"Basic " + token, token, "Bearer  " + token} {
		req, _ := http.NewRequest("GET", r.url+"/v1/info", nil)
		req.Header.Set("Authorization", header)
		if resp, err := r.client.Do(req); err != nil || resp.StatusCode != 401 {
			t.Errorf("%q: %v, %v", header, resp.StatusCode, err)
		}
	}
	if len(r.d.calls) != before || len(r.d.execs) != 0 {
		t.Errorf("a request without the token reached the driver: %v, %v", r.d.calls[before:], r.d.execs)
	}
	if strings.Contains(r.log.String(), token) || strings.Contains(r.log.String(), operatorToken) {
		t.Error("a token is in the log")
	}
}

func TestOnlyTheOperatorBakes(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.want(403, "OPERATOR_ONLY", "POST", "/v1/images/"+digest1+"/bake", "")
	if status, _, _ := r.call(operatorToken, "GET", "/v1/info", ""); status != 200 {
		t.Errorf("the operator reads info: %d", status)
	}
	if _, err := NewServer(r.c, token, token, log.Default()); err == nil {
		t.Error("one token for both was taken")
	}
	s, err := NewServer(r.c, token, "", log.Default())
	if err != nil || s.operator != nil {
		t.Fatalf("without an operator: %v", err)
	}
	empty, _ := http.NewRequest("GET", "/", nil)
	empty.Header.Set("Authorization", "Bearer ")
	if _, err := s.authorize(empty); err == nil {
		t.Error("an empty token was taken where no operator is configured")
	}
}

func TestRoutesMethodsAndParametersAreRefused(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	name := "/v1/machines/ms-" + row1
	for _, tc := range []struct {
		status       int
		code         string
		method, path string
		body         string
	}{
		{404, "NOT_FOUND", "GET", "/", ""},
		{404, "NOT_FOUND", "GET", "/info", ""},
		{404, "NOT_FOUND", "GET", "/v1/machines/", ""},
		{404, "NOT_FOUND", "GET", "/v1/machines/..%2f..%2fetc", ""},
		{404, "NOT_FOUND", "GET", name + "/shell", ""},
		{404, "NOT_FOUND", "GET", name, ""},
		{404, "NOT_FOUND", "GET", "/v1/machines/orbit-spike-1", ""}, // a VM, and not a machine of this channel
		{404, "NOT_FOUND", "DELETE", "/v1/machines/orbit-spike-1?uid=" + row1, ""},
		{404, "NOT_FOUND", "DELETE", name + "?uid=" + row1, ""},
		{404, "NOT_FOUND", "GET", name + "/exec?command=status", ""},
		{405, "METHOD_REFUSED", "POST", "/v1/info", ""},
		{405, "METHOD_REFUSED", "POST", name, ""},
		{405, "METHOD_REFUSED", "POST", name + "/exec", ""},
		{405, "METHOD_REFUSED", "GET", "/v1/images/" + digest1 + "/bake", ""},
		{400, "PARAMETER_REFUSED", "GET", "/v1/info?verbose=1", ""},
		{400, "PARAMETER_REFUSED", "GET", name + "?uid=" + row1, ""},
		{400, "PARAMETER_REFUSED", "PUT", name + "?force=true", body(row1, "macos26-dev")},
		{400, "PARAMETER_REFUSED", "DELETE", name, ""},
		{400, "PARAMETER_REFUSED", "DELETE", name + "?uid=x", ""},
		{400, "PARAMETER_REFUSED", "DELETE", name + "?uid=" + row1 + "&uid=" + row2, ""},
		{400, "PARAMETER_REFUSED", "GET", "/v1/info?%zz", ""},
		{400, "BODY_REFUSED", "GET", "/v1/info", "{}"},
		{400, "BODY_REFUSED", "DELETE", name + "?uid=" + row1, "{}"},
		{400, "BODY_REFUSED", "PUT", name, ""},
		{400, "BODY_REFUSED", "PUT", name, "[]"},
		{400, "BODY_REFUSED", "PUT", name, "null"},
		{413, "BODY_REFUSED", "PUT", name, `{"uid":"` + strings.Repeat("x", maxBody) + `"}`},
	} {
		r.want(tc.status, tc.code, tc.method, tc.path, tc.body)
	}
}

func TestACreateNamesIdentitiesOnly(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	name := "/v1/machines/ms-" + row1
	for _, extra := range []string{"image", "clean", "vm", "argv", "command", "cpus", "memoryBytes", "disk", "dir", "network", "netFilter", "env", "tart", "user"} {
		b := `{"uid":"` + row1 + `","profile":"macos26-dev","` + extra + `":"x"}`
		if v := r.want(400, "PARAMETER_REFUSED", "PUT", name, b); !strings.Contains(v["message"].(string), `"`+extra+`"`) {
			t.Errorf("%s is not named: %v", extra, v["message"])
		}
	}
	r.want(400, "PARAMETER_REFUSED", "PUT", name, `{"uid":7,"profile":"macos26-dev"}`)
	r.want(400, "PARAMETER_REFUSED", "PUT", name, `{"profile":"macos26-dev"}`)
	r.want(400, "PARAMETER_REFUSED", "PUT", name, body(strings.ToUpper("aaaaaaaa")+row1[8:], "macos26-dev"))
	r.want(400, "PARAMETER_REFUSED", "PUT", name, body(row1+"\n", "macos26-dev"))
	r.want(400, "PROFILE_UNKNOWN", "PUT", name, body(row1, "macos27-dev"))
	r.want(400, "PROFILE_UNKNOWN", "PUT", name, body(row1, ""))
	for _, other := range []string{"ms-" + row2, "orbit-spike-1", "orbit-dev-a", "--help", row1} {
		r.want(400, "NAME_REFUSED", "PUT", "/v1/machines/"+other, body(row1, "macos26-dev"))
	}
	if len(r.d.calls) != 0 {
		t.Errorf("a refused create reached the driver: %v", r.d.calls)
	}
}

func TestAMachinesLife(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	name := "/v1/machines/ms-" + row1
	r.create(row1)
	if v := r.want(200, "", "PUT", name, body(row1, "macos26-dev")); v["phase"] != "ready" {
		t.Errorf("the same create again: %v", v)
	}
	r.want(409, "MACHINE_CONFLICT", "PUT", name, body(row1, "unbaked"))
	v := r.want(200, "", "GET", name, "")
	if v["name"] != "ms-"+row1 || v["uid"] != row1 || v["image"] != digest1 || v["profile"] != "macos26-dev" || v["startedAt"] == "" || v["ready"] != true {
		t.Errorf("the machine: %v", v)
	}
	list := r.want(200, "", "GET", "/v1/machines", "")
	if all := list["machines"].([]any); list["instanceId"] != "test-mac" || len(all) != 1 || all[0].(map[string]any)["name"] != "ms-"+row1 {
		t.Errorf("the list: %v", list)
	}
	r.want(409, "UID_MISMATCH", "DELETE", name+"?uid="+row2, "")
	r.want(204, "", "DELETE", name+"?uid="+row1, "")
	r.want(404, "NOT_FOUND", "GET", name, "")
	if n := slices.Index(r.d.calls, "clone orbit-dev-a ms-"+row1); n != 0 || r.d.has("ms-"+row1) || !r.d.has("orbit-spike-1") || !r.d.has("orbit-dev-a") {
		t.Errorf("calls %v, bundles %v", r.d.calls, r.d.bundles)
	}
}

func TestTheMachineLimit(t *testing.T) {
	t.Parallel()
	for _, most := range []int{1, 2} {
		r := newRig(t, most)
		rows := []string{row1, row2, row3}
		for _, row := range rows[:most] {
			r.create(row)
		}
		over := rows[most]
		r.want(429, "MACHINE_LIMIT", "PUT", "/v1/machines/ms-"+over, body(over, "macos26-dev"))
		if r.d.has("ms-" + over) {
			t.Error("a machine over the limit was cloned")
		}
		// Each slot restores its own clean state, and a slot that was left is used again.
		r.want(204, "", "DELETE", "/v1/machines/ms-"+row1+"?uid="+row1, "")
		r.create(over)
		if !slices.Contains(r.d.calls, "clone orbit-dev-a ms-"+over) || most == 2 && !slices.Contains(r.d.calls, "clone orbit-dev-b ms-"+row2) {
			t.Errorf("at most %d: %v", most, r.d.calls)
		}
	}
}

func TestTheLimitHoldsForCreatesAtOnce(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	gate := make(chan struct{})
	r.d.gate = gate
	first := make(chan struct{})
	go func() {
		defer close(first)
		r.want(201, "", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	}()
	eventually(t, "the create runs", func() bool { return r.d.has("ms-" + row1) })
	if v := r.want(200, "", "GET", "/v1/machines/ms-"+row1, ""); v["phase"] != "starting" || v["ready"] != false {
		t.Errorf("while it starts: %v", v)
	}
	r.want(429, "MACHINE_LIMIT", "PUT", "/v1/machines/ms-"+row2, body(row2, "macos26-dev"))
	r.want(409, "MACHINE_NOT_READY", "GET", "/v1/machines/ms-"+row1+"/exec?command=status", "")
	close(gate)
	<-first
}

func TestRefusalsOfTheMac(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.want(412, "IMAGE_NOT_BAKED", "PUT", "/v1/machines/ms-"+row1, body(row1, "unbaked"))

	r.set(func() { r.locked = true })
	r.want(409, "CONSOLE_LOCKED", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	if in := r.want(200, "", "GET", "/v1/info", ""); in["consoleLocked"] != true {
		t.Errorf("info while locked: %v", in)
	}
	r.set(func() { r.locked, r.free = false, 9 })
	r.want(503, "DISK_FULL", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	r.set(func() { r.free = 100 })
	if len(r.d.calls) != 0 {
		t.Errorf("a refused create reached the driver: %v", r.d.calls)
	}

	// A record of another image, and a clean state whose file is gone, are not baked either.
	good, _ := r.c.readRecord("orbit-dev-a")
	stale := good
	stale.Digest = digest2
	_ = r.c.writeRecord("orbit-dev-a", stale)
	r.want(412, "IMAGE_NOT_BAKED", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	_ = r.c.writeRecord("orbit-dev-a", good)
	r.d.set(func() { r.d.bundles["orbit-dev-a"] = false })
	r.want(412, "IMAGE_NOT_BAKED", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	r.d.set(func() { r.d.bundles["orbit-dev-a"] = true })

	// The guest is not the one that was saved: nothing is left, and the slot is free.
	wrong := good
	wrong.Instance = "another"
	_ = r.c.writeRecord("orbit-dev-a", wrong)
	r.want(502, "RESTORE_FAILED", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	r.want(404, "NOT_FOUND", "GET", "/v1/machines/ms-"+row1, "")
	if r.d.has("ms-" + row1) {
		t.Error("a failed create left its VM")
	}
	_ = r.c.writeRecord("orbit-dev-a", good)
	r.create(row1)
}

func TestAMachineThatEndsSaysWhy(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	name := "/v1/machines/ms-" + row1
	r.create(row1)
	r.d.set(func() { r.d.running["ms-"+row1].exit(macvm.HelperExit) })
	var v map[string]any
	eventually(t, "it is failed", func() bool { v = r.want(200, "", "GET", name, ""); return v["phase"] == "failed" })
	if f := v["failure"].(map[string]any); f["reason"] != "HELPER_EXIT" || v["ready"] != false {
		t.Errorf("after the filter's end: %v", v)
	}
	r.want(409, "MACHINE_NOT_READY", "GET", name+"/exec?command=status", "")
	if v := r.want(200, "", "PUT", name, body(row1, "macos26-dev")); v["phase"] != "failed" {
		t.Errorf("a machine that ended was made again: %v", v)
	}
	r.create(row2) // it holds no slot
	r.want(204, "", "DELETE", name+"?uid="+row1, "")
	r.want(404, "NOT_FOUND", "GET", name, "")
}

func TestADeleteEndsACreate(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	gate := make(chan struct{})
	r.d.gate = gate
	created := make(chan struct{})
	go func() {
		defer close(created)
		r.want(409, "MACHINE_DELETED", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	}()
	eventually(t, "the create runs", func() bool { return r.d.has("ms-" + row1) })
	// The guest starts once the delete has given the create up.
	r.c.mu.Lock()
	m := r.c.machines["ms-"+row1]
	cancel := m.cancel
	m.cancel = func() { cancel(); close(gate) }
	r.c.mu.Unlock()
	deleted := make(chan struct{})
	go func() {
		defer close(deleted)
		r.want(204, "", "DELETE", "/v1/machines/ms-"+row1+"?uid="+row1, "")
	}()
	<-created
	<-deleted
	if r.d.has("ms-" + row1) {
		t.Error("the VM is still there")
	}
}

func TestACreateOutlivesItsCaller(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	gate := make(chan struct{})
	r.d.gate = gate
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "PUT", r.url+"/v1/machines/ms-"+row1, strings.NewReader(body(row1, "macos26-dev")))
	req.Header.Set("Authorization", "Bearer "+token)
	left := make(chan struct{})
	go func() { defer close(left); _, _ = r.client.Do(req) }()
	eventually(t, "the create runs", func() bool { return r.d.has("ms-" + row1) })
	cancel()
	<-left
	close(gate)
	if v := r.want(200, "", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev")); v["phase"] != "ready" {
		t.Errorf("asked again: %v", v)
	}
}

func TestARestartedChannelRemovesItsOwnVMsFirst(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	theirs := []string{"orbit-spike-1", "orbit-dev-a", "ms-notes", "xms-" + row2, "ms-" + row2 + "-old", "orbit-bake-manual"}
	for _, vm := range append(theirs, "ms-"+row2, "orbit-bake-0123456789ab", "orbit-new-a") {
		r.d.bundles[vm] = true
	}
	// orbit-new-a: a bake that did not end.
	if err := r.c.writeRecord("orbit-new-a", record{Digest: digest2, Profile: "unbaked"}); err != nil {
		t.Fatal(err)
	}
	if err := r.c.Start(); err != nil {
		t.Fatal(err)
	}
	for _, vm := range []string{"ms-" + row2, "orbit-bake-0123456789ab", "orbit-new-a"} {
		if r.d.has(vm) || !slices.Contains(r.d.calls, "stop "+vm) {
			t.Errorf("%s was not stopped and deleted: %v", vm, r.d.calls)
		}
	}
	for _, vm := range theirs {
		if !r.d.has(vm) || slices.Contains(r.d.calls, "stop "+vm) {
			t.Errorf("%s is not the channel's, and was touched: %v", vm, r.d.calls)
		}
	}
}

func TestAVMThatStaysHoldsItsSlot(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.d.set(func() { r.d.bundles["ms-"+row2], r.d.stuck = true, true })
	if err := r.c.Start(); err != nil {
		t.Fatal(err)
	}
	r.want(429, "MACHINE_LIMIT", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	r.d.set(func() { r.d.stuck = false })
	r.create(row1)

	r.d.set(func() { r.d.stuck = true })
	r.want(502, "VM_NOT_REMOVED", "DELETE", "/v1/machines/ms-"+row1+"?uid="+row1, "")
	r.want(429, "MACHINE_LIMIT", "PUT", "/v1/machines/ms-"+row2, body(row2, "macos26-dev"))
	r.d.set(func() { r.d.stuck = false })
	r.want(204, "", "DELETE", "/v1/machines/ms-"+row1+"?uid="+row1, "")
}

// The VM of a create that was given up is as much the delete's to answer for as a ready machine's.
func TestADeleteSaysWhenACreatesVMStays(t *testing.T) {
	t.Parallel()
	for _, stay := range []func(d *fakeDriver, on bool){
		func(d *fakeDriver, on bool) { d.set(func() { d.stuck = on }) },
		func(d *fakeDriver, on bool) { d.set(func() { d.kept = on }) },
	} {
		r := newRig(t, 1)
		gate := make(chan struct{})
		r.d.gate = gate
		created := make(chan struct{})
		go func() {
			defer close(created)
			r.want(409, "MACHINE_DELETED", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
		}()
		eventually(t, "the create runs", func() bool { return r.d.has("ms-" + row1) })
		stay(r.d, true)
		r.c.mu.Lock()
		m := r.c.machines["ms-"+row1]
		cancel := m.cancel
		m.cancel = func() { cancel(); close(gate) }
		r.c.mu.Unlock()
		del := "/v1/machines/ms-" + row1 + "?uid=" + row1
		r.want(502, "VM_NOT_REMOVED", "DELETE", del, "")
		<-created
		r.want(502, "VM_NOT_REMOVED", "DELETE", del, "") // the machine is gone by now, its VM is not
		r.want(429, "MACHINE_LIMIT", "PUT", "/v1/machines/ms-"+row2, body(row2, "macos26-dev"))
		stay(r.d, false)
		r.want(204, "", "DELETE", del, "")
		if r.d.has("ms-" + row1) {
			t.Error("the VM is still there")
		}
		r.want(404, "NOT_FOUND", "DELETE", del, "")
	}
}

func TestAMachineWhoseVMStaysKeepsItsCleanState(t *testing.T) {
	t.Parallel()
	r := newRig(t, 2)
	r.create(row1)
	r.d.set(func() { r.d.kept = true })
	r.want(502, "VM_NOT_REMOVED", "DELETE", "/v1/machines/ms-"+row1+"?uid="+row1, "")
	r.create(row2)
	r.d.set(func() {
		if !slices.Contains(r.d.calls, "clone orbit-dev-b ms-"+row2) {
			t.Errorf("not in the other slot: %v", r.d.calls)
		}
	})
}

func TestStopTakesEveryMachine(t *testing.T) {
	t.Parallel()
	r := newRig(t, 2)
	r.create(row1)
	gate := make(chan struct{})
	r.d.set(func() { r.d.gate = gate })
	created := make(chan struct{})
	go func() {
		defer close(created)
		r.want(409, "MACHINE_DELETED", "PUT", "/v1/machines/ms-"+row2, body(row2, "macos26-dev"))
	}()
	eventually(t, "the second create runs", func() bool { return r.d.has("ms-" + row2) })
	go func() { <-r.c.life.Done(); close(gate) }()
	r.c.Stop(context.Background())
	<-created
	if r.d.has("ms-"+row1) || r.d.has("ms-"+row2) || len(r.d.running) != 0 {
		t.Errorf("left: %v", r.d.bundles)
	}
	r.want(503, "STOPPING", "PUT", "/v1/machines/ms-"+row3, body(row3, "macos26-dev"))
}

func TestInfo(t *testing.T) {
	t.Parallel()
	r := newRig(t, 2)
	in := r.want(200, "", "GET", "/v1/info", "")
	host := in["host"].(map[string]any)
	if in["instanceId"] != "test-mac" || in["maxMachines"] != 2.0 || in["consoleLocked"] != false || in["minFreeBytes"] != 10.0 || host["freeBytes"] != 100.0 || host["cpus"] == 0.0 {
		t.Errorf("info: %v", in)
	}
	images := in["images"].([]any)
	dev, unbaked := images[0].(map[string]any), images[1].(map[string]any)
	if dev["digest"] != digest1 || dev["baked"] != true || dev["clean"].([]any)[1].(map[string]any)["bakedAt"] == nil || unbaked["baked"] != false {
		t.Errorf("images: %v", images)
	}
	r.d.set(func() { r.d.bundles["orbit-dev-b"] = false })
	if in := r.c.Images()[0]; in.Baked || !in.Clean[0].Present || in.Clean[1].Present {
		t.Errorf("with one state gone: %+v", in)
	}
	makeHost := r.c.newHost
	r.c.newHost = func(p string, c macvm.Clean) *macvm.Host {
		h := makeHost(p, c)
		h.ConsoleLocked = func(context.Context) (bool, error) { return false, io.ErrUnexpectedEOF }
		return h
	}
	if in := r.want(200, "", "GET", "/v1/info", ""); in["consoleLocked"] != nil {
		t.Errorf("a console nobody could check: %v", in["consoleLocked"])
	}
}

func TestBakeIsRefused(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	bake := func(status int, want, digest string) {
		t.Helper()
		if got, code, v := r.call(operatorToken, "POST", "/v1/images/"+digest+"/bake", ""); got != status || code != want {
			t.Errorf("bake %s: %d %s, want %d %s (%v)", digest, got, code, status, want, v)
		}
	}
	bake(404, "IMAGE_UNKNOWN", "sha256:"+strings.Repeat("0", 64))
	r.create(row1)
	bake(409, "MACHINES_RUNNING", digest2)
	r.want(204, "", "DELETE", "/v1/machines/ms-"+row1+"?uid="+row1, "")
	r.set(func() { r.locked = true })
	bake(409, "CONSOLE_LOCKED", digest2)
	r.set(func() { r.locked = false })
	r.d.set(func() { r.d.bundles["orbit-new-a"] = true })
	bake(409, "NOT_MANAGED", digest2)
	if !r.d.has("orbit-new-a") {
		t.Error("a VM that is not the channel's was removed")
	}
	r.d.set(func() { delete(r.d.bundles, "orbit-new-a"); r.d.pulling = make(chan struct{}) })
	bake(202, "", digest2)
	bake(409, "BAKE_IN_PROGRESS", digest1)
	r.want(409, "BAKE_IN_PROGRESS", "PUT", "/v1/machines/ms-"+row1, body(row1, "macos26-dev"))
	if b := r.c.Images()[1].Bake; b == nil || !b.Running {
		t.Errorf("info while it bakes: %+v", b)
	}
	// The disk's floor ends the fetch.
	r.set(func() { r.free = 9 })
	eventually(t, "the bake ends", func() bool { return !r.c.Images()[1].Bake.Running })
	if b := r.c.Images()[1].Bake; !strings.Contains(b.Error, "9 bytes of disk free") {
		t.Errorf("at the floor: %+v", b)
	}
}

func TestBakeReplacesTheCleanStateOfEverySlot(t *testing.T) {
	t.Parallel()
	r := newRig(t, 2)
	old, _ := r.c.readRecord("orbit-dev-a")
	if status, code, _ := r.call(operatorToken, "POST", "/v1/images/"+digest1+"/bake", ""); status != 202 {
		t.Fatal(status, code)
	}
	eventually(t, "the bake ends", func() bool { return !r.c.Images()[0].Bake.Running })
	im := r.c.Images()[0]
	if im.Bake.Error != "" || !im.Baked || !im.Clean[0].BakedAt.After(old.BakedAt) {
		t.Fatalf("after the bake: %+v, %+v", im, im.Bake)
	}
	image := "orbit-bake-" + strings.Repeat("a1", 6)
	for _, call := range []string{"pull 10.66.0.3:30500/orbit/macos26-dev@" + digest1 + " " + image + " false", "delete orbit-dev-a",
		"clone " + image + " orbit-dev-a", "delete orbit-dev-b", "clone " + image + " orbit-dev-b", "delete " + image} {
		if !slices.Contains(r.d.calls, call) {
			t.Errorf("no %q in %q", call, r.d.calls)
		}
	}
	r.create(row1)
}

func TestPeersAreClosedBeforeTheyAreRead(t *testing.T) {
	t.Parallel()
	for allowed, served := range map[string]bool{"127.0.0.1": true, "10.66.0.1": false} {
		l, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		var said syncBuffer
		server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })}
		go func() { _ = server.Serve(Peers(l, []string{allowed}, log.New(&said, "", 0))) }()
		conn, err := net.Dial("tcp4", l.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		if served {
			_, _ = conn.Write([]byte("GET / HTTP/1.0\r\n\r\n"))
		}
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		got, _ := io.ReadAll(conn)
		if served != bytes.Contains(got, []byte("204")) || served == strings.Contains(said.String(), "refused a connection from 127.0.0.1") {
			t.Errorf("allowed %s: %q, log %q", allowed, got, said.String())
		}
		conn.Close()
		server.Close()
	}
}

func TestTheExampleConfiguration(t *testing.T) {
	t.Parallel()
	if _, err := LoadConfig("../../../../deploy/managed-runner/mac-channel/channel.example.json"); err != nil {
		t.Fatal(err)
	}
}

func TestConfigurationProblems(t *testing.T) {
	t.Parallel()
	profile := func(change func(*Image)) func(*Config) {
		return func(c *Config) {
			im := c.Profiles["macos26-dev"]
			im.Clean = slices.Clone(im.Clean)
			change(&im)
			c.Profiles["macos26-dev"] = im
		}
	}
	for want, change := range map[string]func(*Config){
		"schemaVersion":                       func(c *Config) { c.SchemaVersion = 2 },
		"instanceId":                          func(c *Config) { c.InstanceID = "Has Spaces" },
		"at most two macOS guests":            func(c *Config) { c.MaxMachines = 3 },
		"maxMachines must be 1 or 2":          func(c *Config) { c.MaxMachines = 0 },
		"minFreeBytes":                        func(c *Config) { c.MinFreeBytes = 0 },
		"tokenFile must be an absolute path":  func(c *Config) { c.TokenFile = "token" },
		"tls.keyFile must be an absolute":     func(c *Config) { c.TLS = &TLS{CertFile: "/c"} },
		"network must name":                   func(c *Config) { c.Network.Blocked = nil },
		`listen.host "0.0.0.0" is refused`:    func(c *Config) { c.Listen = Listen{"0.0.0.0", 7400, []string{"10.66.0.1"}} },
		`listen.host "203.0.113.7"`:           func(c *Config) { c.Listen = Listen{"203.0.113.7", 7400, []string{"10.66.0.1"}} },
		`listen.host "172.32.0.1"`:            func(c *Config) { c.Listen = Listen{"172.32.0.1", 7400, []string{"10.66.0.1"}} },
		`listen.host "::"`:                    func(c *Config) { c.Listen = Listen{"::", 7400, []string{"10.66.0.1"}} },
		"listen.allowPeers is required":       func(c *Config) { c.Listen = Listen{"10.66.0.5", 7400, nil} },
		`"10.66.0.0/24" is refused`:           func(c *Config) { c.Listen = Listen{"10.66.0.5", 7400, []string{"10.66.0.0/24"}} },
		`"1.1.1.1" is refused`:                func(c *Config) { c.Listen = Listen{"10.66.0.5", 7400, []string{"10.66.0.1", "1.1.1.1"}} },
		"listen.port":                         func(c *Config) { c.Listen.Port = 0 },
		"at least one profile":                func(c *Config) { c.Profiles = nil },
		"digest must be sha256":               profile(func(im *Image) { im.Digest = "latest" }),
		"have the same digest":                profile(func(im *Image) { im.Digest = digest2 }),
		"repository must be host":             profile(func(im *Image) { im.Repository = "10.66.0.3:30500/../x" }),
		"without a tag or a digest":           profile(func(im *Image) { im.Repository += ":latest" }),
		"one clean state for each of the 1":   profile(func(im *Image) { im.Clean = nil }),
		`"ms-` + row1 + `" must be orbit-`:    profile(func(im *Image) { im.Clean[0] = "ms-" + row1 }),
		`"orbit-bake-0123456789ab" must be`:   profile(func(im *Image) { im.Clean[0] = "orbit-bake-0123456789ab" }),
		`share the clean state "orbit-new-a"`: profile(func(im *Image) { im.Clean[0] = "orbit-new-a" }),
	} {
		c := testConfig(t, 1)
		change(c)
		if err := c.check(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want %q, got %v", want, err)
		}
	}
	path := filepath.Join(t.TempDir(), "channel.json")
	for _, b := range []string{`{"schemaVersion":1,"argv":["sh"]}`, `{} {}`, `nothing`} {
		if err := os.WriteFile(path, []byte(b), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := LoadConfig(path); err == nil {
			t.Errorf("%s was taken", b)
		}
	}
}

func TestTheTokenFileIsPrivateAndLong(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "token")
	write := func(s string, mode os.FileMode) {
		_ = os.Remove(path)
		if err := os.WriteFile(path, []byte(s), mode); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
	}
	write(token+"\n", 0o600)
	if got, err := ReadToken(path); got != token || err != nil {
		t.Errorf("%q, %v", got, err)
	}
	write(token, 0o640)
	if _, err := ReadToken(path); err == nil || !strings.Contains(err.Error(), "only its owner") {
		t.Errorf("a token others can read: %v", err)
	}
	for _, s := range []string{"short", token + " " + token, strings.Repeat("x", 513)} {
		write(s, 0o600)
		if _, err := ReadToken(path); err == nil {
			t.Errorf("%q was taken", s)
		}
	}
	b, _ := json.Marshal(View{})
	if bytes.Contains(b, []byte("token")) {
		t.Error("a machine's view names a token")
	}
}
