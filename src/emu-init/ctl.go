package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"
)

func validate(args []string) error {
	if len(args) == 1 && (args[0] == "status" || args[0] == "screenshot") {
		return nil
	}
	if len(args) == 2 && args[0] == "reset" && validID(args[1]) {
		return nil
	}
	if len(args) > 0 && args[0] == "adb" {
		_, _, _, err := tunnelRequest(args)
		return err
	}
	return errors.New("invalid Android control arguments")
}
func (s *supervisor) listen(l net.Listener) {
	for {
		c, err := l.Accept()
		if err != nil {
			return
		}
		go s.handle(c)
	}
}
func (s *supervisor) handle(c net.Conn) {
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	reader := bufio.NewReaderSize(c, 256)
	line, err := reader.ReadSlice('\n')
	if err != nil {
		return
	}
	c.SetReadDeadline(time.Time{})
	args := strings.Split(strings.TrimSuffix(string(line), "\n"), " ")
	if err = validate(args); err != nil {
		fmt.Fprintln(c, err)
		return
	}
	var body []byte
	switch args[0] {
	case "status":
		body, err = json.Marshal(s.status())
		body = append(body, '\n')
	case "screenshot":
		body, err = s.capture()
	case "reset":
		var r *resetResult
		r, err = s.reset(args[1])
		if err == nil {
			select {
			case <-r.done:
				err = r.err
			case <-s.ctx.Done():
				err = errors.New("SANDBOX_STOPPED")
			}
		}
	case "adb":
		open, id, offset, _ := tunnelRequest(args)
		var t *tunnel
		var input uint64
		s.mu.Lock()
		t = s.tunnels[id]
		switch {
		case !s.state.Ready || s.ctx.Err() != nil:
			err = errors.New("Android device is not ready")
		case t == nil && !open:
			err = errors.New(lost)
		case t == nil && len(s.tunnels) >= 8:
			err = errors.New("Android ADB tunnel limit reached")
		default:
			if t == nil {
				t = newTunnel(s.access, id, s.key, func(old *tunnel) {
					s.mu.Lock()
					defer s.mu.Unlock()
					if s.tunnels[id] == old {
						delete(s.tunnels, id)
					}
				})
				s.tunnels[id] = t
			}
			input, err = t.attach(c, offset, open)
		}
		s.mu.Unlock()
		if err == nil {
			if _, err = io.WriteString(c, "OK\n"); err != nil {
				t.detach(c, false)
				return
			}
			t.stream(c, reader, offset, input)
			return
		}
	}
	if err != nil {
		fmt.Fprintln(c, err)
		return
	}
	if _, err = fmt.Fprintf(c, "OK %d\n", len(body)); err != nil {
		return
	}
	if len(body) > 0 {
		_, _ = c.Write(body)
	}
}
func ctl(args []string, in io.Reader, out io.Writer) error {
	if err := validate(args); err != nil {
		return err
	}
	c, err := net.DialTimeout("unix", socketPath, 3*time.Second)
	if err != nil {
		return err
	}
	defer c.Close()
	if _, err = fmt.Fprintln(c, strings.Join(args, " ")); err != nil {
		return err
	}
	r := bufio.NewReaderSize(c, 2048)
	line, err := r.ReadSlice('\n')
	if err != nil {
		return errors.New("Android supervisor did not reply")
	}
	if args[0] != "adb" {
		size, ok := strings.CutPrefix(strings.TrimSpace(string(line)), "OK ")
		if !ok {
			return errors.New(strings.TrimSpace(string(line)))
		}
		n, err := strconv.ParseInt(size, 10, 64)
		if err != nil || n < 0 || n > 32<<20 {
			return errors.New("invalid control reply size")
		}
		_, err = io.CopyN(out, r, n)
		return err
	}
	if string(line) != "OK\n" {
		return errors.New(strings.TrimSpace(string(line)))
	}
	if args[0] == "adb" {
		go func() {
			_, err := io.Copy(c, in)
			// pods/exec EOF is an attachment loss. An empty kind 0 record is
			// the explicit device disconnect and leaves output streaming.
			if err != nil {
				c.Close()
			} else {
				c.(*net.UnixConn).CloseWrite()
			}
		}()
	}
	_, err = io.Copy(out, r)
	return err
}
