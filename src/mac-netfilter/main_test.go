package main

import (
	"bytes"
	"context"
	"log"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/containers/gvisor-tap-vsock/pkg/types"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/checksum"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
)

func TestMain(m *testing.M) {
	if os.Getenv("ORBIT_NETFILTER_TEST") != "" {
		main()
	}
	os.Exit(m.Run())
}

// The program ends as its child does, and the child holds the guest's end of the network as fd 3.
func TestExitsAsItsChild(t *testing.T) {
	for script, want := range map[string]int{"exit 0": 0, "exit 7": 7, "kill -9 $$": 137, "test -S /dev/fd/3 && exit 5": 5} {
		cmd := exec.Command(os.Args[0], "--", "/bin/sh", "-c", script)
		cmd.Env = append(os.Environ(), "ORBIT_NETFILTER_TEST=1")
		out, _ := cmd.CombinedOutput()
		if got := cmd.ProcessState.ExitCode(); got != want {
			t.Errorf("%q: exit %d, want %d: %s", script, got, want, out)
		}
	}
	cmd := exec.Command(os.Args[0], "--", "/no/such/program")
	cmd.Env = append(os.Environ(), "ORBIT_NETFILTER_TEST=1")
	if out, _ := cmd.CombinedOutput(); cmd.ProcessState.ExitCode() != exitFilter || !strings.Contains(string(out), "no such file") {
		t.Errorf("a child that cannot start: %v: %s", cmd.ProcessState, out)
	}
}

// A flow over the limit is refused before it is dialled, and one that is refused for its target holds no place.
func TestUDPFlowsAreLimited(t *testing.T) {
	private := stack.TransportEndpointID{LocalAddress: tcpip.AddrFrom4([4]byte{10, 0, 0, 1}), LocalPort: 53}
	f := udp.NewForwarder(stack.New(stack.Options{}), handleUDP)
	for range maxUDP + 1 {
		if f.HandlePacket(private, stack.NewPacketBuffer(stack.PacketBufferOptions{})) {
			t.Fatal("a private target was taken")
		}
	}
	if n := len(udpFlows); n != 0 {
		t.Fatalf("%d places are held by refused flows", n)
	}
	for range maxUDP {
		udpFlows <- struct{}{}
	}
	defer func() {
		for range maxUDP {
			<-udpFlows
		}
	}()
	if handleUDP(nil) {
		t.Error("a flow over the limit was taken")
	}
}

// guest is a machine's end of the network, which speaks bare Ethernet frames.
type guest struct {
	t    *testing.T
	conn net.Conn
}

var guestMAC, guestIP = tcpip.LinkAddress("\x02\x00\x00\x00\x00\x02"), tcpip.AddrFrom4([4]byte{192, 168, 64, 2})

func newGuest(t *testing.T) guest {
	sw, err := newNetwork()
	if err != nil {
		t.Fatal(err)
	}
	ours, file, err := socketPair()
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.FileConn(file)
	file.Close()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = sw.Accept(ctx, ours, types.VfkitProtocol) }()
	t.Cleanup(func() { cancel(); conn.Close(); ours.Close() })
	return guest{t, conn}
}

// ask sends one frame and returns the first answer that match takes, or nil after wait.
func (g guest) ask(to tcpip.LinkAddress, kind tcpip.NetworkProtocolNumber, payload []byte, wait time.Duration, match func(header.Ethernet) bool) header.Ethernet {
	g.t.Helper()
	frame := make([]byte, header.EthernetMinimumSize, header.EthernetMinimumSize+len(payload))
	header.Ethernet(frame).Encode(&header.EthernetFields{SrcAddr: guestMAC, DstAddr: to, Type: kind})
	if _, err := g.conn.Write(append(frame, payload...)); err != nil {
		g.t.Fatal(err)
	}
	_ = g.conn.SetReadDeadline(time.Now().Add(wait))
	for b := make([]byte, 2048); ; {
		n, err := g.conn.Read(b)
		if err != nil {
			return nil
		}
		if e := header.Ethernet(b[:n]); match(e) {
			return e
		}
	}
}

// arp asks who has ip.
func (g guest) arp(ip tcpip.Address, wait time.Duration) bool {
	q := make(header.ARP, header.ARPSize)
	q.SetIPv4OverEthernet()
	q.SetOp(header.ARPRequest)
	copy(q.HardwareAddressSender(), guestMAC)
	copy(q.ProtocolAddressSender(), guestIP.AsSlice())
	copy(q.ProtocolAddressTarget(), ip.AsSlice())
	return g.ask(header.EthernetBroadcastAddress, header.ARPProtocolNumber, q, wait, func(e header.Ethernet) bool {
		a := header.ARP(e[header.EthernetMinimumSize:])
		return e.Type() == header.ARPProtocolNumber && a.Op() == header.ARPReply && bytes.Equal(a.ProtocolAddressSender(), ip.AsSlice())
	}) != nil
}

// A guest looks for the cloud's metadata address on its own link. It is answered and refused at once, like every other private
// target, instead of trying until it times out; no other address of that link is answered.
func TestMetadataIsRefusedAtOnce(t *testing.T) {
	g := newGuest(t)
	meta := tcpip.AddrFrom4([4]byte{169, 254, 169, 254})
	if !g.arp(meta, 5*time.Second) {
		t.Fatal("nobody has 169.254.169.254")
	}
	for _, ip := range [][4]byte{{169, 254, 1, 1}, {192, 168, 64, 9}} {
		if g.arp(tcpip.AddrFrom4(ip), 200*time.Millisecond) {
			t.Errorf("%v is answered", ip)
		}
	}

	var said bytes.Buffer
	logged.Store(0)
	log.SetOutput(&said)
	defer log.SetOutput(os.Stderr)
	syn := make([]byte, header.IPv4MinimumSize+header.TCPMinimumSize)
	ip, tcp := header.IPv4(syn), header.TCP(syn[header.IPv4MinimumSize:])
	ip.Encode(&header.IPv4Fields{TotalLength: uint16(len(syn)), TTL: 64, Protocol: uint8(header.TCPProtocolNumber), SrcAddr: guestIP, DstAddr: meta})
	ip.SetChecksum(^ip.CalculateChecksum())
	tcp.Encode(&header.TCPFields{SrcPort: 40000, DstPort: 80, SeqNum: 1, DataOffset: header.TCPMinimumSize, Flags: header.TCPFlagSyn, WindowSize: 65535})
	tcp.SetChecksum(^tcp.CalculateChecksum(checksum.Checksum(nil, header.PseudoHeaderChecksum(header.TCPProtocolNumber, guestIP, meta, header.TCPMinimumSize))))
	mac, _ := net.ParseMAC(gatewayMAC)
	if g.ask(tcpip.LinkAddress(mac), header.IPv4ProtocolNumber, syn, 5*time.Second, func(e header.Ethernet) bool {
		if e.Type() != header.IPv4ProtocolNumber {
			return false
		}
		r := header.IPv4(e[header.EthernetMinimumSize:])
		return r.SourceAddress() == meta && header.TCP(r.Payload()).Flags().Contains(header.TCPFlagRst)
	}) == nil {
		t.Error("a connection to 169.254.169.254 is not reset")
	}
	if !strings.Contains(said.String(), "refused 169.254.169.254:80: in 169.254.0.0/16") {
		t.Errorf("the log says %q", said.String())
	}
}
