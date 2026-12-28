package main

import (
	"bufio"
	"bytes"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"time"
)

// The direct path (plan §6.13, contract §11). A Cloud runner in the sandbox's cluster may carry
// the mount's stream over TCP instead of the relay. The daemon opens one listener, on demand, and
// treats every connection to it as it treats the rendezvous's: HELLO, PROVE, ACCEPT, under the
// same bound of unproven connections. TLS around it is keyed from K, so only the mount's runner
// gets as far as HELLO, and nothing on the network can read or change the stream.

const (
	mountDirectPort = 7420
	mountDirectALPN = "orbit-mount/1"
)

// mountDirectAddr is where the listener binds; tests move it off the fixed port.
var mountDirectAddr = fmt.Sprintf(":%d", mountDirectPort)

// mountDirectSocket is the control socket ctl mount-direct asks the daemon through.
func mountDirectSocket(id string) string { return "@orbit-mount-direct/" + id }

// directKeys derives the direct path's two keys from K and the mount id (contract §11).
func directKeys(k, id []byte) (daemon, runner ed25519.PrivateKey) {
	seed := func(label string) []byte {
		h := hmac.New(sha256.New, k)
		h.Write([]byte(label))
		h.Write(id)
		return h.Sum(nil)
	}
	return ed25519.NewKeyFromSeed(seed("orbit-mount/1 tls daemon")), ed25519.NewKeyFromSeed(seed("orbit-mount/1 tls runner"))
}

var errDirectPeer = errors.New("the direct peer did not present this mount's key")

// pinnedEd25519TLS presents own's self-signed certificate and admits only peers whose certificate
// carries an Ed25519 public key accepted by matchPeer: no names, dates or chains. TLS 1.3 and
// alpn are required.
func pinnedEd25519TLS(own ed25519.PrivateKey, alpn, commonName string, matchPeer func(ed25519.PublicKey) bool, peerErr error) (*tls.Config, error) {
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: commonName},
		NotBefore:    time.Unix(0, 0).UTC(),
		NotAfter:     time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, own.Public(), own)
	if err != nil {
		return nil, err
	}
	return &tls.Config{
		Certificates:       []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: own}},
		MinVersion:         tls.VersionTLS13,
		NextProtos:         []string{alpn},
		ClientAuth:         tls.RequireAnyClientCert,
		InsecureSkipVerify: true, // no chain to verify: VerifyConnection pins the peer's key
		VerifyConnection: func(cs tls.ConnectionState) error {
			if cs.NegotiatedProtocol != alpn || len(cs.PeerCertificates) != 1 {
				return peerErr
			}
			got, ok := cs.PeerCertificates[0].PublicKey.(ed25519.PublicKey)
			if !ok || !matchPeer(got) {
				return peerErr
			}
			return nil
		},
	}, nil
}

// directTLS presents own's self-signed certificate and admits exactly one certificate, of peer's
// key: no names, dates or chains. TLS 1.3 and the ALPN are required.
func directTLS(own ed25519.PrivateKey, peer ed25519.PublicKey) (*tls.Config, error) {
	return pinnedEd25519TLS(own, mountDirectALPN, "orbit-mount", func(got ed25519.PublicKey) bool {
		return bytes.Equal(got, peer)
	}, errDirectPeer)
}

// openDirect opens the direct listener once and returns its port. The handshake, and the TLS
// handshake inside its first read, run under listen's bound and prove's deadlines.
func (d *mountDaemon) openDirect() (int, error) {
	d.directMu.Lock()
	defer d.directMu.Unlock()
	if d.directLn == nil {
		own, runner := directKeys(d.open.K[:], d.id[:])
		cfg, err := directTLS(own, runner.Public().(ed25519.PublicKey))
		if err != nil {
			return 0, err
		}
		ln, err := net.Listen("tcp", mountDirectAddr)
		if err != nil {
			return 0, fmt.Errorf("the mount's direct port is not available: %w", err)
		}
		d.directLn = ln
		go d.listen(tls.NewListener(ln, cfg))
	}
	return d.directLn.Addr().(*net.TCPAddr).Port, nil
}

// serveDirectControl answers each connection to the control socket with the direct listener's
// port, opening it first, or with why it could not, one connection at a time. Any process in the
// sandbox may ask: the listener admits only the mount's runner, and only through the NetworkPolicy
// the apiserver writes for it.
func (d *mountDaemon) serveDirectControl(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		answer := map[string]any{}
		if port, err := d.openDirect(); err != nil {
			answer["error"] = err.Error()
		} else {
			answer["port"] = port
		}
		b, _ := json.Marshal(answer)
		_ = c.SetWriteDeadline(time.Now().Add(2 * time.Second))
		_, _ = c.Write(append(b, '\n'))
		c.Close()
	}
}

// askDirect is ctl mount-direct's question to the daemon a record names: the port of its direct
// listener, opened if it was not.
func askDirect(vol, id string) (int, error) {
	c, err := dialRecordedDaemon(vol, mountDirectSocket(id), id)
	if err != nil {
		return 0, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(10 * time.Second))
	line, err := bufio.NewReader(c).ReadBytes('\n')
	if err != nil {
		return 0, fmt.Errorf("the mount daemon did not answer: %w", err)
	}
	var answer struct {
		Port  int    `json:"port"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(line, &answer); err != nil {
		return 0, fmt.Errorf("the mount daemon answered something else: %w", err)
	}
	if answer.Error != "" {
		return 0, errors.New(answer.Error)
	}
	if answer.Port <= 0 || answer.Port > 65535 {
		return 0, fmt.Errorf("the mount daemon answered port %d", answer.Port)
	}
	return answer.Port, nil
}
