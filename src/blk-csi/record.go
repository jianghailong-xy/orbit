package main

import (
	"fmt"
	"net/netip"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	driverName       = "blk.orbit.dev"
	recordsPath      = "/api/v1/namespaces/orbit-blk-system/configmaps"
	runnerLabel      = "blk.orbit.dev/runner"
	volumeAnnotation = "blk.orbit.dev/volume-id"
	stopped          = "STOPPED"
	notStopped       = "NOT_STOPPED"
	nodeAndCeph      = "NODE_AND_CEPH"
	beforeRBDOpen    = "BEFORE_RBD_OPEN"
)

var (
	uuid       = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	component  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)
	invocation = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

type identity struct {
	Name string `json:"name"`
	UID  string `json:"uid"`
}

type image struct {
	Pool      string `json:"pool"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

func (i image) String() string {
	if i.Namespace == "" {
		return i.Pool + "/" + i.Name
	}
	return i.Pool + "/" + i.Namespace + "/" + i.Name
}

type watcher struct {
	Address string `json:"address"`
	Nonce   string `json:"nonce"`
}

// The client instance's nonce is the decimal suffix of its Ceph address,
// not the watch cookie or client ID. Never round it through float64.
func parseWatcher(address string) (watcher, error) {
	host, nonce, _ := strings.Cut(address, "/")
	endpoint, err := netip.ParseAddrPort(host)
	n, parseErr := strconv.ParseUint(nonce, 10, 64)
	if err != nil || endpoint.Addr().Zone() != "" || endpoint.Addr().IsUnspecified() || parseErr != nil || n == 0 || strconv.FormatUint(n, 10) != nonce {
		return watcher{}, fmt.Errorf("invalid Ceph watcher address %q", address)
	}
	return watcher{address, nonce}, nil
}

type daemon struct {
	Unit         string    `json:"unit"`
	InvocationID string    `json:"invocationId"`
	PID          int       `json:"pid"`
	StartedAt    time.Time `json:"startedAt"`
	RBDOpen      *bool     `json:"rbdOpen,omitempty"`
	Watcher      *watcher  `json:"watcher,omitempty"`
}

func openFlag(open bool) *bool { return &open }

func (d *daemon) mayHaveOpened() bool {
	if d == nil {
		return false
	}
	if d.RBDOpen != nil {
		return *d.RBDOpen
	}
	return d.Watcher != nil
}

type start struct {
	Runner       string   `json:"runner"`
	Generation   int64    `json:"generation"`
	Pod          identity `json:"pod"`
	Node         identity `json:"node"`
	PVCUID       string   `json:"pvcUid"`
	VolumeHandle string   `json:"volumeHandle"`
	Image        image    `json:"image"`
	Daemon       *daemon  `json:"daemon,omitempty"`
}

func (s start) name() string   { return fmt.Sprintf("blk-%s-%d", s.Runner, s.Generation) }
func (s start) unit() string   { return "orbit-blk-" + s.Runner + ".service" }
func (s start) target() string { return targetFor(s.Pod.UID) }
func targetFor(uid string) string {
	return "/var/lib/kubelet/pods/" + uid + "/volumes/kubernetes.io~csi/blk/mount"
}

type stop struct {
	Verdict  string    `json:"verdict"`
	JudgedAt time.Time `json:"judgedAt"`
	Daemon   *daemon   `json:"daemon,omitempty"`
	Proof    string    `json:"proof,omitempty"`
	Holders  []string  `json:"holders,omitempty"`
	Checks   []string  `json:"checks,omitempty"`
}

type record struct {
	Version int   `json:"version"`
	Start   start `json:"start"`
	Stop    *stop `json:"stop"`
	meta    metadata
}

func (r *record) final() bool { return r.Stop != nil && r.Stop.Verdict == stopped }

// A record is also input to privileged operations after a restart. Validate
// it again before using a pathname, stopping a unit or calling the monitor.
func (r *record) validate(scope scope, immutable bool) error {
	s := r.Start
	invalid := fmt.Errorf("invalid daemon record %q", r.meta.Name)
	if r.Version != 1 || r.meta.UID == "" || r.meta.ResourceVersion == "" || r.meta.Name != s.name() || r.meta.DeletionTimestamp != "" ||
		r.meta.Labels[runnerLabel] != s.Runner || r.meta.Annotations[volumeAnnotation] == "" ||
		!uuid.MatchString(s.Runner) || s.Generation <= 0 || !uuid.MatchString(s.Pod.UID) ||
		(s.Pod.Name != "mr-"+s.Runner && s.Pod.Name != "mr-pool-init-"+s.Runner) ||
		s.Node.Name == "" || s.Node.UID == "" || s.PVCUID == "" || s.VolumeHandle == "" || !scope.accepts(s.Image) ||
		immutable != r.final() {
		return invalid
	}
	if d := s.Daemon; d != nil {
		if d.Unit != s.unit() || !invocation.MatchString(d.InvocationID) || d.PID <= 0 || d.StartedAt.IsZero() {
			return invalid
		}
		if d.RBDOpen == nil && d.Watcher == nil || d.RBDOpen != nil && !*d.RBDOpen && d.Watcher != nil {
			return invalid
		}
		if d.Watcher != nil {
			w, err := parseWatcher(d.Watcher.Address)
			if err != nil || w != *d.Watcher {
				return invalid
			}
		}
	}
	if proof := r.Stop; proof != nil {
		if proof.JudgedAt.IsZero() || (proof.Daemon == nil) != (s.Daemon == nil) || !reflect.DeepEqual(proof.Daemon, s.Daemon) {
			return invalid
		}
		if r.final() {
			if s.Daemon == nil || len(proof.Holders) > 0 || len(proof.Checks) != 4 && len(proof.Checks) != 5 {
				return invalid
			}
			switch proof.Proof {
			case "":
				if s.Daemon.Watcher == nil || s.Daemon.RBDOpen != nil || len(proof.Checks) != 4 {
					return invalid
				}
			case nodeAndCeph:
				if !s.Daemon.mayHaveOpened() || s.Daemon.RBDOpen != nil && len(proof.Checks) != 5 {
					return invalid
				}
			case beforeRBDOpen:
				if s.Daemon.RBDOpen == nil || *s.Daemon.RBDOpen || s.Daemon.Watcher != nil || len(proof.Checks) != 5 {
					return invalid
				}
			default:
				return invalid
			}
		} else if proof.Verdict != notStopped || len(proof.Holders) == 0 || proof.Proof != "" || len(proof.Checks) > 0 {
			return invalid
		}
	}
	return nil
}
