package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The `grep` repository operation (contract `repoOps.kindRuns.grep`, `repoOps.grep`): which lines of the files at a commit
// hold a text, for wiki research (reviewModes.challenge.triage.looks, grep). The snapshot's index holds paths and declared
// names, never what files say, and production (method 7, 2026-12-17) retired entries whose rule a spec still asserted
// because no search could see inside a file: "No Android test file was found that asserts on source code text" while a
// dozen do, and a screenshot convention whose tests still write under build/evidence.
//
// BOUNDED. At most wikiRepoGrepMaxHits lines are answered, wikiRepoGrepFileHits of any one file, each cut to
// wikiRepoGrepLineChars; the search stops once wikiRepoGrepMaxFiles files have a hit, and the answer says it stopped
// (complete false). Binary files are skipped. Matching ignores case.
//
// ON EVERY TIER, said plainly. On git it is `git grep` at the commit asked (the snapshot's), with no fetch when the checkout
// has it. On a folder it reads the folder as it is now, which may have moved past the snapshot: the answer names the tree
// it read (sha), and the server says so when that is not the snapshot's.

// The capability a runner declares when it answers `grep`. Its apiserver twin is WIKI_REPO_OP_GREP_CAPABILITY in
// src/shared/src/wikiRepoOps.ts: a runner that does not declare it is handed none, and research says content search is
// not available there.
const wikiRepoOpGrepCapabilityV1 = "wiki-repo-op-grep/v1"

// The contract's numbers (`repoOps.grep`).
const (
	wikiRepoGrepMaxHits      = 40
	wikiRepoGrepFileHits     = 4
	wikiRepoGrepMaxFiles     = 200
	wikiRepoGrepLineChars    = 240
	wikiRepoGrepPatternChars = 200
)

// wikiRepoGrepTimeout bounds one search: `git grep` over a large tree is seconds, a folder's walk a little more.
var wikiRepoGrepTimeout = 60 * time.Second

// wikiRepoOpGrepAnswer is a search's answer, under `grep` in the result.
type wikiRepoOpGrepAnswer struct {
	// The commit — or, on a folder, the tree hash of the folder as it was read — that was searched.
	Sha     string             `json:"sha"`
	Pattern string             `json:"pattern"`
	Regex   bool               `json:"regex,omitempty"`
	Path    string             `json:"path,omitempty"`
	Hits    []wikiRepoGrepLine `json:"hits"`
	// Files with a hit, and lines that matched, counted as far as the search went.
	Files   int `json:"files"`
	Matches int `json:"matches"`
	// The search went through every file; false when it stopped at wikiRepoGrepMaxFiles.
	Complete bool `json:"complete"`
	// Why nothing could be searched for: a pattern that is no regular expression. The search itself succeeded.
	Invalid string `json:"invalid,omitempty"`
}

type wikiRepoGrepLine struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

// wikiRepoGrepCollector keeps what a search found within the caps, in the order the files come.
type wikiRepoGrepCollector struct {
	answer  wikiRepoOpGrepAnswer
	perFile map[string]int
}

func newWikiRepoGrepCollector(sha string, input wikiRepoOpInput) *wikiRepoGrepCollector {
	return &wikiRepoGrepCollector{
		answer:  wikiRepoOpGrepAnswer{Sha: sha, Pattern: input.Pattern, Regex: input.Regex, Path: input.GrepPath, Hits: []wikiRepoGrepLine{}, Complete: true},
		perFile: map[string]int{},
	}
}

// add records one matching line; false once the search should stop.
func (c *wikiRepoGrepCollector) add(path string, line int, text string) bool {
	if _, seen := c.perFile[path]; !seen {
		if c.answer.Files == wikiRepoGrepMaxFiles {
			c.answer.Complete = false
			return false
		}
		c.answer.Files++
	}
	c.perFile[path]++
	c.answer.Matches++
	if c.perFile[path] <= wikiRepoGrepFileHits && len(c.answer.Hits) < wikiRepoGrepMaxHits {
		c.answer.Hits = append(c.answer.Hits, wikiRepoGrepLine{Path: path, Line: line, Text: wikiRepoGrepCut(text)})
	}
	return true
}

// wikiRepoGrepCut is a line as an answer shows it: no line ending, trimmed, at most wikiRepoGrepLineChars characters, and
// text the server can keep — no NUL (a folder's file is binary by its first 8 KB only) and valid UTF-8.
func wikiRepoGrepCut(text string) string {
	text = strings.ToValidUTF8(strings.ReplaceAll(text, "\x00", ""), "\uFFFD")
	text = strings.TrimSpace(strings.TrimRight(text, "\r\n"))
	if runes := []rune(text); len(runes) > wikiRepoGrepLineChars {
		return string(runes[:wikiRepoGrepLineChars-1]) + "…"
	}
	return text
}

// wikiRepoGrepInput is what a search asks, checked: a pattern, of at most wikiRepoGrepPatternChars, and a path that stays
// inside the repository.
func wikiRepoGrepInput(input wikiRepoOpInput) (wikiRepoOpInput, error) {
	input.Pattern = strings.TrimSpace(input.Pattern)
	if input.Pattern == "" || len([]rune(input.Pattern)) > wikiRepoGrepPatternChars || strings.ContainsAny(input.Pattern, "\n\x00") {
		return input, fmt.Errorf("a search names a pattern of one line and at most %d characters", wikiRepoGrepPatternChars)
	}
	input.GrepPath = wikiAnchorPath(input.GrepPath)
	if input.GrepPath == "." || input.GrepPath == ".." || strings.HasPrefix(input.GrepPath, "../") || strings.Contains(input.GrepPath, "/../") ||
		strings.HasSuffix(input.GrepPath, "/..") || strings.ContainsRune(input.GrepPath, 0) {
		return input, fmt.Errorf("%q is not a path inside the repository", input.GrepPath)
	}
	return input, nil
}

func wikiRepoGrepOutcome(answer wikiRepoOpGrepAnswer) wikiRepoOpOutcome {
	return wikiRepoOpOutcome{state: "succeeded", sha: answer.Sha, result: map[string]interface{}{"grep": answer}}
}

// wikiRepoOpGrep searches a commit of a git checkout with `git grep`, reading its output as it comes and stopping it at
// the caps.
func wikiRepoOpGrep(root string, input wikiRepoOpInput) wikiRepoOpOutcome {
	input, err := wikiRepoGrepInput(input)
	if err != nil {
		return wikiRepoOpFailed(err.Error())
	}
	sha := strings.ToLower(strings.TrimSpace(input.Sha))
	if !wikiCommitSha.MatchString(sha) {
		return wikiRepoOpFailed(fmt.Sprintf("%q is not a commit to search at", input.Sha))
	}
	collect := newWikiRepoGrepCollector(sha, input)
	ctx, cancel := context.WithTimeout(context.Background(), wikiRepoGrepTimeout)
	defer cancel()
	mode := "-F"
	if input.Regex {
		mode = "-E"
	}
	args := []string{"-C", root, "--literal-pathspecs", "grep", "--no-color", "-n", "-I", "--null", "-i", mode, "-e", input.Pattern, sha, "--"}
	if input.GrepPath != "" {
		args = append(args, input.GrepPath)
	}
	cmd := exec.CommandContext(ctx, "git", args...)
	// git's own words, which an invalid pattern is told by.
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	var stderr bytes.Buffer
	cmd.Stderr = &limitedWikiBuffer{buf: &stderr, max: 4 << 10}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return wikiRepoOpFailed(fmt.Sprintf("git grep could not start in %s: %v", root, err))
	}
	if err := cmd.Start(); err != nil {
		return wikiRepoOpFailed(fmt.Sprintf("git grep could not start in %s: %v", root, err))
	}
	stopped := false
	reader := bufio.NewReaderSize(out, 64<<10)
	prefix := sha + ":"
	for !stopped {
		line, readErr := wikiRepoGrepReadLine(reader)
		if len(line) > 0 {
			// <sha>:<path> NUL <line> NUL <text>
			parts := strings.SplitN(line, "\x00", 3)
			if len(parts) == 3 {
				number, _ := strconv.Atoi(parts[1])
				if !collect.add(strings.TrimPrefix(parts[0], prefix), number, parts[2]) {
					stopped = true
				}
			}
		}
		if readErr != nil {
			break
		}
	}
	if stopped {
		cancel()
		_, _ = io.Copy(io.Discard, out)
	}
	waitErr := cmd.Wait()
	if stopped {
		return wikiRepoGrepOutcome(collect.answer)
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return wikiRepoOpFailed(fmt.Sprintf("git grep for %q at %s did not end within %s", input.Pattern, shortWikiHash(sha), wikiRepoGrepTimeout))
	}
	var exit *exec.ExitError
	if waitErr != nil && errors.As(waitErr, &exit) && exit.ExitCode() == 1 {
		// No line matched.
		return wikiRepoGrepOutcome(collect.answer)
	}
	if waitErr != nil {
		said := strings.TrimSpace(stderr.String())
		if input.Regex && strings.Contains(said, "-e option") {
			collect.answer.Invalid = said
			return wikiRepoGrepOutcome(collect.answer)
		}
		return wikiRepoOpFailed(fmt.Sprintf("git grep at %s failed in %s: %s", shortWikiHash(sha), root, firstNonEmpty(said, waitErr.Error())))
	}
	return wikiRepoGrepOutcome(collect.answer)
}

// wikiRepoGrepReadLine is one line of git grep's output with its ending, whatever its length: of a longer line than the
// buffer only the start is kept, which is all an answer shows.
func wikiRepoGrepReadLine(reader *bufio.Reader) (string, error) {
	var line []byte
	for {
		chunk, isPrefix, err := reader.ReadLine()
		if len(line) < 16<<10 {
			line = append(line, chunk...)
		}
		if err != nil || !isPrefix {
			return string(line), err
		}
	}
}

// wikiRepoOpFolderGrep searches the folder at root as it is now: the files a snapshot of it would list, in path order,
// each read once. The answer names the tree hash of what was read.
func wikiRepoOpFolderGrep(root string, input wikiRepoOpInput) wikiRepoOpOutcome {
	input, err := wikiRepoGrepInput(input)
	if err != nil {
		return wikiRepoOpFailed(err.Error())
	}
	scan, err := scanWikiFolder(root, nil, nil)
	if err != nil {
		return wikiRepoOpFailedWith(err)
	}
	collect := newWikiRepoGrepCollector(scan.tree, input)
	var match func(string) bool
	if input.Regex {
		// Go's RE2 where git reads POSIX ERE: the two agree on what a search here is written in (words, ., *, +, ?, |, [],
		// groups); a pattern Go cannot read is answered invalid, as git's is.
		compiled, compileErr := regexp.Compile("(?i)" + input.Pattern)
		if compileErr != nil {
			collect.answer.Invalid = compileErr.Error()
			return wikiRepoGrepOutcome(collect.answer)
		}
		match = compiled.MatchString
	} else {
		lower := strings.ToLower(input.Pattern)
		match = func(line string) bool { return strings.Contains(strings.ToLower(line), lower) }
	}
	deadline := time.Now().Add(wikiRepoGrepTimeout)
	for _, file := range scan.files {
		if file.binary || file.size > wikiRepoOpWholeFileBytes {
			continue
		}
		if input.GrepPath != "" && file.path != input.GrepPath && !strings.HasPrefix(file.path, input.GrepPath+"/") {
			continue
		}
		if time.Now().After(deadline) {
			collect.answer.Complete = false
			break
		}
		data, readErr := os.ReadFile(filepath.Join(root, filepath.FromSlash(file.path)))
		if readErr != nil {
			// A file that went since the walk is not in what was searched.
			continue
		}
		stop := false
		for at, line := range strings.Split(string(data), "\n") {
			if match(line) && !collect.add(file.path, at+1, line) {
				stop = true
				break
			}
		}
		if stop {
			break
		}
	}
	return wikiRepoGrepOutcome(collect.answer)
}
