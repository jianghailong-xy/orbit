//go:build windows

package agent

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"orbit/win-init/internal/winpath"
	"orbit/win-init/internal/wire"
)

// fsPath is a path that passed winpath.Check, with Windows separators.
func (a *Agent) fsPath(p string) string { return filepath.Clean(winpath.Normalize(p)) }

var (
	kernel32          = windows.NewLazySystemDLL("kernel32.dll")
	procSetSystemTime = kernel32.NewProc("SetSystemTime")
	tbs               = windows.NewLazySystemDLL("tbs.dll")
	procTbsiDevice    = tbs.NewProc("Tbsi_GetDeviceInfo")
)

// setSystemTime sets the guest's clock, with the SeSystemtimePrivilege an elevated token holds but has not enabled.
func setSystemTime(t time.Time) error {
	if err := enablePrivilege("SeSystemtimePrivilege"); err != nil {
		return err
	}
	u := t.UTC()
	st := windows.Systemtime{Year: uint16(u.Year()), Month: uint16(u.Month()), DayOfWeek: uint16(u.Weekday()),
		Day: uint16(u.Day()), Hour: uint16(u.Hour()), Minute: uint16(u.Minute()), Second: uint16(u.Second()),
		Milliseconds: uint16(u.Nanosecond() / int(time.Millisecond))}
	if r, _, err := procSetSystemTime.Call(uintptr(unsafe.Pointer(&st))); r == 0 {
		return err
	}
	return nil
}

func enablePrivilege(name string) error {
	var tok windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY, &tok); err != nil {
		return err
	}
	defer tok.Close()
	var luid windows.LUID
	if err := windows.LookupPrivilegeValue(nil, windows.StringToUTF16Ptr(name), &luid); err != nil {
		return err
	}
	tp := windows.Tokenprivileges{PrivilegeCount: 1}
	tp.Privileges[0] = windows.LUIDAndAttributes{Luid: luid, Attributes: windows.SE_PRIVILEGE_ENABLED}
	// A token without the privilege still succeeds here; the clock call then fails with "a required privilege is not
	// held", which is the error the supervisor reports.
	return windows.AdjustTokenPrivileges(tok, false, &tp, 0, nil, nil)
}

func diskFree(path string) (wire.Df, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return wire.Df{}, err
	}
	var avail, total, free uint64
	if err := windows.GetDiskFreeSpaceEx(p, &avail, &total, &free); err != nil {
		return wire.Df{}, err
	}
	return wire.Df{TotalBytes: total, UsedBytes: total - free, FreeBytes: avail}, nil
}

// hidden runs a console program without a window, as the agent runs in the user's desktop session.
func hidden(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	return cmd.CombinedOutput()
}

// postRestore renews the DHCP lease and empties the DNS cache: the restored guest still holds the bake's.
func postRestore(ctx context.Context) string {
	var notes []string
	for _, args := range [][]string{{"/renew"}, {"/flushdns"}} {
		if out, err := hidden(ctx, "ipconfig.exe", args...); err != nil {
			notes = append(notes, fmt.Sprintf("ipconfig %s: %v: %s", args[0], err, lastLine(out)))
		} else {
			notes = append(notes, "ipconfig "+args[0]+": ok")
		}
	}
	return strings.Join(notes, "; ")
}

func lastLine(out []byte) string {
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	s := strings.TrimSpace(lines[len(lines)-1])
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// tpmDeviceInfo is TPM_DEVICE_INFO.
type tpmDeviceInfo struct {
	StructVersion    uint32
	TpmVersion       uint32
	TpmInterfaceType uint32
	TpmImpRevision   uint32
}

// secureBoot reports whether the firmware booted with Secure Boot and a TPM 2.0 is present (win11-dev).
func secureBoot(context.Context) wire.Check {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\SecureBoot\State`, registry.QUERY_VALUE)
	if err != nil {
		return wire.Check{Detail: "Secure Boot state: " + err.Error()}
	}
	on, _, err := k.GetIntegerValue("UEFISecureBootEnabled")
	k.Close()
	if err != nil {
		return wire.Check{Detail: "Secure Boot state: " + err.Error()}
	}
	if on != 1 {
		return wire.Check{Detail: "Secure Boot is off."}
	}
	if err := procTbsiDevice.Find(); err != nil {
		return wire.Check{Detail: "Secure Boot is on, but there is no TPM base service: " + err.Error()}
	}
	var info tpmDeviceInfo
	r, _, _ := procTbsiDevice.Call(unsafe.Sizeof(info), uintptr(unsafe.Pointer(&info)))
	if r != 0 {
		return wire.Check{Detail: fmt.Sprintf("Secure Boot is on, but no TPM was found (TBS 0x%x).", uint32(r))}
	}
	if info.TpmVersion != 2 {
		return wire.Check{Detail: fmt.Sprintf("Secure Boot is on, but the TPM is version %d, not 2.0.", info.TpmVersion)}
	}
	return wire.Check{OK: true, Detail: "Secure Boot is on and a TPM 2.0 is present."}
}

// evaluation reads the Windows license's remaining evaluation time. OK says it was read; the supervisor holds it to
// its bound.
func evaluation(ctx context.Context) wire.Check {
	const query = `(Get-CimInstance -ClassName SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" | Select-Object -First 1).GracePeriodRemaining`
	out, err := hidden(ctx, "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", query)
	if err != nil {
		return wire.Check{Detail: fmt.Sprintf("reading the evaluation clock: %v: %s", err, lastLine(out))}
	}
	minutes, err := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
	if err != nil {
		return wire.Check{Detail: "reading the evaluation clock: no license with a product key: " + lastLine(out)}
	}
	days := minutes / (24 * 60)
	return wire.Check{OK: true, DaysLeft: &days, Detail: fmt.Sprintf("The evaluation ends in %.1f days.", days)}
}

// isReparsePoint is true for symbolic links, junctions and every other reparse point, which Go reports in different
// ways.
func isReparsePoint(fi fs.FileInfo) bool {
	if fi.Mode()&fs.ModeSymlink != 0 {
		return true
	}
	if d, ok := fi.Sys().(*syscall.Win32FileAttributeData); ok {
		return d.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0
	}
	return false
}

// DefaultPort is the agent's virtio-serial port.
const DefaultPort = `\\.\Global\org.orbit.agent.0`

// port is the virtio-serial port, opened for overlapped I/O so that a read waiting for the host does not hold up a
// write. Each direction has its own OVERLAPPED, event and heap buffer: the kernel writes into them while the call
// waits, so they must not move.
type port struct {
	h      windows.Handle
	closed atomic.Bool
	once   sync.Once

	rmu  sync.Mutex
	rov  *windows.Overlapped
	rbuf []byte
	rest []byte // read and not yet returned

	wmu  sync.Mutex
	wov  *windows.Overlapped
	wbuf []byte
}

// OpenPort opens the virtio-serial port. A read of nothing (no host on the other side) ends the connection, and the
// caller opens the port again.
func OpenPort(path string) (io.ReadWriteCloser, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(name, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING,
		windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OVERLAPPED, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return newPort(h)
}

// newPort takes over h, a handle opened for overlapped I/O.
func newPort(h windows.Handle) (*port, error) {
	p := &port{h: h, rbuf: make([]byte, wire.FrameHeader+wire.MaxDataPayload), wbuf: make([]byte, wire.FrameHeader+wire.MaxDataPayload)}
	for _, ov := range []**windows.Overlapped{&p.rov, &p.wov} {
		ev, err := windows.CreateEvent(nil, 1, 0, nil)
		if err != nil {
			p.closeHandles()
			return nil, err
		}
		*ov = &windows.Overlapped{HEvent: ev}
	}
	return p, nil
}

func (p *port) do(ov *windows.Overlapped, b []byte, write bool) (int, error) {
	var n uint32
	var err error
	if write {
		err = windows.WriteFile(p.h, b, &n, ov)
	} else {
		err = windows.ReadFile(p.h, b, &n, ov)
	}
	if errors.Is(err, windows.ERROR_IO_PENDING) {
		err = windows.GetOverlappedResult(p.h, ov, &n, true)
	}
	if err != nil && p.closed.Load() {
		err = os.ErrClosed
	}
	return int(n), err
}

func (p *port) Read(b []byte) (int, error) {
	p.rmu.Lock()
	defer p.rmu.Unlock()
	if len(p.rest) == 0 {
		if p.closed.Load() {
			return 0, os.ErrClosed
		}
		n, err := p.do(p.rov, p.rbuf, false)
		if err != nil {
			return 0, err
		}
		if n == 0 {
			return 0, io.EOF
		}
		p.rest = p.rbuf[:n]
	}
	n := copy(b, p.rest)
	p.rest = p.rest[n:]
	return n, nil
}

func (p *port) Write(b []byte) (int, error) {
	p.wmu.Lock()
	defer p.wmu.Unlock()
	done := 0
	for done < len(b) {
		if p.closed.Load() {
			return done, os.ErrClosed
		}
		chunk := copy(p.wbuf, b[done:])
		n, err := p.do(p.wov, p.wbuf[:chunk], true)
		done += n
		if err != nil {
			return done, err
		}
		if n == 0 {
			return done, io.ErrShortWrite
		}
	}
	return done, nil
}

// Close cancels the port's pending I/O, waits for both directions to let go of their buffers, and closes it.
func (p *port) Close() error {
	p.once.Do(func() {
		p.closed.Store(true)
		for _, mu := range []*sync.Mutex{&p.rmu, &p.wmu} {
			for !mu.TryLock() {
				_ = windows.CancelIoEx(p.h, nil)
				time.Sleep(10 * time.Millisecond)
			}
		}
		p.closeHandles()
		p.wmu.Unlock()
		p.rmu.Unlock()
	})
	return nil
}

func (p *port) closeHandles() {
	windows.CloseHandle(p.h)
	for _, ov := range []*windows.Overlapped{p.rov, p.wov} {
		if ov != nil {
			windows.CloseHandle(ov.HEvent)
		}
	}
}
