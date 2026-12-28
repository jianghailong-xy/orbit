package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// What each kept folder uses of a hosted service's disk (docs/cloud-services-design.md §9.11). The folders share the
// disk, so only a walk over their files tells them apart. One runs in the background when a status asks for it and the
// last one is old, or the disk has changed since.

const (
	usageEvery  = 10 * time.Minute
	usageGap    = 30 * time.Second
	usagePacing = 10 // a walk is followed by this many times its own duration without one
)

type folderUse struct {
	Name  string `json:"name"`
	Bytes uint64 `json:"bytes"`
}

type folderUsage struct {
	mu      sync.Mutex
	walking bool
	next    time.Time // no walk starts before this
	at      time.Time // when the last walk started; zero before the first
	used    uint64    // what the disk held then
	folders []folderUse
}

// read answers with the last walk while the disk still holds about what it held then, and starts the next when due.
func (u *folderUsage) read(data string, disk diskUse) []folderUse {
	u.mu.Lock()
	defer u.mu.Unlock()
	changed := max(disk.UsedBytes, u.used)-min(disk.UsedBytes, u.used) > disk.TotalBytes/50
	now := time.Now()
	if !u.walking && !now.Before(u.next) && (u.at.IsZero() || changed || now.Sub(u.at) >= usageEvery) {
		u.walking = true
		go func() {
			folders := walkFolders(data)
			ended := time.Now()
			u.mu.Lock()
			defer u.mu.Unlock()
			u.walking, u.at, u.used, u.folders = false, now, disk.UsedBytes, folders
			u.next = ended.Add(max(usageGap, usagePacing*ended.Sub(now)))
		}()
	}
	if u.at.IsZero() || changed {
		return nil
	}
	return u.folders
}

// walkFolders adds up the blocks of every folder in the data area, those no release mounts any more included.
func walkFolders(data string) []folderUse {
	ents, err := os.ReadDir(data)
	if err != nil {
		return nil
	}
	folders := []folderUse{}
	for _, e := range ents {
		if !e.IsDir() {
			continue
		}
		use := folderUse{Name: e.Name()}
		linked := map[uint64]bool{}
		// The App writes meanwhile, so a file that is gone by now is no error.
		_ = filepath.WalkDir(filepath.Join(data, e.Name()), func(_ string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			st, ok := info.Sys().(*syscall.Stat_t)
			if !ok || (st.Nlink > 1 && !d.IsDir() && linked[st.Ino]) {
				return nil
			}
			if st.Nlink > 1 && !d.IsDir() {
				linked[st.Ino] = true
			}
			use.Bytes += uint64(st.Blocks) * 512
			return nil
		})
		folders = append(folders, use)
	}
	return folders
}
