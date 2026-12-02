//go:build windows

package main

import (
	"context"
	"os"
	"sync"
	"time"
)

const codexStateLockPollInterval = 100 * time.Millisecond

// acquireCodexStateInitFileLock serializes cold bootstrap across a background runner and an accidental foreground
// one sharing ORBIT_HOME, as the Unix build does with flock: a LockFileEx lock is tied to its handle, so a crash
// releases it.
func acquireCodexStateInitFileLock(ctx context.Context, path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, configFilePerm)
	if err != nil {
		return nil, err
	}
	if err := fchmodPrivate(f, configFilePerm); err != nil {
		_ = f.Close()
		return nil, err
	}
	for {
		locked, err := tryLockFile(f)
		if err != nil {
			_ = f.Close()
			return nil, err
		}
		if locked {
			var once sync.Once
			return func() {
				once.Do(func() {
					unlockFile(f)
					_ = f.Close()
				})
			}, nil
		}
		timer := time.NewTimer(codexStateLockPollInterval)
		select {
		case <-ctx.Done():
			timer.Stop()
			_ = f.Close()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
}
