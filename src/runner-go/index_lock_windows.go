//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// interruptGit has no signal on Windows that git would clean up after, so the git is killed as before; the lock it
// leaves is cleared once no process has it open (indexLockHolder).
func interruptGit(p *os.Process) error {
	return p.Kill()
}

var (
	modRstrtmgr             = windows.NewLazySystemDLL("rstrtmgr.dll")
	procRmStartSession      = modRstrtmgr.NewProc("RmStartSession")
	procRmRegisterResources = modRstrtmgr.NewProc("RmRegisterResources")
	procRmGetList           = modRstrtmgr.NewProc("RmGetList")
	procRmEndSession        = modRstrtmgr.NewProc("RmEndSession")
)

const (
	cchRmSessionKey        = 32 // CCH_RM_SESSION_KEY
	cchRmMaxAppName        = 255
	cchRmMaxSvcName        = 63
	errorMoreData          = 234
	rmProcessInfoArraySize = 8
)

// rmUniqueProcess and rmProcessInfo are RM_UNIQUE_PROCESS and RM_PROCESS_INFO.
type rmUniqueProcess struct {
	ProcessID        uint32
	ProcessStartTime windows.Filetime
}

type rmProcessInfo struct {
	Process          rmUniqueProcess
	AppName          [cchRmMaxAppName + 1]uint16
	ServiceShortName [cchRmMaxSvcName + 1]uint16
	ApplicationType  uint32
	AppStatus        uint32
	TSSessionID      uint32
	Restartable      int32
}

// indexLockHolder names a process that has lock open, or returns nil when none does. Windows has no /proc to walk;
// the Restart Manager, which installers use to find what holds a file, answers it for one file. It refuses a standard
// account when anything it would look at is not that account's ("Access is denied"); then an exclusive open of the
// lock says whether any handle is open on it, though not whose.
func indexLockHolder(lock string) (*lockHolder, error) {
	holder, err := restartManagerHolder(lock)
	if err == nil {
		return holder, nil
	}
	p, perr := windows.UTF16PtrFromString(lock)
	if perr != nil {
		return nil, err
	}
	h, oerr := windows.CreateFile(p, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	switch {
	case oerr == nil:
		windows.CloseHandle(h)
		return nil, nil
	case errors.Is(oerr, windows.ERROR_SHARING_VIOLATION):
		return &lockHolder{pid: "unknown to this account"}, nil
	case errors.Is(oerr, windows.ERROR_FILE_NOT_FOUND):
		return nil, nil
	}
	return nil, fmt.Errorf("%v; and it cannot be opened alone: %v", err, oerr)
}

func restartManagerHolder(lock string) (*lockHolder, error) {
	var session uint32
	key := make([]uint16, cchRmSessionKey+1)
	if r, _, _ := procRmStartSession.Call(uintptr(unsafe.Pointer(&session)), 0, uintptr(unsafe.Pointer(&key[0]))); r != 0 {
		return nil, fmt.Errorf("RmStartSession: %w", syscall.Errno(r))
	}
	defer procRmEndSession.Call(uintptr(session))
	name, err := windows.UTF16PtrFromString(lock)
	if err != nil {
		return nil, err
	}
	files := []*uint16{name}
	if r, _, _ := procRmRegisterResources.Call(uintptr(session), 1, uintptr(unsafe.Pointer(&files[0])), 0, 0, 0, 0); r != 0 {
		return nil, fmt.Errorf("RmRegisterResources: %w", syscall.Errno(r))
	}
	var needed, reasons uint32
	count := uint32(rmProcessInfoArraySize)
	infos := make([]rmProcessInfo, rmProcessInfoArraySize)
	r, _, _ := procRmGetList.Call(uintptr(session), uintptr(unsafe.Pointer(&needed)), uintptr(unsafe.Pointer(&count)),
		uintptr(unsafe.Pointer(&infos[0])), uintptr(unsafe.Pointer(&reasons)))
	if r != 0 && r != errorMoreData {
		return nil, fmt.Errorf("RmGetList: %w", syscall.Errno(r))
	}
	if needed == 0 {
		return nil, nil
	}
	info := infos[0]
	return &lockHolder{name: windows.UTF16ToString(info.AppName[:]), pid: strconv.FormatUint(uint64(info.Process.ProcessID), 10)}, nil
}
