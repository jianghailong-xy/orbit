package mountfs

import "testing"

func TestMountMacRefusesBeforeOpeningWorktree(t *testing.T) {
	const reason = "Mounts from a Mac are not supported yet."
	if s, err := New(Config{}); s != nil || err == nil || err.Error() != reason {
		t.Fatalf("New returned server %v and error %v, want %q", s, err, reason)
	}
}
