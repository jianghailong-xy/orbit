package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestQMPFileBacked(t *testing.T) {
	bin, err := exec.LookPath("qemu-storage-daemon")
	if err != nil {
		t.Skip("QSD unavailable")
	}
	dir, err := os.MkdirTemp("/tmp", "blk-qmp-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	control := filepath.Join(dir, "qmp.sock")
	var output bytes.Buffer
	cmd := exec.Command(bin,
		"--chardev", "socket,id=qmp,path="+control+",server=on,wait=off",
		"--monitor", "chardev=qmp,mode=control")
	cmd.Stdout, cmd.Stderr = &output, &output
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		if t.Failed() {
			t.Log(output.String())
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	if err = waitForSocket(ctx, control); err != nil {
		t.Fatal(err)
	}
	export := map[string]any{
		"type": "vhost-user-blk", "id": "exp0", "node-name": "vol0",
		"addr": map[string]string{"type": "unix", "path": filepath.Join(dir, "blk.sock")}, "writable": true,
	}
	missing := map[string]any{"driver": "file", "node-name": "vol0", "filename": filepath.Join(dir, "missing.raw")}
	err = openBlockDevice(ctx, control, missing, export)
	var notOpened *notOpenedError
	if !errors.As(err, &notOpened) {
		t.Fatalf("missing file was not proven unopened: %v", err)
	}
	if _, err = os.Lstat(filepath.Join(dir, "blk.sock")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a failed blockdev-add exported a socket")
	}

	image := filepath.Join(dir, "disk.raw")
	if err = os.WriteFile(image, make([]byte, 4096), 0600); err != nil {
		t.Fatal(err)
	}
	blockdev := map[string]any{"driver": "file", "node-name": "vol0", "filename": image}
	if err = openBlockDevice(ctx, control, blockdev, export); err != nil {
		t.Fatalf("file-backed open after the failure: %v", err)
	}
	if err = waitForSocket(ctx, filepath.Join(dir, "blk.sock")); err != nil {
		t.Fatal(err)
	}
	if err = openBlockDevice(ctx, control, blockdev, export); err == nil || errors.As(err, &notOpened) {
		t.Fatalf("an existing block node was mistaken for a failed first open: %v", err)
	}
}

func TestQMPDisconnectIsUncertain(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "blk-qmp-disconnect-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := dir + "/qmp.sock"
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	done := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			done <- err
			return
		}
		defer conn.Close()
		decoder, encoder := json.NewDecoder(conn), json.NewEncoder(conn)
		if err = encoder.Encode(map[string]any{"QMP": map[string]any{}}); err != nil {
			done <- err
			return
		}
		for request := 0; request < 2; request++ {
			var value any
			if err = decoder.Decode(&value); err != nil {
				done <- err
				return
			}
			if request == 0 {
				if err = encoder.Encode(map[string]any{"return": map[string]any{}}); err != nil {
					done <- err
					return
				}
			}
		}
		done <- nil
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	err = openBlockDevice(ctx, path, map[string]any{"driver": "file"}, map[string]any{})
	var notOpened *notOpenedError
	if err == nil || errors.As(err, &notOpened) {
		t.Fatalf("a disconnected open was called proven unopened: %v", err)
	}
	if err = <-done; err != nil {
		t.Fatal(err)
	}
}
