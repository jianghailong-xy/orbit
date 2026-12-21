package main

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	csi "github.com/container-storage-interface/spec/lib/go/csi"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var (
	localWatch  = watcher{"192.0.2.10:0/18446744069414584321", "18446744069414584321"}
	remoteWatch = watcher{"192.0.2.20:0/42", "42"}
	failure     = errors.New("test failure")
)

type fakeHost struct {
	*linuxHost
	f                                          *fixture
	u                                          unit
	ws, blocked                                []watcher
	procs, events                              []string
	fault                                      string
	launches, opens, halts, bindings, cleanups int
}

func testDriver(t *testing.T) (*driver, *fakeHost) {
	h := &fakeHost{linuxHost: testHost(t), f: setup(t, false), u: unit{state: "inactive"}}
	return &driver{k: h.f.kube, host: h}, h
}
func (h *fakeHost) inspect(context.Context, start) (unit, error) {
	h.events = append(h.events, "unit")
	if h.fault == "systemd" || h.fault == "identity" && h.launches > 0 && h.opens > 0 && len(h.events) == 6 {
		return unit{}, failure
	}
	return h.u, nil
}
func (h *fakeHost) started(int) (time.Time, error) {
	if h.fault == "pid" {
		return time.Time{}, failure
	}
	return time.Unix(1700000000, 123000000).UTC(), nil
}
func (h *fakeHost) processes(start) []string {
	h.events = append(h.events, "processes")
	return h.procs
}
func (h *fakeHost) watchers(context.Context, image) ([]watcher, error) {
	h.events = append(h.events, "watchers")
	if h.fault == "Ceph" || h.fault == "post-start status" && h.launches > 0 {
		return nil, failure
	}
	return h.ws, nil
}
func (h *fakeHost) blocklist(_ context.Context, w watcher) error {
	h.blocked = append(h.blocked, w)
	if h.fault == "blocklist" {
		return failure
	}
	return nil
}
func (h *fakeHost) checkLocks(context.Context, start) error {
	if h.fault == "lock list" {
		return failure
	}
	return nil
}
func (h *fakeHost) launch(ctx context.Context, r *record) error {
	// Read back through the API before doing anything on the node.
	got, err := h.f.get(ctx, r.Start.name())
	if err != nil || got.Start != r.Start || got.Start.Daemon != nil || got.Stop != nil {
		return fmt.Errorf("missing start: %v", err)
	}
	h.launches++
	h.u = unit{state: "active", description: r.description(), id: strings.Repeat("a", 32), pid: 123}
	h.ws = nil
	switch h.fault {
	case "launch":
		return failure
	case "no invocation":
		h.u.id = ""
	case "no main pid":
		h.u.pid = 0
	case "foreign unit":
		h.u.description = "unrelated"
	}
	return nil
}
func (h *fakeHost) open(context.Context, *record) error {
	h.opens++
	switch h.fault {
	case "unreachable monitor", "wrong key":
		return &notOpenedError{failure}
	case "open":
		return failure
	}
	h.ws = []watcher{localWatch}
	if h.fault == "multiple" {
		h.ws = append(h.ws, remoteWatch)
	}
	if h.fault == "zero" {
		h.ws = nil
	}
	return nil
}
func (h *fakeHost) halt(context.Context, start) error {
	h.halts++
	if h.fault == "stop" {
		return failure
	}
	h.u = unit{state: "inactive"}
	h.ws = nil
	return nil
}
func (h *fakeHost) bind(s start) error {
	if h.fault == "bind" {
		return failure
	}
	h.bindings++
	return nil
}
func (h *fakeHost) cleanup(start) error {
	h.cleanups++
	if h.fault == "cleanup" {
		return failure
	}
	return nil
}
func (f *fixture) unpublish() *csi.NodeUnpublishVolumeRequest {
	return &csi.NodeUnpublishVolumeRequest{VolumeId: f.request.VolumeId, TargetPath: f.request.TargetPath}
}
func (f *fixture) read(t *testing.T, gen int) *record {
	t.Helper()
	r, err := f.get(t.Context(), fmt.Sprintf("blk-%s-%d", runner, gen))
	if err != nil {
		t.Fatal(err)
	}
	return r
}
func publish(t *testing.T, d *driver, f *fixture) {
	t.Helper()
	if _, err := d.NodePublishVolume(t.Context(), f.request); err != nil {
		t.Fatal(err)
	}
}
func unpublish(t *testing.T, d *driver, f *fixture, want codes.Code) {
	t.Helper()
	_, err := d.NodeUnpublishVolume(t.Context(), f.unpublish())
	if status.Code(err) != want {
		t.Fatalf("unpublish: %v, want %v", err, want)
	}
}

func TestPublishHolders(t *testing.T) {
	for _, kind := range []string{"active", "activating", "deactivating", "lingering PID", "process", "remote", "lock list", "systemd", "Ceph", "reserved", "lock", "create"} {
		t.Run(kind, func(t *testing.T) {
			d, h := testDriver(t)
			f := h.f
			switch kind {
			case "active", "activating", "deactivating":
				h.u.state = kind
			case "lingering PID":
				h.u.pid = 11
			case "process":
				h.procs = []string{"unknown process"}
			case "remote":
				h.ws = []watcher{remoteWatch}
			case "reserved":
				f.cm["blk-"+runner+"-1"] = configMap{}
			case "lock":
				s, err := f.resolve(t.Context(), f.request)
				if err != nil {
					t.Fatal(err)
				}
				unlock, err := h.lock(s)
				if err != nil {
					t.Fatal(err)
				}
				defer unlock()
			case "create":
				f.fail = "POST"
			default:
				h.fault = kind
			}
			_, err := d.NodePublishVolume(t.Context(), f.request)
			if status.Code(err) != codes.Unavailable || h.launches != 0 || f.writes != 0 || h.halts != 0 || len(h.blocked) > 0 {
				t.Fatalf("%v, host %+v", err, h)
			}
		})
	}
}

func TestPublishRollback(t *testing.T) {
	for _, fault := range []string{"launch", "multiple", "zero", "post-start status", "identity", "no invocation", "no main pid", "pid", "update", "bind", "foreign unit"} {
		t.Run(fault, func(t *testing.T) {
			d, h := testDriver(t)
			h.fault = fault
			want := codes.Unavailable
			if fault == "bind" || fault == "update" {
				want = codes.Internal
			}
			if fault == "update" {
				h.f.fail = "PUT"
			}
			_, err := d.NodePublishVolume(t.Context(), h.f.request)
			if status.Code(err) != want || h.bindings != 0 || h.launches != 1 || len(h.f.cm) != 1 {
				t.Fatalf("%v, host %+v", err, h)
			}
			if (fault == "foreign unit") != h.u.active() {
				t.Fatalf("wrong invocation stopped or ours left running: %+v", h.u)
			}
			if r := h.f.read(t, 1); r.Start.Daemon == nil && r.final() {
				t.Error("incomplete identity passed")
			}
			h.fault, h.f.fail = "", ""
			_, err = d.NodePublishVolume(t.Context(), h.f.request)
			// A judged record is judged again on the retry, so one Ceph could not clear is sealed now that it answers.
			want = codes.Unavailable
			if r := h.f.read(t, 1); r.final() {
				want = codes.FailedPrecondition
			} else if fault == "post-start status" {
				t.Fatal("the retry did not judge the record again", r.Stop)
			}
			if status.Code(err) != want || h.launches != 1 {
				t.Fatal("reused a failed generation", err)
			}
		})
	}
}

func TestStopProof(t *testing.T) {
	d, h := testDriver(t)
	f := h.f
	publish(t, d, f)
	r := f.read(t, 1)
	s := r.Start
	if s.Daemon == nil || s.Daemon.Watcher == nil || *s.Daemon.Watcher != localWatch || r.Stop != nil || h.bindings != 1 ||
		!slices.Equal(h.events, []string{"unit", "processes", "watchers", "unit", "watchers", "unit"}) {
		t.Fatalf("%+v %v", r, h.events)
	}
	if !strings.Contains(f.cm[s.name()].Data["daemon.json"], `"nonce":"18446744069414584321"`) {
		t.Fatal("nonce lost precision")
	}

	// No memory of the publish survives this driver restart.
	d = &driver{k: f.kube, host: h}
	h.fault = "stop"
	h.procs = []string{"pid 123 is alive"}
	unpublish(t, d, f, codes.Unavailable)
	r = f.read(t, 1)
	if r.Stop.Verdict != notStopped || len(r.Stop.Holders) != 3 || r.Stop.Daemon.Watcher == nil || *r.Stop.Daemon.Watcher != localWatch || len(h.blocked) != 0 {
		t.Fatal(r.Stop)
	}

	h.u.freezer = "frozen"
	h.ws = nil
	unpublish(t, d, f, codes.Unavailable)
	if got := f.read(t, 1).Stop.Holders; len(got) != 2 || !strings.Contains(got[0], "frozen") {
		t.Fatal(got)
	}

	h.u = unit{state: "failed"}
	h.ws = []watcher{localWatch}
	unpublish(t, d, f, codes.Unavailable)
	if len(h.blocked) > 0 {
		t.Fatal("blocklisted while PID alive")
	}

	h.procs = nil
	h.fault = "blocklist"
	unpublish(t, d, f, codes.Unavailable)
	if got := f.read(t, 1).Stop.Holders; len(got) != 2 || !strings.Contains(strings.Join(got, " "), "blocklist") {
		t.Fatal(got)
	}
	h.fault = ""
	h.ws = []watcher{localWatch, remoteWatch}
	unpublish(t, d, f, codes.Unavailable)
	h.ws = []watcher{remoteWatch}
	unpublish(t, d, f, codes.Unavailable)
	if !slices.Equal(h.blocked, []watcher{localWatch, localWatch}) {
		t.Fatal("wrong clients", h.blocked)
	}

	h.ws = nil
	h.events = nil
	unpublish(t, d, f, codes.OK)
	r = f.read(t, 1)
	if !r.final() || !f.cm[s.name()].Immutable || len(r.Stop.Checks) != 5 || r.Stop.Proof != nodeAndCeph || !reflect.DeepEqual(r.Stop.Daemon, s.Daemon) || h.cleanups != 1 ||
		!slices.Equal(h.events, []string{"unit", "unit", "processes", "watchers"}) {
		t.Fatal(r.Stop, h.events)
	}
	writes := f.writes
	unpublish(t, d, f, codes.OK)
	if f.writes != writes {
		t.Fatal("immutable record rewritten")
	}
	if _, err := d.NodePublishVolume(t.Context(), f.request); status.Code(err) != codes.FailedPrecondition {
		t.Fatal("restarted a final generation", err)
	}
	f.generation("2")
	f.source["capacity"] = "20Gi"
	publish(t, d, f)
	if len(f.cm) != 1 || f.read(t, 2).Start.Image != s.Image || h.launches != 2 {
		t.Fatal("new generation did not reopen the full image and prune its predecessor")
	}
}

func TestUnpublishAfterPrunedStoppedRecord(t *testing.T) {
	d, h := testDriver(t)
	f := h.f
	publish(t, d, f)
	old := f.read(t, 1)
	oldRequest := f.unpublish()
	// The plugin sweep observes that the old Pod is gone and seals its record.
	f.podMeta["name"] = "missing"
	d.sweep(t.Context())
	f.podMeta["name"] = "mr-" + runner
	f.generation("2")
	f.source["capacity"] = "20Gi"
	publish(t, d, f)
	newer := f.read(t, 2)
	unitBefore, launches, cleanups := h.u, h.launches, h.cleanups
	cmBefore := f.cm[newer.Start.name()]
	dataBefore := maps.Clone(cmBefore.Data)
	dirBefore := h.cleanups
	_, err := d.NodeUnpublishVolume(t.Context(), oldRequest)
	if status.Code(err) != codes.OK || !reflect.DeepEqual(h.u, unitBefore) || h.launches != launches || h.cleanups != cleanups || dirBefore != 1 ||
		!reflect.DeepEqual(f.cm[newer.Start.name()].Metadata, cmBefore.Metadata) || !maps.Equal(f.cm[newer.Start.name()].Data, dataBefore) {
		t.Fatal("old target unpublish touched the newer generation")
	}
	if _, exists := f.cm[old.Start.name()]; exists {
		t.Fatal("old record was not pruned")
	}
	// The current generation's request still follows the normal reconcile path.
	writes := f.writes
	unpublish(t, d, f, codes.OK)
	if h.cleanups != cleanups+1 || f.writes <= writes {
		t.Fatal("current target did not reconcile")
	}
}

func TestStopFailures(t *testing.T) {
	for _, fault := range []string{"systemd", "Ceph", "lock list", "update", "list", "get", "new invocation", "wrong unit", "wrong node", "wrong target", "no id", "no path", "cleanup", "corrupt"} {
		t.Run(fault, func(t *testing.T) {
			d, h := testDriver(t)
			f := h.f
			publish(t, d, f)
			req := f.unpublish()
			want := codes.Unavailable
			switch fault {
			case "update":
				f.fail = "PUT"
				want = codes.Internal
			case "list":
				f.fail = "GET " + recordsPath
			case "get":
				f.fail = "GET " + recordsPath + "/"
			case "new invocation":
				h.u.id = strings.Repeat("b", 32)
			case "wrong unit":
				h.u.description = "other"
			case "wrong node":
				d.k.node.UID = "different"
				want = codes.PermissionDenied
			case "wrong target":
				req.TargetPath = "/tmp"
				want = codes.PermissionDenied
			case "no id":
				req.VolumeId = ""
				want = codes.InvalidArgument
			case "no path":
				req.TargetPath = ""
				want = codes.InvalidArgument
			case "cleanup":
				h.fault = fault
				want = codes.Internal
			case "corrupt":
				f.cm["blk-"+runner+"-1"].Data["daemon.json"] = "{}"
			default:
				h.fault = fault
			}
			_, err := d.NodeUnpublishVolume(t.Context(), req)
			if status.Code(err) != want || len(h.blocked) != 0 {
				t.Fatal(err, h.blocked)
			}
			if fault != "lock list" && fault != "Ceph" && fault != "update" && fault != "cleanup" && h.halts != 0 {
				t.Fatal("halted an unverified unit")
			}
			if fault == "Ceph" || fault == "systemd" || fault == "lock list" {
				if r := f.read(t, 1); r.Stop == nil || r.Stop.Verdict != notStopped || len(r.Stop.Holders) == 0 {
					t.Fatal(r)
				}
			}
		})
	}
}

func TestOrphanSweep(t *testing.T) {
	for _, reason := range []string{"missing", "replaced", "moved", "deleting", "read failed", "no UID", "no node", "another node", "incomplete start"} {
		t.Run(reason, func(t *testing.T) {
			d, h := testDriver(t)
			f := h.f
			publish(t, d, f)
			gone := true
			switch reason {
			case "missing":
				f.podMeta["name"] = "missing"
			case "replaced":
				f.podMeta["uid"] = runner
			case "moved":
				f.podSpec["nodeName"] = "moved"
			case "deleting":
				f.podMeta["deletionTimestamp"] = "now"
				gone = false
			case "read failed":
				f.fail = "pods/"
				gone = false
			case "no UID":
				delete(f.podMeta, "uid")
				gone = false
			case "no node":
				delete(f.podSpec, "nodeName")
				gone = false
			case "another node":
				d.k.node.UID = "other"
				gone = false
			case "incomplete start":
				r := f.read(t, 1)
				r.Start.Daemon = nil
				if err := f.save(t.Context(), r); err != nil {
					t.Fatal(err)
				}
				f.podMeta["name"] = "missing"
			}
			d.sweep(t.Context())
			if h.u.active() == gone {
				t.Fatalf("live=%t gone=%t", h.u.active(), gone)
			}
			if got := f.read(t, 1).final(); got != (gone && reason != "incomplete start") {
				t.Fatal("unsafe verdict", got)
			}
		})
	}
}

func TestUnboundStopProof(t *testing.T) {
	d, h := testDriver(t)
	f := h.f
	unpublish(t, d, f, codes.OK) // No record: nothing of this driver can be live.
	publish(t, d, f)
	unpublish(t, d, f, codes.OK)
	for _, change := range []struct {
		name   string
		mutate func(*record)
	}{
		{"wrong invocation", func(r *record) { r.Stop.Daemon.InvocationID = strings.Repeat("f", 32) }},
		{"wrong watcher", func(r *record) { r.Stop.Daemon.Watcher = &remoteWatch }},
		{"missing proof", func(r *record) { r.Stop.Proof = "" }},
		{"wrong proof", func(r *record) { r.Stop.Proof = beforeRBDOpen }},
		{"open marked unopened", func(r *record) {
			r.Start.Daemon.Watcher, r.Stop.Daemon.Watcher = nil, nil
			r.Stop.Proof = beforeRBDOpen
		}},
		{"pre-open without cgroup proof", func(r *record) {
			r.Start.Daemon.RBDOpen, r.Stop.Daemon.RBDOpen = openFlag(false), openFlag(false)
			r.Start.Daemon.Watcher, r.Stop.Daemon.Watcher = nil, nil
			r.Stop.Proof = beforeRBDOpen
			r.Stop.Checks = r.Stop.Checks[:4]
		}},
		{"missing identity", func(r *record) { r.Stop.Daemon = nil }},
		{"unjudged", func(r *record) { r.Stop.JudgedAt = time.Time{} }},
		{"holder", func(r *record) { r.Stop.Holders = []string{"still running"} }},
		{"missing observations", func(r *record) { r.Stop.Checks = nil }},
		{"deleting", func(r *record) { r.meta.DeletionTimestamp = "now" }},
	} {
		t.Run(change.name, func(t *testing.T) {
			r := f.read(t, 1)
			change.mutate(r)
			if err := r.validate(f.scope, true); err == nil {
				t.Fatal("accepted unbound proof")
			}
		})
	}
}

func TestUnpublishListFailure(t *testing.T) {
	d, h := testDriver(t)
	h.f.fail = "GET " + recordsPath
	unpublish(t, d, h.f, codes.Unavailable)
}

func TestFailedStartRelease(t *testing.T) {
	for _, kind := range []string{"unreachable monitor", "wrong key"} {
		t.Run(kind, func(t *testing.T) {
			d, h := testDriver(t)
			h.fault = kind
			_, err := d.NodePublishVolume(t.Context(), h.f.request)
			if status.Code(err) != codes.Unavailable {
				t.Fatal(err)
			}
			r := h.f.read(t, 1)
			if !r.final() || r.Stop.Proof != beforeRBDOpen || r.Start.Daemon == nil || r.Start.Daemon.RBDOpen == nil || *r.Start.Daemon.RBDOpen || r.Start.Daemon.Watcher != nil || len(r.Stop.Checks) != 5 {
				t.Fatalf("failed start was not sealed before RBD open: %+v", r)
			}
			if len(h.blocked) != 0 || h.opens != 1 || h.halts != 1 {
				t.Fatalf("unexpected Ceph or host side effects: %+v", h)
			}
			watcherCalls := 0
			for _, event := range h.events {
				if event == "watchers" {
					watcherCalls++
				}
			}
			if watcherCalls != 1 {
				t.Fatalf("the pre-open stop proof queried Ceph: %v", h.events)
			}
			for name := range h.f.cm {
				if strings.HasPrefix(name, "mr-fence-") {
					t.Fatal("a fencing receipt was written")
				}
			}

			h.fault = ""
			h.f.generation("2")
			publish(t, d, h.f)
			if len(h.f.cm) != 1 || h.f.read(t, 2).Start.Daemon.Watcher == nil {
				t.Fatal("the next generation did not start and prune the sealed record")
			}
		})
	}
}

// The kubelet retries the publish of a Pod whose daemon start failed until the
// manager deletes that Pod.
func TestRepublishSealedGeneration(t *testing.T) {
	const sealed = "generation 1's record is sealed; a new generation is needed"
	for _, fault := range []string{"wrong key", "open", "zero"} {
		t.Run(fault, func(t *testing.T) {
			d, h := testDriver(t)
			f := h.f
			h.fault = fault
			if _, err := d.NodePublishVolume(t.Context(), f.request); status.Code(err) != codes.Unavailable {
				t.Fatal(err)
			}
			before, writes, halts, cleanups := f.cm["blk-"+runner+"-1"], f.writes, h.halts, h.cleanups
			if !before.Immutable || !f.read(t, 1).final() {
				t.Fatalf("the failed start was not sealed: %+v", before)
			}
			h.events = nil
			// The same answer whether the fault lasts, Ceph is gone, something else holds the image, or all is well.
			for _, now := range []string{fault, "Ceph", "held", ""} {
				h.fault, h.ws = now, nil
				if now == "held" {
					h.ws = []watcher{remoteWatch}
				}
				_, err := d.NodePublishVolume(t.Context(), f.request)
				if status.Code(err) != codes.FailedPrecondition || status.Convert(err).Message() != sealed {
					t.Fatalf("with %q: %v", now, err)
				}
			}
			if h.launches != 1 || h.opens != 1 || h.bindings != 0 || h.halts != halts || h.cleanups != cleanups || len(h.events) != 0 || len(h.blocked) != 0 {
				t.Fatalf("a refused publish touched the host or Ceph: %+v", h)
			}
			if f.writes != writes || !reflect.DeepEqual(f.cm["blk-"+runner+"-1"], before) || len(f.cm) != 1 {
				t.Fatal("the sealed record was touched")
			}
			h.fault, h.ws = "", nil
			f.generation("2")
			publish(t, d, f)
			if h.launches != 2 || f.read(t, 2).Start.Daemon.Watcher == nil {
				t.Fatal("the next generation did not start")
			}
		})
	}
}

func TestReplacementDuringStart(t *testing.T) {
	for _, stage := range []string{"before identity", "before RBD open", "after open intent"} {
		t.Run(stage, func(t *testing.T) {
			_, h := testDriver(t)
			f := h.f
			s, err := f.resolve(t.Context(), f.request)
			if err != nil {
				t.Fatal(err)
			}
			r := &record{Version: 1, Start: s, meta: metadata{
				identity: identity{Name: s.name()}, Labels: map[string]string{runnerLabel: s.Runner},
				Annotations: map[string]string{volumeAnnotation: f.request.VolumeId},
			}}
			if err = f.save(t.Context(), r); err != nil {
				t.Fatal(err)
			}
			h.u = unit{state: "active", description: r.description(), id: strings.Repeat("a", 32), pid: 123}
			if stage != "before identity" {
				r.Start.Daemon = &daemon{Unit: s.unit(), InvocationID: h.u.id, PID: h.u.pid, StartedAt: time.Unix(1700000000, 123000000).UTC(), RBDOpen: openFlag(stage == "after open intent")}
				if err = f.save(t.Context(), r); err != nil {
					t.Fatal(err)
				}
			}
			f.podMeta["name"] = "missing"
			h.fault = "Ceph"
			restarted := &driver{k: f.kube, host: h}
			err = restarted.reconcile(t.Context(), r, true)
			r = f.read(t, 1)
			switch stage {
			case "before identity":
				if status.Code(err) != codes.Unavailable || r.final() || !strings.Contains(strings.Join(r.Stop.Holders, " "), "incomplete daemon identity") {
					t.Fatalf("identity-free replacement was not held with its reason: %v %+v", err, r.Stop)
				}
			case "before RBD open":
				if err != nil || !r.final() || r.Stop.Proof != beforeRBDOpen {
					t.Fatalf("pre-open replacement was not released without Ceph: %v %+v", err, r.Stop)
				}
			case "after open intent":
				if status.Code(err) != codes.Unavailable || r.final() || !strings.Contains(strings.Join(r.Stop.Holders, " "), "cannot read Ceph watchers") {
					t.Fatalf("uncertain open was not held with its reason: %v %+v", err, r.Stop)
				}
				h.fault = ""
				if err = restarted.reconcile(t.Context(), r, true); err != nil || !f.read(t, 1).final() || f.read(t, 1).Stop.Proof != nodeAndCeph {
					t.Fatalf("ordinary proof did not release the replaced publisher: %v %+v", err, f.read(t, 1).Stop)
				}
			}
			if len(h.blocked) != 0 {
				t.Fatal("an unrecorded client was blocklisted")
			}
		})
	}
}

func TestFailedUnitCgroupIsStopped(t *testing.T) {
	d, h := testDriver(t)
	publish(t, d, h.f)
	h.u.state = "failed"
	h.u.pid = 0
	h.u.cgroupPIDs = []int{123}
	h.ws = nil
	unpublish(t, d, h.f, codes.OK)
	if h.halts != 1 || !h.f.read(t, 1).final() {
		t.Fatal("a failed unit's remaining cgroup was not stopped")
	}
}

func TestLegacyRecordCompatibility(t *testing.T) {
	d, h := testDriver(t)
	publish(t, d, h.f)
	r := h.f.read(t, 1)
	r.Start.Daemon.RBDOpen = nil
	h.u = unit{state: "inactive"}
	h.ws = nil
	if err := d.judge(t.Context(), r); err != nil {
		t.Fatal(err)
	}
	r = h.f.read(t, 1)
	if !r.final() || r.Stop.Proof != nodeAndCeph || r.Start.Daemon.RBDOpen != nil || r.Stop.Daemon.RBDOpen != nil || len(r.Stop.Checks) != 5 {
		t.Fatalf("legacy identity did not retain its encoding through a new judgement: %+v", r)
	}
	r.Stop.Proof = ""
	r.Stop.Checks = []string{"unit", "pid", "process", "watcher"}
	if err := r.validate(h.f.scope, true); err != nil {
		t.Fatalf("legacy four-check final record was rejected: %v", err)
	}
}

// A failed publish whose rollback could not reach Ceph leaves its record
// NOT_STOPPED while the Pod lives on. The plugin judges it again by itself,
// in the sweep or on the kubelet's retry, with the same proofs as ever.
func TestNotStoppedFailedStartJudgedAgain(t *testing.T) {
	const sealed = "generation 1's record is sealed; a new generation is needed"
	for _, by := range []string{"sweep", "retried publish"} {
		t.Run(by, func(t *testing.T) {
			d, h := testDriver(t)
			f := h.f
			// The daemon opened the image, then Ceph went away: the rollback stops the
			// unit but cannot observe that no watcher is left.
			h.fault = "post-start status"
			if _, err := d.NodePublishVolume(t.Context(), f.request); status.Code(err) != codes.Unavailable {
				t.Fatal(err)
			}
			r := f.read(t, 1)
			if r.final() || r.Stop == nil || r.Stop.Verdict != notStopped || !strings.Contains(strings.Join(r.Stop.Holders, " "), "cannot read Ceph watchers") ||
				!r.Start.Daemon.mayHaveOpened() || h.halts != 1 || h.u.active() {
				t.Fatalf("the failed start was not left NOT_STOPPED with its reason: %+v", r.Stop)
			}
			judgedAt, cleanups := r.Stop.JudgedAt, h.cleanups

			// Ceph still unreachable: judged again, and held with the reason it has now.
			h.fault = "Ceph"
			h.procs = []string{"pid 123 is alive"}
			for _, again := range []func() error{
				func() error { d.sweep(t.Context()); return nil },
				func() error { _, err := d.NodePublishVolume(t.Context(), f.request); return err },
			} {
				err := again()
				if err != nil && (status.Code(err) != codes.Unavailable || !strings.Contains(err.Error(), "cannot read Ceph watchers") || strings.Contains(err.Error(), "409")) {
					t.Fatalf("a retry without a proof did not answer its holders: %v", err)
				}
				r = f.read(t, 1)
				if r.final() || f.cm[r.Start.name()].Immutable || !r.Stop.JudgedAt.After(judgedAt) || !slices.Contains(r.Stop.Holders, "pid 123 is alive") {
					t.Fatalf("an unproven stop was sealed or its reason not updated: %+v", r.Stop)
				}
				judgedAt = r.Stop.JudgedAt
			}
			if h.launches != 1 || h.opens != 1 || h.bindings != 0 || len(h.blocked) != 0 || h.cleanups != cleanups {
				t.Fatalf("judging again started, blocklisted or cleaned up something: %+v", h)
			}

			// Ceph is back and no watcher is left: the plugin seals the record alone.
			h.fault, h.procs, h.ws = "", nil, nil
			var err error
			if by == "sweep" {
				d.sweep(t.Context())
				_, err = d.NodePublishVolume(t.Context(), f.request)
			} else {
				_, err = d.NodePublishVolume(t.Context(), f.request)
			}
			r = f.read(t, 1)
			if !r.final() || !f.cm[r.Start.name()].Immutable || r.Stop.Proof != nodeAndCeph || len(r.Stop.Checks) != 5 || h.cleanups != cleanups+1 {
				t.Fatalf("the proven stop was not sealed: %+v", r.Stop)
			}
			if status.Code(err) != codes.FailedPrecondition || status.Convert(err).Message() != sealed {
				t.Fatalf("the retried publish did not answer the sealed record: %v", err)
			}
			if h.launches != 1 || len(h.blocked) != 0 {
				t.Fatalf("the sealed generation was started again: %+v", h)
			}
			f.generation("2")
			publish(t, d, f)
			if h.launches != 2 || len(f.cm) != 1 || f.read(t, 2).Start.Daemon.Watcher == nil {
				t.Fatal("the next generation did not start and prune the sealed record")
			}
		})
	}
}

// Judging again uses exactly the existing proofs: the recorded client is
// blocklisted but a fresh observation is still needed, a foreign watcher or
// unit holds it, and a record with no daemon identity is never sealed.
func TestNotStoppedFailedStartNeedsProof(t *testing.T) {
	for _, held := range []string{"recorded watcher", "foreign watcher", "foreign unit", "no identity"} {
		t.Run(held, func(t *testing.T) {
			d, h := testDriver(t)
			f := h.f
			switch held {
			case "foreign unit":
				h.fault = "foreign unit"
			case "no identity":
				h.fault = "launch"
				h.u = unit{state: "inactive"}
			default:
				h.fault = "post-start status"
			}
			if _, err := d.NodePublishVolume(t.Context(), f.request); status.Code(err) != codes.Unavailable {
				t.Fatal(err)
			}
			r := f.read(t, 1)
			if r.final() {
				t.Fatalf("sealed without a proof: %+v", r.Stop)
			}
			h.fault = ""
			switch held {
			case "recorded watcher":
				// A stale identity with the watcher recorded, as a publish that failed after it leaves it.
				r.Start.Daemon.Watcher = &localWatch
				r.Stop.Daemon = r.Start.Daemon
				if err := f.save(t.Context(), r); err != nil {
					t.Fatal(err)
				}
				h.ws = []watcher{localWatch}
			case "foreign watcher":
				h.ws = []watcher{remoteWatch}
			case "foreign unit":
				h.ws = nil
			case "no identity":
				h.u = unit{state: "inactive"}
			}
			foreign := h.u
			d.sweep(t.Context())
			_, err := d.NodePublishVolume(t.Context(), f.request)
			r = f.read(t, 1)
			if r.final() || r.Stop.Verdict != notStopped || len(r.Stop.Holders) == 0 || status.Code(err) != codes.Unavailable || strings.Contains(err.Error(), "409") {
				t.Fatalf("sealed or answered a conflict without a proof: %v %+v", err, r.Stop)
			}
			switch held {
			case "recorded watcher":
				if !slices.Equal(h.blocked, []watcher{localWatch, localWatch}) {
					t.Fatal("the recorded client was not blocklisted", h.blocked)
				}
				// The next fresh observation shows no watcher.
				h.ws = nil
				d.sweep(t.Context())
				if r = f.read(t, 1); !r.final() || r.Stop.Proof != nodeAndCeph {
					t.Fatalf("a fresh observation after the blocklist did not seal it: %+v", r.Stop)
				}
			case "foreign unit":
				if !reflect.DeepEqual(h.u, foreign) || h.halts != 0 {
					t.Fatal("judging again stopped a unit this record does not name")
				}
				fallthrough
			default:
				if len(h.blocked) != 0 {
					t.Fatal("blocklisted a client the record does not name", h.blocked)
				}
			}
		})
	}
}
