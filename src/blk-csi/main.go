// blk.orbit.dev is a Linux inline CSI node plugin. The host systemd manager
// owns storage daemons independently of this server's lifetime.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	csi "github.com/container-storage-interface/spec/lib/go/csi"
	"google.golang.org/grpc"
)

func serve(ctx context.Context, endpoint string, d *driver) error {
	path := strings.TrimPrefix(endpoint, "unix://")
	if !filepath.IsAbs(path) {
		return errors.New("expected an absolute CSI socket path")
	}
	if info, err := os.Lstat(path); err == nil && info.Mode()&os.ModeSocket != 0 {
		if err = os.Remove(path); err != nil {
			return err
		}
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	server := grpc.NewServer()
	csi.RegisterIdentityServer(server, d)
	csi.RegisterNodeServer(server, d)
	go func() {
		<-ctx.Done()
		server.GracefulStop()
	}()
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			d.sweep(ctx)
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	return server.Serve(listener)
}

func main() {
	var s scope
	endpoint := flag.String("endpoint", "unix:///csi/csi.sock", "kubelet CSI socket")
	managed := flag.String("managed-namespace", "", "managed Pod namespace")
	flag.StringVar(&s.driver, "rbd-driver", "rbd.csi.ceph.com", "Ceph CSI driver on the PV")
	flag.StringVar(&s.cluster, "cluster-id", "", "Ceph CSI clusterID on the PV")
	flag.StringVar(&s.pool, "pool", "", "RBD pool")
	flag.StringVar(&s.namespace, "rados-namespace", "", "RBD namespace, empty for the default namespace")
	client := flag.String("client", "", "Ceph client ID without client.")
	monitors := flag.String("monitors", "", "comma-separated monitor IP addresses (port 3300)")
	osds := flag.String("osds", "", "comma-separated OSD IP addresses")
	flag.Parse()
	if !component.MatchString(*managed) || s.driver == "" || s.cluster == "" || !component.MatchString(s.pool) || s.namespace != "" && !component.MatchString(s.namespace) {
		log.Fatal("managed namespace, Ceph driver, cluster, pool and optional namespace must be valid")
	}
	if comm, err := os.ReadFile("/proc/1/comm"); err != nil || strings.TrimSpace(string(comm)) != "systemd" {
		log.Fatal("hostPID and host systemd are required")
	}
	c, err := newCeph(*client, *monitors, *osds)
	if err != nil {
		log.Fatal(err)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	k, err := inCluster(ctx, *managed, s)
	if err != nil {
		log.Fatal(err)
	}
	if err = serve(ctx, *endpoint, &driver{k: k, host: &linuxHost{c, socketRoot, "/proc", "/host/sys/fs/cgroup"}}); err != nil {
		log.Fatal(err)
	}
}
