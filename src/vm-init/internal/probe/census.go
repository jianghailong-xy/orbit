package probe

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Listeners is the census of §5's listener rule over the Pod's network namespace, read from dir (/proc/self/net):
// every TCP socket in LISTEN and every unconnected UDP socket (state 07, remote 0:0), as "tcp 0.0.0.0:22". Connected
// UDP sockets pass whatever their peer: they are passt's per-flow sockets. A table the kernel does not have (no
// IPv6) counts as empty; any other read failure is an error, never an empty census.
func Listeners(dir string) ([]string, error) {
	var found []string
	for _, name := range []string{"tcp", "tcp6", "udp", "udp6"} {
		f, err := os.Open(filepath.Join(dir, name))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		s := bufio.NewScanner(f)
		s.Buffer(make([]byte, 0, 4096), 1<<20)
		header := true
		for s.Scan() {
			if header {
				header = false
				continue
			}
			fields := strings.Fields(s.Text())
			if len(fields) < 4 {
				f.Close()
				return nil, fmt.Errorf("%s: a line with %d fields", name, len(fields))
			}
			local, remote, state := fields[1], fields[2], fields[3]
			tcp := strings.HasPrefix(name, "tcp")
			listening := tcp && state == "0A"
			unconnected := !tcp && state == "07" && strings.Trim(strings.Replace(remote, ":", "", 1), "0") == ""
			if !listening && !unconnected {
				continue
			}
			addr, err := procAddr(local)
			if err != nil {
				f.Close()
				return nil, fmt.Errorf("%s: %w", name, err)
			}
			found = append(found, strings.TrimSuffix(name, "6")+" "+addr)
		}
		err = s.Err()
		f.Close()
		if err != nil {
			return nil, err
		}
	}
	return found, nil
}

// procAddr decodes /proc/net's ADDR:PORT, the address in 32-bit words of host (little-endian) order.
func procAddr(s string) (string, error) {
	a, p, ok := strings.Cut(s, ":")
	if !ok {
		return "", fmt.Errorf("an address %q", s)
	}
	port, err := strconv.ParseUint(p, 16, 16)
	if err != nil {
		return "", fmt.Errorf("an address %q", s)
	}
	raw, err := hex.DecodeString(a)
	if err != nil || (len(raw) != 4 && len(raw) != 16) {
		return "", fmt.Errorf("an address %q", s)
	}
	for i := 0; i < len(raw); i += 4 {
		binary.BigEndian.PutUint32(raw[i:], binary.LittleEndian.Uint32(raw[i:]))
	}
	ip, _ := netip.AddrFromSlice(raw)
	return netip.AddrPortFrom(ip.Unmap(), uint16(port)).String(), nil
}
