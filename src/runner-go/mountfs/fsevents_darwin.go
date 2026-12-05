//go:build darwin

package mountfs

import (
	"errors"
	"fmt"
	"runtime"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
	"golang.org/x/sys/unix"
)

// FSEvents, reached without cgo. The release builds have none (docs/dependency-security.md), and
// FSEvents is a CoreServices API that delivers through a C callback, which golang.org/x/sys
// cannot make. purego loads the two frameworks when the first mount starts, calls their functions
// (FSEventStreamCreate takes a double, which x/sys's trampolines cannot pass) and makes the one
// callback all streams share.
//
// A stream is scheduled on a run loop that a goroutine runs on its own locked thread, so the
// callback always arrives on a thread Go made, inside a C call Go is waiting on.

const (
	coreServicesPath   = "/System/Library/Frameworks/CoreServices.framework/CoreServices"
	coreFoundationPath = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"

	fseSinceNow = ^uint64(0) // kFSEventStreamEventIdSinceNow

	// FSEventStreamCreateFlags
	fseCreateNoDefer    = 0x02
	fseCreateWatchRoot  = 0x04
	fseCreateFileEvents = 0x10

	// FSEventStreamEventFlags
	fseMustScanSubDirs   = 0x00000001
	fseUserDropped       = 0x00000002
	fseKernelDropped     = 0x00000004
	fseHistoryDone       = 0x00000010
	fseRootChanged       = 0x00000020
	fseMount             = 0x00000040
	fseUnmount           = 0x00000080
	fseItemCreated       = 0x00000100
	fseItemRemoved       = 0x00000200
	fseItemRenamed       = 0x00000800
	fseItemModified      = 0x00001000
	fseItemCloned        = 0x00400000
	fseNeedsRescan       = fseMustScanSubDirs | fseUserDropped | fseKernelDropped | fseRootChanged
	fseEntriesChanged    = fseItemCreated | fseItemRemoved | fseItemRenamed | fseMount | fseUnmount
	fseContentsMayChange = fseItemCreated | fseItemRenamed | fseItemModified | fseItemCloned

	// The latency §6.7.9 asks for: FSEvents gathers events for 50 ms, and with no defer it delivers
	// the first event of a quiet period at once.
	fseLatency = 0.050
)

// FSEventStreamContext
type fseContext struct {
	version         int
	info            uintptr
	retain, release uintptr
	copyDescription uintptr
}

var fse struct {
	once sync.Once
	err  error

	create              func(alloc uintptr, cb uintptr, ctx unsafe.Pointer, paths uintptr, since uint64, latency float64, flags uint32) uintptr
	scheduleWithRunLoop func(stream, runLoop, mode uintptr)
	start               func(stream uintptr) bool
	flushAsync          func(stream uintptr) uint64
	stop                func(stream uintptr)
	invalidate          func(stream uintptr)
	release             func(stream uintptr)

	stringCreate   func(alloc uintptr, path *byte) uintptr // CFStringCreateWithFileSystemRepresentation
	arrayCreate    func(alloc uintptr, values unsafe.Pointer, n int, callbacks uintptr) uintptr
	cfRelease      func(cf uintptr)
	runLoopCurrent func() uintptr
	runLoopRun     func()
	runLoopStop    func(runLoop uintptr)

	arrayCallbacks uintptr // &kCFTypeArrayCallBacks
	defaultMode    uintptr // kCFRunLoopDefaultMode

	callback uintptr

	mu      sync.Mutex
	streams map[uintptr]*fseStream
	next    uintptr
}

// deref reads the pointer stored at a C address.
func deref(addr uintptr) uintptr { return **(**uintptr)(unsafe.Pointer(&addr)) }

func loadFSEvents() error {
	fse.once.Do(func() {
		cs, err := purego.Dlopen(coreServicesPath, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			fse.err = fmt.Errorf("CoreServices could not be loaded: %v", err)
			return
		}
		cf, err := purego.Dlopen(coreFoundationPath, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			fse.err = fmt.Errorf("CoreFoundation could not be loaded: %v", err)
			return
		}
		defer func() {
			if r := recover(); r != nil { // RegisterLibFunc panics on a missing symbol
				fse.err = fmt.Errorf("FSEvents could not be bound: %v", r)
			}
		}()
		purego.RegisterLibFunc(&fse.create, cs, "FSEventStreamCreate")
		purego.RegisterLibFunc(&fse.scheduleWithRunLoop, cs, "FSEventStreamScheduleWithRunLoop")
		purego.RegisterLibFunc(&fse.start, cs, "FSEventStreamStart")
		purego.RegisterLibFunc(&fse.flushAsync, cs, "FSEventStreamFlushAsync")
		purego.RegisterLibFunc(&fse.stop, cs, "FSEventStreamStop")
		purego.RegisterLibFunc(&fse.invalidate, cs, "FSEventStreamInvalidate")
		purego.RegisterLibFunc(&fse.release, cs, "FSEventStreamRelease")
		purego.RegisterLibFunc(&fse.stringCreate, cf, "CFStringCreateWithFileSystemRepresentation")
		purego.RegisterLibFunc(&fse.arrayCreate, cf, "CFArrayCreate")
		purego.RegisterLibFunc(&fse.cfRelease, cf, "CFRelease")
		purego.RegisterLibFunc(&fse.runLoopCurrent, cf, "CFRunLoopGetCurrent")
		purego.RegisterLibFunc(&fse.runLoopRun, cf, "CFRunLoopRun")
		purego.RegisterLibFunc(&fse.runLoopStop, cf, "CFRunLoopStop")
		if fse.arrayCallbacks, err = purego.Dlsym(cf, "kCFTypeArrayCallBacks"); err != nil {
			fse.err = err
			return
		}
		mode, err := purego.Dlsym(cf, "kCFRunLoopDefaultMode")
		if err != nil {
			fse.err = err
			return
		}
		fse.defaultMode = deref(mode)
		fse.streams = map[uintptr]*fseStream{}
		fse.callback = purego.NewCallback(fseCallback)
	})
	return fse.err
}

// An fseStream is one FSEvents stream on one path, with the run loop that delivers it.
type fseStream struct {
	ref     uintptr
	id      uintptr
	runLoop uintptr
	deliver func(path string, flags uint32)
	done    chan struct{}
}

// startFSEvents starts one stream on paths; deliver is called on the stream's own thread for every
// event, in the order of their event ids. When it returns, every change made after it is delivered.
func startFSEvents(paths []string, deliver func(path string, flags uint32)) (*fseStream, error) {
	if err := loadFSEvents(); err != nil {
		return nil, err
	}
	s := &fseStream{deliver: deliver, done: make(chan struct{})}
	fse.mu.Lock()
	fse.next++
	s.id = fse.next
	fse.streams[s.id] = s
	fse.mu.Unlock()
	fail := func(err error) (*fseStream, error) {
		fse.mu.Lock()
		delete(fse.streams, s.id)
		fse.mu.Unlock()
		return nil, err
	}
	values := make([]uintptr, 0, len(paths))
	defer func() {
		for _, v := range values {
			fse.cfRelease(v)
		}
	}()
	for _, p := range paths {
		cpath, err := unix.BytePtrFromString(p)
		if err != nil {
			return fail(err)
		}
		str := fse.stringCreate(0, cpath)
		runtime.KeepAlive(cpath)
		if str == 0 {
			return fail(errors.New("the worktree's path could not be given to FSEvents"))
		}
		values = append(values, str)
	}
	array := fse.arrayCreate(0, unsafe.Pointer(&values[0]), len(values), fse.arrayCallbacks)
	runtime.KeepAlive(values)
	if array == 0 {
		return fail(errors.New("the worktree's path could not be given to FSEvents"))
	}
	ctx := &fseContext{info: s.id}
	s.ref = fse.create(0, fse.callback, unsafe.Pointer(ctx), array, fseSinceNow, fseLatency,
		fseCreateNoDefer|fseCreateWatchRoot|fseCreateFileEvents)
	runtime.KeepAlive(ctx)
	fse.cfRelease(array)
	if s.ref == 0 {
		return fail(errors.New("FSEvents refused a stream on the worktree"))
	}
	started := make(chan bool)
	go func() {
		runtime.LockOSThread() // the run loop is this thread's, and stays on it
		defer close(s.done)
		s.runLoop = fse.runLoopCurrent()
		fse.scheduleWithRunLoop(s.ref, s.runLoop, fse.defaultMode)
		ok := fse.start(s.ref)
		started <- ok
		if ok {
			fse.runLoopRun() // until close stops it
			fse.stop(s.ref)
		}
		fse.invalidate(s.ref)
		fse.release(s.ref)
		fse.mu.Lock()
		delete(fse.streams, s.id)
		fse.mu.Unlock()
	}()
	if !<-started {
		<-s.done
		return nil, errors.New("FSEvents could not start a stream on the worktree")
	}
	return s, nil
}

// flush is FSEventStreamFlushAsync: what the stream's latency is holding is delivered now, on
// the stream's thread. (FSEventStreamFlushSync, called from another thread, was seen to hang.)
func (s *fseStream) flush() { fse.flushAsync(s.ref) }

// close stops the run loop and waits for the stream to be released. A run loop that has not yet
// entered CFRunLoopRun returns from it at once when stopped before, so stop until it is done.
func (s *fseStream) close() {
	for {
		fse.runLoopStop(s.runLoop)
		select {
		case <-s.done:
			return
		default:
			runtime.Gosched()
		}
	}
}

// fseCallback is FSEventStreamCallback, for every stream.
func fseCallback(_, info, n, paths, flags, _ uintptr) {
	fse.mu.Lock()
	s := fse.streams[info]
	fse.mu.Unlock()
	if s == nil {
		return
	}
	for i := uintptr(0); i < n; i++ {
		p := deref(paths + i*unsafe.Sizeof(uintptr(0)))
		f := *(*uint32)(cptr(flags + i*4))
		s.deliver(unix.BytePtrToString((*byte)(cptr(p))), f)
	}
}

// cptr is a C address as a pointer, for memory Go does not manage.
func cptr(p uintptr) unsafe.Pointer { return *(*unsafe.Pointer)(unsafe.Pointer(&p)) }
