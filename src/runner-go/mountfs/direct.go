package mountfs

import (
	"bytes"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"sync"
	"time"
)

// The direct transport (plan §6.13, contract §11): a Cloud runner's stream to the daemon over TCP,
// inside TLS keyed from K. It only ever carries a reattach (Attach); OPEN, and so K, crosses the
// relay alone.

const (
	// DirectPort is the daemon's direct listener in the sandbox's run Pod.
	DirectPort = 7420
	// DirectALPN names what runs inside TLS.
	DirectALPN = "orbit-mount/1"

	tlsLabelDaemon = "orbit-mount/1 tls daemon"
	tlsLabelRunner = "orbit-mount/1 tls runner"
)

// DirectKeys derives the direct transport's two Ed25519 keys from K and the mount id: the daemon's
// from HMAC-SHA256(K, "orbit-mount/1 tls daemon" ‖ id), the runner's from the runner's label.
func DirectKeys(k, mountID []byte) (daemon, runner ed25519.PrivateKey) {
	seed := func(label string) []byte {
		h := hmac.New(sha256.New, k)
		h.Write([]byte(label))
		h.Write(mountID)
		return h.Sum(nil)
	}
	return ed25519.NewKeyFromSeed(seed(tlsLabelDaemon)), ed25519.NewKeyFromSeed(seed(tlsLabelRunner))
}

// errDirectPeer is a TLS peer that did not present the other end's key: not this mount's daemon or
// runner, whatever it says.
var errDirectPeer = errors.New("the direct peer did not present this mount's key")

// DirectTLS is one end's TLS configuration: it presents a self-signed certificate of own and
// admits exactly one certificate, of peer's key. Names, dates and chains are not read; TLS 1.3 and
// the ALPN are required. The same configuration serves as client and as server.
func DirectTLS(own ed25519.PrivateKey, peer ed25519.PublicKey) (*tls.Config, error) {
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "orbit-mount"},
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
		NextProtos:         []string{DirectALPN},
		ClientAuth:         tls.RequireAnyClientCert,
		InsecureSkipVerify: true, // no chain to verify: VerifyConnection pins the peer's key
		VerifyConnection: func(cs tls.ConnectionState) error {
			if cs.NegotiatedProtocol != DirectALPN || len(cs.PeerCertificates) != 1 {
				return errDirectPeer
			}
			got, ok := cs.PeerCertificates[0].PublicKey.(ed25519.PublicKey)
			if !ok || !bytes.Equal(got, peer) {
				return errDirectPeer
			}
			return nil
		},
	}, nil
}

// DirectLink carries a stream over a direct connection: a u32 length and one whole message each way,
// the daemon's own framing, presented to the file server as the fragments a Link carries.
type DirectLink struct {
	conn    net.Conn
	wmu     sync.Mutex
	writing []byte   // the message whose fragments are still arriving from the writer
	frags   [][]byte // the fragments of the message read last, not yet taken
	once    sync.Once
}

// NewDirectLink wraps a connection whose TLS handshake has finished.
func NewDirectLink(conn net.Conn) *DirectLink { return &DirectLink{conn: conn} }

func (l *DirectLink) ReadFragment() ([]byte, error) {
	if len(l.frags) == 0 {
		var n [4]byte
		if _, err := io.ReadFull(l.conn, n[:]); err != nil {
			return nil, err
		}
		size := binary.BigEndian.Uint32(n[:])
		if size == 0 || size > MaxMessage {
			return nil, newProtocolError(ProtoMalformed, "a direct message of %d bytes", size)
		}
		wire := make([]byte, size)
		if _, err := io.ReadFull(l.conn, wire); err != nil {
			return nil, err
		}
		l.frags = SplitMessage(wire)
	}
	f := l.frags[0]
	l.frags = l.frags[1:]
	return f, nil
}

func (l *DirectLink) WriteFragment(p []byte) error {
	if len(p) < 1 {
		return fmt.Errorf("an empty mount fragment")
	}
	l.wmu.Lock()
	defer l.wmu.Unlock()
	if l.writing == nil {
		l.writing = make([]byte, 4, 4+len(p)-1) // the length goes in front once the message is whole
	}
	l.writing = append(l.writing, p[1:]...)
	if p[0]&fragmentFlagMore != 0 {
		return nil
	}
	out := l.writing
	l.writing = nil
	binary.BigEndian.PutUint32(out, uint32(len(out)-4))
	_, err := l.conn.Write(out)
	return err
}

// Close closes the connection under TLS at once: no close_notify, which a stalled peer could hold
// up for 5 s while the stream's loss waits on it.
func (l *DirectLink) Close() error {
	var err error
	l.once.Do(func() {
		c := l.conn
		if t, ok := c.(*tls.Conn); ok {
			c = t.NetConn()
		}
		err = c.Close()
	})
	return err
}
