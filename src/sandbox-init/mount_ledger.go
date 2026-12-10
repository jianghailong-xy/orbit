package main

import (
	"bufio"
	"bytes"
	"io"
	"os"
	"slices"
	"strconv"
)

// The ledger is the write-behind daemon's list of the changes it has answered but the runner has
// not applied, kept where the daemon's own death cannot take it: a file beside lost.json
// (<mount id>.lost.log). A journalled mutation's line is written before the daemon answers it, its
// request id once it is dispatched, and a line once the runner's reply is in. lost.json says the
// same when the daemon stops by itself; when it is killed first (OOM, crash, SIGKILL), ctl reads the
// list from here. No fsync: when only the daemon dies, the sandbox's kernel keeps what it wrote.
//
//	orbit-ledger 1                  header; "orbit-ledger x" once a write failed: the list is unknown
//	j <jseq> <op> <quoted path>     journalled, and about to be answered
//	d <jseq> <id>                   dispatched with request id <id>
//	a <jseq>                        the runner replied
const (
	ledgerHeader = "orbit-ledger 1\n"
	ledgerBroken = "orbit-ledger x\n"
	// ledgerTrimAt: once the journal is empty and the file has grown past this, it is cut back to its header.
	ledgerTrimAt = 1 << 20
	// ledgerMax bounds the file while the journal never empties; past it the list is unknown.
	ledgerMax = 64 << 20
)

type mountLedger struct {
	f      *os.File
	off    int64
	buf    []byte
	broken bool
}

// newMountLedger starts the ledger in f, which ctl created empty. Nil (no ledger) leaves the file
// without a header, which ctl reads as an unknown list.
func newMountLedger(f *os.File) *mountLedger {
	if f == nil {
		return nil
	}
	if _, err := f.WriteAt([]byte(ledgerHeader), 0); err != nil {
		return nil
	}
	if f.Truncate(int64(len(ledgerHeader))) != nil {
		return nil
	}
	return &mountLedger{f: f, off: int64(len(ledgerHeader))}
}

func (l *mountLedger) journalled(jseq uint64, op uint16, path string) {
	if l == nil || l.broken {
		return
	}
	l.buf = append(l.buf, 'j', ' ')
	l.buf = strconv.AppendUint(l.buf, jseq, 10)
	l.buf = append(l.buf, ' ')
	l.buf = strconv.AppendUint(l.buf, uint64(op), 10)
	l.buf = append(l.buf, ' ')
	l.buf = strconv.AppendQuote(l.buf, path)
	l.buf = append(l.buf, '\n')
}

func (l *mountLedger) dispatched(jseq, id uint64) {
	if l == nil || l.broken {
		return
	}
	l.buf = append(l.buf, 'd', ' ')
	l.buf = strconv.AppendUint(l.buf, jseq, 10)
	l.buf = append(l.buf, ' ')
	l.buf = strconv.AppendUint(l.buf, id, 10)
	l.buf = append(l.buf, '\n')
}

func (l *mountLedger) applied(jseq uint64) {
	if l == nil || l.broken {
		return
	}
	l.buf = append(l.buf, 'a', ' ')
	l.buf = strconv.AppendUint(l.buf, jseq, 10)
	l.buf = append(l.buf, '\n')
}

// flush writes what has been noted since the last flush. It runs under d.mu before the daemon
// answers a journalled mutation and before a message that could move the id floor goes out.
func (l *mountLedger) flush() {
	if l == nil || l.broken || len(l.buf) == 0 {
		return
	}
	if l.off+int64(len(l.buf)) > ledgerMax {
		l.fail()
		return
	}
	n, err := l.f.WriteAt(l.buf, l.off)
	l.off += int64(n)
	l.buf = l.buf[:0]
	if err != nil {
		l.fail()
	}
}

// empty is told that the journal holds nothing: no line before now names an unapplied change.
func (l *mountLedger) empty() {
	if l == nil || l.broken || l.off+int64(len(l.buf)) < ledgerTrimAt {
		return
	}
	l.buf = l.buf[:0]
	l.off = int64(len(ledgerHeader))
	if l.f.Truncate(l.off) != nil {
		l.fail()
	}
}

// fail marks the list unknown: a line may be missing, so what is there is not the whole list.
func (l *mountLedger) fail() {
	l.broken = true
	l.buf = nil
	_, _ = l.f.WriteAt([]byte(ledgerBroken), 0)
}

// parseLedger returns the entries the ledger names as answered and not applied, in journal order,
// and whether it is a whole list. A last line without its newline was being written when the
// daemon died, before the change it names was answered, so it is left out.
func parseLedger(r io.Reader) ([]unappliedEntry, bool) {
	br := bufio.NewReaderSize(r, 64<<10)
	head, err := br.ReadString('\n')
	if err != nil || head != ledgerHeader {
		return nil, false
	}
	type pending struct {
		id   uint64
		path string
	}
	live := map[uint64]*pending{}
	for {
		line, err := br.ReadBytes('\n')
		if err != nil {
			break // EOF, or a torn last line
		}
		line = line[:len(line)-1]
		kind, rest, ok := bytes.Cut(line, []byte{' '})
		if !ok || len(kind) != 1 {
			return nil, false
		}
		seqText, rest, _ := bytes.Cut(rest, []byte{' '})
		jseq, err := strconv.ParseUint(string(seqText), 10, 64)
		if err != nil {
			return nil, false
		}
		switch kind[0] {
		case 'j':
			_, quoted, ok := bytes.Cut(rest, []byte{' '})
			p, err := strconv.Unquote(string(quoted))
			if !ok || err != nil {
				return nil, false
			}
			live[jseq] = &pending{path: p}
		case 'd':
			id, err := strconv.ParseUint(string(rest), 10, 64)
			if err != nil {
				return nil, false
			}
			if e := live[jseq]; e != nil {
				e.id = id
			}
		case 'a':
			delete(live, jseq)
		default:
			return nil, false
		}
	}
	seqs := make([]uint64, 0, len(live))
	for s := range live {
		seqs = append(seqs, s)
	}
	slices.Sort(seqs)
	out := make([]unappliedEntry, 0, len(seqs))
	for _, s := range seqs {
		out = append(out, unappliedEntry{ID: live[s].id, Path: live[s].path})
	}
	return out, true
}
