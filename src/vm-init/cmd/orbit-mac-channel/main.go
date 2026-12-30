//go:build !windows

// Command orbit-mac-channel is the Mac host channel of Orbit's macOS sandboxes: internal/macchannel, run as a launchd
// agent of the Mac's sandbox user (deploy/managed-runner/mac-channel/README.md).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"orbit/vm-init/internal/macchannel"
	"orbit/vm-init/internal/macvm"
)

const (
	usage = `usage:
  orbit-mac-channel serve --config FILE
  orbit-mac-channel check-config --config FILE`

	stopLimit = 45 * time.Second // under the launchd agent's ExitTimeOut
)

func main() {
	if len(os.Args) < 2 || os.Args[1] != "serve" && os.Args[1] != "check-config" {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	f := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
	path := f.String("config", "", "the channel's configuration (channel.example.json)")
	_ = f.Parse(os.Args[2:])
	if *path == "" || f.NArg() > 0 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	logger := log.New(os.Stderr, "orbit-mac-channel: ", log.LstdFlags|log.LUTC|log.Lmsgprefix)
	if err := run(os.Args[1] == "serve", *path, logger); err != nil {
		logger.Fatal(err)
	}
}

func run(serve bool, path string, logger *log.Logger) error {
	cfg, err := macchannel.LoadConfig(path)
	if err != nil {
		return err
	}
	token, err := macchannel.ReadToken(cfg.TokenFile)
	if err != nil {
		return err
	}
	operator := ""
	if cfg.OperatorTokenFile != "" {
		if operator, err = macchannel.ReadToken(cfg.OperatorTokenFile); err != nil {
			return err
		}
	}
	if !serve {
		fmt.Printf("{\"ok\":true,\"instanceId\":%q}\n", cfg.InstanceID)
		return nil
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	// The channel deletes the VMs in this Tart home that it does not know, so no second one may use it.
	lock, err := os.OpenFile(filepath.Join(cfg.Tart.Home, ".orbit-mac-channel.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return fmt.Errorf("another channel runs on %s: %w", cfg.Tart.Home, err)
	}
	tart, err := macvm.NewTart(ctx, cfg.Tart.Bin, cfg.Tart.ExecBin, cfg.Tart.NetFilter, cfg.Tart.Home)
	if err != nil {
		return err
	}
	c := macchannel.New(cfg, tart, logger)
	if err := c.Start(); err != nil {
		return err
	}
	s, err := macchannel.NewServer(c, token, operator, logger)
	if err != nil {
		return err
	}
	l, err := net.Listen("tcp4", net.JoinHostPort(cfg.Listen.Host, strconv.Itoa(cfg.Listen.Port)))
	if err != nil {
		return err
	}
	server := s.HTTP()
	ended := make(chan error, 1)
	go func() {
		peers := macchannel.Peers(l, cfg.Listen.AllowPeers, logger)
		if cfg.TLS != nil {
			ended <- server.ServeTLS(peers, cfg.TLS.CertFile, cfg.TLS.KeyFile)
		} else {
			ended <- server.Serve(peers)
		}
	}()
	logger.Printf("%s serves on %s, at most %d machines", cfg.InstanceID, l.Addr(), cfg.MaxMachines)

	select {
	case err = <-ended:
	case <-ctx.Done():
		logger.Print("stopping: its machines go with it")
	}
	sctx, cancel := context.WithTimeout(context.Background(), stopLimit)
	defer cancel()
	c.Stop(sctx) // ends the execs and creates that wait on a machine, so that Shutdown finds none
	_ = server.Shutdown(sctx)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
