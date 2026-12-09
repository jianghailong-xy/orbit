package probe

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func writeTables(t *testing.T, tables map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range tables {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

const (
	tcpHeader = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
	udpHeader = "   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n"
)

func TestListenersFollowsTheRule(t *testing.T) {
	dir := writeTables(t, map[string]string{
		"tcp": tcpHeader +
			"   0: 0100007F:0277 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0\n" +
			"   1: 0F02000A:C350 01010101:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 112 1 0 20 4 30 10 -1\n",
		"tcp6": tcpHeader +
			"   0: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 0 0 113 1 0 100 0 0 10 0\n",
		"udp": udpHeader +
			"  10: 0F02000A:E1F2 08080808:0035 01 00000000:00000000 00:00000000 00000000  1000        0 114 2 0 0\n" +
			"  11: 00000000:0044 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 115 2 0 0\n",
	})
	got, err := Listeners(dir)
	if err != nil {
		t.Fatal(err)
	}
	if want := "[tcp 127.0.0.1:631 tcp [::]:8080 udp 0.0.0.0:68]"; fmt.Sprint(got) != want {
		t.Fatalf("census %v, want %s", got, want)
	}
}

func TestListenersEmptyAndBroken(t *testing.T) {
	got, err := Listeners(writeTables(t, map[string]string{"tcp": tcpHeader, "udp": udpHeader}))
	if err != nil || len(got) != 0 {
		t.Fatalf("an empty Pod: %v, %v", got, err)
	}
	if _, err := Listeners(writeTables(t, map[string]string{"tcp": tcpHeader + "   0: garbage\n"})); err == nil {
		t.Fatal("a broken table passed")
	}
}

// The census reads this process's own namespace as PID 1 does.
func TestListenersSeesARealListener(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("/proc/net is Linux's")
	}
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	got, err := Listeners("/proc/self/net")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(fmt.Sprint(got), "tcp "+l.Addr().String()) {
		t.Fatalf("the census %v misses %s", got, l.Addr())
	}
}
