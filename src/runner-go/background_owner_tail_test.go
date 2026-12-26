package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"orbit/linkpb"
)

// The control plane asks for a job's newest lines over the link (BackgroundJobTailRequest), and the runner answers
// from the job's output file: the last lines, at most 40, without colour codes, for a running job and for one that has
// ended while its session is still here; NOT_FOUND for a job or a session this process does not host.
func TestTheNewestLinesOfAJobAreReadOverTheLink(t *testing.T) {
	r, in := newLinkEventsRig(t)
	c := r.useLink(t)

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	bg := newBgTailer(ctx, func(string, map[string]interface{}) {}, nil)
	t.Cleanup(bg.stopAll)
	const session = "0b8f3c1e-2a4d-4e5f-9a6b-7c8d9e0f1a2b"
	bgSessionServices.Store(session, &bgJobService{bg: bg})
	t.Cleanup(func() { bgSessionServices.Delete(session) })

	start := func(command string) bgJobStatus {
		t.Helper()
		st, err := bg.startJob(bgJobSpec{Command: command, Kind: bgKindJob, Dir: t.TempDir(), ScratchDir: t.TempDir()})
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	fold := false
	ask := func(id, sessionID, jobID string, maxLines uint32) *linkpb.BackgroundJobTailResponse {
		t.Helper()
		c.send(&linkpb.Frame{Body: &linkpb.Frame_BackgroundJobTailRequest{BackgroundJobTailRequest: &linkpb.BackgroundJobTailRequest{
			RequestId: id, SessionId: sessionID, JobId: jobID, MaxLines: maxLines, MaxBytes: 8192, FoldRepeats: fold,
		}}})
		var got *linkpb.BackgroundJobTailResponse
		linkWaitFor(t, 5*time.Second, "the answer to "+id, func() bool {
			in.mu.Lock()
			defer in.mu.Unlock()
			for _, a := range in.tailAnswers {
				if a.GetRequestId() == id {
					got = a
					return true
				}
			}
			return false
		})
		if got.GetSessionId() != sessionID || got.GetJobId() != jobID {
			t.Fatalf("answered %+v", got)
		}
		return got
	}

	running := start(`for i in $(seq 1 60); do printf '\033[1;32mline %d\033[0m\n' "$i"; done; exec sleep 300`)
	// Ended before the tailer's stopAll, which would otherwise wait out its 30 s drain cap for the sleep.
	t.Cleanup(func() { _, _ = bg.killJob(running.JobID, bgKillTeardownGrace) })
	awaitCondition(t, 10*time.Second, "the job never wrote its 60 lines", func() bool {
		data, _ := os.ReadFile(running.OutputPath)
		return strings.Contains(string(data), "line 60")
	})
	got := ask("tail-1", session, running.JobID, 100) // more than 40 is read as 40
	if got.GetOutcome() != linkpb.BackgroundJobTailOutcome_BACKGROUND_JOB_TAIL_OUTCOME_OK || got.GetStatus() != bgStatusRunning || got.GetExited() {
		t.Fatalf("running job answered %v %q exited=%v", got.GetOutcome(), got.GetStatus(), got.GetExited())
	}
	var want strings.Builder
	for i := 21; i <= 60; i++ {
		fmt.Fprintf(&want, "line %d\n", i)
	}
	if got.GetText() != want.String() {
		t.Errorf("the running job's tail is %q, want lines 21..60 without colour codes", got.GetText())
	}
	if !got.GetTruncated() || got.GetOutputBytes() == 0 {
		t.Errorf("truncated=%v outputBytes=%d, want older lines said to be left out of a non-empty file", got.GetTruncated(), got.GetOutputBytes())
	}
	if got := ask("tail-2", session, running.JobID, 3); got.GetText() != "line 58\nline 59\nline 60\n" {
		t.Errorf("three lines asked, got %q", got.GetText())
	}

	// A running job that wrote two lines of context and then 0% to 99%, one a line.
	pushing := start(`echo 'pushing config...'; echo 'pushing disk... this will take a while...'
for i in $(seq 0 99); do echo "$i%"; done; exec sleep 300`)
	t.Cleanup(func() { _, _ = bg.killJob(pushing.JobID, bgKillTeardownGrace) })
	awaitCondition(t, 10*time.Second, "the job never wrote its 100 percentages", func() bool {
		data, _ := os.ReadFile(pushing.OutputPath)
		return strings.Contains(string(data), "99%\n")
	})
	percentages := func(from int) string {
		var b strings.Builder
		for i := from; i <= 99; i++ {
			fmt.Fprintf(&b, "%d%%\n", i)
		}
		return b.String()
	}
	const before = "pushing config...\npushing disk... this will take a while...\n"
	// A server that does not ask for folding gets the last 40 lines as they are, and no counts.
	if got := ask("tail-6", session, pushing.JobID, 40); got.GetText() != percentages(60) || got.GetLineCounts() != nil || !got.GetTruncated() {
		t.Errorf("unfolded: got %q counts=%v truncated=%v", got.GetText(), got.GetLineCounts(), got.GetTruncated())
	}
	// One that does gets the context, and in the room it leaves the newest 38, the first standing for 0% to 62%.
	fold = true
	got = ask("tail-7", session, pushing.JobID, 40)
	if got.GetStatus() != bgStatusRunning || got.GetText() != before+percentages(62) || got.GetTruncated() {
		t.Errorf("folded: %s, got %q truncated=%v", got.GetStatus(), got.GetText(), got.GetTruncated())
	}
	if want := append([]uint32{1, 1, 63}, slices.Repeat([]uint32{1}, 37)...); !slices.Equal(got.GetLineCounts(), want) {
		t.Errorf("folded: counts %v, want %v", got.GetLineCounts(), want)
	}
	fold = false

	ended := start(`printf 'first\nsecond\nno newline yet'; exit 3`)
	awaitCondition(t, 10*time.Second, "the short job never ended", func() bool {
		st, _ := bg.jobStatus(ended.JobID)
		return st.Status != bgStatusRunning
	})
	got = ask("tail-3", session, ended.JobID, 40)
	if got.GetStatus() != bgStatusFailed || !got.GetExited() || got.GetExitCode() != 3 {
		t.Errorf("the ended job answered %q exited=%v code=%d, want failed with exit 3", got.GetStatus(), got.GetExited(), got.GetExitCode())
	}
	if got.GetText() != "first\nsecond\nno newline yet" || got.GetTruncated() {
		t.Errorf("the ended job's tail is %q truncated=%v", got.GetText(), got.GetTruncated())
	}

	for id, ids := range map[string][2]string{
		"tail-4": {session, "bgj_nosuchjob0"},
		"tail-5": {"5d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a", running.JobID},
	} {
		if got := ask(id, ids[0], ids[1], 40); got.GetOutcome() != linkpb.BackgroundJobTailOutcome_BACKGROUND_JOB_TAIL_OUTCOME_NOT_FOUND || got.GetText() != "" {
			t.Errorf("%s (session %s, job %s) answered %v %q, want NOT_FOUND", id, ids[0], ids[1], got.GetOutcome(), got.GetText())
		}
	}
}

// The text is held to its byte cap from the end, starting on a whole line where it can, and a read that began partway
// through the file drops the piece of a line it began in.
func TestTheOwnersTailIsHeldToItsCaps(t *testing.T) {
	long := strings.Repeat("x", 100)
	text, _, cut := ownerTailText(long+"\n"+long+"\nlast\n", false, false, 40, 120)
	if text != long+"\nlast\n" || !cut {
		t.Errorf("byte cap: got %q cut=%v", text, cut)
	}
	text, _, cut = ownerTailText("tial line\nwhole\n", true, false, 40, 8192)
	if text != "whole\n" || !cut {
		t.Errorf("a read from partway through: got %q cut=%v", text, cut)
	}
	text, _, cut = ownerTailText("a\r\nb\x00c\r\n", false, false, 40, 8192)
	if text != "a\nbc\n" || cut {
		t.Errorf("CRLF and NUL: got %q cut=%v", text, cut)
	}
	if text, _, cut := ownerTailText("", false, false, 40, 8192); text != "" || cut {
		t.Errorf("empty output: got %q cut=%v", text, cut)
	}
	if clampTail(0, 40) != 40 || clampTail(100, 40) != 40 || clampTail(5, 40) != 5 {
		t.Error("clampTail does not hold requests to [1, limit]")
	}
	// The file's end, and whether anything before it was left out.
	path := filepath.Join(t.TempDir(), "out")
	if err := os.WriteFile(path, []byte("0123456789"), 0o600); err != nil {
		t.Fatal(err)
	}
	if raw, size, older := readOutputEnd(path, 4); raw != "6789" || size != 10 || !older {
		t.Errorf("readOutputEnd = %q %d %v", raw, size, older)
	}
	if raw, size, older := readOutputEnd(filepath.Join(t.TempDir(), "missing"), 4); raw != "" || size != 0 || older {
		t.Errorf("a missing file read %q %d %v", raw, size, older)
	}
}

// One line longer than the byte cap keeps its end, on a character boundary.
func TestAnOwnersTailLineLongerThanTheCapKeepsItsEnd(t *testing.T) {
	for _, final := range []string{"", "\n"} {
		text, counts, cut := ownerTailText("before\n"+strings.Repeat("é", 10)+final, false, true, 40, 6)
		want := "ééé" // six bytes, or five beside the newline: a whole é fewer
		if final != "" {
			want = "éé\n"
		}
		if text != want || counts != nil || !cut {
			t.Errorf("final %q: got %q counts=%v cut=%v", final, text, counts, cut)
		}
	}
}

// Which lines fold is held to the cases the web's foldRuns is held to (src/web/src/lib/jobOutput.test.ts): with room for
// one line a run and no more, the runner sends each case's folded lines and their counts.
func TestTheOwnersTailFoldsByTheSharedRule(t *testing.T) {
	raw, err := os.ReadFile("../shared/src/job-output-fold.fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Cases []struct {
			Name   string
			Lines  []string
			Folded [][2]any
		}
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Cases) == 0 {
		t.Fatal("the fixture has no cases")
	}
	for _, c := range fixture.Cases {
		t.Run(c.Name, func(t *testing.T) {
			var lines []string
			var counts []uint32
			folded := false
			for _, f := range c.Folded {
				n := uint32(f[1].(float64))
				lines, counts, folded = append(lines, f[0].(string)), append(counts, n), folded || n > 1
			}
			if !folded {
				counts = nil
			}
			text, got, cut := ownerTailText(strings.Join(c.Lines, "\n")+"\n", false, true, len(lines), 8192)
			if text != strings.Join(lines, "\n")+"\n" || !slices.Equal(got, counts) || cut {
				t.Errorf("got %q counts=%v cut=%v, want %q counts=%v", text, got, cut, lines, counts)
			}
		})
	}
}

// Folding makes room in the caps, never past them: every run's newest line first, then more of the newest run's lines.
func TestTheOwnersFoldedTailIsHeldToItsCaps(t *testing.T) {
	for name, c := range map[string]struct {
		raw                string
		older              bool
		maxLines, maxBytes int
		text               string
		counts             []uint32
		cut                bool
	}{
		"everything fits, so nothing is folded away": {"a\n1%\n2%\n3%\n", false, 40, 8192, "a\n1%\n2%\n3%\n", nil, false},
		"room for some of a run":                     {"a\n1%\n2%\n3%\n", false, 3, 8192, "a\n2%\n3%\n", []uint32{1, 2, 1}, false},
		"the newest run is given the room first":     {"1%\n2%\n3%\nx1\nx2\nx3\n", false, 4, 8192, "3%\nx1\nx2\nx3\n", []uint32{3, 1, 1, 1}, false},
		"more runs than lines":                       {"a\nb\n1%\n2%\n3%\n", false, 2, 8192, "b\n3%\n", []uint32{1, 3}, true},
		"the byte cap holds the room given to a run": {"aaaa\n1111\n2222\n3333\n", false, 40, 15, "aaaa\n2222\n3333\n", []uint32{1, 2, 1}, false},
		"the byte cap holds the lines before a run":  {"aaaaaaaaaa\n1111\n2222\n3333\n", false, 40, 15, "1111\n2222\n3333\n", nil, true},
		"a last line still being written":            {"a\n1%\n2%\n3%\n4", false, 3, 8192, "a\n3%\n4", []uint32{1, 3, 1}, false},
		"a run the read began inside":                {"1%\n2%\n3%\n4%\n", true, 1, 8192, "4%\n", []uint32{3}, true},
	} {
		text, counts, cut := ownerTailText(c.raw, c.older, true, c.maxLines, c.maxBytes)
		if text != c.text || !slices.Equal(counts, c.counts) || cut != c.cut {
			t.Errorf("%s: got %q counts=%v cut=%v, want %q counts=%v cut=%v", name, text, counts, cut, c.text, c.counts, c.cut)
		}
	}
	// A line that repeats for longer than the read reaches is counted as far back as the read goes.
	path := filepath.Join(t.TempDir(), "out")
	if err := os.WriteFile(path, []byte("start\n"+strings.Repeat("7%\n", bgOwnerTailReadBytes)), 0o600); err != nil {
		t.Fatal(err)
	}
	raw, _, older := readOutputEnd(path, bgOwnerTailReadBytes)
	text, counts, cut := ownerTailText(raw, older, true, bgOwnerTailMaxLines, bgOwnerTailMaxBytes)
	if len(raw) != bgOwnerTailReadBytes || !cut || strings.Count(text, "\n") != bgOwnerTailMaxLines ||
		int(counts[0]) != bgOwnerTailReadBytes/3-bgOwnerTailMaxLines+1 {
		t.Errorf("a long run: read %d bytes, cut=%v, first count %d", len(raw), cut, counts[0])
	}
}

// The runner declares the read under the name the control plane checks.
func TestTheRunnerDeclaresTheOwnersJobTail(t *testing.T) {
	if !strings.Contains(","+runnerCapabilitiesV1+",", ","+bgOutputTailCapabilityV1+",") {
		t.Fatalf("this runner does not declare %s: %q", bgOutputTailCapabilityV1, runnerCapabilitiesV1)
	}
	shared, err := os.ReadFile(filepath.Join("..", "shared", "src", "dto.ts"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"BG_OUTPUT_TAIL_V1 = '" + bgOutputTailCapabilityV1 + "'",
		fmt.Sprintf("BG_JOB_TAIL_MAX_LINES = %d", bgOwnerTailMaxLines),
		"BG_JOB_TAIL_MAX_BYTES = 8 * 1024",
	} {
		if !strings.Contains(string(shared), want) {
			t.Errorf("@orbit/shared does not say %s", want)
		}
	}
}
