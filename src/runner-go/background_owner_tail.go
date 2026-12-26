package main

import (
	"io"
	"regexp"
	"slices"
	"strings"

	"orbit/linkpb"
)

// The newest lines of one bg_run job's output, for the job's card in the app while its owner has it
// on screen (GET /sessions/:id/background/jobs/:jobId/tail). The control plane asks over the runner
// link (BackgroundJobTailRequest, relayed by the gateway from a NATS request on rnr.<runnerId>) and
// this process answers from the job's output file, as bg_output reads it, for as long as it hosts the
// session's job service: a running job, or one that ended while its session is still here. Once the
// session has ended here (or the runner restarted without it), the answer is NOT_FOUND and the client
// shows the end of the output the job's wake carried instead.

// bgOutputTailCapabilityV1 declares that this runner answers BackgroundJobTailRequest: @orbit/shared's
// BG_OUTPUT_TAIL_V1. The control plane refuses the read for a runner that does not declare it, and the
// gateway sends the request only to a connection whose Hello did.
const bgOutputTailCapabilityV1 = "bg-output-tail/v1"

const (
	// bgOwnerTailMaxLines and bgOwnerTailMaxBytes bound one answer whatever the request asks for: the
	// card's opened view shows the last 40 lines, and 8 KB of text is plenty for them.
	bgOwnerTailMaxLines = 40
	bgOwnerTailMaxBytes = 8 * 1024
	// bgOwnerTailReadBytes is how much of the file's end is read to find those lines, and so how far back
	// lines are folded and counted: some 3,000 progress lines of 80 characters.
	bgOwnerTailReadBytes = 256 * 1024
	// bgOwnerTailFoldFrom is the fewest lines alike that fold: FOLD_FROM in src/web/src/lib/jobOutput.ts.
	bgOwnerTailFoldFrom = 3
)

// bgJobTailForOwner answers one BackgroundJobTailRequest. It reads a file, so it runs off the link's
// reading goroutine.
func bgJobTailForOwner(req *linkpb.BackgroundJobTailRequest) *linkpb.BackgroundJobTailResponse {
	resp := &linkpb.BackgroundJobTailResponse{
		RequestId: req.GetRequestId(), SessionId: req.GetSessionId(), JobId: req.GetJobId(),
		Outcome: linkpb.BackgroundJobTailOutcome_BACKGROUND_JOB_TAIL_OUTCOME_NOT_FOUND,
	}
	svc, ok := bgSessionServices.Load(decodeSessionID(req.GetSessionId()))
	if !ok {
		return resp
	}
	status, ok := svc.(*bgJobService).bg.jobStatus(req.GetJobId())
	if !ok {
		return resp
	}
	resp.Outcome = linkpb.BackgroundJobTailOutcome_BACKGROUND_JOB_TAIL_OUTCOME_OK
	resp.Status = status.Status
	if status.ExitCode != nil {
		resp.Exited, resp.ExitCode = true, int32(*status.ExitCode)
	}
	raw, size, older := readOutputEnd(status.OutputPath, bgOwnerTailReadBytes)
	resp.OutputBytes = uint64(size)
	resp.Text, resp.LineCounts, resp.Truncated = ownerTailText(raw, older, req.GetFoldRepeats(),
		clampTail(int(req.GetMaxLines()), bgOwnerTailMaxLines), clampTail(int(req.GetMaxBytes()), bgOwnerTailMaxBytes))
	return resp
}

// clampTail is n within [1, limit], with 0 (not asked) read as the limit.
func clampTail(n, limit int) int {
	if n <= 0 || n > limit {
		return limit
	}
	return n
}

// readOutputEnd reads at most limit bytes from the end of a job's output file: the bytes, the file's size,
// and whether anything before them was left out. A file not written yet reads as empty.
func readOutputEnd(path string, limit int64) (string, int64, bool) {
	f, err := openRegularFile(path)
	if err != nil {
		return "", 0, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", 0, false
	}
	start := max(info.Size()-limit, 0)
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return "", info.Size(), false
	}
	data, err := io.ReadAll(io.LimitReader(f, limit))
	if err != nil {
		return "", info.Size(), false
	}
	return string(data), info.Size(), start > 0
}

var (
	ownerTailNumber = regexp.MustCompile(`[0-9]+(?:[.,:][0-9]+)*`)
	// JavaScript's \s, which is wider than Go's.
	ownerTailSpace = regexp.MustCompile(`[\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]+`)
)

// ownerTailShape is a line with its numbers taken out: lines in a row of one shape fold together, unless it is
// blank. The web folds by the same rule (foldRuns in src/web/src/lib/jobOutput.ts), and
// src/shared/src/job-output-fold.fixture.json holds both to the same cases.
func ownerTailShape(line string) string {
	return strings.Trim(ownerTailSpace.ReplaceAllString(ownerTailNumber.ReplaceAllString(line, "#"), " "), " ")
}

// ownerTailRunStart is where the run of lines alike that ends lines starts: its last line, when too few fold.
func ownerTailRunStart(lines []string) int {
	last := len(lines) - 1
	shape := ownerTailShape(lines[last])
	if shape == "" {
		return last
	}
	start := last
	for start > 0 && ownerTailShape(lines[start-1]) == shape {
		start--
	}
	if len(lines)-start < bgOwnerTailFoldFrom {
		return last
	}
	return start
}

// ownerTailText is the last maxLines lines of raw, at most maxBytes long, cleaned as the wake's excerpt
// is (wakeExcerpt): no terminal colour codes, no NUL bytes, valid UTF-8. older says raw starts partway
// through the output, so its first line is a piece and is dropped. The bool says older lines were left out.
//
// With fold, a run of lines alike but for their numbers takes one line of maxLines, its newest, so that a
// progress count does not push out what came before it. Room left over then goes to more of the runs' lines,
// the newest run's first: a reader can open a run on them, and a client that does not know the counts shows
// them as they are. The counts are the response's line_counts: nil when every line stands for itself.
func ownerTailText(raw string, older, fold bool, maxLines, maxBytes int) (string, []uint32, bool) {
	text := strings.ReplaceAll(stripANSI(raw), "\x00", "")
	text = strings.ToValidUTF8(strings.ReplaceAll(text, "\r\n", "\n"), "")
	truncated := older
	if older {
		if newline := strings.IndexByte(text, '\n'); newline >= 0 && newline < len(text)-1 {
			text = text[newline+1:]
		}
	}
	if text == "" {
		return "", nil, truncated
	}
	// A final newline ends the last line rather than starting another.
	body := strings.TrimSuffix(text, "\n")
	final := text[len(body):]
	lines := strings.Split(body, "\n")
	// Each line costs its bytes and a newline, but the last one's only when it is written.
	room := maxBytes + 1 - len(final)
	if last := lines[len(lines)-1]; len(last)+1 > room {
		// One line longer than the cap: its end alone.
		return strings.ToValidUTF8(last[len(last)+1-room:], "") + final, nil, true
	}

	// The newest line of each run, from the end: lines[start:end] fold together, and lines[from:end] are sent.
	type run struct{ start, from, end int }
	var runs []run
	end := len(lines)
	for end > 0 && len(runs) < maxLines && len(lines[end-1])+1 <= room {
		start := end - 1
		if fold {
			start = ownerTailRunStart(lines[:end])
		}
		room -= len(lines[end-1]) + 1
		runs = append(runs, run{start, end - 1, end})
		end = start
	}
	spare := maxLines - len(runs)
	for i := range runs {
		r := &runs[i]
		for spare > 0 && r.from > r.start && len(lines[r.from-1])+1 <= room {
			r.from--
			spare--
			room -= len(lines[r.from]) + 1
		}
	}

	var sent []string
	var counts []uint32
	folded := false
	for _, r := range slices.Backward(runs) {
		sent = append(sent, lines[r.from:r.end]...)
		// The first line sent of a run stands for those before it too.
		counts = append(counts, uint32(r.from-r.start+1))
		for range r.end - r.from - 1 {
			counts = append(counts, 1)
		}
		folded = folded || r.from > r.start
	}
	if !folded {
		counts = nil
	}
	return strings.Join(sent, "\n") + final, counts, truncated || end > 0
}
