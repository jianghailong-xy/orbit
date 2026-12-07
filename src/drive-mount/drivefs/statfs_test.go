package drivefs

import (
	"path/filepath"
	"testing"

	"github.com/hanwen/go-fuse/v2/fuse"

	"orbit/drive-mount/door"
)

// statFs asks a mount over a fake door answering `usage` what df would.
func statFs(t *testing.T, usage *door.Usage) fuse.StatfsOut {
	t.Helper()
	f := newFakeDoor()
	t.Cleanup(f.srv.Close)
	f.usage = usage
	dir := t.TempDir()
	fsys, err := New(door.New(door.Config{BaseURL: f.srv.URL, Token: "t"}), Options{
		SpoolDir: filepath.Join(dir, "spool"),
		Reporter: NewReporter(ReporterOptions{Dir: dir, ShownDir: "/run/orbit-drive"}),
	})
	if err != nil {
		t.Fatal(err)
	}
	var out fuse.StatfsOut
	if st := fsys.StatFs(nil, &fuse.InHeader{}, &out); st != fuse.OK {
		t.Fatalf("StatFs answered %v", st)
	}
	return out
}

func TestDfShowsTheDriveQuotaWhenThereIsOne(t *testing.T) {
	const gib = int64(1) << 30
	// No quota: what the drive keeps is used, and a free figure no write will reach.
	out := statFs(t, &door.Usage{DriveBytes: 2 * gib})
	if out.Blocks*uint64(out.Bsize) < 1<<50 || out.Bavail*uint64(out.Bsize) < 1<<49 {
		t.Fatalf("without a quota df should show a very large free figure, got %d blocks, %d free", out.Blocks, out.Bavail)
	}
	// A 50 GiB quota of which 12 GiB is used (versions and Trash count, so not DriveBytes).
	out = statFs(t, &door.Usage{DriveBytes: 10 * gib, QuotaBytes: 50 * gib, QuotaUsedBytes: 12 * gib})
	if got := int64(out.Blocks) * int64(out.Bsize); got != 50*gib {
		t.Fatalf("size = %d, want the quota %d", got, 50*gib)
	}
	if got := int64(out.Bavail) * int64(out.Bsize); got != 38*gib {
		t.Fatalf("available = %d, want %d", got, 38*gib)
	}
	// Past it: nothing available, and the size grows to what is used so Use% reads 100%.
	out = statFs(t, &door.Usage{DriveBytes: 50 * gib, QuotaBytes: 50 * gib, QuotaUsedBytes: 53 * gib})
	if out.Bavail != 0 || out.Bfree != 0 {
		t.Fatalf("a full Drive should have nothing free, got %d", out.Bavail)
	}
	if got := int64(out.Blocks) * int64(out.Bsize); got != 53*gib {
		t.Fatalf("size = %d, want what is used, %d", got, 53*gib)
	}
}
