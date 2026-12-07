// Package adbwire speaks the device transport, not the host adb smart socket.
// Only the fixed device connection may supply a challenge to the Pod's key.
package adbwire

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"time"
)

const (
	DeviceAddress = "127.0.0.1:5555"
	MaxPayload    = 1 << 20
)

var ErrAuth = errors.New("adbd did not authenticate the profile key")

type Packet struct {
	Command    string
	Arg0, Arg1 uint32
	Data       []byte
}

func Read(r io.Reader, limit int) (Packet, error) {
	var h [24]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return Packet{}, err
	}
	le := binary.LittleEndian
	length := le.Uint32(h[12:])
	if le.Uint32(h[:]) != ^le.Uint32(h[20:]) || uint64(length) > uint64(limit) {
		return Packet{}, errors.New("invalid ADB packet header")
	}
	p := Packet{string(h[:4]), le.Uint32(h[4:]), le.Uint32(h[8:]), make([]byte, length)}
	_, err := io.ReadFull(r, p.Data)
	return p, err
}

func (p Packet) Send(w io.Writer) error {
	var h [24]byte
	copy(h[:4], p.Command)
	le := binary.LittleEndian
	le.PutUint32(h[4:], p.Arg0)
	le.PutUint32(h[8:], p.Arg1)
	le.PutUint32(h[12:], uint32(len(p.Data)))
	var sum uint32
	for _, b := range p.Data {
		sum += uint32(b)
	}
	le.PutUint32(h[16:], sum)
	le.PutUint32(h[20:], ^le.Uint32(h[:]))
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	if len(p.Data) == 0 {
		return nil
	}
	_, err := w.Write(p.Data)
	return err
}

func Hello() Packet {
	return Packet{"CNXN", 0x01000001, MaxPayload, []byte("host::features=shell_v2;\x00")}
}

// The challenge is already the 20-byte digest specified by the ADB protocol.
// Do not hash it again, send the public key, or forward AUTH to the runner.
func authenticate(c net.Conn, hello Packet, key *rsa.PrivateKey) (Packet, error) {
	if hello.Command != "CNXN" || !bytes.HasPrefix(hello.Data, []byte("host:")) {
		return Packet{}, errors.New("expected an ADB host connection")
	}
	if err := hello.Send(c); err != nil {
		return Packet{}, err
	}
	challenge, err := Read(c, 4096)
	if err != nil {
		return Packet{}, err
	}
	if challenge.Command != "AUTH" || challenge.Arg0 != 1 || len(challenge.Data) != sha1.Size {
		return Packet{}, ErrAuth
	}
	sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA1, challenge.Data)
	if err != nil {
		return Packet{}, err
	}
	if err = (Packet{"AUTH", 2, 0, sig}).Send(c); err != nil {
		return Packet{}, err
	}
	reply, err := Read(c, 4096)
	if err != nil {
		return Packet{}, err
	}
	if reply.Command != "CNXN" || !bytes.HasPrefix(reply.Data, []byte("device:")) {
		return Packet{}, ErrAuth
	}
	return reply, nil
}

// Relay privately authenticates the runner's CNXN, then preserves both byte
// streams, including device-initiated OPEN packets used by adb reverse.
func Relay(ctx context.Context, client io.ReadWriteCloser, key *rsa.PrivateKey) error {
	c, err := (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "tcp", DeviceAddress)
	if err != nil {
		return err
	}
	defer c.Close()
	stop := context.AfterFunc(ctx, func() { c.Close(); client.Close() })
	defer stop()
	hello, err := Read(client, 4096)
	if err != nil {
		return err
	}
	c.SetDeadline(time.Now().Add(5 * time.Second))
	device, err := authenticate(c, hello, key)
	if err != nil {
		return err
	}
	c.SetDeadline(time.Time{})
	if err = device.Send(client); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() {
		_, err := io.Copy(c, client)
		if err != nil {
			c.Close()
		} else {
			c.(*net.TCPConn).CloseWrite()
		}
		done <- err
	}()
	_, err = io.Copy(client, c)
	client.Close()
	c.Close()
	inputErr := <-done
	return errors.Join(err, inputErr)
}

// Shell runs one supervisor-owned command on a new authenticated transport.
// One local stream, shell v2 exit status, no PTY and bounded diagnostic output.
func Shell(ctx context.Context, key *rsa.PrivateKey, command string) (string, error) {
	c, err := (&net.Dialer{}).DialContext(ctx, "tcp", DeviceAddress)
	if err != nil {
		return "", err
	}
	defer c.Close()
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	if _, err = authenticate(c, Hello(), key); err != nil {
		return "", err
	}
	if err = (Packet{"OPEN", 1, 0, append([]byte("shell,v2,raw:"+command), 0)}).Send(c); err != nil {
		return "", err
	}
	var out bytes.Buffer
	var remote uint32
	for {
		p, err := Read(c, MaxPayload)
		if err != nil {
			return "", err
		}
		if p.Arg1 != 1 || (remote != 0 && p.Arg0 != remote) {
			return "", errors.New("unexpected ADB stream")
		}
		switch p.Command {
		case "OKAY":
			if remote != 0 || p.Arg0 == 0 {
				return "", errors.New("unexpected ADB open reply")
			}
			remote = p.Arg0
		case "WRTE":
			if remote == 0 || out.Len()+len(p.Data) > 64<<10 {
				return "", errors.New("invalid ADB shell output")
			}
			out.Write(p.Data)
			if err = (Packet{"OKAY", 1, remote, nil}).Send(c); err != nil {
				return "", err
			}
		case "CLSE":
			if remote == 0 {
				return "", errors.New("ADB shell service refused")
			}
			return shellOutput(out.Bytes())
		default:
			return "", errors.New("unexpected ADB command")
		}
	}
}

func shellOutput(data []byte) (string, error) {
	var out strings.Builder
	for len(data) >= 5 {
		id := data[0]
		n := int(binary.LittleEndian.Uint32(data[1:]))
		data = data[5:]
		if n > len(data) {
			break
		}
		switch id {
		case 1:
			out.Write(data[:n])
		case 2: // Never copy guest stderr to the Pod termination log.
		case 3:
			if n != 1 || len(data) != 1 {
				return "", errors.New("invalid Android shell exit")
			}
			if data[0] != 0 {
				return out.String(), fmt.Errorf("Android shell exited with status %d", data[0])
			}
			return out.String(), nil
		default:
			return "", errors.New("unexpected Android shell record")
		}
		data = data[n:]
	}
	return "", errors.New("incomplete Android shell response")
}
