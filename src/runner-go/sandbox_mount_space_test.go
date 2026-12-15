package main

import "testing"

// fixedMountSpace is the reading TestMain gives every mount: 100 GiB with 50 GiB free, the one the
// mountfs package's own tests use, well above the floor of max(4 GiB, 5 %).
func fixedMountSpace() (total, free uint64, err error) { return 100 << 30, 50 << 30, nil }

// mountSpaceAsBuilt is mountSpace as the package initializes it, before TestMain replaces it.
var mountSpaceAsBuilt = mountSpace

// Outside the tests, mountSpace is nil, so every mount reads its worktree's own file system
// (mountfs.TestMountWithoutSpaceReadsTheWorktreeFileSystem).
func TestMountSpaceIsTheFileSystemOutsideTests(t *testing.T) {
	if mountSpaceAsBuilt != nil {
		t.Fatal("mountSpace is set outside the tests; production mounts must read the worktree's file system")
	}
}
