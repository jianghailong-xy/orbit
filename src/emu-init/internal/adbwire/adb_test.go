package adbwire

import (
	"bytes"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"encoding/binary"
	"errors"
	"net"
	"testing"
	"time"
)

func TestDeviceAuth(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"authorized", "no challenge", "bad challenge", "wrong key"} {
		t.Run(mode, func(t *testing.T) {
			device, host := net.Pipe()
			defer host.Close()
			device.SetDeadline(time.Now().Add(2 * time.Second))
			done := make(chan error, 1)
			go func() {
				defer device.Close()
				p, err := Read(device, 4096)
				if err != nil || p.Command != "CNXN" {
					done <- errors.New("missing runner CNXN")
					return
				}
				welcome := Packet{"CNXN", 0x01000001, MaxPayload, []byte("device::features=shell_v2;")}
				if mode == "no challenge" {
					done <- welcome.Send(device)
					return
				}
				challenge := make([]byte, sha1.Size)
				rand.Read(challenge)
				if mode == "bad challenge" {
					done <- (Packet{"AUTH", 1, 0, challenge[:10]}).Send(device)
					return
				}
				err = (Packet{"AUTH", 1, 0, challenge}).Send(device)
				if err == nil {
					p, err = Read(device, 4096)
				}
				if err != nil || p.Command != "AUTH" || p.Arg0 != 2 {
					done <- errors.New("missing device-side signature")
					return
				}
				if err = rsa.VerifyPKCS1v15(&key.PublicKey, crypto.SHA1, challenge, p.Data); err != nil {
					done <- err
					return
				}
				if mode == "wrong key" {
					done <- (Packet{"AUTH", 1, 0, challenge}).Send(device)
					return
				}
				done <- welcome.Send(device)
			}()
			p, err := authenticate(host, Hello(), key)
			if mode == "authorized" {
				if err != nil || p.Command != "CNXN" {
					t.Fatalf("device reply %v, %v", p.Command, err)
				}
			} else if !errors.Is(err, ErrAuth) {
				t.Fatalf("expected auth refusal, got %v", err)
			}
			if err = <-done; err != nil {
				t.Fatal(err)
			}
		})
	}
}
func TestPacketBoundsAndShellExit(t *testing.T) {
	var packet bytes.Buffer
	(Packet{"WRTE", 1, 2, []byte("abcd")}).Send(&packet)
	if _, err := Read(&packet, 3); err == nil {
		t.Fatal("oversized payload accepted")
	}
	for _, test := range []struct {
		data []byte
		ok   bool
	}{
		{[]byte{1, 2, 0, 0, 0, 'o', 'k', 3, 1, 0, 0, 0, 0}, true}, {[]byte{3, 1, 0, 0, 0, 1}, false}, {[]byte{3, 1, 0}, false},
	} {
		_, err := shellOutput(test.data)
		if (err == nil) != test.ok {
			t.Errorf("%x: %v", test.data, err)
		}
	}
	h := make([]byte, 24)
	binary.LittleEndian.PutUint32(h[12:], ^uint32(0))
	if _, err := Read(bytes.NewReader(h), MaxPayload); err == nil {
		t.Fatal("invalid magic accepted")
	}
}
