//go:build linux || windows

package mountfs

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestMountAtMostOnce(t *testing.T) {
	p := Path{"a"}
	cases := []struct {
		name                string
		op                  uint16
		req                 RequestBody
		before, after, want string
	}{
		{"append", OpWrite, RequestBody{Path: p, Data: []byte("!"), Append: true}, "initial", "", "initial!"},
		{"offset", OpWrite, RequestBody{Path: p, Data: []byte("x")}, "initial", "runner", "runner"},
		{"truncate-open", OpOpen, RequestBody{Path: p, OpenTruncate: true}, "initial", "runner", "runner"},
		{"truncate-create", OpCreate, RequestBody{Name: "a", Truncate: true, Mode: 0644}, "initial", "runner", "runner"},
		{"size", OpSetattr, RequestBody{Path: p, Valid: SetattrSize, SetSize: 1}, "initial", "runner", "runner"},
		{"mode", OpSetattr, RequestBody{Path: p, Valid: SetattrMode, SetMode: 0600}, "initial", "chmod", "initial"},
		{"mtime", OpSetattr, RequestBody{Path: p, Valid: SetattrMtime, MtimeKind: TimeValue, Mtime: 4e9}, "initial", "touch", "initial"},
		{"exclusive-create", OpCreate, RequestBody{Name: "a", Mode: 0644, Exclusive: true}, "", "", ""},
		{"regular-mknod", OpCreate, RequestBody{Name: "a", Mode: 0644, Exclusive: true}, "", "", ""},
		{"mkdir", OpMkdir, RequestBody{Name: "a", Mode: 0755}, "", "", "dir"},
		{"symlink", OpSymlink, RequestBody{Name: "a", Target: "b"}, "", "", "link"},
		{"unlink", OpUnlink, RequestBody{Name: "a"}, "initial", "runner", "runner"},
		{"rmdir", OpRmdir, RequestBody{Name: "a"}, "dir", "mkdir", "dir"},
		{"rename", OpRename, RequestBody{Name: "a", ToName: "b"}, "initial", "runner", "runner"},
		{"exchange", OpRename, RequestBody{Name: "a", ToName: "b", Flags: renameExchange}, "initial", "", "other"},
	}
	// What the runner's own chmod sets between the drop and the resend: on Windows a mode is only the
	// read-only attribute (§5.2).
	chmodTo := os.FileMode(0664)
	if runtime.GOOS == "windows" {
		chmodTo = 0444
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			want, refused := c.want, Errno(OK)
			if runtime.GOOS == "windows" {
				// A refusal is a reply like any other: the resend gets it again, and nothing is applied.
				switch c.name {
				case "symlink":
					want, refused = "absent", EPERM // E18: a Windows runner makes no symlinks
				case "exchange":
					want, refused = "initial", EINVAL // §5.5: RENAME_EXCHANGE has no Windows equivalent
				}
			}
			root := t.TempDir()
			a := filepath.Join(root, "a")
			put(t, root, "b", "other")
			switch c.before {
			case "dir":
				mustOK(t, os.Mkdir(a, 0755))
			case "":
			default:
				put(t, root, "a", c.before)
			}
			d := daemon(t, Config{Root: root})
			m := d.makeRequest(c.op, c.req)
			// Intercept the reply at the relay after apply. The kernel-side caller still waits.
			d.send(m)
			dropped := d.until(MsgTypeReply)
			if dropped.Body.(*ReplyBody).Errno != uint32(refused) {
				t.Fatal(dropped.Body)
			}
			raw, err := EncodeMessage(dropped)
			mustOK(t, err)
			d.cut()
			switch c.after {
			case "runner":
				put(t, root, "a", "runner")
			case "chmod":
				mustOK(t, os.Chmod(a, chmodTo))
			case "touch":
				mustOK(t, os.Chtimes(a, time.Unix(8, 0), time.Unix(8, 0)))
			case "mkdir":
				mustOK(t, os.Mkdir(a, 0755))
			}
			mustOK(t, d.attach(d.seq, true))
			d.send(m)
			restored, err := EncodeMessage(d.until(MsgTypeReply))
			mustOK(t, err)
			if !bytes.Equal(raw, restored) {
				t.Fatal("resend did not return the original reply")
			}
			if want == "absent" {
				if _, err := os.Lstat(a); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("a refused request was applied", err)
				}
				return
			}
			st, err := os.Lstat(a)
			mustOK(t, err)
			switch want {
			case "dir":
				if !st.IsDir() {
					t.Fatal(st)
				}
			case "link":
				target, err := os.Readlink(a)
				mustOK(t, err)
				if target != "b" {
					t.Fatal(target)
				}
			default:
				b, err := os.ReadFile(a)
				mustOK(t, err)
				if string(b) != want {
					t.Fatalf("file %q want %q", b, want)
				}
			}
			if c.after == "chmod" && st.Mode().Perm() != chmodTo || c.after == "touch" && st.ModTime().Unix() != 8 {
				t.Fatal("SETATTR applied twice")
			}
			if c.op == OpRename && refused == OK {
				b, err := os.ReadFile(filepath.Join(root, "b"))
				mustOK(t, err)
				if string(b) != "initial" {
					t.Fatalf("rename destination %q", b)
				}
			}
		})
	}
	t.Run("handshake", func(t *testing.T) {
		d := daemon(t, Config{})
		d.cut()
		for i := 0; i < 2; i++ {
			if !errors.Is(d.attach(0, false), ErrBadProof) {
				t.Fatal("bad proof accepted")
			}
		}
		mustOK(t, d.attach(0, true))
		d.cut()
		for i := 0; i < 3; i++ {
			if !errors.Is(d.attach(0, false), ErrBadProof) {
				t.Fatal("bad proof accepted")
			}
		}
		<-d.s.Done()
	})
	t.Run("restart", func(t *testing.T) {
		d := daemon(t, Config{})
		d.ask(OpCreate, RequestBody{Name: "a", Mode: 0600}, OK)
		d.ask(OpWrite, RequestBody{Path: p, Data: []byte("!"), Append: true}, OK)
		d.cut()
		d.s.Close()
		fresh := daemon(t, Config{Root: d.s.cfg.Root})
		fresh.cut()
		fresh.open = d.open
		if !errors.Is(fresh.attachWithKey(0, true, false), ErrBadProof) {
			t.Fatal("fresh runner accepted old mount")
		}
		b, err := os.ReadFile(filepath.Join(d.s.cfg.Root, "a"))
		mustOK(t, err)
		if string(b) != "!" {
			t.Fatal("replayed")
		}
	})
	t.Run("cancel", func(t *testing.T) {
		d := daemon(t, Config{})
		d.s.lim.ops.debt(opsBurst + 1000)
		m := d.makeRequest(OpCreate, RequestBody{Name: "f", Mode: 0600})
		d.send(m)
		d.send(&Message{Type: MsgTypeCancel, ID: m.ID, Body: &struct{}{}})
		if d.until(MsgTypeReply).Body.(*ReplyBody).Errno != uint32(EINTR) {
			t.Fatal("cancel applied")
		}
		d.cut()
		mustOK(t, d.attach(0, true))
		if d.reply(m).Errno != uint32(EINTR) {
			t.Fatal("cancel not retained")
		}
		if _, err := os.Stat(filepath.Join(d.s.cfg.Root, "f")); !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
	})
	for _, code := range []string{ProtoIDBelowFloor, ProtoIDSkipped, ProtoIDDigestMismatch, ProtoIDWindowFull, ProtoSecondTree} {
		t.Run(code, func(t *testing.T) {
			d := daemon(t, Config{})
			b := RequestBody{Name: "f", Mode: 0600}
			m := d.makeRequest(OpCreate, b)
			switch code {
			case ProtoIDBelowFloor:
				m.Floor = m.ID + 1
			case ProtoIDSkipped:
				n := d.makeRequest(OpGetattr, RequestBody{})
				n.Floor = m.ID
				d.reply(n)
			case ProtoIDDigestMismatch:
				d.reply(m)
				m.Body = &RequestBody{Name: "other", Mode: 0600}
			case ProtoIDWindowFull:
				for i := 0; i < IDTableWindow; i++ {
					m.Floor = 1
					d.reply(m)
					m = d.makeRequest(OpCreate, b)
				}
				m.Floor = 1
			case ProtoSecondTree:
				d.ask(OpTree, RequestBody{}, OK)
				m = d.makeRequest(OpTree, RequestBody{})
			}
			d.send(m)
			end := d.until(MsgTypeEnd).Body.(*EndBody)
			if !strings.Contains(end.Text, code) {
				t.Fatal(end)
			}
		})
	}
	t.Run("slow-read-does-not-pin-floor", func(t *testing.T) {
		d := daemon(t, Config{})
		d.s.lim.fsync.debt(fsyncBurst + 20*20)
		slow := d.makeRequest(OpFsyncdir, RequestBody{})
		d.send(slow)
		for i := 0; i < 1000; i++ {
			if i%8 == 0 {
				d.ask(OpCreate, RequestBody{Name: fmt.Sprint(i), Mode: 0600}, OK)
			} else {
				d.ask(OpGetattr, RequestBody{}, OK)
			}
		}
	})
}
