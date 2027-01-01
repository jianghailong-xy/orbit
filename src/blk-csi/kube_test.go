package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"

	csi "github.com/container-storage-interface/spec/lib/go/csi"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	runner = "3f8b2c7e-5b1e-4c1a-9d1e-000000000042"
	podUID = "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55"
	pvcUID = "0195c0de-0000-7000-8000-0000000000d1"
)

type object = map[string]any

type fixture struct {
	*kube
	request                                                    *csi.NodePublishVolumeRequest
	podMeta, podSpec, pvcMeta, pvcSpec, pvcStatus, ref, source object
	cm                                                         map[string]configMap
	fail                                                       string
	mu                                                         sync.Mutex
	writes                                                     int
}

// Exercise the real HTTP client, including create-only reservation, update
// conflicts, immutable data and restart recovery with no in-memory volumes.
func setup(t *testing.T, pool bool) *fixture {
	t.Helper()
	name, claim := "mr-"+runner, "mr-data-"+runner
	if pool {
		name, claim = "mr-pool-init-"+runner, "mr-pool-"+runner
	}
	attrs := map[string]string{"runner": runner, "generation": "1", "pvcUid": pvcUID, "claim": claim}
	a := maps.Clone(attrs)
	for k, v := range map[string]string{"pod.name": name, "pod.namespace": "managed", "pod.uid": podUID, "ephemeral": "true", "serviceAccount.name": "default"} {
		a[kubePrefix+k] = v
	}
	f := &fixture{
		kube: &kube{managed: "managed", scope: scope{"rbd.csi.ceph.com", "lab", "scratch", "proof"}, node: identity{"worker", "worker-uid"}, token: t.TempDir() + "/token"},
		request: &csi.NodePublishVolumeRequest{
			VolumeId: "inline", TargetPath: targetFor(podUID), Readonly: true, VolumeContext: a,
			VolumeCapability: &csi.VolumeCapability{AccessType: &csi.VolumeCapability_Mount{Mount: &csi.VolumeCapability_MountVolume{}}},
		},
		podMeta: object{"name": name, "uid": podUID, "annotations": object{"orbit.dev/runner-id": runner, "orbit.dev/generation": "1", "orbit.dev/pvc-uid": pvcUID}},
		podSpec: object{"nodeName": "worker", "volumes": []object{{"name": "blk", "csi": object{"driver": driverName, "volumeAttributes": attrs}}}},
		pvcMeta: object{"name": claim, "uid": pvcUID, "annotations": object{"orbit.dev/runner-id": runner}},
		pvcSpec: object{"volumeName": "pv"}, pvcStatus: object{"phase": "Bound"},
		ref:    object{"name": claim, "namespace": "managed", "uid": pvcUID},
		source: object{"driver": "rbd.csi.ceph.com", "volumeHandle": "handle", "volumeAttributes": object{"pool": "scratch", "radosNamespace": "proof", "imageName": "disk", "clusterID": "lab"}},
		cm:     map[string]configMap{},
	}
	if pool {
		delete(f.pvcMeta, "annotations")
		f.pvcMeta["labels"] = object{"orbit.dev/volume-pool": runner}
	}
	if err := os.WriteFile(f.token, []byte("rotated\n"), 0600); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(server.Close)
	f.host, f.client = server.URL, server.Client()
	return f
}

func (f *fixture) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer rotated" || f.fail != "" && strings.Contains(r.Method+" "+r.URL.Path, f.fail) {
		w.WriteHeader(503)
		return
	}
	path := r.URL.Path
	send := func(body any) { _ = json.NewEncoder(w).Encode(body) }
	switch path {
	case f.managedPath("pods", f.podMeta["name"].(string)):
		send(object{"metadata": f.podMeta, "spec": f.podSpec})
	case f.managedPath("persistentvolumeclaims", f.pvcMeta["name"].(string)):
		send(object{"metadata": f.pvcMeta, "spec": f.pvcSpec, "status": f.pvcStatus})
	case "/api/v1/persistentvolumes/pv":
		send(object{"metadata": object{"name": "pv"}, "spec": object{"claimRef": f.ref, "csi": f.source}})
	default:
		if !strings.HasPrefix(path, recordsPath) {
			w.WriteHeader(404)
			return
		}
		name := strings.TrimPrefix(path, recordsPath+"/")
		switch r.Method {
		case "GET":
			if path == recordsPath {
				items := []configMap{}
				for _, cm := range f.cm {
					items = append(items, cm)
				}
				send(object{"items": items})
			} else if cm, ok := f.cm[name]; ok {
				send(cm)
			} else {
				w.WriteHeader(404)
			}
		case "POST", "PUT":
			var cm configMap
			if json.NewDecoder(r.Body).Decode(&cm) != nil {
				w.WriteHeader(400)
				return
			}
			m := &cm.Metadata
			old, exists := f.cm[m.Name]
			if r.Method == "POST" {
				if path != recordsPath || exists {
					w.WriteHeader(409)
					return
				}
				m.UID = fmt.Sprintf("%s-record-%d", f.scope.namespace, f.writes)
			} else if name != m.Name || !exists || old.Immutable || old.Metadata.ResourceVersion != m.ResourceVersion {
				w.WriteHeader(409)
				return
			}
			f.writes++
			m.ResourceVersion = strconv.Itoa(f.writes)
			f.cm[m.Name] = cm
			send(cm)
		case "DELETE":
			var body struct{ Preconditions identity }
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Preconditions.UID != f.cm[name].Metadata.UID {
				w.WriteHeader(409)
				return
			}
			delete(f.cm, name)
			send(object{})
		}
	}
}

func (f *fixture) generation(gen string) {
	f.request.VolumeContext["generation"] = gen
	f.podMeta["annotations"].(object)["orbit.dev/generation"] = gen
	f.podSpec["volumes"].([]object)[0]["csi"].(object)["volumeAttributes"].(map[string]string)["generation"] = gen
	f.request.VolumeId = "volume-" + gen
}

func TestResolve(t *testing.T) {
	for _, pool := range []bool{false, true} {
		f := setup(t, pool)
		s, err := f.resolve(t.Context(), f.request)
		if err != nil || s.Runner != runner || s.Generation != 1 || s.Pod.UID != podUID || s.Node != f.node || s.PVCUID != pvcUID || s.Image.String() != "scratch/proof/disk" || s.VolumeHandle != "handle" {
			t.Fatalf("%+v %v", s, err)
		}
	}
}

func TestRefusals(t *testing.T) {
	invalid, denied, later := codes.InvalidArgument, codes.PermissionDenied, codes.Unavailable
	cases := []struct {
		name   string
		code   codes.Code
		change func(*fixture)
	}{
		{"missing id", invalid, func(f *fixture) { f.request.VolumeId = "" }},
		{"missing target", invalid, func(f *fixture) { f.request.TargetPath = "" }},
		{"wrong target", invalid, func(f *fixture) { f.request.TargetPath = targetFor(runner) }},
		{"block", invalid, func(f *fixture) { f.request.VolumeCapability = nil }},
		{"secret", invalid, func(f *fixture) { f.request.Secrets = map[string]string{"key": "key"} }},
		{"Pod UID changed", denied, func(f *fixture) { f.podMeta["uid"] = runner }},
		{"node", denied, func(f *fixture) { f.podSpec["nodeName"] = "elsewhere" }},
		{"terminating", denied, func(f *fixture) { f.podMeta["deletionTimestamp"] = "now" }},
		{"wrong inline attributes", denied, func(f *fixture) { f.podSpec["volumes"].([]object)[0]["csi"].(object)["volumeAttributes"] = object{} }},
		{"PVC volume", denied, func(f *fixture) {
			f.podSpec["volumes"] = append(f.podSpec["volumes"].([]object), object{"persistentVolumeClaim": object{}})
		}},
		{"claim UID changed", denied, func(f *fixture) { f.pvcMeta["uid"] = podUID }},
		{"claim owner", denied, func(f *fixture) { delete(f.pvcMeta, "annotations") }},
		{"pool owner", denied, func(f *fixture) { delete(f.pvcMeta, "labels") }},
		{"pending", later, func(f *fixture) { f.pvcStatus["phase"] = "Pending" }},
		{"no volume", later, func(f *fixture) { f.pvcSpec["volumeName"] = "" }},
		{"claim deleting", later, func(f *fixture) { f.pvcMeta["deletionTimestamp"] = "now" }},
		{"driver", denied, func(f *fixture) { f.source["driver"] = "nfs" }},
		{"handle", denied, func(f *fixture) { f.source["volumeHandle"] = "" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := setup(t, tc.name == "pool owner")
			tc.change(f)
			if _, err := f.resolve(t.Context(), f.request); status.Code(err) != tc.code {
				t.Fatalf("got %v, want %s", err, tc.code)
			}
		})
	}
	for key, bad := range map[string][]string{
		kubePrefix + "ephemeral": {"false"}, kubePrefix + "pod.name": {""}, kubePrefix + "pod.namespace": {"", "foreign"}, kubePrefix + "pod.uid": {""},
		"runner": {"", strings.ToUpper(runner)}, "pvcUid": {"", runner}, "generation": {"", "0", "-1", "1.5", "01", "+1", "9223372036854775808", "2"},
		"claim": {"", "mr-data-" + podUID, "mr-pool-" + runner}, "imageName": {"disk"}, kubePrefix + "unexpected": {"x"},
	} {
		for _, value := range bad {
			t.Run(key+"="+value, func(t *testing.T) {
				f := setup(t, false)
				f.request.VolumeContext[key] = value
				want := invalid
				if (key == "claim" && value != "") || value == "foreign" || value == "2" || value == runner {
					want = denied
				}
				if _, err := f.resolve(t.Context(), f.request); status.Code(err) != want {
					t.Fatalf("got %v, want %s", err, want)
				}
			})
		}
	}
	for kind, keys := range map[string][]string{
		"annotation": {"runner-id", "generation", "pvc-uid"}, "ref": {"name", "namespace", "uid"},
		"PV": {"pool", "radosNamespace", "clusterID", "imageName"}, "read": {"pods", "persistentvolumeclaims", "persistentvolumes"},
	} {
		for _, key := range keys {
			t.Run(kind+"/"+key, func(t *testing.T) {
				f := setup(t, false)
				want := denied
				switch kind {
				case "annotation":
					delete(f.podMeta["annotations"].(object), "orbit.dev/"+key)
				case "ref":
					f.ref[key] = "other"
				case "PV":
					f.source["volumeAttributes"].(object)[key] = "other,conf=/file"
				case "read":
					f.fail = key
					want = later
				}
				if _, err := f.resolve(t.Context(), f.request); status.Code(err) != want {
					t.Fatalf("got %v, want %s", err, want)
				}
			})
		}
	}
}
