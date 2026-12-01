package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"

	"golang.org/x/sys/unix"
)

// ctl is what a pods/exec into the run Pod runs (§2): it asks PID 1 to act and never runs the command itself.
// T4 has run and status; attach, kill, tar-in, tar-out and df come with T5.

const (
	exitRefused = 125 // the supervisor refused or failed to start the command
	exitLost    = 255 // the connection to the supervisor ended before the command did
)

func ctlMain(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}
	switch args[0] {
	case "status":
		return ctlStatus()
	case "run":
		return ctlRun(args[1:])
	default:
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}
}

func dialSupervisor() (*net.UnixConn, error) {
	return net.DialUnix("unixpacket", nil, &net.UnixAddr{Name: ctlSocket, Net: "unixpacket"})
}

func readReply(c *net.UnixConn) (ctlReply, error) {
	buf := make([]byte, maxRequest)
	n, err := c.Read(buf)
	if err != nil {
		return ctlReply{}, err
	}
	if n == 0 {
		return ctlReply{}, fmt.Errorf("connection closed")
	}
	var r ctlReply
	err = json.Unmarshal(buf[:n], &r)
	return r, err
}

func ctlStatus() int {
	c, err := dialSupervisor()
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: the supervisor is not running: "+err.Error())
		return exitLost
	}
	defer c.Close()
	b, _ := json.Marshal(ctlRequest{Op: "status"})
	if _, err := c.Write(b); err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}
	r, err := readReply(c)
	if err != nil || r.Status == nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: no status from the supervisor")
		return exitLost
	}
	out, _ := json.MarshalIndent(r.Status, "", "  ")
	fmt.Println(string(out))
	return 0
}

func ctlRun(args []string) int {
	req := ctlRequest{Op: "run", Cwd: "/"}
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--cwd" && i+1 < len(args):
			i++
			req.Cwd = args[i]
		case args[i] == "--env" && i+1 < len(args):
			i++
			req.Env = append(req.Env, args[i])
		case args[i] == "--":
			req.Argv = args[i+1:]
			i = len(args)
		default:
			fmt.Fprintln(os.Stderr, usage)
			return 2
		}
	}
	if len(req.Argv) == 0 {
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}
	c, err := dialSupervisor()
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: the supervisor is not running: "+err.Error())
		return exitLost
	}
	defer c.Close()
	b, _ := json.Marshal(req)
	if len(b) > maxRequest {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: the command and its environment are too long")
		return 2
	}
	if _, _, err := c.WriteMsgUnix(b, unix.UnixRights(0, 1, 2), nil); err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}
	for {
		r, err := readReply(c)
		if err != nil {
			fmt.Fprintln(os.Stderr, "orbit-sandbox-init: connection to the supervisor lost; the command's state is unknown")
			return exitLost
		}
		switch {
		case r.Error != "":
			fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+r.Error)
			return exitRefused
		case r.Exit != nil:
			return *r.Exit
		case r.Signal != 0:
			return 128 + r.Signal
		}
	}
}
