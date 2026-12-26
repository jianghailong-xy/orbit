package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	csi "github.com/container-storage-interface/spec/lib/go/csi"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	account    = "/var/run/secrets/kubernetes.io/serviceaccount/"
	kubePrefix = "csi.storage.k8s.io/"
)

type scope struct {
	driver, cluster, pool, namespace string
}

func (s scope) accepts(i image) bool {
	return i.Pool == s.pool && i.Namespace == s.namespace && component.MatchString(i.Name)
}

type kube struct {
	client               *http.Client
	host, token, managed string
	scope                scope
	node                 identity
}

type metadata struct {
	identity
	ResourceVersion   string            `json:"resourceVersion,omitempty"`
	Annotations       map[string]string `json:"annotations,omitempty"`
	Labels            map[string]string `json:"labels,omitempty"`
	DeletionTimestamp string            `json:"deletionTimestamp,omitempty"`
}

func inCluster(ctx context.Context, managed string, s scope) (*kube, error) {
	host, port, node := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT"), os.Getenv("NODE_NAME")
	if host == "" || port == "" || !component.MatchString(node) {
		return nil, errors.New("Kubernetes service address and NODE_NAME are required")
	}
	ca, err := os.ReadFile(account + "ca.crt")
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, errors.New("invalid Kubernetes CA")
	}
	k := &kube{
		client: &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}},
		host:   "https://" + net.JoinHostPort(host, port), token: account + "token", managed: managed, scope: s,
	}
	var n struct{ Metadata identity }
	if err := k.request(ctx, "GET", "/api/v1/nodes/"+node, nil, &n); err != nil {
		return nil, err
	}
	if n.Metadata.Name != node || n.Metadata.UID == "" {
		return nil, errors.New("node identity missing")
	}
	k.node = n.Metadata
	return k, nil
}

var missing = errors.New("Kubernetes object not found")

func (k *kube) request(ctx context.Context, method, path string, body, out any) error {
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, k.host+path, &buf)
	if err != nil {
		return err
	}
	token, err := os.ReadFile(k.token) // The kubelet rotates the projected token.
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	req.Header.Set("Content-Type", "application/json")
	resp, err := k.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		return fmt.Errorf("%s %s: %w", method, path, missing)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("%s %s: HTTP %d", method, path, resp.StatusCode)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(out)
}

type volumeSource struct {
	Driver, VolumeHandle string
	VolumeAttributes     map[string]string
}

type pod struct {
	Metadata metadata
	Spec     struct {
		NodeName string
		Volumes  []struct {
			Name                  string
			CSI                   *volumeSource
			PersistentVolumeClaim *struct{}
		}
	}
}

func (p *pod) matches(s start, attrs map[string]string) bool {
	a := p.Metadata.Annotations
	if p.Metadata.identity != s.Pod || p.Spec.NodeName != s.Node.Name || p.Metadata.DeletionTimestamp != "" ||
		a["orbit.dev/runner-id"] != s.Runner || a["orbit.dev/generation"] != attrs["generation"] || a["orbit.dev/pvc-uid"] != s.PVCUID {
		return false
	}
	found := false
	for _, v := range p.Spec.Volumes {
		if v.PersistentVolumeClaim != nil {
			return false
		}
		if v.CSI != nil {
			if found || v.Name != "blk" || v.CSI.Driver != driverName || !maps.Equal(v.CSI.VolumeAttributes, attrs) {
				return false
			}
			found = true
		}
	}
	return found
}

func (k *kube) managedPath(resource, name string) string {
	return "/api/v1/namespaces/" + k.managed + "/" + resource + "/" + url.PathEscape(name)
}

func (k *kube) resolve(ctx context.Context, req *csi.NodePublishVolumeRequest) (start, error) {
	var s start
	a := req.GetVolumeContext()
	name, uid, namespace := a[kubePrefix+"pod.name"], a[kubePrefix+"pod.uid"], a[kubePrefix+"pod.namespace"]
	if req.GetVolumeId() == "" || req.GetTargetPath() != targetFor(uid) || req.GetVolumeCapability().GetMount() == nil ||
		len(req.GetSecrets()) != 0 || a[kubePrefix+"ephemeral"] != "true" || !uuid.MatchString(uid) || name == "" || namespace == "" {
		return s, status.Error(codes.InvalidArgument, "expected an inline socket directory with a volume ID, kubelet target and Pod identity")
	}
	if namespace != k.managed {
		return s, status.Error(codes.PermissionDenied, "the Pod is outside the managed namespace")
	}
	attrs := maps.Clone(a)
	for _, key := range []string{"pod.name", "pod.namespace", "pod.uid", "serviceAccount.name", "ephemeral"} {
		delete(attrs, kubePrefix+key)
	}
	runner, claim := attrs["runner"], attrs["claim"]
	generation, err := strconv.ParseInt(attrs["generation"], 10, 64)
	if len(attrs) != 4 || !uuid.MatchString(runner) || attrs["pvcUid"] == "" || claim == "" || err != nil || generation <= 0 || strconv.FormatInt(generation, 10) != attrs["generation"] {
		return s, status.Error(codes.InvalidArgument, "expected exactly runner, generation, pvcUid and claim with a canonical runner UUID and positive generation")
	}
	poolInit := name == "mr-pool-init-"+runner && claim == "mr-pool-"+runner
	if !poolInit && (name != "mr-"+runner || claim != "mr-data-"+runner) {
		return s, status.Error(codes.PermissionDenied, "the Pod and claim do not belong to this runner or pool")
	}
	s = start{Runner: runner, Generation: generation, Pod: identity{name, uid}, Node: k.node, PVCUID: attrs["pvcUid"]}
	var p pod
	if err = k.request(ctx, "GET", k.managedPath("pods", name), nil, &p); err != nil {
		return s, unavailable(err)
	}
	if !p.matches(s, attrs) {
		return s, status.Error(codes.PermissionDenied, "the Pod identity, node or inline volume does not match")
	}
	var pvc struct {
		Metadata metadata
		Spec     struct{ VolumeName string }
		Status   struct{ Phase string }
	}
	if err = k.request(ctx, "GET", k.managedPath("persistentvolumeclaims", claim), nil, &pvc); err != nil {
		return s, unavailable(err)
	}
	m := pvc.Metadata
	if m.Name != claim || m.UID != s.PVCUID || (!poolInit && m.Annotations["orbit.dev/runner-id"] != runner) || (poolInit && m.Labels["orbit.dev/volume-pool"] != runner) {
		return s, status.Error(codes.PermissionDenied, "the claim UID or owner does not match")
	}
	if m.DeletionTimestamp != "" || pvc.Status.Phase != "Bound" || !component.MatchString(pvc.Spec.VolumeName) {
		return s, status.Error(codes.Unavailable, "the claim is not bound to a PV")
	}
	var pv struct {
		Metadata metadata
		Spec     struct {
			ClaimRef struct{ Name, Namespace, UID string }
			CSI      volumeSource
		}
	}
	if err = k.request(ctx, "GET", "/api/v1/persistentvolumes/"+pvc.Spec.VolumeName, nil, &pv); err != nil {
		return s, unavailable(err)
	}
	ref, src := pv.Spec.ClaimRef, pv.Spec.CSI
	v := src.VolumeAttributes
	s.VolumeHandle = src.VolumeHandle
	s.Image = image{v["pool"], v["radosNamespace"], v["imageName"]}
	if pv.Metadata.Name != pvc.Spec.VolumeName || pv.Metadata.DeletionTimestamp != "" || ref.UID != s.PVCUID || ref.Name != claim || ref.Namespace != namespace ||
		src.Driver != k.scope.driver || v["clusterID"] != k.scope.cluster || src.VolumeHandle == "" || !k.scope.accepts(s.Image) {
		return s, status.Error(codes.PermissionDenied, "the PV is not this claim's configured Ceph RBD image")
	}
	return s, nil
}

func unavailable(err error) error { return status.Error(codes.Unavailable, err.Error()) }

type configMap struct {
	Metadata  metadata          `json:"metadata"`
	Data      map[string]string `json:"data"`
	Immutable bool              `json:"immutable"`
}

func (k *kube) decode(cm configMap) (*record, error) {
	r := &record{meta: cm.Metadata}
	if err := json.Unmarshal([]byte(cm.Data["daemon.json"]), r); err != nil {
		return nil, err
	}
	return r, r.validate(k.scope, cm.Immutable)
}

// POST reserves the generation across nodes. Every extension uses the
// resourceVersion returned by the previous write. Never upsert a record.
func (k *kube) save(ctx context.Context, r *record) error {
	method, path := "POST", recordsPath
	if r.meta.ResourceVersion != "" {
		method, path = "PUT", recordsPath+"/"+r.meta.Name
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	body := configMap{r.meta, map[string]string{"daemon.json": string(data)}, r.final()}
	var result configMap
	if err = k.request(ctx, method, path, body, &result); err != nil {
		return err
	}
	if result.Metadata.ResourceVersion == "" || result.Metadata.UID == "" || result.Metadata.Name != r.meta.Name ||
		r.meta.UID != "" && result.Metadata.UID != r.meta.UID || result.Metadata.DeletionTimestamp != "" ||
		result.Metadata.Labels[runnerLabel] != r.Start.Runner || result.Metadata.Annotations[volumeAnnotation] != r.meta.Annotations[volumeAnnotation] ||
		result.Immutable != body.Immutable || !maps.Equal(result.Data, body.Data) {
		return errors.New("the API did not persist the daemon record")
	}
	r.meta = result.Metadata
	return nil
}

func (k *kube) get(ctx context.Context, name string) (*record, error) {
	var cm configMap
	if err := k.request(ctx, "GET", recordsPath+"/"+name, nil, &cm); err != nil {
		return nil, err
	}
	return k.decode(cm)
}

func (k *kube) list(ctx context.Context) ([]configMap, error) {
	var list struct{ Items []configMap }
	err := k.request(ctx, "GET", recordsPath+"?labelSelector="+url.QueryEscape(runnerLabel), nil, &list)
	return list.Items, err
}

func (k *kube) prune(ctx context.Context, s start) error {
	items, err := k.list(ctx)
	if err != nil {
		return err
	}
	for _, cm := range items {
		if cm.Metadata.Labels[runnerLabel] != s.Runner {
			continue
		}
		old, err := k.decode(cm)
		if err != nil {
			return err
		}
		if old.Start.Generation >= s.Generation {
			continue
		}
		body := map[string]any{"preconditions": map[string]string{"uid": old.meta.UID, "resourceVersion": old.meta.ResourceVersion}}
		if err = k.request(ctx, "DELETE", recordsPath+"/"+old.meta.Name, body, nil); err != nil && !errors.Is(err, missing) {
			return err
		}
	}
	return nil
}
