package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	csi "github.com/container-storage-interface/spec/lib/go/csi"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type host interface {
	lock(start) (func(), error)
	inspect(context.Context, start) (unit, error)
	started(int) (time.Time, error)
	processes(start) []string
	watchers(context.Context, image) ([]watcher, error)
	blocklist(context.Context, watcher) error
	checkLocks(context.Context, start) error
	launch(context.Context, *record) error
	open(context.Context, *record) error
	halt(context.Context, start) error
	bind(start) error
	cleanup(start) error
}

type driver struct {
	csi.UnimplementedIdentityServer
	csi.UnimplementedNodeServer
	k *kube
	host
}

func (d *driver) GetPluginInfo(context.Context, *csi.GetPluginInfoRequest) (*csi.GetPluginInfoResponse, error) {
	return &csi.GetPluginInfoResponse{Name: driverName, VendorVersion: "1"}, nil
}
func (d *driver) GetPluginCapabilities(context.Context, *csi.GetPluginCapabilitiesRequest) (*csi.GetPluginCapabilitiesResponse, error) {
	return &csi.GetPluginCapabilitiesResponse{}, nil
}
func (d *driver) Probe(context.Context, *csi.ProbeRequest) (*csi.ProbeResponse, error) {
	return &csi.ProbeResponse{}, nil
}
func (d *driver) NodeGetInfo(context.Context, *csi.NodeGetInfoRequest) (*csi.NodeGetInfoResponse, error) {
	return &csi.NodeGetInfoResponse{NodeId: d.k.node.Name}, nil
}
func (d *driver) NodeGetCapabilities(context.Context, *csi.NodeGetCapabilitiesRequest) (*csi.NodeGetCapabilitiesResponse, error) {
	return &csi.NodeGetCapabilitiesResponse{}, nil
}

func (d *driver) nodeHolders(ctx context.Context, s start) []string {
	var reasons []string
	u, err := d.inspect(ctx, s)
	if err != nil {
		reasons = append(reasons, "cannot inspect unit: "+err.Error())
	} else {
		if u.active() || u.pid != 0 {
			reasons = append(reasons, fmt.Sprintf("unit %s is %s (freezer %s, PID %d, invocation %s)", s.unit(), u.state, u.freezer, u.pid, u.id))
		}
		if len(u.cgroupPIDs) > 0 {
			reasons = append(reasons, fmt.Sprintf("unit %s cgroup still has PIDs %v", s.unit(), u.cgroupPIDs))
		}
	}
	return append(reasons, d.processes(s)...)
}

// The node is always observed first. A frozen daemon can have no watch.
// Never evict a client based on the absence of its watch or a failed query.
func (d *driver) holders(ctx context.Context, s start) []string {
	reasons := d.nodeHolders(ctx, s)
	watchers, err := d.watchers(ctx, s.Image)
	if err != nil {
		return append(reasons, "cannot read Ceph watchers: "+err.Error())
	}
	if len(reasons) == 0 {
		switch {
		case len(watchers) == 0:
			if err := d.checkLocks(ctx, s); err != nil {
				reasons = append(reasons, "checking RBD locks: "+err.Error())
			}
		case s.Daemon != nil && s.Daemon.Watcher != nil && slices.Contains(watchers, *s.Daemon.Watcher):
			// Keep NOT_STOPPED until a fresh observation has no watchers.
			if err := d.blocklist(ctx, *s.Daemon.Watcher); err != nil {
				reasons = append(reasons, "cannot blocklist the dead client: "+err.Error())
			}
		}
	}
	for _, w := range watchers {
		reasons = append(reasons, fmt.Sprintf("ceph watcher %s nonce %s on %s", w.Address, w.Nonce, s.Image))
	}
	return reasons
}

func (d *driver) NodePublishVolume(ctx context.Context, req *csi.NodePublishVolumeRequest) (*csi.NodePublishVolumeResponse, error) {
	s, err := d.k.resolve(ctx, req)
	if err != nil {
		return nil, err
	}
	unlock, err := d.lock(s)
	if err != nil {
		return nil, unavailable(err)
	}
	defer unlock()
	// The kubelet retries a failed publish for as long as the Pod lives, but a
	// generation's daemon starts at most once. Say so before asking the host or
	// Ceph anything: only the manager's next generation can go on.
	old, err := d.k.get(ctx, s.name())
	if err != nil && !errors.Is(err, missing) {
		return nil, unavailable(err)
	}
	// A rollback that could not prove the stop left a judged NOT_STOPPED record.
	// Retire it again with the same proofs, as the sweep does: once one holds it
	// is sealed, and this retry gets the sealed answer rather than a conflict.
	if err == nil && old.Stop != nil && !old.final() && old.Start.Node == s.Node && old.Start.Runner == s.Runner && old.Start.Image == s.Image {
		if err = d.retire(ctx, old); err != nil {
			return nil, err
		}
	}
	if err == nil && old.final() {
		return nil, status.Errorf(codes.FailedPrecondition, "generation %d's record is sealed; a new generation is needed", s.Generation)
	}
	if reasons := d.holders(ctx, s); len(reasons) != 0 {
		return nil, status.Error(codes.Unavailable, strings.Join(reasons, ", "))
	}
	r := &record{Version: 1, Start: s, meta: metadata{
		identity: identity{Name: s.name()}, Labels: map[string]string{runnerLabel: s.Runner},
		Annotations: map[string]string{volumeAnnotation: req.VolumeId},
	}}
	if err = d.k.save(ctx, r); err != nil {
		return nil, unavailable(err)
	}

	// A timed out RPC can leave a running unit. Its Description carries the
	// reservation UID even if we crashed before the identity update.
	published := false
	defer func() {
		if !published {
			stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
			defer cancel()
			if err := d.retire(stopCtx, r); err != nil {
				log.Printf("publish rollback for %s: %v", s.name(), err)
			}
		}
	}()
	if err = d.launch(ctx, r); err != nil {
		return nil, unavailable(err)
	}
	u, err := d.inspect(ctx, s)
	if err != nil {
		return nil, unavailable(err)
	}
	if u.state != "active" || u.description != r.description() || !invocation.MatchString(u.id) || u.pid <= 0 {
		return nil, status.Error(codes.Unavailable, "the reserved storage unit did not start")
	}
	at, err := d.started(u.pid)
	if err != nil {
		return nil, unavailable(err)
	}
	r.Start.Daemon = &daemon{Unit: s.unit(), InvocationID: u.id, PID: u.pid, StartedAt: at, RBDOpen: openFlag(false)}
	if err = d.k.save(ctx, r); err != nil {
		return nil, status.Errorf(codes.Internal, "writing daemon identity: %v", err)
	}
	r.Start.Daemon.RBDOpen = openFlag(true)
	if err = d.k.save(ctx, r); err != nil {
		return nil, status.Errorf(codes.Internal, "writing daemon open intent: %v", err)
	}
	if err = d.open(ctx, r); err != nil {
		var notOpened *notOpenedError
		if errors.As(err, &notOpened) {
			r.Start.Daemon.RBDOpen = openFlag(false)
			if saveErr := d.k.save(ctx, r); saveErr != nil {
				log.Printf("recording failed open for %s: %v", s.name(), saveErr)
			}
		}
		return nil, unavailable(err)
	}
	ws, err := d.watchers(ctx, s.Image)
	if err != nil {
		return nil, unavailable(err)
	}
	if len(ws) != 1 {
		return nil, status.Errorf(codes.Unavailable, "expected one watcher after start, got %d", len(ws))
	}
	u, err = d.inspect(ctx, s)
	if err != nil {
		return nil, unavailable(err)
	}
	currentAt, startedErr := d.started(u.pid)
	if u.state != "active" || u.description != r.description() || u.id != r.Start.Daemon.InvocationID || u.pid != r.Start.Daemon.PID || startedErr != nil || !currentAt.Equal(at) {
		return nil, status.Error(codes.Unavailable, "the reserved storage unit changed during start")
	}
	r.Start.Daemon.Watcher = &ws[0]
	if err = d.k.save(ctx, r); err != nil {
		return nil, status.Errorf(codes.Internal, "writing daemon identity: %v", err)
	}
	if err = d.bind(s); err != nil {
		return nil, status.Errorf(codes.Internal, "publishing socket directory: %v", err)
	}
	published = true
	if err = d.k.prune(ctx, s); err != nil {
		log.Printf("pruning old records of %s: %v", s.Runner, err)
	}
	return &csi.NodePublishVolumeResponse{}, nil
}

func (d *driver) judge(ctx context.Context, r *record) error {
	s := r.Start
	var reasons []string
	kind := nodeAndCeph
	if s.Daemon == nil {
		reasons = append(d.holders(ctx, s), "incomplete daemon identity")
	} else if s.Daemon.mayHaveOpened() {
		reasons = d.holders(ctx, s)
	} else {
		kind = beforeRBDOpen
		reasons = d.nodeHolders(ctx, s)
	}
	proof := &stop{Verdict: notStopped, JudgedAt: time.Now().UTC(), Daemon: s.Daemon}
	if len(reasons) == 0 {
		proof.Verdict = stopped
		proof.Proof = kind
		proof.Checks = []string{
			"unit " + s.unit() + " is not active",
			fmt.Sprintf("pid %d (started %s) is gone", s.Daemon.PID, s.Daemon.StartedAt.Format(time.RFC3339Nano)),
			"no process on " + s.Node.Name + " serves " + s.Image.String(),
			"unit " + s.unit() + " cgroup is empty",
		}
		if kind == beforeRBDOpen {
			proof.Checks = append(proof.Checks, "QSD has no RBD block node and never exported "+s.Image.String())
		} else {
			proof.Checks = append(proof.Checks, "ceph lists no watcher on "+s.Image.String())
		}
	} else {
		proof.Holders = reasons
	}
	r.Stop = proof
	if err := d.k.save(ctx, r); err != nil {
		return status.Errorf(codes.Internal, "writing stop proof: %v", err)
	}
	if !r.final() {
		return status.Error(codes.Unavailable, strings.Join(reasons, ", "))
	}
	return nil
}

// Called with the image and runner locks held. Never stop the next
// generation's invocation, even on a late unpublish or an orphan retry.
func (d *driver) retire(ctx context.Context, r *record) error {
	s := r.Start
	if !r.final() {
		u, err := d.inspect(ctx, s)
		if err == nil && (u.active() || u.pid != 0 || len(u.cgroupPIDs) > 0) && u.description == r.description() && (s.Daemon == nil || u.id == s.Daemon.InvocationID) {
			if err = d.halt(ctx, s); err != nil {
				log.Printf("stop %s: %v", s.name(), err)
			}
		}
		if err = d.judge(ctx, r); err != nil {
			return err
		}
	}
	if err := d.cleanup(s); err != nil {
		return status.Errorf(codes.Internal, "removing socket directory: %v", err)
	}
	return nil
}

// A list result can be stale by the time the lock is acquired. Re-read
// before acting and tie the record to this node's UID and this reservation.
func (d *driver) reconcile(ctx context.Context, r *record, orphanOnly bool) error {
	s := r.Start
	if s.Node != d.k.node {
		return status.Error(codes.PermissionDenied, "another node owns the daemon record")
	}
	unlock, err := d.lock(s)
	if err != nil {
		return unavailable(err)
	}
	defer unlock()
	current, err := d.k.get(ctx, s.name())
	if err != nil {
		return unavailable(err)
	}
	if current.meta.UID != r.meta.UID || current.meta.Annotations[volumeAnnotation] != r.meta.Annotations[volumeAnnotation] ||
		current.Start.Node != s.Node || current.Start.Pod != s.Pod || current.Start.Image != s.Image ||
		current.Start.PVCUID != s.PVCUID || current.Start.VolumeHandle != s.VolumeHandle {
		return status.Error(codes.Unavailable, "daemon reservation changed")
	}
	// A judged NOT_STOPPED record was already being retired by a rollback or an
	// unpublish, so its Pod never has the daemon. Judge it again whether or not
	// the Pod lives: only a record never judged waits for its Pod to go.
	if orphanOnly && current.Stop == nil {
		var p pod
		err = d.k.request(ctx, "GET", d.k.managedPath("pods", s.Pod.Name), nil, &p)
		if err != nil && !errors.Is(err, missing) {
			return unavailable(err)
		}
		if err == nil && (p.Metadata.Name != s.Pod.Name || p.Metadata.UID == "" || p.Spec.NodeName == "") {
			return status.Error(codes.Unavailable, "incomplete Pod identity during orphan check")
		}
		if err == nil && p.Metadata.UID == s.Pod.UID && p.Spec.NodeName == s.Node.Name {
			// A deletion timestamp alone does not end the guest's grace period.
			return nil
		}
	}
	return d.retire(ctx, current)
}

func (d *driver) NodeUnpublishVolume(ctx context.Context, req *csi.NodeUnpublishVolumeRequest) (*csi.NodeUnpublishVolumeResponse, error) {
	if req.GetVolumeId() == "" || req.GetTargetPath() == "" {
		return nil, status.Error(codes.InvalidArgument, "a volume ID and target are required")
	}
	items, err := d.k.list(ctx)
	if err != nil {
		return nil, unavailable(err)
	}
	for _, cm := range items {
		if cm.Metadata.Annotations[volumeAnnotation] != req.VolumeId {
			continue
		}
		r, err := d.k.decode(cm)
		if err != nil {
			return nil, unavailable(err)
		}
		if r.Start.target() != req.TargetPath {
			return nil, status.Error(codes.PermissionDenied, "target does not match the recorded Pod")
		}
		if err = d.reconcile(ctx, r, false); err != nil {
			return nil, err
		}
		return &csi.NodeUnpublishVolumeResponse{}, nil
	}
	// Staged start writes a record before a daemon can start. Pruning happens
	// only after a later publish, which the manager permits once the earlier
	// generation was judged STOPPED. A successful complete list with no matching
	// record therefore proves this driver cannot still be live for this target.
	// List/decode errors above remain Unavailable because they leave ambiguity.
	return &csi.NodeUnpublishVolumeResponse{}, nil
}

func (d *driver) sweep(ctx context.Context) {
	items, err := d.k.list(ctx)
	if err != nil {
		log.Printf("listing daemon records: %v", err)
		return
	}
	for _, cm := range items {
		if ctx.Err() != nil {
			return
		}
		r, err := d.k.decode(cm)
		if err == nil && r.Start.Node == d.k.node {
			err = d.reconcile(ctx, r, true)
		}
		if err != nil {
			log.Printf("reconciling %s: %v", cm.Metadata.Name, err)
		}
	}
}
