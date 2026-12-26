// Command orbit-mac-netfilter runs a macOS sandbox's VM with its NIC on a userspace network that reaches the public
// internet only (docs/macos-sandbox-plan.md §6). The Mac host's driver (src/vm-init/internal/macvm) starts one per VM:
//
//	orbit-mac-netfilter -- tart run <vm> --no-graphics --suspendable --net-fd 3
//
// The child inherits one end of a datagram socket pair as fd 3, one Ethernet frame per datagram. gvisor-tap-vsock's
// switch and DHCP server and gVisor's stack terminate the guest's TCP and UDP here, and each flow is dialled again
// from this process, so no root. Every dial goes through control() in policy.go. Nothing is forwarded towards the guest,
// and with this process gone the guest has no network at all.
//
// It exits as its child does, or with exitFilter when the network itself failed, after stopping the child.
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
	"sync/atomic"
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
	mtu = 1500 // VZFileHandleNetworkDeviceAttachment's default

	// A restored guest remembers its network, so these must stay as they were when its clean state was saved.
	subnet     = "192.168.64.0/24"
	gateway    = "192.168.64.1" // answers ARP, DHCP and DNS only
	gatewayMAC = "5a:94:ef:e4:0c:dd"

	// The cloud's metadata address is on a guest's own link. The gateway answers ARP for it too, so that a flow to it comes here and
	// is refused and logged like any other, and the guest does not try until it times out.
	metadata = "169.254.169.254"

	exitFilter = 99   // helperExit in src/vm-init/internal/macvm/tart.go
	maxLog     = 2000 // lines: the guest decides how many flows are refused
	maxUDP     = 1024 // flows at once, each of which holds a descriptor until it has been idle for the proxy's timeout
)

var resolver = flag.String("dns", "8.8.8.8:53", "the public resolver that gets the gateway's DNS queries")

var logged atomic.Int64

// note logs one flow's failure, up to maxLog of them.
func note(format string, a ...any) {
	switch n := logged.Add(1); {
	case n < maxLog:
		log.Printf(format, a...)
	case n == maxLog:
		log.Printf("%d lines logged; the rest are not kept", maxLog)
	}
}

var dialer = net.Dialer{Timeout: 15 * time.Second, Control: control}

// target is where a guest's flow is dialled: its own destination, except DNS to the gateway.
func target(id stack.TransportEndpointID) string {
	if id.LocalPort == 53 && id.LocalAddress.String() == gateway {
		return *resolver
	}
	return net.JoinHostPort(id.LocalAddress.String(), strconv.Itoa(int(id.LocalPort)))
}

func handleTCP(r *tcp.ForwarderRequest) {
	to := target(r.ID())
	out, err := dialer.Dial("tcp4", to)
	if err != nil {
		note("tcp %s: %v", to, err)
		r.Complete(true) // RST: the guest sees "connection refused"
		return
	}
	var wq waiter.Queue
	ep, tcpErr := r.CreateEndpoint(&wq)
	r.Complete(false)
	if tcpErr != nil {
		note("tcp %s: endpoint: %v", to, tcpErr)
		out.Close()
		return
	}
	proxy := tcpproxy.DialProxy{DialContext: func(context.Context, string, string) (net.Conn, error) { return out, nil }}
	proxy.HandleConn(gonet.NewTCPConn(&wq, ep))
}

var udpFlows = make(chan struct{}, maxUDP)

func handleUDP(r *udp.ForwarderRequest) (ok bool) {
	select {
	case udpFlows <- struct{}{}:
	default:
		note("udp: %d flows are open; another is refused", maxUDP)
		return false
	}
	defer func() {
		if !ok {
			<-udpFlows
		}
	}()
	to := target(r.ID())
	// Dialling sends nothing, so a refused target is answered with "port unreachable" (false) before any datagram leaves.
	probe, err := dialer.Dial("udp4", to)
	if err != nil {
		note("udp %s: %v", to, err)
		return false
	}
	probe.Close()
	var wq waiter.Queue
	ep, tcpErr := r.CreateEndpoint(&wq)
	if tcpErr != nil {
		note("udp %s: endpoint: %v", to, tcpErr)
		return false
	}
	listener := gonet.NewUDPConn(&wq, ep)
	proxy, _ := forwarder.NewUDPProxy(idleUDP{listener}, func(net.Addr) (net.Conn, error) { return dialer.Dial("udp4", to) })
	go func() {
		defer func() { <-udpFlows }()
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
	link, err := tap.NewLinkEndpoint(false, mtu, gatewayMAC, gateway, []string{metadata})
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
	_, guestNet, err := net.ParseCIDR(subnet)
	if err != nil {
		return nil, err
	}
	route, err := tcpip.NewSubnet(tcpip.AddrFromSlice(guestNet.IP), tcpip.MaskFromBytes(guestNet.Mask))
	if err != nil {
		return nil, err
	}
	gw := tcpip.AddrFrom4Slice(net.ParseIP(gateway).To4())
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

	pool, err := tap.NewIPPool(subnet)
	if err != nil {
		return nil, err
	}
	if err := pool.Reserve(gateway, gatewayMAC); err != nil {
		return nil, err
	}
	server, err := dhcp.New(&types.Configuration{Subnet: subnet, GatewayIP: gateway, MTU: mtu}, s, pool)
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
		return 2, errors.New("usage: orbit-mac-netfilter [--dns ADDR:PORT] -- command using --net-fd 3")
	}
	sw, err := newNetwork()
	if err != nil {
		return exitFilter, fmt.Errorf("network: %w", err)
	}
	ours, guest, err := socketPair()
	if err != nil {
		return exitFilter, fmt.Errorf("socket pair: %w", err)
	}
	cmd := exec.Command(flag.Arg(0), flag.Args()[1:]...)
	cmd.Stdout, cmd.Stderr, cmd.ExtraFiles = os.Stdout, os.Stderr, []*os.File{guest}
	if err := cmd.Start(); err != nil {
		return exitFilter, err
	}
	guest.Close()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	failed := make(chan error, 1)
	go func() { failed <- sw.Accept(context.Background(), ours, types.VfkitProtocol) }()
	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	for {
		select {
		case sig := <-signals:
			_ = cmd.Process.Signal(sig)
		case err := <-ended:
			return exitCode(cmd.ProcessState), err
		case err := <-failed:
			// The child's end closes when it exits, which reads as a failure too: its own exit is then the answer.
			select {
			case err := <-ended:
				return exitCode(cmd.ProcessState), err
			case <-time.After(2 * time.Second):
			}
			_ = cmd.Process.Kill()
			return exitFilter, fmt.Errorf("the guest's network failed: %v", err)
		}
	}
}

func exitCode(ps *os.ProcessState) int {
	if ws, ok := ps.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal())
	}
	return ps.ExitCode()
}

func main() {
	log.SetPrefix("orbit-mac-netfilter: ")
	code, err := run()
	if err != nil {
		log.Print(err)
	}
	os.Exit(code)
}
