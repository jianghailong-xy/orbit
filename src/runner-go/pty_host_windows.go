//go:build windows

package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// An engine's interactive sign-in draws nothing without a terminal (loginFlow.pty). Unix lends it one from the
// operating system (`script`, or a PTY of the runner's own for agy). Windows has neither, so the sign-in runs
// under a host: this binary again, started as `orbit pty-host`, which makes a pseudoconsole (ConPTY), starts the
// CLI attached to it, copies its own standard input to the terminal's keyboard and the terminal's screen to its
// standard output, and exits with the code the CLI exited with. To the relay the host is the CLI: it writes the
// pasted code to its stdin, reads the link from its stdout, waits for it and kills it.
//
// The CLI runs in a job object the host holds and that dies with the host, so ending the host — the relay's
// cancel, a timeout, a stopped runner — ends the CLI and everything it started.

// ptyHostCommand is the host's subcommand: `orbit pty-host <columns> <rows> -- <program> <arguments…>`. main runs
// it before anything else, so the environment and the working directory the sign-in was given reach the CLI
// unchanged.
const ptyHostCommand = "pty-host"

// underPTYHost points cmd, not yet started, at the host running what cmd would have run, in a terminal of
// columns by rows. Its environment, working directory and cancellation stay cmd's. A cmd that could not be
// resolved is left to fail its start as it would have.
func underPTYHost(cmd *exec.Cmd, columns, rows int) {
	if cmd.Err != nil {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		cmd.Err = fmt.Errorf("finding the runner's executable to host the sign-in's terminal: %w", err)
		return
	}
	cmd.Args = append([]string{exe, ptyHostCommand, strconv.Itoa(columns), strconv.Itoa(rows), "--", cmd.Path}, cmd.Args[1:]...)
	cmd.Path = exe
}

// runPTYHost is the host: it returns the exit code of the program it ran, 1 for one it could not run.
func runPTYHost(args []string) int {
	columns, rows := 0, 0
	if len(args) >= 4 && args[2] == "--" {
		columns, _ = strconv.Atoi(args[0])
		rows, _ = strconv.Atoi(args[1])
	}
	if columns < 1 || columns > 32767 || rows < 1 || rows > 32767 {
		fmt.Fprintln(os.Stderr, "usage: orbit "+ptyHostCommand+" <columns> <rows> -- <program> <arguments…>")
		return 2
	}
	code, err := hostInPseudoConsole(args[3:], columns, rows, os.Stdin, os.Stdout)
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit: could not start the program in a terminal:", err)
		return 1
	}
	return code
}

var procUpdateProcThreadAttribute = windows.NewLazySystemDLL("kernel32.dll").NewProc("UpdateProcThreadAttribute")

// ptyHostDrainWait bounds how long the host waits, once the program has exited, for the terminal to hand over
// the last of what it drew.
const ptyHostDrainWait = 5 * time.Second

// hostInPseudoConsole runs argv in a new pseudoconsole of columns by rows, with keys typed from keys and its
// screen written to screen as the terminal sequences that draw it, until the program exits: its exit code.
func hostInPseudoConsole(argv []string, columns, rows int, keys io.Reader, screen io.Writer) (int, error) {
	var keysRead, keysWrite, screenRead, screenWrite windows.Handle
	if err := windows.CreatePipe(&keysRead, &keysWrite, nil, 0); err != nil {
		return 0, err
	}
	if err := windows.CreatePipe(&screenRead, &screenWrite, nil, 0); err != nil {
		_ = windows.CloseHandle(keysRead)
		_ = windows.CloseHandle(keysWrite)
		return 0, err
	}
	keyboard, display := os.NewFile(uintptr(keysWrite), "pty-keys"), os.NewFile(uintptr(screenRead), "pty-screen")
	defer keyboard.Close()
	defer display.Close()
	var console windows.Handle
	err := windows.CreatePseudoConsole(windows.Coord{X: int16(columns), Y: int16(rows)}, keysRead, screenWrite, 0, &console)
	// The pseudoconsole keeps its own handles to its ends of the pipes.
	_ = windows.CloseHandle(keysRead)
	_ = windows.CloseHandle(screenWrite)
	if err != nil {
		return 0, fmt.Errorf("CreatePseudoConsole: %w", err)
	}
	var closing sync.Once
	closeConsole := func() { closing.Do(func() { windows.ClosePseudoConsole(console) }) }
	defer closeConsole()

	attributes, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return 0, err
	}
	defer attributes.Delete()
	// The attribute's value is the pseudoconsole handle itself, not a pointer to it, which
	// ProcThreadAttributeListContainer.Update cannot be given without an unsafe.Pointer made from a handle.
	if ok, _, callErr := procUpdateProcThreadAttribute.Call(uintptr(unsafe.Pointer(attributes.List())), 0,
		windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, uintptr(console), unsafe.Sizeof(console), 0, 0); ok == 0 {
		return 0, fmt.Errorf("UpdateProcThreadAttribute: %w", callErr)
	}
	startup := &windows.StartupInfoEx{ProcThreadAttributeList: attributes.List()}
	startup.Cb = uint32(unsafe.Sizeof(*startup))
	// No standard handles of its own: without this a program started by a host whose own are pipes is given
	// those, and never draws on the pseudoconsole.
	startup.Flags = windows.STARTF_USESTDHANDLES
	// The program by the name os/exec would start it under: with the extension PATHEXT finds for it.
	if path, err := exec.LookPath(argv[0]); err == nil {
		argv = append([]string{path}, argv[1:]...)
	}
	commandLine, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(argv))
	if err != nil {
		return 0, err
	}
	var process windows.ProcessInformation
	// Suspended until it is in the job object, so nothing it starts gets out first.
	if err := windows.CreateProcess(nil, commandLine, nil, nil, false,
		windows.EXTENDED_STARTUPINFO_PRESENT|windows.CREATE_UNICODE_ENVIRONMENT|windows.CREATE_SUSPENDED,
		nil, nil, &startup.StartupInfo, &process); err != nil {
		return 0, fmt.Errorf("starting %s: %w", argv[0], err)
	}
	defer windows.CloseHandle(process.Process)
	// Held until the host exits, and never closed before: what the program left running ends with the host,
	// however the host ends.
	job, err := windows.CreateJobObject(nil, nil)
	if err == nil {
		limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
			BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE},
		}
		if _, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
			uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err == nil {
			err = windows.AssignProcessToJobObject(job, process.Process)
		}
	}
	if err == nil {
		_, err = windows.ResumeThread(process.Thread)
	}
	_ = windows.CloseHandle(process.Thread)
	if err != nil {
		_ = windows.TerminateProcess(process.Process, 1)
		return 0, fmt.Errorf("starting %s: %w", argv[0], err)
	}

	go func() { _, _ = io.Copy(keyboard, keys) }()
	drawn := make(chan struct{})
	go func() {
		_, _ = io.Copy(screen, display)
		close(drawn)
	}()
	if _, err := windows.WaitForSingleObject(process.Process, windows.INFINITE); err != nil {
		return 0, err
	}
	var code uint32
	if err := windows.GetExitCodeProcess(process.Process, &code); err != nil {
		return 0, err
	}
	// The program's exit is seen before the terminal has written out the last it drew. Whatever the program
	// left attached would keep the terminal open; it goes first. Closing the pseudoconsole then makes the
	// terminal write the rest and close its end, which is where the copy stops.
	_ = windows.TerminateJobObject(job, 1)
	go closeConsole()
	select {
	case <-drawn:
	case <-time.After(ptyHostDrainWait):
	}
	return int(code), nil
}
