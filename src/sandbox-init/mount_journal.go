package main

import (
	"encoding/json"
	"fmt"
	"math"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"
	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// W3 write-behind (fuse-optimization plan §3.4 & Phase 3):
// Mutations are validated up front against the daemon's tree/policy, applied optimistically to the
// local cache, appended to a bounded journal (2,000 ops / 64 MiB), and pipelined to the runner
// using the existing request-id at-most-once protocol (idTableWindowWB = 2,048).

const (
	journalMaxOpsDefault   = 2000
	journalMaxBytesDefault = 64 << 20
	wbMaxInFlight          = 256
	wbMaxWriteInFlight     = 16
	wbStreamQueueMax       = 4096
)

type unappliedEntry struct {
	ID   uint64 `json:"id,omitempty"`
	Path string `json:"path"`
}

type journalEntry struct {
	jseq       uint64
	msg        mountMessage
	path       string // relative path for loss/refusal reporting
	pathKey    string // canonical cache key for pendingPaths
	toPathKey  string // rename destination key for pendingPaths
	node       *mountNode
	parent     *mountNode
	toParent   *mountNode
	bytes      int64
	growBytes  int64
	newEntries int64
	dispatched bool
	done       bool
	rpc        *mountRPC
	onReply    func(*replyBody)
	put        *bulkPutState // W4: a new file's CREATE with what folded into it (mount_batch.go)
}

type pendingDrain struct {
	id        uint64
	watermark uint64
	st        *mountStream
}

func (d *mountDaemon) idWindow() int {
	if d.writeBehind {
		return idTableWindowWB
	}
	return idTableWindow
}

func (d *mountDaemon) maxInFlight() int {
	if d.writeBehind {
		return wbMaxInFlight
	}
	return 32
}

func (d *mountDaemon) streamQueueLimit() int {
	if d.writeBehind {
		return wbStreamQueueMax
	}
	return 128
}

// enableWriteBehind activates W3 write-behind when the runner sends DRAIN(0).
func (d *mountDaemon) enableWriteBehind() {
	if d.open.Mode == 2 {
		return
	}
	d.writeBehind = true
	d.pumpJournal()
}

// journalDrainedThrough reports whether every journal entry with jseq <= watermark has received
// its reply from the runner.
func (d *mountDaemon) journalDrainedThrough(watermark uint64) bool {
	return len(d.journal) == 0 || d.journal[0].jseq > watermark
}

// drainJournal waits under d.mu until every journal entry up to watermark has received its reply
// from the runner, or until k is interrupted or the mount ends.
func (d *mountDaemon) drainJournal(k *fuseCall, watermark uint64) unix.Errno {
	if watermark == 0 || d.journalDrainedThrough(watermark) {
		return 0
	}
	start := time.Now()
	defer func() {
		if k != nil {
			k.runner += time.Since(start)
		}
	}()
	d.journalWaiters++
	defer func() { d.journalWaiters-- }()
	d.pumpJournal() // nothing is held back or left to grow while someone waits on it (W4)
	for !d.journalDrainedThrough(watermark) {
		if d.ended {
			return unix.EIO
		}
		if k != nil && k.interrupted {
			return unix.EINTR
		}
		d.cond.Wait()
	}
	return 0
}

// pendingJournalSeqFor returns the highest jseq of any pending journal entry that touches p, an
// ancestor of p, or (when includeChildren is true) a descendant of p. Returns 0 when none.
func (d *mountDaemon) pendingJournalSeqFor(p mountPath, includeChildren bool) uint64 {
	if len(d.journal) == 0 {
		return 0
	}
	target := strings.Join(p, "/")
	var highest uint64
	matchKey := func(key string) bool {
		if key == "" {
			return false
		}
		if target == "" {
			return includeChildren
		}
		if key == target {
			return true
		}
		// key is an ancestor of target
		if strings.HasPrefix(target, key+"/") {
			return true
		}
		// key is a descendant of target (matters for directory reads/lookups/bulkreads)
		if includeChildren && strings.HasPrefix(key, target+"/") {
			return true
		}
		return false
	}
	for _, e := range d.journal {
		if e.done {
			continue
		}
		if matchKey(e.pathKey) || matchKey(e.toPathKey) {
			if e.jseq > highest {
				highest = e.jseq
			}
		}
	}
	return highest
}

func (d *mountDaemon) hasPendingPath(p mountPath) bool {
	if len(d.pendingPaths) == 0 {
		return false
	}
	return d.pendingPaths[strings.Join(p, "/")] > 0
}

// waitJournalRoom blocks under d.mu until the bounded journal has room for charge bytes, and no
// directory rename is waiting on the runner (renameDirNow).
func (d *mountDaemon) waitJournalRoom(k *fuseCall, charge int64) unix.Errno {
	var waiting time.Time
	defer func() {
		if k != nil && !waiting.IsZero() {
			k.room += time.Since(waiting)
		}
	}()
	for {
		if d.ended || !d.drainUntil.IsZero() {
			return unix.EIO
		}
		if k != nil && k.interrupted {
			return unix.EINTR
		}
		if d.dirRenames == 0 && len(d.journal) < d.journalMaxOps && (len(d.journal) == 0 || d.journalBytes+charge <= d.journalMaxBytes) {
			return 0
		}
		if waiting.IsZero() {
			waiting = time.Now()
			d.journalWaiters++
			defer func() { d.journalWaiters-- }()
			d.pumpJournal()
		}
		d.cond.Wait()
	}
}

// pushJournal appends e to the bounded journal and dispatches onto the wire if room permits.
func (d *mountDaemon) pushJournal(e *journalEntry) {
	if e.put == nil {
		d.sealPuts() // the runner applies the journal in order from here (W4)
	}
	d.journalSeq++
	e.jseq = d.journalSeq
	d.ledger.journalled(e.jseq, e.msg.Op, e.path)
	if e.node != nil {
		e.node.journalPending++
	}
	if e.pathKey != "" {
		d.pendingPaths[e.pathKey]++
	}
	if e.toPathKey != "" {
		d.pendingPaths[e.toPathKey]++
	}
	d.journal = append(d.journal, e)
	d.journalBytes += e.bytes
	d.journalGrowBytes += e.growBytes
	d.journalNewEntries += e.newEntries
	d.pumpJournal()
	d.cond.Broadcast()
}

func (d *mountDaemon) canDispatchJournal(e *journalEntry) bool {
	if len(d.reqs) >= d.maxInFlight() || len(d.window) >= d.idWindow() {
		return false
	}
	if e.msg.Op == opWrite || e.msg.Op == opBulkwrite {
		writes := 0
		for _, pending := range d.reqs {
			if pending.msg.Op == opWrite || pending.msg.Op == opBulkwrite {
				writes++
			}
		}
		if writes >= wbMaxWriteInFlight {
			return false
		}
	}
	return true
}

// pumpJournal dispatches queued journal entries onto d.stream in strict FIFO order, assigning each
// its real request ID only at dispatch time so IDs remain strictly monotonic with non-mutating ops.
func (d *mountDaemon) pumpJournal() {
	for d.stream != nil && !d.ended && d.journalNext < len(d.journal) {
		e := d.journal[d.journalNext]
		if kind := d.batchKindOf(e); kind != batchNone {
			if !d.pumpBatch(kind) {
				break
			}
			continue
		}
		if !d.canDispatchJournal(e) {
			break
		}
		d.dispatchJournalEntry(e)
		d.journalNext++
	}
	d.ledger.flush()
}

func (d *mountDaemon) dispatchJournalEntry(e *journalEntry) {
	id := d.nextID
	d.nextID++
	e.msg.ID = id
	e.dispatched = true
	d.ledger.dispatched(e.jseq, id)
	r := &mountRPC{
		msg:     e.msg,
		at:      time.Now(),
		journal: e,
	}
	e.rpc = r
	d.reqs[id] = r
	d.window = append(d.window, id)
	d.unanswered[id] = true
	d.journalInFlight++
	d.send(r.msg)
}

// finishJournalEntry runs under d.mu when the runner's REPLY arrives for a journalled mutation.
func (d *mountDaemon) finishJournalEntry(e *journalEntry, reply *replyBody) {
	if e.rpc != nil {
		d.retire(e.rpc.msg.ID)
	}
	d.journalInFlight--
	d.finishEntryLocked(e, reply)
	d.afterJournalReply()
}

// finishEntryLocked settles one journal entry with its reply: its accounting, then its onReply.
func (d *mountDaemon) finishEntryLocked(e *journalEntry, reply *replyBody) {
	e.done = true
	d.ledger.applied(e.jseq)
	d.unaccount(e)
	if e.onReply != nil {
		e.onReply(reply)
	}
	if e.node != nil {
		d.cache.collect(e.node)
	}
}

// unaccount takes an entry's counts out of the journal's, when it is answered or dropped (W4).
func (d *mountDaemon) unaccount(e *journalEntry) {
	if e.node != nil {
		e.node.journalPending--
	}
	if e.pathKey != "" {
		if d.pendingPaths[e.pathKey]--; d.pendingPaths[e.pathKey] <= 0 {
			delete(d.pendingPaths, e.pathKey)
		}
	}
	if e.toPathKey != "" {
		if d.pendingPaths[e.toPathKey]--; d.pendingPaths[e.toPathKey] <= 0 {
			delete(d.pendingPaths, e.toPathKey)
		}
	}
	d.journalBytes -= e.bytes
	d.journalGrowBytes -= e.growBytes
	d.journalNewEntries -= e.newEntries
}

// afterJournalReply compacts answered entries from the journal's front, answers the drains they
// complete and sends what may go next.
func (d *mountDaemon) afterJournalReply() {
	// Compact completed entries from the front of the journal.
	popped := 0
	for popped < len(d.journal) && d.journal[popped].done {
		d.journal[popped] = nil
		popped++
	}
	if popped > 0 {
		d.journal = d.journal[popped:]
		d.journalNext -= popped
		if len(d.journal) == 0 {
			d.journal = nil
			d.ledger.empty()
		}
	}

	d.checkDrains()
	if !d.drainUntil.IsZero() && len(d.reqs) == 0 && len(d.journal) == 0 {
		d.endLocked(1, "The mount was unmounted.")
		return
	}
	d.pumpJournal()
}

// recordNodeError attaches a runner refusal errno to n and to every open handle pointing at n so
// the next fsync or close (FLUSH) reports it. Keeps the first error when multiple fail in flight.
func (d *mountDaemon) recordNodeError(n *mountNode, err unix.Errno) {
	if n == nil || err == 0 {
		return
	}
	if n.pendingErr == 0 {
		n.pendingErr = err
	}
	for _, h := range d.handles {
		if h.n == n && h.pendingErr == 0 {
			h.pendingErr = err
		}
	}
}

// takeHandleError consumes and returns any pending runner refusal error on handle fh or its node.
func (d *mountDaemon) takeHandleError(fh uint64) unix.Errno {
	h := d.handles[fh]
	if h == nil {
		return 0
	}
	if e := h.pendingErr; e != 0 {
		h.pendingErr = 0
		if h.n != nil && h.n.pendingErr == e {
			h.n.pendingErr = 0
		}
		return e
	}
	if h.n != nil && h.n.pendingErr != 0 {
		e := h.n.pendingErr
		h.n.pendingErr = 0
		return e
	}
	return 0
}

// handleDrainMessage processes a runner-sent MsgTypeDrain under d.mu.
func (d *mountDaemon) handleDrainMessage(st *mountStream, id, seq uint64) {
	if id == 0 {
		if seq >= 2 {
			d.batchOps = true // the runner takes BULKWRITE and BULKUNLINK (W4)
		}
		d.enableWriteBehind()
		return
	}
	watermark := d.journalSeq
	if d.journalDrainedThrough(watermark) {
		d.send(mountMessage{Type: msgTypeDrain, ID: id, Body: &struct{}{}})
		return
	}
	d.pendingDrains = append(d.pendingDrains, pendingDrain{id: id, watermark: watermark, st: st})
	d.pumpJournal()
}

func (d *mountDaemon) checkDrains() {
	if len(d.pendingDrains) == 0 {
		return
	}
	keep := d.pendingDrains[:0]
	for _, dr := range d.pendingDrains {
		if d.stream != dr.st {
			continue
		}
		if d.journalDrainedThrough(dr.watermark) {
			d.send(mountMessage{Type: msgTypeDrain, ID: dr.id, Body: &struct{}{}})
			continue
		}
		keep = append(keep, dr)
	}
	d.pendingDrains = keep
}

// collectUnappliedLocked snapshots every unacknowledged entry in d.journal when the mount ends.
func (d *mountDaemon) collectUnappliedLocked() []unappliedEntry {
	if len(d.journal) == 0 {
		return nil
	}
	out := make([]unappliedEntry, 0, len(d.journal))
	for _, e := range d.journal {
		if e.done {
			continue
		}
		var id uint64
		if e.dispatched && e.rpc != nil {
			id = e.rpc.msg.ID
		}
		out = append(out, unappliedEntry{ID: id, Path: e.path})
	}
	return out
}

// Unapplied returns the journal entries that had no runner reply when the daemon stopped taking
// changes, and whether it has: before that the list is not known.
func (d *mountDaemon) Unapplied() ([]unappliedEntry, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.unapplied), d.ended || !d.drainUntil.IsZero()
}

// persistUnappliedLocked leaves d.unapplied beside the mount's record as a final list, for ctl to
// hand the runner when the stream cannot. Only called once no change can enter the journal any more:
// when a stop was asked for (terminate) and at the end.
func (d *mountDaemon) persistUnappliedLocked() {
	if d.lostFile == nil {
		return
	}
	b, err := json.Marshal(lostRecord{Final: true, Unapplied: d.unapplied})
	if err != nil {
		return
	}
	_ = d.lostFile.Truncate(0)
	_, _ = d.lostFile.WriteAt(b, 0)
}

func formatEndWithUnapplied(base string, entries []unappliedEntry) string {
	if len(entries) == 0 {
		return base
	}
	seen := make(map[string]bool, len(entries))
	var paths []string
	for _, e := range entries {
		if e.Path != "" && !seen[e.Path] {
			seen[e.Path] = true
			paths = append(paths, e.Path)
		}
	}
	if len(paths) == 0 {
		return base
	}
	var prefix string
	if len(paths) == 1 {
		prefix = fmt.Sprintf("%s (1 change not applied: ", base)
	} else {
		prefix = fmt.Sprintf("%s (%d changes not applied: ", base, len(paths))
	}
	const maxEndText = 60000
	var sb strings.Builder
	sb.WriteString(prefix)
	for i, p := range paths {
		sep := ""
		if i > 0 {
			sep = ", "
		}
		if sb.Len()+len(sep)+len(p)+32 > maxEndText {
			fmt.Fprintf(&sb, ", and %d more", len(paths)-i)
			break
		}
		sb.WriteString(sep)
		sb.WriteString(p)
	}
	sb.WriteByte(')')
	return sb.String()
}

// ---- Up-front refusal prediction (mirrors runner rules in mountfs/names.go & deny.go) ----

type daemonExclude struct {
	segs     []string
	anchored bool
	dirOnly  bool
}

func parseDaemonExcludes(patterns []string) []daemonExclude {
	out := make([]daemonExclude, 0, len(patterns))
	for _, raw := range patterns {
		if raw == "" || strings.HasPrefix(raw, "!") {
			continue
		}
		s := strings.ToLower(raw)
		p := daemonExclude{}
		if strings.HasSuffix(s, "/") {
			p.dirOnly = true
			s = strings.TrimRight(s, "/")
		}
		if strings.HasPrefix(s, "/") {
			p.anchored = true
			s = strings.TrimLeft(s, "/")
		}
		if s == "" {
			continue
		}
		p.segs = strings.Split(s, "/")
		if len(p.segs) > 1 {
			p.anchored = true
		}
		out = append(out, p)
	}
	return out
}

func daemonSegMatch(seg, name string) bool {
	ok, err := path.Match(strings.ReplaceAll(seg, "[!", "[^"), name)
	return err == nil && ok
}

func daemonMatchSegs(segs, comps []string) bool {
	match := make([]bool, len(comps)+1)
	match[0] = true
	for i, seg := range segs {
		if seg == "**" {
			for j := 1; j <= len(comps); j++ {
				if i == len(segs)-1 && match[j-1] {
					return true
				}
				match[j] = match[j] || match[j-1]
			}
			if i == len(segs)-1 {
				return false
			}
			continue
		}
		for j := len(comps); j > 0; j-- {
			match[j] = match[j-1] && daemonSegMatch(seg, comps[j-1])
		}
		match[0] = false
	}
	return match[len(comps)]
}

func (p daemonExclude) matches(canon []string, isDir bool) bool {
	if p.dirOnly && !isDir {
		return false
	}
	if !p.anchored {
		return daemonSegMatch(p.segs[0], canon[len(canon)-1])
	}
	return daemonMatchSegs(p.segs, canon)
}

func daemonHFSIgnorable(r rune) bool {
	return (r >= 0x200C && r <= 0x200F) || (r >= 0x202A && r <= 0x202E) || (r >= 0x206A && r <= 0x206F) || r == 0xFEFF
}

// daemonCanonical is the runner's canonical form of one component (mountfs/names.go canonical):
// NFC, Unicode default case folding, HFS+ ignorable code points removed, then everything from the
// first ":" removed and trailing dots and spaces removed.
func daemonCanonical(name string) string {
	s := strings.ToLower(name)
	if !daemonASCII(name) {
		s = strings.Map(func(r rune) rune {
			if daemonHFSIgnorable(r) {
				return -1
			}
			return r
		}, cases.Fold().String(norm.NFC.String(name)))
	}
	if i := strings.IndexByte(s, ':'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimRight(s, ". ")
}

func daemonASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

func daemonCanonicalPath(p mountPath) []string {
	out := make([]string, len(p))
	for i, c := range p {
		out[i] = daemonCanonical(c)
	}
	return out
}

func daemonIsDotGit(canon string) bool {
	if canon == ".git" || canon == "git~1" {
		return true
	}
	const short = "gi7eba~"
	return len(canon) > len(short) && strings.HasPrefix(canon, short) && canon[len(short)] >= '0' && canon[len(short)] <= '9'
}

func daemonHiddenName(canon string) bool {
	return daemonIsDotGit(canon) || canon == "..namedfork"
}

// gitPath is the runner's isGitPath (mountfs/gitview.go): a path at or below the worktree's own
// `.git`, which the runner serves as a read-only view and answers a change to with EROFS. A runner
// with no view (not a repository, or `.git` excluded) hides `.git` like any alias of it, so a change
// there meets the hidden-name rules instead: EACCES to make it, ENOENT to find it.
func (d *mountDaemon) gitPath(p mountPath) bool {
	return d.gitView && len(p) > 0 && p[0] == ".git"
}

// daemonFixedDenied is S22's list of names the mount only reads (mountfs/deny.go fixedDenied), each
// in its canonical form. A name matches a directory or a file, at any depth; `workflows` and
// `actions` only under `.github`. contracts/sandbox-mount/v1/denied-names.json holds both modules'
// tests to the same list.
var daemonFixedDenied = map[string]bool{
	// Engine and agent configuration.
	".claude": true, ".mcp.json": true, "claude.md": true, "claude.local.md": true, "agents.md": true,
	"agents.override.md": true, "gemini.md": true, ".agents": true, ".codex": true, ".cursor": true,
	".cursorrules": true, ".gemini": true, ".kimi": true, ".kimi-code": true, ".opencode": true,
	"opencode.json": true, "opencode.jsonc": true, ".dsh": true, ".antigravity": true, ".orbit": true,
	// Git hooks and git's own files.
	".husky": true, ".githooks": true, ".gitmodules": true,
	// Hook managers' files.
	"lefthook.yml": true, ".lefthook.yml": true, "lefthook-local.yml": true, ".pre-commit-config.yaml": true,
	".overcommit.yml": true,
	// What runs when a folder is opened.
	".envrc": true, ".vscode": true, ".idea": true, ".devcontainer": true, ".mise.toml": true, "mise.toml": true,
	// CI.
	".gitlab-ci.yml": true, ".circleci": true, ".buildkite": true, "azure-pipelines.yml": true,
}

var daemonDeniedUnderGithub = map[string]bool{"workflows": true, "actions": true}

// daemonDenied reports whether a path has a component the runner only reads by a fixed rule: one
// of S22's names at any depth, or `workflows`/`actions` under `.github`. The runner answers a
// change there EACCES (E31). The denied paths computed from git's configuration (E32) change
// while the mount runs and stay the runner's alone: a change they refuse is refused late.
func daemonDenied(p mountPath) bool {
	canon := daemonCanonicalPath(p)
	for i, c := range canon {
		if daemonFixedDenied[c] {
			return true
		}
		if i > 0 && canon[i-1] == ".github" && daemonDeniedUnderGithub[c] {
			return true
		}
	}
	return false
}

var (
	daemonDOSDevice  = regexp.MustCompile(`^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$|CLOCK\$)$`)
	daemonShortAlias = regexp.MustCompile(`^[^.~]{1,6}~[1-9][0-9]*(?:\.[^.]{1,3})?$`)
)

func daemonPortableName(name string) bool {
	for _, r := range name {
		if r < 0x20 || r == 0x7F || strings.ContainsRune(`\:*?"<>|`, r) || daemonHFSIgnorable(r) {
			return false
		}
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return false
	}
	base := name
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	if daemonDOSDevice.MatchString(strings.ToUpper(strings.TrimRight(base, " "))) {
		return false
	}
	if daemonShortAlias.MatchString(name) {
		return false
	}
	return !strings.EqualFold(name, "..namedfork")
}

func (d *mountDaemon) isExcluded(p mountPath, lastIsDir bool) bool {
	if len(d.excludes) == 0 || len(p) == 0 {
		return false
	}
	canon := daemonCanonicalPath(p)
	for i := range canon {
		isDir := lastIsDir || i < len(canon)-1
		prefix := canon[:i+1]
		for _, pat := range d.excludes {
			if pat.matches(prefix, isDir) {
				return true
			}
		}
	}
	return false
}

func (d *mountDaemon) daemonLinkAllowed(dir mountPath, target string) bool {
	if target == "" || strings.HasPrefix(target, "/") || strings.ContainsRune(target, 0) {
		return false
	}
	out := append(mountPath{}, dir...)
	for _, seg := range strings.Split(target, "/") {
		switch seg {
		case "", ".":
		case "..":
			if len(out) == 0 {
				return false
			}
			out = out[:len(out)-1]
		default:
			out = append(out, seg)
		}
	}
	for _, c := range daemonCanonicalPath(out) {
		if daemonHiddenName(c) {
			return false
		}
	}
	return !daemonDenied(out) && !d.isExcluded(out, true)
}

func (d *mountDaemon) predictReadOnly() unix.Errno {
	if d.open.Mode == 2 || d.refused {
		return unix.EROFS
	}
	return 0
}

// statfsMargin is room the daemon leaves unused below the runner's last STATFS: other sessions
// share the runner's disk, and the reading is up to a second old.
const statfsMargin = 1 << 20

// checkStatfsRoom refuses at the call what would not fit in the room the runner last reported,
// less what the journal already holds and statfsMargin. After the runner answered ENOSPC there
// is no room until the next reading.
func (d *mountDaemon) checkStatfsRoom(growBytes, newEntries int64) unix.Errno {
	if growBytes <= 0 && newEntries <= 0 {
		return 0
	}
	if d.noSpace {
		d.refreshStatfs(d.now())
		return unix.ENOSPC
	}
	if d.statfs == nil {
		return 0
	}
	entries := uint64(d.journalNewEntries + newEntries)
	if newEntries > 0 && entries > d.statfs.Ffree {
		return unix.EDQUOT
	}
	totalGrow := uint64(d.journalGrowBytes) + uint64(growBytes) + entries*4096
	if (totalGrow+statfsMargin+4095)/4096 > d.statfs.Bfree {
		d.refreshStatfs(d.now())
		return unix.ENOSPC
	}
	return 0
}

// readStatfs keeps a STATFS reading, which ends a no-room spell an ENOSPC began.
func (d *mountDaemon) readStatfs(r *replyBody) {
	if r.Statfs != nil {
		d.statfs, d.statfsAt, d.noSpace = r.Statfs, d.now(), false
	}
}

// refreshStatfs asks for STATFS at most once a second. The journal tick keeps the reading fresh
// during writes, and a refused allocation can refresh it even after the journal has drained.
func (d *mountDaemon) refreshStatfs(now time.Time) {
	if !d.writeBehind || d.ended || d.statfsAsked || d.stream == nil ||
		now.Sub(d.statfsAt) < time.Second || now.Sub(d.statfsRequestedAt) < time.Second {
		return
	}
	r := &mountRPC{msg: mountMessage{Type: msgTypeRequest, Op: opStatfs, Body: &requestBody{}}, rpcOptions: rpcOptions{
		chunk:  d.readStatfs,
		finish: func(*replyBody) { d.statfsAsked = false },
	}}
	if !d.roomFor(r) {
		return
	}
	r.msg.ID, r.at = d.nextID, time.Now()
	d.nextID++
	d.reqs[r.msg.ID] = r
	d.statfsAsked, d.statfsRequestedAt = true, now
	d.send(r.msg)
}

// noteNoSpace takes an ENOSPC from the runner, for a request or any change of a batch, as no room
// left until the next STATFS reading.
func (d *mountDaemon) noteNoSpace(b *replyBody) {
	if b.Errno == uint32(unix.ENOSPC) {
		d.noSpace = true
		return
	}
	for _, res := range b.Results {
		if res.Errno == uint32(unix.ENOSPC) {
			d.noSpace = true
			return
		}
	}
}

func (d *mountDaemon) dirComplete(dir *mountNode) bool {
	return dir != nil && !dir.gone && !dir.partial && (d.cache.complete || dir.listed) && d.cache.trusted(dir.path())
}

// ---- Optimistic write-behind mutation handlers ----

func (d *mountDaemon) writeBehindWrite(k *fuseCall, h *mountHandle, b *requestBody) ([]byte, unix.Errno) {
	n := h.n
	if e := d.predictReadOnly(); e != 0 {
		return nil, e
	}
	if d.gitPath(b.Path) {
		return nil, unix.EROFS
	}
	if daemonDenied(b.Path) {
		return nil, unix.EACCES // E31
	}
	if n.Type == objTypeDir {
		return nil, unix.EISDIR
	}
	if n.Type == objTypeLink {
		return nil, unix.ELOOP
	}
	if n.Attrs.Nlink > 1 {
		return nil, unix.EPERM
	}
	if b.Offset > math.MaxInt64-uint64(len(b.Data)) {
		return nil, unix.EFBIG
	}
	charge := int64(len(b.Data)) + 512
	if e := d.waitJournalRoom(k, charge); e != 0 {
		return nil, e
	}
	if n.gone {
		return nil, unix.ESTALE
	}
	var grow int64
	if b.Append {
		grow = int64(len(b.Data))
	} else if end := b.Offset + uint64(len(b.Data)); end > n.Attrs.Size {
		grow = int64(end - n.Attrs.Size)
	}
	if e := d.checkStatfsRoom(grow, 0); e != 0 {
		return nil, e
	}

	// Copy data so the FUSE buffer cannot alias journal memory.
	reqBody := *b
	reqBody.Path = n.path()
	reqBody.ID = n.Gen.ID
	reqBody.Data = slices.Clone(b.Data)

	at := d.now()
	nowNs := at.UnixNano()
	oldSize := n.Attrs.Size
	n.createTrunc = false
	n.revision++
	if reqBody.Append {
		n.Attrs.Size += uint64(len(reqBody.Data))
		d.cache.discard(n)
	} else {
		if reqBody.Offset > oldSize {
			// Sparse hole before offset: keep only written range so reads of the hole fetch zeros from runner.
			d.cache.discard(n)
		}
		if end := reqBody.Offset + uint64(len(reqBody.Data)); end > n.Attrs.Size {
			n.Attrs.Size = end
		}
		n.own = true
		if len(reqBody.Data) > 0 && d.cache.keep(n, reqBody.Offset, reqBody.Data, at) {
			d.stats.writesKept++
		}
	}
	n.Attrs.Mtime, n.Attrs.Ctime = nowNs, nowNs
	n.Gen.Size, n.Gen.Mtime, n.Gen.Ctime, n.Gen.Settled = n.Attrs.Size, nowNs, nowNs, false
	d.cache.changed(n)

	out := make([]byte, 8)
	native.PutUint32(out, uint32(len(reqBody.Data)))
	if d.foldWrite(n, &reqBody, charge, grow) {
		return out, 0
	}
	pathStr := strings.Join(reqBody.Path, "/")
	entry := &journalEntry{
		msg:       mountMessage{Type: msgTypeRequest, Op: opWrite, Body: &reqBody},
		path:      pathStr,
		pathKey:   pathStr,
		node:      n,
		bytes:     charge,
		growBytes: grow,
		onReply: func(r *replyBody) {
			if r.Errno != 0 {
				d.recordNodeError(n, runnerErrno(r.Errno))
				d.cache.discard(n)
				if d.cache.unseen == nil {
					d.cache.unseen = make(map[*mountNode]bool)
				}
				d.cache.unseen[n] = true
				return
			}
			if n.gone {
				return
			}
			if n.Gen.ID == (mountFileID{}) && r.GenAfter.ID != (mountFileID{}) {
				n.Gen.ID = r.GenAfter.ID
				d.cache.indexAlias(n)
			}
			if n.journalPending == 0 {
				if r.GenAfter.ID != n.Gen.ID {
					d.cache.discard(n)
					return
				}
				if n.Attrs.Size != r.GenAfter.Size {
					d.cache.discard(n)
				}
				n.Gen = r.GenAfter
				n.Attrs.Size, n.Attrs.Mtime, n.Attrs.Ctime = r.GenAfter.Size, r.GenAfter.Mtime, r.GenAfter.Ctime
				n.own = !r.GenAfter.Settled && len(n.extents) > 0
				d.cache.changed(n)
			}
		},
	}
	d.pushJournal(entry)
	return out, 0
}

func (d *mountDaemon) writeBehindOpenTruncate(k *fuseCall, n *mountNode, b *requestBody, flags uint32) ([]byte, unix.Errno) {
	if e := d.predictReadOnly(); e != 0 {
		return nil, e
	}
	if d.gitPath(b.Path) {
		return nil, unix.EROFS
	}
	if daemonDenied(b.Path) {
		return nil, unix.EACCES // E31
	}
	if d.reservedPath(b.Path) {
		return nil, unix.EBUSY
	}
	if n.Type == objTypeDir {
		return nil, unix.EISDIR
	}
	if n.Type == objTypeLink {
		return nil, unix.ELOOP
	}
	if n.Attrs.Nlink > 1 {
		return nil, unix.EPERM
	}
	const charge = 512
	if e := d.waitJournalRoom(k, charge); e != 0 {
		return nil, e
	}
	if n.gone {
		return nil, unix.ESTALE
	}

	reqBody := *b
	reqBody.Path = n.path()
	reqBody.ID = n.Gen.ID
	reqBody.OpenTruncate = true

	nowNs := d.now().UnixNano()
	n.createTrunc = false
	n.revision++
	d.cache.discard(n)
	n.Attrs.Size = 0
	n.Attrs.Mtime, n.Attrs.Ctime = nowNs, nowNs
	n.Gen.Size, n.Gen.Mtime, n.Gen.Ctime, n.Gen.Settled = 0, nowNs, nowNs, false
	n.own = true
	d.cache.changed(n)

	if d.foldSetattr(n, &requestBody{Valid: setattrSize}, 0) {
		_, out := d.newHandle(n, flags)
		return out, 0
	}
	pathStr := strings.Join(reqBody.Path, "/")
	entry := &journalEntry{
		msg:     mountMessage{Type: msgTypeRequest, Op: opOpen, Body: &reqBody},
		path:    pathStr,
		pathKey: pathStr,
		node:    n,
		bytes:   charge,
		onReply: func(r *replyBody) {
			if r.Errno != 0 {
				d.recordNodeError(n, runnerErrno(r.Errno))
				d.cache.discard(n)
				if d.cache.unseen == nil {
					d.cache.unseen = make(map[*mountNode]bool)
				}
				d.cache.unseen[n] = true
				return
			}
			if !n.gone && n.journalPending == 0 && r.Attrs != nil && r.Gen != nil {
				n.Attrs, n.Gen = *r.Attrs, *r.Gen
				n.own = !r.Gen.Settled && len(n.extents) > 0
				d.cache.changed(n)
			}
		},
	}
	d.pushJournal(entry)
	_, out := d.newHandle(n, flags)
	return out, 0
}

func (d *mountDaemon) writeBehindSetattr(k *fuseCall, n *mountNode, b *requestBody, path mountPath) ([]byte, unix.Errno) {
	if e := d.predictReadOnly(); e != 0 {
		return nil, e
	}
	if len(path) == 0 {
		return nil, unix.EPERM
	}
	if d.gitPath(path) {
		return nil, unix.EROFS
	}
	if daemonDenied(path) {
		return nil, unix.EACCES // E31
	}
	if b.Valid&setattrMode != 0 {
		mode := b.SetMode & 0o7777
		switch {
		case mode&0o7000 != 0:
			return nil, unix.EPERM
		case n.Type == objTypeFile && mode&0o600 != 0o600, n.Type == objTypeDir && mode&0o700 != 0o700:
			return nil, unix.EPERM
		case n.Type == objTypeLink:
			return nil, unix.EOPNOTSUPP
		}
	}
	if b.Valid != 0 && n.Type == objTypeFile && n.Attrs.Nlink > 1 {
		return nil, unix.EPERM
	}
	var grow int64
	if b.Valid&setattrSize != 0 {
		if n.Type == objTypeDir {
			return nil, unix.EISDIR
		}
		if n.Type == objTypeLink {
			return nil, unix.ELOOP
		}
		if b.SetSize > math.MaxInt64 {
			return nil, unix.EFBIG
		}
		if b.SetSize > n.Attrs.Size {
			grow = int64(b.SetSize - n.Attrs.Size)
		}
		if e := d.checkStatfsRoom(grow, 0); e != 0 {
			return nil, e
		}
	}
	const charge = 512
	if e := d.waitJournalRoom(k, charge); e != 0 {
		return nil, e
	}
	if n.gone {
		return nil, unix.ESTALE
	}

	reqBody := *b
	reqBody.Path = n.path()
	reqBody.ID = n.Gen.ID

	nowNs := d.now().UnixNano()
	n.revision++
	if reqBody.Valid&setattrSize != 0 {
		d.cache.discard(n)
		n.Attrs.Size = reqBody.SetSize
		n.Gen.Size = reqBody.SetSize
		n.own = false
	}
	if reqBody.Valid&setattrMode != 0 {
		n.Attrs.Mode = (n.Attrs.Mode & unix.S_IFMT) | (reqBody.SetMode & 0o777)
	}
	if reqBody.Valid&setattrAtime != 0 {
		if reqBody.AtimeKind == timeNow {
			n.Attrs.Atime = nowNs
		} else if reqBody.AtimeKind == timeValue {
			n.Attrs.Atime = reqBody.Atime
		}
	}
	if reqBody.Valid&setattrMtime != 0 {
		if reqBody.MtimeKind == timeNow {
			n.Attrs.Mtime = nowNs
		} else if reqBody.MtimeKind == timeValue {
			n.Attrs.Mtime = reqBody.Mtime
		}
		n.Gen.Mtime = n.Attrs.Mtime
	}
	n.Attrs.Ctime, n.Gen.Ctime, n.Gen.Settled = nowNs, nowNs, false
	d.cache.changed(n)

	if d.foldSetattr(n, &reqBody, grow) {
		return d.attributes(n, false), 0
	}
	pathStr := strings.Join(reqBody.Path, "/")
	entry := &journalEntry{
		msg:       mountMessage{Type: msgTypeRequest, Op: opSetattr, Body: &reqBody},
		path:      pathStr,
		pathKey:   pathStr,
		node:      n,
		bytes:     charge,
		growBytes: grow,
		onReply: func(r *replyBody) {
			if r.Errno != 0 {
				d.recordNodeError(n, runnerErrno(r.Errno))
				d.cache.discard(n)
				if d.cache.unseen == nil {
					d.cache.unseen = make(map[*mountNode]bool)
				}
				d.cache.unseen[n] = true
				return
			}
			if !n.gone && n.journalPending == 0 && r.Attrs != nil && r.Gen != nil {
				n.Attrs, n.Gen = *r.Attrs, *r.Gen
				n.own = !r.Gen.Settled && len(n.extents) > 0
				d.cache.changed(n)
			}
		},
	}
	d.pushJournal(entry)
	return d.attributes(n, false), 0
}

// renameDirNow sends a directory's RENAME at once and answers the caller with the runner's
// reply, write-behind or not. The runner walks the directory's subtree and answers EXDEV when the
// move would carry along `.git`, an embedded repository, a denied name, a mount point, a symlink
// out of the root or more than 10,000 entries (plan §3.4): mv then falls back to copy and delete,
// and each step meets the rules on its own. Answered before the runner, the rename would succeed
// for mv and be refused afterwards. The journal is drained first, as fsync drains it, so the runner
// applies everything before the rename in order; and it takes no change until the reply, since one
// queued meanwhile would name the directory's old path.
func (d *mountDaemon) renameDirNow(k *fuseCall, parent, to *mountNode, b *requestBody) ([]byte, unix.Errno) {
	d.dirRenames++
	defer func() {
		d.dirRenames--
		d.cond.Broadcast()
	}()
	if e := d.drainJournal(k, d.journalSeq); e != 0 {
		return nil, e
	}
	if parent.gone || to.gone {
		return nil, unix.ESTALE
	}
	b.Parent, b.ToParent = parent.path(), to.path()
	return d.removeOrRenameNow(k, parent, opRename, b, append(slices.Clone(b.Parent), b.Name))
}

func (d *mountDaemon) writeBehindNamed(k *fuseCall, parent *mountNode, op uint16, b *requestBody, path mountPath, flags uint32) ([]byte, unix.Errno) {
	if e := d.predictReadOnly(); e != 0 {
		return nil, e
	}
	if parent.gone {
		return nil, unix.ESTALE
	}
	if parent.Type != objTypeDir {
		return nil, unix.ENOTDIR
	}
	if d.gitPath(path) {
		return nil, unix.EROFS
	}

	switch op {
	case opCreate, opMkdir, opSymlink:
		makesDir := op == opMkdir
		if daemonHiddenName(daemonCanonical(b.Name)) || d.isExcluded(path, makesDir) || daemonDenied(path) {
			return nil, unix.EACCES
		}
		if !daemonPortableName(b.Name) {
			return nil, unix.EINVAL
		}
		switch op {
		case opCreate:
			if (b.Mode&0o777)&0o600 != 0o600 {
				return nil, unix.EPERM
			}
		case opMkdir:
			if (b.Mode&0o777)&0o700 != 0o700 {
				return nil, unix.EPERM
			}
		case opSymlink:
			if len(b.Target) > 4095 {
				return nil, unix.ENAMETOOLONG
			}
			if !d.daemonLinkAllowed(b.Parent, b.Target) {
				return nil, unix.EPERM
			}
		}

		existing := parent.children[b.Name]
		if existing != nil && existing.gone {
			existing = nil
		}
		if existing != nil {
			if op != opCreate || b.Exclusive {
				return nil, unix.EEXIST
			}
			if existing.Kind == entryRefused {
				return nil, runnerErrno(existing.Errno)
			}
			if existing.Type == objTypeDir {
				return nil, unix.EISDIR
			}
			if existing.Type == objTypeLink {
				return nil, unix.ELOOP
			}
			if b.Truncate && existing.Attrs.Nlink > 1 {
				return nil, unix.EPERM
			}
		}

		const charge = 512
		if e := d.waitJournalRoom(k, charge); e != 0 {
			return nil, e
		}
		if parent.gone {
			return nil, unix.ESTALE
		}

		nowNs := d.now().UnixNano()
		reqBody := *b
		reqBody.Parent = parent.path()
		curPath := append(slices.Clone(reqBody.Parent), reqBody.Name)

		var child *mountNode
		var newEntries int64
		created := existing == nil
		if created {
			if e := d.checkStatfsRoom(0, 1); e != 0 {
				return nil, e
			}
		}
		if existing != nil {
			child = existing
			child.revision++
			if reqBody.Truncate {
				d.cache.discard(child)
				child.Attrs.Size, child.Gen.Size = 0, 0
				child.own = true
			}
			child.Attrs.Mtime, child.Attrs.Ctime = nowNs, nowNs
			child.Gen.Mtime, child.Gen.Ctime, child.Gen.Settled = nowNs, nowNs, false
			child.createTrunc = k.op == fCreate && reqBody.Truncate && child.Attrs.Size == 0
			child.createEcho = false
			d.cache.changed(child)
		} else {
			newEntries = 1
			var pe mountProtoEntry
			switch op {
			case opCreate:
				pe = mountProtoEntry{
					Kind: entryServed, Type: objTypeFile, Name: reqBody.Name,
					Attrs: mountAttrs{Mode: unix.S_IFREG | (reqBody.Mode & 0o777), Nlink: 1, Size: 0, Mtime: nowNs, Atime: nowNs, Ctime: nowNs},
					Gen:   mountGeneration{Mtime: nowNs, Ctime: nowNs},
				}
			case opMkdir:
				pe = mountProtoEntry{
					Kind: entryServed, Type: objTypeDir, Name: reqBody.Name,
					Attrs: mountAttrs{Mode: unix.S_IFDIR | (reqBody.Mode & 0o777), Nlink: 2, Size: 4096, Mtime: nowNs, Atime: nowNs, Ctime: nowNs},
					Gen:   mountGeneration{Mtime: nowNs, Ctime: nowNs},
				}
			case opSymlink:
				pe = mountProtoEntry{
					Kind: entryServed, Type: objTypeLink, Name: reqBody.Name, Target: reqBody.Target,
					Attrs: mountAttrs{Mode: unix.S_IFLNK | 0o777, Nlink: 1, Size: uint64(len(reqBody.Target)), Mtime: nowNs, Atime: nowNs, Ctime: nowNs},
					Gen:   mountGeneration{Size: uint64(len(reqBody.Target)), Mtime: nowNs, Ctime: nowNs},
				}
			}
			child = d.cache.put(curPath, pe, false, false)
			if child == nil {
				return nil, unix.ENOMEM
			}
			child.pinIno = true
			if op == opCreate {
				child.createTrunc = k.op == fCreate && reqBody.Truncate && child.Attrs.Size == 0
				child.createEcho = false
				child.own = true
			} else if op == opMkdir {
				child.listed = true
			}
		}

		absent := created && d.dirComplete(parent) // the runner cannot hold the name: dropPut may be exact
		pathStr := strings.Join(curPath, "/")
		entry := &journalEntry{
			msg:        mountMessage{Type: msgTypeRequest, Op: op, Body: &reqBody},
			path:       pathStr,
			pathKey:    pathStr,
			node:       child,
			parent:     parent,
			bytes:      charge,
			newEntries: newEntries,
			onReply: func(r *replyBody) {
				if r.Errno != 0 {
					d.recordNodeError(child, runnerErrno(r.Errno))
					if created {
						d.cache.remove(child)
					} else {
						d.cache.discard(child)
						if d.cache.unseen == nil {
							d.cache.unseen = make(map[*mountNode]bool)
						}
						d.cache.unseen[child] = true
					}
					return
				}
				if child.gone {
					return
				}
				if r.Gen != nil && child.Gen.ID == (mountFileID{}) {
					child.Gen.ID = r.Gen.ID
					d.cache.indexAlias(child)
				}
				if child.journalPending == 0 && r.Attrs != nil {
					child.Attrs = *r.Attrs
					if r.Gen != nil {
						child.Gen = *r.Gen
						child.own = !r.Gen.Settled && len(child.extents) > 0
					}
					d.cache.changed(child)
				}
			},
		}
		if op == opCreate && created && d.batchOps {
			entry.onReply = d.putReply(child)
			d.newPut(entry, &reqBody, absent)
		}
		out := d.attributes(child, true)
		if k.op == fCreate { // the handle first: a put whose file is open is held for its writes (W4)
			_, opened := d.newHandle(child, flags)
			out = append(out, opened...)
		}
		d.pushJournal(entry)
		return out, 0

	case opUnlink, opRmdir:
		if daemonDenied(path) {
			return nil, unix.EACCES // E31
		}
		child, e := d.lookup(k, parent, path)
		if e != 0 {
			return nil, e
		}
		if op == opUnlink && child.Type == objTypeDir {
			return nil, unix.EISDIR
		}
		if op == opRmdir {
			if child.Type != objTypeDir {
				return nil, unix.ENOTDIR
			}
			if d.dirComplete(child) && len(child.children) > 0 {
				return nil, unix.ENOTEMPTY
			}
		}
		const charge = 512
		if e := d.waitJournalRoom(k, charge); e != 0 {
			return nil, e
		}
		if parent.gone {
			return nil, unix.ESTALE
		}
		reqBody := *b
		reqBody.Parent = parent.path()
		reqBody.ID = child.Gen.ID
		curPath := append(slices.Clone(reqBody.Parent), reqBody.Name)
		if op == opUnlink && d.dropPut(child) {
			// The file was made and unlinked while still in the journal: neither crosses (W4).
			d.cache.remove(child)
			d.cache.forgetTrust(curPath)
			return nil, 0
		}
		d.cache.remove(child)
		d.cache.forgetTrust(curPath)

		pathStr := strings.Join(curPath, "/")
		entry := &journalEntry{
			msg:     mountMessage{Type: msgTypeRequest, Op: op, Body: &reqBody},
			path:    pathStr,
			pathKey: pathStr,
			node:    child,
			parent:  parent,
			bytes:   charge,
			onReply: func(r *replyBody) {
				if r.Errno != 0 {
					d.recordNodeError(child, runnerErrno(r.Errno))
					if !parent.gone {
						parent.partial = true
						parent.listed = false
					}
				}
			},
		}
		d.pushJournal(entry)
		return nil, 0

	case opRename:
		to := d.cache.find(b.ToParent)
		if to == nil || to.gone {
			return nil, unix.ESTALE
		}
		if to.Type != objTypeDir {
			return nil, unix.ENOTDIR
		}
		dst := append(slices.Clone(b.ToParent), b.ToName)
		if d.gitPath(dst) {
			return nil, unix.EROFS
		}
		if daemonDenied(path) {
			return nil, unix.EACCES // E31: the runner refuses the source before it looks for it
		}
		child, e := d.lookup(k, parent, path)
		if e != 0 {
			return nil, e
		}
		if daemonHiddenName(daemonCanonical(b.ToName)) || d.isExcluded(dst, child.Type == objTypeDir) || daemonDenied(dst) {
			return nil, unix.EACCES
		}
		if !daemonPortableName(b.ToName) {
			return nil, unix.EINVAL
		}
		// Moving a directory into its own subtree is EINVAL.
		if child.Type == objTypeDir && len(dst) >= len(path) {
			samePrefix := true
			for i := range path {
				if dst[i] != path[i] {
					samePrefix = false
					break
				}
			}
			if samePrefix && len(dst) > len(path) {
				return nil, unix.EINVAL
			}
		}
		existing := to.children[b.ToName]
		if existing != nil && existing.gone {
			existing = nil
		}
		if existing != nil && existing != child {
			if existing.Kind == entryRefused {
				return nil, runnerErrno(existing.Errno)
			}
			if child.Type == objTypeDir && existing.Type != objTypeDir {
				return nil, unix.ENOTDIR
			}
			if child.Type != objTypeDir && existing.Type == objTypeDir {
				return nil, unix.EISDIR
			}
			if existing.Type == objTypeDir && d.dirComplete(existing) && len(existing.children) > 0 {
				return nil, unix.ENOTEMPTY
			}
		}
		if child.Type == objTypeDir {
			return d.renameDirNow(k, parent, to, b)
		}

		const charge = 512
		if e := d.waitJournalRoom(k, charge); e != 0 {
			return nil, e
		}
		if parent.gone || to.gone || child.gone {
			return nil, unix.ESTALE
		}

		reqBody := *b
		reqBody.Parent = parent.path()
		reqBody.ToParent = to.path()
		reqBody.ID = child.Gen.ID
		fromPath := append(slices.Clone(reqBody.Parent), reqBody.Name)
		toPath := append(slices.Clone(reqBody.ToParent), reqBody.ToName)

		if child.parent != to || child.Name != reqBody.ToName {
			if existing != nil && existing != child {
				d.cache.remove(existing)
			}
			delete(child.parent.children, child.Name)
			d.cache.changed(child)
			d.cache.treeBytes -= nodeBytes(child.mountProtoEntry)
			child.parent, child.Name = to, reqBody.ToName
			d.cache.treeBytes += nodeBytes(child.mountProtoEntry)
			if to.children == nil {
				to.children = make(map[string]*mountNode)
			}
			to.children[child.Name] = child
			if to.dirLRU == nil {
				to.dirLRU = d.cache.dirs.PushFront(to)
			}
		}

		fromStr := strings.Join(fromPath, "/")
		toStr := strings.Join(toPath, "/")
		label := fromStr + " -> " + toStr
		if fromStr == toStr {
			label = fromStr
		}
		entry := &journalEntry{
			msg:       mountMessage{Type: msgTypeRequest, Op: opRename, Body: &reqBody},
			path:      label,
			pathKey:   fromStr,
			toPathKey: toStr,
			node:      child,
			parent:    parent,
			toParent:  to,
			bytes:     charge,
			onReply: func(r *replyBody) {
				if r.Errno != 0 {
					d.recordNodeError(child, runnerErrno(r.Errno))
					if !child.gone {
						d.cache.remove(child)
					}
					if !parent.gone {
						parent.partial = true
						parent.listed = false
					}
					if !to.gone {
						to.partial = true
						to.listed = false
					}
				}
			},
		}
		d.pushJournal(entry)
		return nil, 0
	}
	return nil, unix.EIO
}
