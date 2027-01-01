//go:build linux

package main

import (
	"os"
	"syscall"
	"time"
	"unsafe"
)

const (
	clockDevice = "/dev/ptp0"
	clockEvery  = 10 * time.Second
	clockStep   = 50 * time.Millisecond // more than this is set at once; less is slewed, at 0.5 ms a second at most

	adjFrequency = 0x0002
	adjSetOffset = 0x0100
	adjNano      = 0x2000
)

// startClock sets the guest's clock to the host's, which KVM gives it as /dev/ptp0 exact to microseconds, and keeps it
// there. Left alone it starts up to 250 ms behind and drifts 15 ppm, over a second a day (risk 10). A host whose own
// clock is not the TSC has no /dev/ptp0: the runner still starts, and the log says so.
func startClock() {
	device, err := os.Open(clockDevice)
	if err != nil {
		logf("WARNING clock: nothing corrects this guest's clock: %v", err)
		return
	}
	behind, err := clockBehind(device)
	if err == nil {
		err = stepClock(behind)
	}
	if err != nil {
		logf("WARNING clock: %v", err)
	} else {
		logf("clock: was %v behind the host's, now set", behind)
	}
	go func() {
		for range time.Tick(clockEvery) {
			behind, err := clockBehind(device)
			switch {
			case err != nil:
			case behind.Abs() > clockStep:
				logf("clock: %v behind the host's, setting it", behind)
				err = stepClock(behind)
			default:
				_, err = syscall.Adjtimex(&syscall.Timex{Modes: adjFrequency, Freq: slewRate(behind)})
			}
			if err != nil {
				logf("WARNING clock: %v", err)
			}
		}
	}()
}

// clockBehind is how far the guest's clock is behind the host's, from the tightest of five readings.
func clockBehind(device *os.File) (behind time.Duration, err error) {
	host := uintptr(^int(device.Fd())<<3 | 3) // the kernel's clock id for an open clock device
	best := int64(-1)
	for range 5 {
		before, _ := readClock(0)
		at, err := readClock(host)
		after, _ := readClock(0)
		if err != nil {
			return 0, err
		}
		if width := after - before; best < 0 || width < best {
			best, behind = width, time.Duration(at-before-width/2)
		}
	}
	return behind, nil
}

func readClock(id uintptr) (int64, error) {
	var t syscall.Timespec
	if _, _, errno := syscall.Syscall(syscall.SYS_CLOCK_GETTIME, id, uintptr(unsafe.Pointer(&t)), 0); errno != 0 {
		return 0, errno
	}
	return t.Nano(), nil
}

// slewRate is the clock rate that makes up behind by the next reading, in the kernel's 1/65536 ppm; it takes 500 ppm at
// most. Not adjtime(2), which runs at up to 500 ppm until a later timer tick ends it: a busy host that stalls the guest
// for 14 s holds that tick back, and the clock ended 6 ms past the host's. This rate is a few ppm, so a stall adds little.
func slewRate(behind time.Duration) int64 {
	return int64(behind) * (1e6 << 16) / int64(clockEvery)
}

// stepClock moves the clock by d and ends any slew. The kernel wants the nanoseconds of a negative step positive too.
func stepClock(d time.Duration) error {
	sec, nsec := splitStep(d)
	_, err := syscall.Adjtimex(&syscall.Timex{Modes: adjSetOffset | adjNano | adjFrequency, Time: syscall.Timeval{Sec: sec, Usec: nsec}})
	return err
}

func splitStep(d time.Duration) (sec, nsec int64) {
	sec, nsec = int64(d/time.Second), int64(d%time.Second)
	if nsec < 0 {
		sec, nsec = sec-1, nsec+int64(time.Second)
	}
	return sec, nsec
}
