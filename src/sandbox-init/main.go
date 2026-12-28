// orbit-sandbox-init is a sandbox's supervisor (docs/sandbox-design.md §2, §4.3): a static binary that is PID 1
// of a sandbox's run Pod, and the copier of its unpack Pod.
//
//	init copy-self --to PATH                   copy this binary to PATH (the unpack Pod's init container)
//	init unpack --to DIR                       copy this container's / onto the PVC (the unpack Pod)
//	init unpack-release --root ROOT ...         copy this container's / into a hosted service's volume (service_volume.go)
//	init service-backup                         back up or restore a hosted service's volume (service_backup.go)
//	init service-wal                            send a hosted service's database log to the backups (service_wal.go)
//	init serve --probe HOST:PORT [--probe ...]  PID 1 of the run Pod: mounts, egress proof, commands, stop
//	init canary                                the readiness canary (canary.go): its targets and resolvers from the env
//	init ctl run|attach|kill|status|tar-in|tar-out|df|expose|unexpose ...
//	                                           act through PID 1 (what pods/exec runs); see ctl.go
//	init ctl mount|mount-attach|unmount ...     manage the worktree mount in the pods/exec process itself
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
)

// Every capability and prctl change the command helper makes is per thread, and the execve that follows must come
// from that same thread, so main runs on the process's first thread throughout.
func init() { runtime.LockOSThread() }

var usage = `usage:
  init copy-self --to PATH
  init unpack --to DIR
  init serve --probe HOST:PORT [--probe HOST:PORT]... [--reprobe-every DURATION] [--unattached-kill DURATION]
             [--component NAME --root ROOT [--folder NAME=PATH]...]...
  init canary
` + ctlUsage[len("usage:\n"):]

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	args := os.Args[2:]
	switch os.Args[1] {
	case "copy-self":
		os.Exit(copySelfMain(args))
	case "install": // the unpack Pod's init container, as the manager builds it (pod_argv.go)
		os.Exit(installMain(args))
	case "unpack":
		os.Exit(unpackMain(args))
	case "service-copy-wait":
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
		<-ctx.Done()
		stop()
	case "service-export", "import-release", "service-extract":
		os.Exit(serviceCopyMain(os.Args[1], args))
	case "service-backup":
		os.Exit(serviceBackupMain(args))
	case "service-wal":
		os.Exit(serviceWalMain(args))
	case "unpack-release":
		os.Exit(unpackReleaseMain(args))
	case "serve":
		os.Exit(serveMain(args))
	case "canary":
		os.Exit(canaryMain(args))
	case "__mount-launch", "__mountd":
		var err error
		if os.Args[1] == "__mount-launch" {
			err = launchMountDaemon(args)
		} else {
			err = mountDaemonMain(args)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "ctl":
		os.Exit(ctlMain(args))
	case execHelperArg:
		os.Exit(execHelperMain(args))
	case tarInArg, tarOutArg:
		os.Exit(tarHelperMain(os.Args[1], args))
	default:
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
}

// terminationLog is where the kubelet reads a container's termination message from; the manager reads the reason
// a supervisor or a copier failed (NETWORK_UNCONFINED, IMAGE_TOO_LARGE, ...) from the Pod's status.
var terminationLog = "/dev/termination-log"

// fatal writes the reason to stderr and to the termination message, and returns the exit code to exit with.
func fatal(code int, reason string) int {
	fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+reason)
	_ = os.WriteFile(terminationLog, []byte(reason+"\n"), 0o644)
	return code
}

// copySelfMain puts this binary where the unpack Pod's main container runs it: orbit-sandbox-base is scratch, with
// no cp, so its init container copies the binary into the shared emptyDir with this.
func copySelfMain(args []string) int {
	if len(args) != 2 || args[0] != "--to" || !filepath.IsAbs(args[1]) {
		fmt.Fprintln(os.Stderr, "usage: init copy-self --to PATH (an absolute path)")
		return 2
	}
	exe, err := os.Executable()
	if err != nil {
		return fatal(1, "COPY_FAILED: "+err.Error())
	}
	if err := copyFileData(exe, args[1]); err != nil {
		return fatal(1, "COPY_FAILED: "+err.Error())
	}
	if err := os.Chmod(args[1], 0o755); err != nil {
		return fatal(1, "COPY_FAILED: "+err.Error())
	}
	return 0
}
