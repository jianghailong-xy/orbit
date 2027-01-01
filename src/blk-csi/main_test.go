package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	csi "github.com/container-storage-interface/spec/lib/go/csi"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
)

func TestCSIEndpoint(t *testing.T) {
	d, h := testDriver(t)
	// Stay within the UNIX path limit even under a long $TMPDIR.
	dir, err := os.MkdirTemp("/tmp", "blk-csi-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(dir)
	endpoint := "unix://" + dir + "/csi.sock"
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	done := make(chan error, 1)
	go func() { done <- serve(ctx, endpoint, d) }()
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	conn, err := grpc.NewClient(endpoint, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	api := csi.NewIdentityClient(conn)
	plugin, err := api.GetPluginInfo(ctx, &csi.GetPluginInfoRequest{}, grpc.WaitForReady(true))
	if err != nil || plugin.Name != "blk.orbit.dev" {
		t.Fatal(plugin, err)
	}
	if _, err = api.Probe(ctx, &csi.ProbeRequest{}); err != nil {
		t.Fatal(err)
	}
	if caps, err := api.GetPluginCapabilities(ctx, &csi.GetPluginCapabilitiesRequest{}); err != nil || len(caps.Capabilities) > 0 {
		t.Fatal(caps, err)
	}
	node := csi.NewNodeClient(conn)
	if info, err := node.NodeGetInfo(ctx, &csi.NodeGetInfoRequest{}); err != nil || info.NodeId != h.f.node.Name {
		t.Fatal(info, err)
	}
	if caps, err := node.NodeGetCapabilities(ctx, &csi.NodeGetCapabilitiesRequest{}); err != nil || len(caps.Capabilities) > 0 {
		t.Fatal(caps, err)
	}
	if _, err = node.NodeStageVolume(ctx, &csi.NodeStageVolumeRequest{}); status.Code(err) != codes.Unimplemented {
		t.Fatal("unexpected host staging", err)
	}
	if _, err = node.NodePublishVolume(ctx, h.f.request); err != nil {
		t.Fatal(err)
	}
	if _, err = node.NodeUnpublishVolume(ctx, h.f.unpublish()); err != nil {
		t.Fatal(err)
	}
	if !h.f.read(t, 1).final() {
		t.Fatal("expected immutable stop record")
	}
}

func TestSystemdSyntax(t *testing.T) {
	bin, err := exec.LookPath("systemd-analyze")
	if err != nil {
		t.Skip("systemd-analyze unavailable")
	}
	if _, err = os.Stat("/usr/bin/qemu-storage-daemon"); err != nil {
		t.Skip("QSD unavailable")
	}
	h := testHost(t)
	h.root = socketRoot
	r := &record{Start: start{Runner: runner, Generation: 1, Image: image{"kubernetes", "proof", "disk"}}}
	argv := h.args(r)
	var service strings.Builder
	service.WriteString("[Service]\nType=exec\n")
	for j, arg := range argv {
		if arg == "-p" {
			service.WriteString(argv[j+1] + "\n")
		}
	}
	service.WriteString("ExecStart=" + strings.Join(argv[slices.Index(argv, "/usr/bin/qemu-storage-daemon"):], " ") + "\n")
	path := filepath.Join(t.TempDir(), r.Start.unit())
	if err = os.WriteFile(path, []byte(service.String()), 0600); err != nil {
		t.Fatal(err)
	}
	output, err := exec.CommandContext(t.Context(), bin, "verify", "--man=no", path).CombinedOutput()
	if err != nil || strings.Contains(string(output), r.Start.unit()+":") {
		t.Fatalf("unit verification: %v %s", err, output)
	}
	t.Log("systemd-analyze verified the generated QSD service directives without launching a service")
}
