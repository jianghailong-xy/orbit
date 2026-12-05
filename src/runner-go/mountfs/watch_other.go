//go:build !linux && !windows && !darwin

package mountfs

// See walk_other.go: no watcher on this system.

type watcher struct{}

func newWatcher() (*watcher, error)        { return nil, Supported() }
func (w *watcher) close()                  {}
func (w *watcher) add(*dir) (int32, error) { return -1, Supported() }
func (w *watcher) remove(int32)            {}
func (w *watcher) wait() error             { return Supported() }
func (w *watcher) drain() []fsEvent        { return nil }
func (w *watcher) fence()                  {}
func systemWatchLimit() int                { return 0 }
