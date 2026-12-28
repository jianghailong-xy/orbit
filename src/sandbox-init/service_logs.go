package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// Rotated ring log storage for hosted services (docs/cloud-services-design.md §3.4, §4.2).
//
// Redacted stdout/stderr bytes are written into fixed-size segment files outside the chroot
// (<vol>/orbit/service-logs/%020d.log). Each segment's filename encodes its global monotonic
// starting byte offset. Before writing bytes that would push the combined size of all segment
// files above maxBytes (64 MiB by default), the oldest segment files are unlinked, so disk usage
// never exceeds the cap while global byte offsets remain monotonic for offset- and tail-based reads.

const (
	defaultServiceLogCap      int64 = 64 << 20 // 64 MiB total across all rotated ring files
	defaultServiceLogSegments int64 = 8        // 8 MiB per segment at the 64 MiB cap
	defaultServiceLogLimit    int64 = 256 << 10
	maxServiceLogLimit        int64 = 4 << 20
)

type logSegment struct {
	startOffset int64
	size        int64
	path        string
}

type serviceLogRing struct {
	dir      string
	maxBytes int64
	segBytes int64

	mu         sync.Mutex
	segments   []logSegment
	active     *os.File
	totalBytes int64
	nextOffset int64
	closed     bool
}

type serviceLogsRequest struct {
	Component string `json:"component,omitempty"`
	Offset    *int64 `json:"offset,omitempty"`
	Tail      int    `json:"tail,omitempty"`
	TailBytes int64  `json:"tailBytes,omitempty"`
	Limit     int64  `json:"limit,omitempty"`
}

type serviceLogsResult struct {
	StartOffset  int64  `json:"startOffset"`
	NextOffset   int64  `json:"nextOffset"`
	OldestOffset int64  `json:"oldestOffset"`
	EndOffset    int64  `json:"endOffset"`
	Truncated    bool   `json:"truncated"`
	HasMore      bool   `json:"hasMore"`
	Data         string `json:"data"`
}

func openServiceLogRing(dir string, maxBytes, segBytes int64) (*serviceLogRing, error) {
	if maxBytes <= 0 {
		maxBytes = defaultServiceLogCap
	}
	if segBytes <= 0 {
		segBytes = maxBytes / defaultServiceLogSegments
		if segBytes <= 0 {
			segBytes = 1
		}
	}
	// Guarantee that a single segment can never exceed half of maxBytes (when maxBytes >= 2),
	// so rotation can always evict older segments and keep totalBytes <= maxBytes.
	if maxBytes >= 2 && segBytes > maxBytes/2 {
		segBytes = maxBytes / 2
	}
	if segBytes > maxBytes {
		segBytes = maxBytes
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("creating service log directory: %w", err)
	}

	r := &serviceLogRing{
		dir:      dir,
		maxBytes: maxBytes,
		segBytes: segBytes,
	}
	if err := r.loadExisting(); err != nil {
		return nil, err
	}
	return r, nil
}

func (r *serviceLogRing) loadExisting() error {
	ents, err := os.ReadDir(r.dir)
	if err != nil {
		return fmt.Errorf("reading service log directory: %w", err)
	}
	for _, e := range ents {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".log") {
			continue
		}
		rawOff := strings.TrimSuffix(e.Name(), ".log")
		off, err := strconv.ParseInt(rawOff, 10, 64)
		if err != nil || off < 0 {
			continue
		}
		path := filepath.Join(r.dir, e.Name())
		fi, err := os.Stat(path)
		if err != nil || !fi.Mode().IsRegular() {
			continue
		}
		r.segments = append(r.segments, logSegment{
			startOffset: off,
			size:        fi.Size(),
			path:        path,
		})
	}
	sort.Slice(r.segments, func(i, j int) bool {
		return r.segments[i].startOffset < r.segments[j].startOffset
	})
	for _, seg := range r.segments {
		r.totalBytes += seg.size
		if end := seg.startOffset + seg.size; end > r.nextOffset {
			r.nextOffset = end
		}
	}
	for r.totalBytes > r.maxBytes && len(r.segments) > 1 {
		r.evictOldestLocked()
	}
	if len(r.segments) > 0 {
		last := &r.segments[len(r.segments)-1]
		if last.size < r.segBytes {
			f, err := os.OpenFile(last.path, os.O_WRONLY|os.O_APPEND, 0o600)
			if err == nil {
				r.active = f
			}
		}
	}
	return nil
}

func (r *serviceLogRing) Close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	if r.active != nil {
		err := r.active.Close()
		r.active = nil
		return err
	}
	return nil
}

func (r *serviceLogRing) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return 0, errors.New("service log ring is closed")
	}

	written := 0
	for len(p) > 0 {
		if r.active == nil || len(r.segments) == 0 || r.segments[len(r.segments)-1].size >= r.segBytes {
			if err := r.rotateLocked(); err != nil {
				return written, err
			}
		}
		cur := &r.segments[len(r.segments)-1]
		room := r.segBytes - cur.size
		chunk := p
		if int64(len(chunk)) > room {
			chunk = p[:room]
		}
		for r.totalBytes+int64(len(chunk)) > r.maxBytes && len(r.segments) > 1 {
			r.evictOldestLocked()
			cur = &r.segments[len(r.segments)-1]
		}
		n, err := r.active.Write(chunk)
		if n > 0 {
			cur.size += int64(n)
			r.totalBytes += int64(n)
			r.nextOffset += int64(n)
			written += n
			p = p[n:]
		}
		if err != nil {
			return written, err
		}
	}
	return written, nil
}

func (r *serviceLogRing) rotateLocked() error {
	if r.active != nil {
		_ = r.active.Close()
		r.active = nil
	}
	path := filepath.Join(r.dir, fmt.Sprintf("%020d.log", r.nextOffset))
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("creating service log segment: %w", err)
	}
	r.active = f
	r.segments = append(r.segments, logSegment{
		startOffset: r.nextOffset,
		size:        0,
		path:        path,
	})
	return nil
}

func (r *serviceLogRing) evictOldestLocked() {
	if len(r.segments) == 0 {
		return
	}
	old := r.segments[0]
	_ = os.Remove(old.path)
	r.totalBytes -= old.size
	r.segments = r.segments[1:]
}

func (r *serviceLogRing) oldestOffsetLocked() int64 {
	if len(r.segments) == 0 {
		return r.nextOffset
	}
	return r.segments[0].startOffset
}

func (r *serviceLogRing) stats() (totalBytes, oldestOffset, endOffset int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.totalBytes, r.oldestOffsetLocked(), r.nextOffset
}

func normalizeLogLimit(limit int64) int64 {
	if limit <= 0 {
		return defaultServiceLogLimit
	}
	if limit > maxServiceLogLimit {
		return maxServiceLogLimit
	}
	return limit
}

// Read returns log bytes and metadata according to req (offset, tail lines, or tail bytes).
func (r *serviceLogRing) Read(req serviceLogsRequest) ([]byte, serviceLogsResult, error) {
	limit := normalizeLogLimit(req.Limit)
	r.mu.Lock()
	defer r.mu.Unlock()

	oldest := r.oldestOffsetLocked()
	end := r.nextOffset
	base := serviceLogsResult{
		OldestOffset: oldest,
		EndOffset:    end,
	}

	switch {
	case req.Tail > 0:
		windowStart := end - limit
		if windowStart < oldest {
			windowStart = oldest
		}
		buf, err := r.readRangeLocked(windowStart, end)
		if err != nil {
			return nil, serviceLogsResult{}, err
		}
		cut := tailLinesCutIndex(buf, req.Tail)
		base.StartOffset = windowStart + int64(cut)
		base.NextOffset = end
		base.Truncated = cut == 0 && windowStart > oldest
		base.HasMore = false
		return buf[cut:], base, nil

	case req.TailBytes > 0:
		want := req.TailBytes
		truncated := false
		if want > limit {
			want = limit
			truncated = true
		}
		start := end - want
		if start < oldest {
			start = oldest
		}
		buf, err := r.readRangeLocked(start, end)
		if err != nil {
			return nil, serviceLogsResult{}, err
		}
		base.StartOffset = start
		base.NextOffset = end
		base.Truncated = truncated
		base.HasMore = false
		return buf, base, nil

	default:
		offset := oldest
		if req.Offset != nil {
			offset = *req.Offset
		}
		truncated := false
		start := offset
		if start < oldest {
			start = oldest
			truncated = true
		}
		if start > end {
			start = end
		}
		readEnd := start + limit
		if readEnd > end {
			readEnd = end
		}
		buf, err := r.readRangeLocked(start, readEnd)
		if err != nil {
			return nil, serviceLogsResult{}, err
		}
		base.StartOffset = start
		base.NextOffset = start + int64(len(buf))
		base.Truncated = truncated
		base.HasMore = base.NextOffset < end
		return buf, base, nil
	}
}

// tailLinesCutIndex returns the starting index in buf of the last n newline-delimited lines.
// A trailing '\n' at the very end of buf terminates the last line rather than starting an empty one.
func tailLinesCutIndex(buf []byte, n int) int {
	if len(buf) == 0 || n <= 0 {
		return len(buf)
	}
	pos := len(buf)
	if buf[pos-1] == '\n' {
		pos--
	}
	found := 0
	for pos > 0 {
		idx := bytes.LastIndexByte(buf[:pos], '\n')
		if idx < 0 {
			return 0
		}
		found++
		if found == n {
			return idx + 1
		}
		pos = idx
	}
	return 0
}

func (r *serviceLogRing) readRangeLocked(start, end int64) ([]byte, error) {
	if end <= start || len(r.segments) == 0 {
		return nil, nil
	}
	out := make([]byte, 0, end-start)
	for _, seg := range r.segments {
		segEnd := seg.startOffset + seg.size
		if segEnd <= start {
			continue
		}
		if seg.startOffset >= end {
			break
		}
		from := start
		if from < seg.startOffset {
			from = seg.startOffset
		}
		to := end
		if to > segEnd {
			to = segEnd
		}
		n := to - from
		if n <= 0 {
			continue
		}
		f, err := os.Open(seg.path)
		if err != nil {
			return nil, fmt.Errorf("opening service log segment %s: %w", filepath.Base(seg.path), err)
		}
		chunk := make([]byte, n)
		readN, rerr := f.ReadAt(chunk, from-seg.startOffset)
		_ = f.Close()
		if readN > 0 {
			out = append(out, chunk[:readN]...)
		}
		if rerr != nil && !errors.Is(rerr, io.EOF) {
			return nil, fmt.Errorf("reading service log segment %s: %w", filepath.Base(seg.path), rerr)
		}
	}
	return out, nil
}
