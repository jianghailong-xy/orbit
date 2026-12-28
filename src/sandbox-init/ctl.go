package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync/atomic"

	"golang.org/x/sys/unix"
)

// ctl is what a pods/exec into the run Pod runs (§2). Command operations ask PID 1 to act.
// Worktree mount operations run in ctl itself and are absent from PID 1's control protocol.
//
// run and attach print the command's output and exit with its code (128+N for signal N). With --frames they speak
// the frames of protocol.go on stdin and stdout instead, which is what the apiserver relays (§8); a frames client's
// stdin ending means the client is gone, and the command is left running for a later attach.
//
// Without --frames, a client whose transport dies is noticed only when its output can no longer be written: a quiet
// command under a client with no stdin keeps that ctl attached, so the unattached kill never comes. Clients that may
// vanish (the apiserver's relay) use --frames with stdin attached.

const (
	exitRefused = 125 // the supervisor refused or failed to start the command
	exitLost    = 255 // the connection to the supervisor ended before the command did, or no client was attached
)

const ctlUsage = `usage:
  init ctl run [--cwd DIR] [--env K=V]... [--tty [--rows N --cols N]] [--frames] -- CMD [ARG...]
  init ctl attach [--tty] [--frames] ID [OFFSET]
  init ctl kill ID
  init ctl status
  init ctl tar-in PATH     (the archive on stdin)
  init ctl tar-out PATH    (the archive on stdout)
  init ctl df
  init ctl expose PORT --edge-key PUBKEY
  init ctl unexpose PORT [--release RELEASE]
  init ctl configure-service [--edge-key PUBKEY] (start spec and secrets JSON on stdin)
  init ctl service-logs [--component NAME] [--offset N | --tail N | --tail-bytes N] [--limit N]
  init ctl mount ID [--read-only]
  init ctl mount-attach ID
  init ctl mount-direct ID (open the mount daemon's direct listener and print its port)
  init ctl unmount [ID]
  init ctl mount-stats     (the mount daemon's latency totals, as JSON)`

func ctlMain(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, ctlUsage)
		return 2
	}
	op, args := args[0], args[1:]
	switch {
	case op == "mount" || op == "mount-attach" || op == "mount-direct" || op == "unmount":
		// OPEN carries the attach key. Protect ctl before reading any of its input.
		if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
			if op == "unmount" {
				fmt.Fprintln(os.Stderr, err)
			} else {
				_ = mountControl(os.Stdout, map[string]string{"error": err.Error()})
			}
			return exitRefused
		}
		return ctlMountCommand(op, args, os.Stdin, os.Stdout, os.Stderr, systemMountCtl{})
	case op == "mount-stats" && len(args) == 0:
		return ctlMountStats(volRoot, os.Stdout, os.Stderr)
	case op == "service-ready" && len(args) == 0:
		var out bytes.Buffer
		if ctlQuery(controlAddr(), ctlRequest{Op: "status"}, &out, io.Discard) != 0 {
			return 1
		}
		var st status
		if json.Unmarshal(out.Bytes(), &st) != nil || st.State != "confined" {
			return 1
		}
		return 0
	case (op == "status" || op == "df") && len(args) == 0:
		return ctlQuery(controlAddr(), ctlRequest{Op: op}, os.Stdout, os.Stderr)
	case op == "kill" && len(args) == 1:
		return ctlQuery(controlAddr(), ctlRequest{Op: op, ID: args[0]}, os.Stdout, os.Stderr)
	case op == "expose":
		req, ok := parseExposeArgs(args)
		if !ok {
			fmt.Fprintln(os.Stderr, ctlUsage)
			return 2
		}
		return ctlQuery(controlAddr(), req, os.Stdout, os.Stderr)
	case op == "unexpose":
		req, ok := parseUnexposeArgs(args)
		if !ok {
			fmt.Fprintln(os.Stderr, ctlUsage)
			return 2
		}
		return ctlQuery(controlAddr(), req, os.Stdout, os.Stderr)
	case op == "configure-service":
		// Stdin carries service secrets. Protect ctl before reading any input.
		if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
			fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
			return exitRefused
		}
		edgeKey, ok := parseConfigureServiceArgs(args)
		if !ok {
			fmt.Fprintln(os.Stderr, ctlUsage)
			return 2
		}
		return ctlConfigureService(controlAddr(), edgeKey, os.Stdin, os.Stdout, os.Stderr)
	case op == "service-logs":
		req, ok := parseServiceLogsArgs(args)
		if !ok {
			fmt.Fprintln(os.Stderr, ctlUsage)
			return 2
		}
		return ctlServiceLogs(controlAddr(), req, os.Stdout, os.Stderr)
	case (op == "tar-in" || op == "tar-out") && len(args) == 1:
		return ctlWithFds(controlAddr(), ctlRequest{Op: op, Path: args[0]})
	case op == "run" || op == "attach":
		req, frames, ok := parseSessionArgs(op, args)
		if !ok {
			fmt.Fprintln(os.Stderr, ctlUsage)
			return 2
		}
		var resizes chan size
		if req.Tty && !frames {
			if restore, err := makeRaw(0); err == nil {
				defer restore()
				if ws, err := unix.IoctlGetWinsize(0, unix.TIOCGWINSZ); err == nil && req.Rows == 0 {
					req.Rows, req.Cols = ws.Row, ws.Col
				}
				resizes = make(chan size, 1)
				winch := make(chan os.Signal, 1)
				signal.Notify(winch, unix.SIGWINCH)
				go func() {
					for range winch {
						if ws, err := unix.IoctlGetWinsize(0, unix.TIOCGWINSZ); err == nil {
							resizes <- size{Rows: ws.Row, Cols: ws.Col}
						}
					}
				}()
			}
		}
		out := bufio.NewWriterSize(os.Stdout, 1<<16)
		return ctlSession(controlAddr(), req, frames, os.Stdin, flushWriter{out}, os.Stderr, resizes)
	default:
		fmt.Fprintln(os.Stderr, ctlUsage)
		return 2
	}
}

// flushWriter flushes after every write, so output reaches the client as it comes and a write error shows at once.
type flushWriter struct{ w *bufio.Writer }

func (f flushWriter) Write(p []byte) (int, error) {
	n, err := f.w.Write(p)
	if err == nil {
		err = f.w.Flush()
	}
	return n, err
}

func parseSessionArgs(op string, args []string) (ctlRequest, bool, bool) {
	req := ctlRequest{Op: op}
	frames := false
	var rest []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--frames":
			frames = true
		case a == "--tty":
			req.Tty = true
		case op == "run" && a == "--cwd" && i+1 < len(args):
			i++
			req.Cwd = args[i]
		case op == "run" && a == "--env" && i+1 < len(args):
			i++
			req.Env = append(req.Env, args[i])
		case op == "run" && (a == "--rows" || a == "--cols") && i+1 < len(args):
			i++
			n, err := strconv.ParseUint(args[i], 10, 16)
			if err != nil || n == 0 {
				return req, false, false
			}
			if a == "--rows" {
				req.Rows = uint16(n)
			} else {
				req.Cols = uint16(n)
			}
		case op == "run" && a == "--":
			req.Argv = args[i+1:]
			i = len(args)
		case op == "attach" && len(a) > 0 && a[0] != '-':
			rest = append(rest, a)
		default:
			return req, false, false
		}
	}
	if op == "run" {
		return req, frames, len(req.Argv) > 0 && (req.Rows == 0) == (req.Cols == 0)
	}
	if len(rest) < 1 || len(rest) > 2 {
		return req, false, false
	}
	req.ID = rest[0]
	if len(rest) == 2 {
		off, err := strconv.ParseInt(rest[1], 10, 64)
		if err != nil || off < 0 {
			return req, false, false
		}
		req.Offset = off
	}
	return req, frames, true
}

func parsePortArg(raw string) (int, bool) {
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 65535 {
		return 0, false
	}
	return n, true
}

// parseExposeArgs parses `ctl expose PORT [--edge-key PUBKEY]`.
func parseExposeArgs(args []string) (ctlRequest, bool) {
	req := ctlRequest{Op: "expose"}
	havePort := false
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--edge-key" && i+1 < len(args):
			i++
			req.EdgeKey = args[i]
		case strings.HasPrefix(a, "--edge-key="):
			req.EdgeKey = strings.TrimPrefix(a, "--edge-key=")
		case len(a) > 0 && a[0] != '-' && !havePort:
			p, ok := parsePortArg(a)
			if !ok {
				return req, false
			}
			req.Port = p
			havePort = true
		default:
			return req, false
		}
	}
	return req, havePort
}

// parseUnexposeArgs parses `ctl unexpose PORT [--release RELEASE]`.
func parseUnexposeArgs(args []string) (ctlRequest, bool) {
	req := ctlRequest{Op: "unexpose"}
	havePort := false
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--release" && i+1 < len(args):
			i++
			if strings.TrimSpace(args[i]) == "" {
				return ctlRequest{}, false
			}
			req.Release = args[i]
		case strings.HasPrefix(a, "--release="):
			val := strings.TrimPrefix(a, "--release=")
			if strings.TrimSpace(val) == "" {
				return ctlRequest{}, false
			}
			req.Release = val
		case len(a) > 0 && a[0] != '-' && !havePort:
			p, ok := parsePortArg(a)
			if !ok {
				return ctlRequest{}, false
			}
			req.Port = p
			havePort = true
		default:
			return ctlRequest{}, false
		}
	}
	return req, havePort
}

// parseConfigureServiceArgs parses `ctl configure-service [--edge-key PUBKEY]`.
func parseConfigureServiceArgs(args []string) (string, bool) {
	var edgeKey string
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--edge-key" && i+1 < len(args):
			i++
			edgeKey = args[i]
		case strings.HasPrefix(a, "--edge-key="):
			edgeKey = strings.TrimPrefix(a, "--edge-key=")
		default:
			return "", false
		}
	}
	return edgeKey, true
}

// parseServiceLogsArgs parses `ctl service-logs [--component NAME] [--offset N | --tail N | --tail-bytes N] [--limit N]`.
func parseServiceLogsArgs(args []string) (serviceLogsRequest, bool) {
	var req serviceLogsRequest
	modes := 0
	for i := 0; i < len(args); i++ {
		a := args[i]
		nextVal := func() (string, bool) {
			if eq := strings.IndexByte(a, '='); eq >= 0 {
				return a[eq+1:], true
			}
			if i+1 < len(args) {
				i++
				return args[i], true
			}
			return "", false
		}
		switch {
		case a == "--component" || strings.HasPrefix(a, "--component="):
			name, ok := nextVal()
			if !ok || !serviceComponentRe.MatchString(name) {
				return req, false
			}
			req.Component = name
		case a == "--offset" || strings.HasPrefix(a, "--offset="):
			raw, ok := nextVal()
			if !ok {
				return req, false
			}
			off, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || off < 0 {
				return req, false
			}
			req.Offset = &off
			modes++
		case a == "--tail" || strings.HasPrefix(a, "--tail="):
			raw, ok := nextVal()
			if !ok {
				return req, false
			}
			n, err := strconv.Atoi(raw)
			if err != nil || n <= 0 {
				return req, false
			}
			req.Tail = n
			modes++
		case a == "--tail-bytes" || strings.HasPrefix(a, "--tail-bytes="):
			raw, ok := nextVal()
			if !ok {
				return req, false
			}
			n, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || n <= 0 {
				return req, false
			}
			req.TailBytes = n
			modes++
		case a == "--limit" || strings.HasPrefix(a, "--limit="):
			raw, ok := nextVal()
			if !ok {
				return req, false
			}
			n, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || n <= 0 {
				return req, false
			}
			req.Limit = n
		default:
			return req, false
		}
	}
	if modes > 1 {
		return req, false
	}
	return req, true
}

func ctlConfigureService(addr, edgeKey string, in io.Reader, out, errw io.Writer) int {
	raw, err := io.ReadAll(io.LimitReader(in, maxServiceConfigBytes+1))
	defer clear(raw)
	if err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: reading service spec: "+err.Error())
		return exitRefused
	}
	if len(raw) > maxServiceConfigBytes {
		fmt.Fprintln(errw, "orbit-sandbox-init: service spec exceeds 1 MiB limit")
		return exitRefused
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		fmt.Fprintln(errw, "orbit-sandbox-init: configure-service needs a JSON spec on stdin")
		return 2
	}

	c, err := dialSupervisor(addr)
	if err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: the supervisor is not running: "+err.Error())
		return exitLost
	}
	defer c.Close()

	reqBytes, _ := json.Marshal(ctlRequest{Op: "configure-service", EdgeKey: edgeKey})
	if _, err := c.Write(reqBytes); err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}

	rem := raw
	for len(rem) > 0 {
		n := len(rem)
		if n > maxChunk {
			n = maxChunk
		}
		pkt := make([]byte, 1+n)
		pkt[0] = kindStdin
		copy(pkt[1:], rem[:n])
		_, werr := c.Write(pkt)
		clear(pkt)
		if werr != nil {
			fmt.Fprintln(errw, "orbit-sandbox-init: "+werr.Error())
			return exitLost
		}
		rem = rem[n:]
	}
	if _, err := c.Write([]byte{kindStdin}); err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}

	m, err := readControl(c)
	if err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: no answer from the supervisor")
		return exitLost
	}
	if m.Error != "" {
		fmt.Fprintln(errw, "orbit-sandbox-init: "+m.Error)
		return exitRefused
	}
	if m.ConfigureService == nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: an answer with nothing in it")
		return exitLost
	}
	b, _ := json.MarshalIndent(m.ConfigureService, "", "  ")
	fmt.Fprintln(out, string(b))
	return 0
}

func ctlServiceLogs(addr string, req serviceLogsRequest, out, errw io.Writer) int {
	c, err := dialSupervisor(addr)
	if err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: the supervisor is not running: "+err.Error())
		return exitLost
	}
	defer c.Close()

	b, _ := json.Marshal(ctlRequest{Op: "service-logs", ServiceLogs: &req})
	if _, err := c.Write(b); err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}

	var data bytes.Buffer
	buf := make([]byte, maxRequest)
	for {
		n, err := c.Read(buf)
		if err != nil || n == 0 {
			fmt.Fprintln(errw, "orbit-sandbox-init: no answer from the supervisor")
			return exitLost
		}
		switch buf[0] {
		case kindStdout:
			data.Write(buf[1:n])
		case kindControl:
			var m control
			if err := json.Unmarshal(buf[1:n], &m); err != nil {
				fmt.Fprintln(errw, "orbit-sandbox-init: invalid supervisor reply: "+err.Error())
				return exitLost
			}
			if m.Error != "" {
				fmt.Fprintln(errw, "orbit-sandbox-init: "+m.Error)
				return exitRefused
			}
			if m.ServiceLogs == nil {
				fmt.Fprintln(errw, "orbit-sandbox-init: an answer with nothing in it")
				return exitLost
			}
			m.ServiceLogs.Data = data.String()
			enc, _ := json.MarshalIndent(m.ServiceLogs, "", "  ")
			fmt.Fprintln(out, string(enc))
			return 0
		}
	}
}

// controlAddr is where PID 1 listens: a hosted service's Pod has a socket file only root can reach (serve.go).
func controlAddr() string {
	if _, err := os.Lstat(serviceCtlSocket); err == nil {
		return serviceCtlSocket
	}
	return ctlSocket
}

func dialSupervisor(addr string) (*net.UnixConn, error) {
	return net.DialUnix("unixpacket", nil, &net.UnixAddr{Name: addr, Net: "unixpacket"})
}

// readControl reads packets until a control message.
func readControl(c *net.UnixConn) (control, error) {
	buf := make([]byte, maxRequest)
	for {
		n, err := c.Read(buf)
		if err != nil {
			return control{}, err
		}
		if n == 0 {
			return control{}, io.EOF
		}
		if buf[0] != kindControl {
			continue
		}
		var m control
		err = json.Unmarshal(buf[1:n], &m)
		return m, err
	}
}

// ctlQuery is status, df and kill: one request, one answer, printed as JSON.
func ctlQuery(addr string, req ctlRequest, out, errw io.Writer) int {
	c, err := dialSupervisor(addr)
	if err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: the supervisor is not running: "+err.Error())
		return exitLost
	}
	defer c.Close()
	b, _ := json.Marshal(req)
	if _, err := c.Write(b); err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}
	m, err := readControl(c)
	if err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: no answer from the supervisor")
		return exitLost
	}
	if m.Error != "" {
		fmt.Fprintln(errw, "orbit-sandbox-init: "+m.Error)
		return exitRefused
	}
	var v any
	switch {
	case m.Status != nil:
		v = m.Status
	case m.Df != nil:
		v = m.Df
	case m.Kill != nil:
		v = m.Kill
	case m.Expose != nil:
		v = m.Expose
	case m.Unexpose != nil:
		v = m.Unexpose
	default:
		fmt.Fprintln(errw, "orbit-sandbox-init: an answer with nothing in it")
		return exitLost
	}
	b, _ = json.MarshalIndent(v, "", "  ")
	fmt.Fprintln(out, string(b))
	if m.Kill != nil && m.Kill.Left > 0 {
		return 1
	}
	return 0
}

// ctlSession is run and attach: it sends the request, relays stdin (and resizes) to the command and its output
// back, and exits with the command's end.
func ctlSession(addr string, req ctlRequest, frames bool, in io.Reader, out, errw io.Writer, resizes <-chan size) int {
	c, err := dialSupervisor(addr)
	if err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: the supervisor is not running: "+err.Error())
		return exitLost
	}
	defer c.Close()
	b, _ := json.Marshal(req)
	if len(b) > maxRequest {
		fmt.Fprintln(errw, "orbit-sandbox-init: the command and its environment are too long")
		return 2
	}
	if _, err := c.Write(b); err != nil {
		fmt.Fprintln(errw, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}

	var clientGone atomic.Bool
	started := make(chan struct{})
	go func() {
		<-started // nothing goes to the command before it exists
		if frames {
			relayFrames(c, in)
			clientGone.Store(true)
			c.Close() // the client is gone: detach, and leave the command running
			return
		}
		relayRaw(c, in)
	}()
	if resizes != nil {
		go func() {
			for sz := range resizes {
				if _, err := c.Write(controlPacket(control{Resize: &sz})); err != nil {
					return
				}
			}
		}()
	}

	buf := make([]byte, maxRequest)
	isStarted := false
	for {
		n, err := c.Read(buf)
		if err != nil || n == 0 {
			if clientGone.Load() {
				return exitLost
			}
			fmt.Fprintln(errw, "orbit-sandbox-init: connection to the supervisor lost; the command's state is unknown")
			return exitLost
		}
		kind, p := buf[0], buf[1:n]
		if frames {
			if err := writeFrame(out, kind, p); err != nil {
				return exitLost // the client is gone
			}
		}
		switch kind {
		case kindStdout, kindStderr:
			if frames {
				continue
			}
			w := out
			if kind == kindStderr {
				w = errw
			}
			if _, err := w.Write(p); err != nil {
				return exitLost
			}
		case kindControl:
			var m control
			if json.Unmarshal(p, &m) != nil {
				continue
			}
			switch {
			case m.Error != "":
				if !frames {
					fmt.Fprintln(errw, "orbit-sandbox-init: "+m.Error)
				}
				return exitRefused
			case m.Started != nil && !isStarted:
				isStarted = true
				close(started)
			case m.Exit != nil:
				return exitCode(m.Exit, frames, errw)
			}
		}
	}
}

// exitCode is the exit code for how a command ended: its own code, 128+N for signal N, and 255 when no client was
// attached for the limit or the sandbox stopped under it (§8: a lost transport, not a failure of the command).
func exitCode(e *ended, frames bool, errw io.Writer) int {
	say := func(msg string) {
		if !frames {
			fmt.Fprintln(errw, "orbit-sandbox-init: "+msg)
		}
	}
	switch {
	case e.Killed == killedUnattached:
		say("the command was killed after 10 minutes without a client")
		return exitLost
	case e.Killed == killedSandboxStop && e.Code == nil:
		say("the sandbox stopped while the command ran")
		return exitLost
	case e.Code != nil:
		return *e.Code
	case e.Signal != 0:
		return 128 + e.Signal
	}
	return exitLost
}

// relayRaw sends stdin to the command as it comes, and closes the command's stdin at its end.
func relayRaw(c *net.UnixConn, in io.Reader) {
	buf := make([]byte, 1+maxChunk)
	buf[0] = kindStdin
	for {
		n, err := in.Read(buf[1:])
		if n > 0 {
			if _, werr := c.Write(buf[:1+n]); werr != nil {
				return
			}
		}
		if err != nil {
			_, _ = c.Write([]byte{kindStdin})
			return
		}
	}
}

// relayFrames passes the client's stdin frames and resizes to the command until the client's stream ends.
func relayFrames(c *net.UnixConn, in io.Reader) {
	for {
		kind, p, err := readFrame(in)
		if err != nil {
			return
		}
		switch kind {
		case kindStdin:
			if len(p) == 0 {
				if _, err := c.Write([]byte{kindStdin}); err != nil {
					return
				}
			}
			for len(p) > 0 {
				n := min(len(p), maxChunk)
				if _, err := c.Write(append([]byte{kindStdin}, p[:n]...)); err != nil {
					return
				}
				p = p[n:]
			}
		case kindControl:
			if _, err := c.Write(append([]byte{kindControl}, p...)); err != nil {
				return
			}
		}
	}
}

// ctlWithFds is tar-in and tar-out: the caller's stdin, stdout and stderr go to PID 1, which gives them to the
// helper, so the archive never passes through this process.
func ctlWithFds(addr string, req ctlRequest) int {
	c, err := dialSupervisor(addr)
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: the supervisor is not running: "+err.Error())
		return exitLost
	}
	defer c.Close()
	b, _ := json.Marshal(req)
	if _, _, err := c.WriteMsgUnix(b, unix.UnixRights(0, 1, 2), nil); err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
		return exitLost
	}
	m, err := readControl(c)
	switch {
	case err != nil:
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: connection to the supervisor lost; the copy's state is unknown")
		return exitLost
	case m.Error != "":
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+m.Error)
		return exitRefused
	case m.Exit != nil:
		return exitCode(m.Exit, true, os.Stderr)
	}
	return exitLost
}
