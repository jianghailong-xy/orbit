// macvm-netfilter runs a VM manager with the guest's NIC on a userspace network that reaches the public internet only.
//
//	macvm-netfilter -- tart run <vm> --no-graphics --net-fd 3
//
// The child inherits one end of a datagram socket pair as fd 3, one Ethernet frame per datagram. gvisor-tap-vsock's
// switch and DHCP server and gVisor's stack terminate the guest's TCP and UDP here, and each flow is dialled again
// from this process, so no root. Every dial goes through control() in policy.go. Nothing is forwarded towards the guest.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/containers/gvisor-tap-vsock/pkg/services/dhcp"
	"github.com/containers/gvisor-tap-vsock/pkg/services/forwarder"
	"github.com/containers/gvisor-tap-vsock/pkg/tap"
	"github.com/containers/gvisor-tap-vsock/pkg/types"
	"github.com/inetaf/tcpproxy"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/network/arp"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/icmp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

const (
	mtu        = 1500 // VZFileHandleNetworkDeviceAttachment's default
	gatewayMAC = "5a:94:ef:e4:0c:dd"
)

var (
	subnet   = flag.String("subnet", "192.168.64.0/24", "the guest's network")
	gateway  = flag.String("gateway", "192.168.64.1", "its gateway, which answers ARP, DHCP and DNS only")
	resolver = flag.String("dns", "1.1.1.1:53", "public resolver that gets the gateway's DNS queries")
)

var dialer = net.Dialer{Timeout: 15 * time.Second, Control: control}

// target is where a guest's flow is dialled: its own destination, except DNS to the gateway.
func target(id stack.TransportEndpointID) string {
	if id.LocalPort == 53 && id.LocalAddress.String() == *gateway {
		return *resolver
	}
	return net.JoinHostPort(id.LocalAddress.String(), strconv.Itoa(int(id.LocalPort)))
}

func handleTCP(r *tcp.ForwarderRequest) {
	to := target(r.ID())
	out, err := dialer.Dial("tcp4", to)
	if err != nil {
		log.Printf("tcp %s: %v", to, err)
		r.Complete(true) // RST: the guest sees "connection refused"
		return
	}
	var wq waiter.Queue
	ep, tcpErr := r.CreateEndpoint(&wq)
	r.Complete(false)
	if tcpErr != nil {
		log.Printf("tcp %s: endpoint: %v", to, tcpErr)
		out.Close()
		return
	}
	log.Printf("tcp %s: connected", to)
	proxy := tcpproxy.DialProxy{DialContext: func(context.Context, string, string) (net.Conn, error) { return out, nil }}
	proxy.HandleConn(gonet.NewTCPConn(&wq, ep))
}

func handleUDP(r *udp.ForwarderRequest) bool {
	to := target(r.ID())
	// Dialling sends nothing, so a refused target is answered with "port unreachable" (false) before any datagram leaves.
	probe, err := dialer.Dial("udp4", to)
	if err != nil {
		log.Printf("udp %s: %v", to, err)
		return false
	}
	probe.Close()
	var wq waiter.Queue
	ep, tcpErr := r.CreateEndpoint(&wq)
	if tcpErr != nil {
		log.Printf("udp %s: endpoint: %v", to, tcpErr)
		return false
	}
	log.Printf("udp %s: open", to)
	listener := gonet.NewUDPConn(&wq, ep)
	proxy, _ := forwarder.NewUDPProxy(idleUDP{listener}, func(net.Addr) (net.Conn, error) { return dialer.Dial("udp4", to) })
	go func() {
		proxy.Run()
		proxy.Close()
	}()
	return true
}

// idleUDP ends a flow after the proxy's timeout without traffic.
type idleUDP struct{ *gonet.UDPConn }

func (c idleUDP) ReadFrom(b []byte) (int, net.Addr, error) {
	c.SetReadDeadline(time.Now().Add(forwarder.UDPConnTrackTimeout))
	return c.UDPConn.ReadFrom(b)
}

func newNetwork() (*tap.Switch, error) {
	link, err := tap.NewLinkEndpoint(false, mtu, gatewayMAC, *gateway, nil)
	if err != nil {
		return nil, err
	}
	sw := tap.NewSwitch(false)
	link.Connect(sw)
	sw.Connect(link)

	s := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{ipv4.NewProtocol, arp.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol, icmp.NewProtocol4},
	})
	_, guestNet, err := net.ParseCIDR(*subnet)
	if err != nil {
		return nil, err
	}
	route, err := tcpip.NewSubnet(tcpip.AddrFromSlice(guestNet.IP), tcpip.MaskFromBytes(guestNet.Mask))
	if err != nil {
		return nil, err
	}
	gw := tcpip.AddrFrom4Slice(net.ParseIP(*gateway).To4())
	for _, tcpErr := range []tcpip.Error{
		s.CreateNIC(1, link),
		s.AddProtocolAddress(1, tcpip.ProtocolAddress{Protocol: ipv4.ProtocolNumber, AddressWithPrefix: gw.WithPrefix()}, stack.AddressProperties{}),
		s.SetSpoofing(1, true),
		s.SetPromiscuousMode(1, true),
	} {
		if tcpErr != nil {
			return nil, errors.New(tcpErr.String())
		}
	}
	s.SetRouteTable([]tcpip.Route{{Destination: route, NIC: 1}})
	s.SetTransportProtocolHandler(tcp.ProtocolNumber, tcp.NewForwarder(s, 0, 256, handleTCP).HandlePacket)
	s.SetTransportProtocolHandler(udp.ProtocolNumber, udp.NewForwarder(s, handleUDP).HandlePacket)

	pool, err := tap.NewIPPool(*subnet)
	if err != nil {
		return nil, err
	}
	if err := pool.Reserve(*gateway, gatewayMAC); err != nil {
		return nil, err
	}
	server, err := dhcp.New(&types.Configuration{Subnet: *subnet, GatewayIP: *gateway, MTU: mtu}, s, pool)
	if err != nil {
		return nil, err
	}
	go func() { log.Printf("dhcp: %v", server.Serve()) }()
	return sw, nil
}

// unnamed gives a socket pair's end the addresses the switch prints.
type unnamed struct{ net.Conn }

func (unnamed) LocalAddr() net.Addr  { return &net.UnixAddr{Name: "filter", Net: "unixgram"} }
func (unnamed) RemoteAddr() net.Addr { return &net.UnixAddr{Name: "guest", Net: "unixgram"} }

func socketPair() (ours net.Conn, guest *os.File, err error) {
	syscall.ForkLock.RLock()
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_DGRAM, 0)
	if err == nil {
		syscall.CloseOnExec(fds[0])
		syscall.CloseOnExec(fds[1])
	}
	syscall.ForkLock.RUnlock()
	if err != nil {
		return nil, nil, err
	}
	for _, fd := range fds {
		// Apple asks for SO_RCVBUF at four times SO_SNDBUF; these are Tart's own values for Softnet.
		if err := errors.Join(syscall.SetsockoptInt(fd, syscall.SOL_SOCKET, syscall.SO_SNDBUF, 1<<20),
			syscall.SetsockoptInt(fd, syscall.SOL_SOCKET, syscall.SO_RCVBUF, 4<<20)); err != nil {
			return nil, nil, err
		}
	}
	file := os.NewFile(uintptr(fds[0]), "filter")
	defer file.Close()
	conn, err := net.FileConn(file)
	return unnamed{conn}, os.NewFile(uintptr(fds[1]), "guest"), err
}

func run() (int, error) {
	flag.Parse()
	if flag.NArg() == 0 {
		return 2, errors.New("usage: macvm-netfilter [flags] -- command using --net-fd 3")
	}
	sw, err := newNetwork()
	if err != nil {
		return 1, fmt.Errorf("network: %w", err)
	}
	ours, guest, err := socketPair()
	if err != nil {
		return 1, fmt.Errorf("socket pair: %w", err)
	}
	cmd := exec.Command(flag.Arg(0), flag.Args()[1:]...)
	cmd.Stdout, cmd.Stderr, cmd.ExtraFiles = os.Stdout, os.Stderr, []*os.File{guest}
	if err := cmd.Start(); err != nil {
		return 1, err
	}
	guest.Close()
	go sw.Accept(context.Background(), ours, types.VfkitProtocol)
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	go func() {
		for sig := range signals {
			cmd.Process.Signal(sig)
		}
	}()
	err = cmd.Wait()
	return cmd.ProcessState.ExitCode(), err
}

func main() {
	code, err := run()
	if err != nil {
		log.Print(err)
	}
	os.Exit(code)
}
