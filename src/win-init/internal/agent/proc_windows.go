//go:build windows

package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"orbit/win-init/internal/wire"
)

// Windows commands (§7 "Agent ops"): CreateProcess with the argv quoted by Windows rules, or a ConPTY for a terminal.
// Each command is created suspended, put in a Job Object of its own and then resumed, so kill ends its whole tree.
// The job does not kill on close: a program a command starts and leaves running (a window to screenshot) outlives
// the command, as a background process outlives a Linux command.

const (
	killWait       = 10 * time.Second
	killedExitCode = 137 // the code a killed command ends with, as a Linux shell reports SIGKILL
)

func defaultShell() []string { return []string{"pwsh.exe", "-NoLogo"} }

func envNameEqual(a, b string) bool { return strings.EqualFold(a, b) }

type winProc struct {
	process windows.Handle
	job     windows.Handle
	tty     bool
	outs    []output
	readers []*os.File // the output pipes' read ends

	mu       sync.Mutex
	stdin    *os.File
	pc       windows.Handle // the pseudo console of a terminal command
	pcClosed bool

	// jobMu keeps the job's handle open while kill uses it: a closed handle's value can name another command's job.
	jobMu sync.Mutex
}

func startProcess(argv []string, dir string, env []string, tty bool, rows, cols uint16) (process, error) {
	app, err := findExecutable(argv[0], dir, env)
	if err != nil {
		return nil, err
	}
	appPtr, err := windows.UTF16PtrFromString(app)
	if err != nil {
		return nil, err
	}
	cmdPtr, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(argv))
	if err != nil {
		return nil, err
	}
	dirPtr, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return nil, err
	}
	block, err := envBlock(env)
	if err != nil {
		return nil, err
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, fmt.Errorf("creating the command's job: %w", err)
	}
	p := &winProc{job: job, tty: tty}
	ok := false
	defer func() {
		if !ok {
			p.release() // closes the job too
		}
	}()

	attrs, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return nil, err
	}
	defer attrs.Delete()
	si := &windows.StartupInfoEx{}
	si.Cb = uint32(unsafe.Sizeof(*si))
	si.Flags = windows.STARTF_USESTDHANDLES
	// Normal priority whatever the agent's own (a scheduled task starts below normal).
	flags := uint32(windows.CREATE_SUSPENDED | windows.CREATE_UNICODE_ENVIRONMENT | windows.EXTENDED_STARTUPINFO_PRESENT |
		windows.NORMAL_PRIORITY_CLASS)
	inherit := false
	var childEnds []*os.File

	if tty {
		inR, inW, err := os.Pipe()
		if err != nil {
			return nil, err
		}
		outR, outW, err := os.Pipe()
		if err != nil {
			inR.Close()
			inW.Close()
			return nil, err
		}
		var pc windows.Handle
		err = windows.CreatePseudoConsole(windows.Coord{X: int16(cols), Y: int16(rows)},
			windows.Handle(inR.Fd()), windows.Handle(outW.Fd()), 0, &pc)
		// The pseudo console holds its own copies of its ends.
		inR.Close()
		outW.Close()
		if err != nil {
			inW.Close()
			outR.Close()
			return nil, fmt.Errorf("creating a pseudo console: %w", err)
		}
		p.pc, p.stdin = pc, inW
		p.readers = []*os.File{outR}
		p.outs = []output{{outR, wire.KindStdout}}
		// The attribute's value is the console handle itself.
		if err := attrs.Update(windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, *(*unsafe.Pointer)(unsafe.Pointer(&pc)), unsafe.Sizeof(pc)); err != nil {
			return nil, err
		}
		// No standard handles of the agent's: the console is the command's only terminal.
	} else {
		inR, inW, err := os.Pipe()
		if err != nil {
			return nil, err
		}
		outR, outW, err := os.Pipe()
		if err != nil {
			inR.Close()
			inW.Close()
			return nil, err
		}
		errR, errW, err := os.Pipe()
		if err != nil {
			inR.Close()
			inW.Close()
			outR.Close()
			outW.Close()
			return nil, err
		}
		childEnds = []*os.File{inR, outW, errW}
		defer func() {
			for _, f := range childEnds {
				f.Close()
			}
		}()
		p.stdin = inW
		p.readers = []*os.File{outR, errR}
		p.outs = []output{{outR, wire.KindStdout}, {errR, wire.KindStderr}}
		handles := make([]windows.Handle, len(childEnds))
		for i, f := range childEnds {
			handles[i] = windows.Handle(f.Fd())
			if err := windows.SetHandleInformation(handles[i], windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
				return nil, err
			}
		}
		// Only these three handles are inherited, whatever else the agent has open.
		if err := attrs.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), uintptr(len(handles))*unsafe.Sizeof(handles[0])); err != nil {
			return nil, err
		}
		si.StdInput, si.StdOutput, si.StdErr = handles[0], handles[1], handles[2]
		flags |= windows.CREATE_NO_WINDOW | windows.CREATE_NEW_PROCESS_GROUP
		inherit = true
	}
	si.ProcThreadAttributeList = attrs.List()

	var pi windows.ProcessInformation
	if err := windows.CreateProcess(appPtr, cmdPtr, nil, nil, inherit, flags, block, dirPtr, &si.StartupInfo, &pi); err != nil {
		return nil, fmt.Errorf("%s: %w", argv[0], err)
	}
	if err := windows.AssignProcessToJobObject(job, pi.Process); err != nil {
		_ = windows.TerminateProcess(pi.Process, 1)
		windows.CloseHandle(pi.Thread)
		windows.CloseHandle(pi.Process)
		return nil, fmt.Errorf("putting the command in its job: %w", err)
	}
	if _, err := windows.ResumeThread(pi.Thread); err != nil {
		_ = windows.TerminateJobObject(job, 1)
		windows.CloseHandle(pi.Thread)
		windows.CloseHandle(pi.Process)
		return nil, err
	}
	windows.CloseHandle(pi.Thread)
	p.process = pi.Process
	ok = true
	return p, nil
}

// findExecutable resolves argv[0] as Windows would for a command line: a name with a directory part is taken as it
// is (relative to the working directory), and a bare name is searched for on the command's PATH, trying PATHEXT's
// extensions when it has none.
func findExecutable(name, dir string, env []string) (string, error) {
	get := func(k string) string {
		v := ""
		for _, kv := range env {
			if n, val, ok := strings.Cut(kv, "="); ok && strings.EqualFold(n, k) {
				v = val
			}
		}
		return v
	}
	exts := strings.Split(strings.ToLower(get("PATHEXT")), ";")
	if get("PATHEXT") == "" {
		exts = []string{".com", ".exe", ".bat", ".cmd"}
	}
	try := func(base string) (string, bool) {
		cands := []string{base}
		if filepath.Ext(base) == "" {
			cands = nil
		}
		for _, e := range exts {
			if e != "" {
				cands = append(cands, base+e)
			}
		}
		for _, c := range cands {
			if fi, err := os.Stat(c); err == nil && !fi.IsDir() {
				return c, true
			}
		}
		return "", false
	}
	if strings.ContainsAny(name, `\/:`) {
		p := name
		if !filepath.IsAbs(p) {
			p = filepath.Join(dir, p)
		}
		if found, ok := try(p); ok {
			return found, nil
		}
		return "", fmt.Errorf("%s: the command was not found", name)
	}
	for _, d := range strings.Split(get("PATH"), ";") {
		if d = strings.Trim(d, `"`); d == "" {
			continue
		}
		if found, ok := try(filepath.Join(d, name)); ok {
			return found, nil
		}
	}
	return "", fmt.Errorf("%s: the command was not found on PATH", name)
}

func envBlock(env []string) (*uint16, error) {
	var b []uint16
	for _, kv := range env {
		s, err := windows.UTF16FromString(kv)
		if err != nil {
			return nil, err
		}
		b = append(b, s...)
	}
	b = append(b, 0)
	if len(env) == 0 {
		b = append(b, 0)
	}
	return &b[0], nil
}

func (p *winProc) outputs() []output { return p.outs }

func (p *winProc) writeStdin(b []byte) error {
	p.mu.Lock()
	in := p.stdin
	p.mu.Unlock()
	if in == nil {
		return os.ErrClosed
	}
	_, err := in.Write(b)
	return err
}

func (p *winProc) closeStdin() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stdin != nil && !p.tty {
		p.stdin.Close()
		p.stdin = nil
	}
}

func (p *winProc) resize(rows, cols uint16) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.tty || p.pcClosed {
		return nil
	}
	return windows.ResizePseudoConsole(p.pc, windows.Coord{X: int16(cols), Y: int16(rows)})
}

func (p *winProc) wait() exitStatus {
	_, _ = windows.WaitForSingleObject(p.process, windows.INFINITE)
	var code uint32
	if err := windows.GetExitCodeProcess(p.process, &code); err != nil {
		code = 255
	}
	if p.tty {
		// Closing the console flushes its last output and ends the pipe the output pump reads.
		go p.closeConsole()
	}
	// As PowerShell's $LASTEXITCODE: an NTSTATUS such as 0xC0000005 is -1073741819, which fits a 32-bit column.
	return exitStatus{code: int(int32(code))}
}

func (p *winProc) closeConsole() {
	p.mu.Lock()
	if !p.tty || p.pcClosed || p.pc == 0 {
		p.mu.Unlock()
		return
	}
	p.pcClosed = true
	pc := p.pc
	p.mu.Unlock()
	windows.ClosePseudoConsole(pc)
}

func (p *winProc) release() {
	if p.tty {
		done := make(chan struct{})
		go func() { p.closeConsole(); close(done) }()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
	}
	p.mu.Lock()
	if p.stdin != nil {
		p.stdin.Close()
		p.stdin = nil
	}
	p.mu.Unlock()
	for _, r := range p.readers {
		r.Close()
	}
	if p.process != 0 {
		windows.CloseHandle(p.process)
		p.process = 0
	}
	// The job's handle stays open until here so kill can reach the whole tree while the command runs; what the command
	// left running keeps running.
	p.jobMu.Lock()
	if p.job != 0 {
		windows.CloseHandle(p.job)
		p.job = 0
	}
	p.jobMu.Unlock()
}

// basicAccounting is JOBOBJECT_BASIC_ACCOUNTING_INFORMATION.
type basicAccounting struct {
	TotalUserTime             int64
	TotalKernelTime           int64
	ThisPeriodTotalUserTime   int64
	ThisPeriodTotalKernelTime int64
	TotalPageFaultCount       uint32
	TotalProcesses            uint32
	ActiveProcesses           uint32
	TotalTerminatedProcesses  uint32
}

func activeProcesses(job windows.Handle) (int, error) {
	var info basicAccounting
	err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), nil)
	return int(info.ActiveProcesses), err
}

// kill terminates the command's job, every process in it, and waits until none is left.
func (p *winProc) kill() wire.Killed {
	p.jobMu.Lock()
	defer p.jobMu.Unlock()
	var k wire.Killed
	if p.job == 0 {
		return k
	}
	n, err := activeProcesses(p.job)
	if err != nil || n == 0 {
		return k
	}
	k.Processes = n
	deadline := time.Now().Add(killWait)
	for {
		_ = windows.TerminateJobObject(p.job, killedExitCode)
		time.Sleep(20 * time.Millisecond)
		n, err := activeProcesses(p.job)
		if err != nil || n == 0 {
			return k
		}
		if time.Now().After(deadline) {
			k.Left = n
			return k
		}
	}
}
