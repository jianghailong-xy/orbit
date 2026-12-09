//go:build windows

package main

import (
	"os"
	"sync"
	"time"
)

// acquireWikiFetchLock takes the wiki fetch lock at path (fetchWikiOriginRef), waiting at most wait for whoever holds
// it. The LockFileEx lock is tied to the handle, as flock is to the descriptor on Unix: two goroutines of the runner
// exclude each other exactly as two processes do, and a holder that dies lets go. held is false when the wait ran out
// or no lock could be taken at all, and the caller fetches without it.
func acquireWikiFetchLock(path string, wait time.Duration) (release func(), held bool) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return func() {}, false
	}
	deadline := time.Now().Add(wait)
	for {
		locked, err := tryLockFile(f)
		if locked {
			var once sync.Once
			return func() {
				once.Do(func() {
					unlockFile(f)
					_ = f.Close()
				})
			}, true
		}
		if err != nil || !time.Now().Before(deadline) {
			_ = f.Close()
			return func() {}, false
		}
		time.Sleep(wikiFetchLockPoll)
	}
}
