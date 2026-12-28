// Command windows-tests runs the runner's Go tests on Windows: every test that Linux or macOS runs, less
// the ones windows-test-skips.txt lists, each with the reason it does not run here and the area of the
// Windows work that owns making it run.
//
//	go run ./cmd/windows-tests check   the skip list names every test Windows leaves out, and nothing else
//	go run ./cmd/windows-tests run     check, then build the test binary and run the rest (Windows only)
//
// Both run from src/runner-go. A test is left out on Windows either because the file it is in is not built
// there (a linux or darwin build constraint) or because it is listed and run deselects it. run fails when a
// test it ran fails, skips itself, or does not finish; it writes every result and, for each one that did
// not pass, a skip-list line to fill in, to windows-test-results.txt. A helper process (a test named
// Test*HelperProcess, the child half of another test) is never run on its own.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	skipListFile = "windows-test-skips.txt"
	resultsFile  = "windows-test-results.txt"
	chunkSize    = 100
	parallel     = 2
	chunkTimeout = 20 * time.Minute
)

// areas are the parts of the Windows runner work a skipped test can belong to, and "not Windows": a test of a
// mechanism a Windows runner does not have by design (a managed runner's Linux Pod, /proc, statfs, reflink clones,
// named pipes in the file system), whose reason says what Windows does instead. No Windows work owns those.
var areas = []string{"env/PATH", "service", "self-update", "shells/process", "files/ACL", "background jobs", "engines", "not Windows"}

type skipEntry struct {
	name, area, reason string
	line               int
}

func main() {
	if len(os.Args) != 2 || (os.Args[1] != "check" && os.Args[1] != "run") {
		fmt.Fprintln(os.Stderr, "usage: windows-tests check|run")
		os.Exit(2)
	}
	skips, err := readSkipList(skipListFile)
	if err != nil {
		fail(err)
	}
	onWindows, err := testsFor("windows")
	if err != nil {
		fail(err)
	}
	elsewhere := map[string]bool{}
	for _, goos := range []string{"linux", "darwin"} {
		names, err := testsFor(goos)
		if err != nil {
			fail(err)
		}
		for name := range names {
			elsewhere[name] = true
		}
	}
	if problems := checkSkipList(skips, onWindows, elsewhere); len(problems) > 0 {
		fail(errors.New(skipListFile + ":\n  " + strings.Join(problems, "\n  ")))
	}
	notBuilt := 0
	for name := range elsewhere {
		if !onWindows[name] {
			notBuilt++
		}
	}
	fmt.Printf("%s: %d tests skipped on Windows (%d not built there, %d built and deselected)\n",
		skipListFile, len(skips), notBuilt, len(skips)-notBuilt)
	byArea := map[string]int{}
	for _, s := range skips {
		byArea[s.area]++
	}
	for _, a := range areas {
		fmt.Printf("  %-16s %d\n", a, byArea[a])
	}
	if os.Args[1] == "check" {
		return
	}
	if runtime.GOOS != "windows" {
		fail(errors.New("run runs the tests on Windows only"))
	}
	listed := map[string]bool{}
	for _, s := range skips {
		listed[s.name] = true
	}
	var toRun []string
	for name := range onWindows {
		// A helper process (TestXxxHelperProcess) is the child half of another test: that test re-executes the
		// test binary to run it with an environment variable set, and run directly it skips itself. It is
		// not run on its own, and it needs no skip-list line, so a helper only Windows builds can be one too.
		if !listed[name] && !strings.HasSuffix(name, "HelperProcess") {
			toRun = append(toRun, name)
		}
	}
	sort.Strings(toRun)
	if err := runTests(toRun, onWindows); err != nil {
		fail(err)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "windows-tests:", err)
	os.Exit(1)
}

// readSkipList reads lines of "TestName | area | reason"; blank lines and lines starting with # are left out.
func readSkipList(path string) ([]skipEntry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var skips []skipEntry
	var problems []string
	for i, line := range strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.SplitN(line, "|", 3)
		if len(parts) != 3 {
			problems = append(problems, fmt.Sprintf("line %d: want \"TestName | area | reason\"", i+1))
			continue
		}
		e := skipEntry{strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2]), i + 1}
		switch {
		case !slices.Contains(areas, e.area):
			problems = append(problems, fmt.Sprintf("line %d: %s: area %q is not one of %s", e.line, e.name, e.area, strings.Join(areas, ", ")))
		case e.reason == "":
			problems = append(problems, fmt.Sprintf("line %d: %s has no reason", e.line, e.name))
		}
		skips = append(skips, e)
	}
	if len(problems) > 0 {
		return nil, errors.New(path + ":\n  " + strings.Join(problems, "\n  "))
	}
	return skips, nil
}

// checkSkipList holds the list to the tests: every entry names a test Linux or macOS runs, once, and every
// such test that is not built on Windows has an entry.
func checkSkipList(skips []skipEntry, onWindows, elsewhere map[string]bool) []string {
	var problems []string
	seen := map[string]int{}
	for _, s := range skips {
		if first, ok := seen[s.name]; ok {
			problems = append(problems, fmt.Sprintf("line %d: %s is listed already on line %d", s.line, s.name, first))
		}
		seen[s.name] = s.line
		if !elsewhere[s.name] {
			problems = append(problems, fmt.Sprintf("line %d: %s is not a test Linux or macOS runs", s.line, s.name))
		}
	}
	var missing []string
	for name := range elsewhere {
		if _, ok := seen[name]; !ok && !onWindows[name] {
			missing = append(missing, name)
		}
	}
	sort.Strings(missing)
	for _, name := range missing {
		problems = append(problems, name+" is not built on Windows and not listed")
	}
	return problems
}

// testsFor is every top-level test go test would run in this package built for goos, by reading the test
// files go list says that build has.
func testsFor(goos string) (map[string]bool, error) {
	cmd := exec.Command("go", "list", "-f", `{{range .TestGoFiles}}{{.}}{{"\n"}}{{end}}{{range .XTestGoFiles}}{{.}}{{"\n"}}{{end}}`, ".")
	cmd.Env = append(os.Environ(), "GOOS="+goos, "GOARCH=amd64", "CGO_ENABLED=0")
	cmd.Stderr = os.Stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("go list for %s: %w", goos, err)
	}
	names := map[string]bool{}
	fset := token.NewFileSet()
	for _, file := range strings.Fields(string(out)) {
		f, err := parser.ParseFile(fset, file, nil, parser.SkipObjectResolution)
		if err != nil {
			return nil, err
		}
		for _, decl := range f.Decls {
			if fn, ok := decl.(*ast.FuncDecl); ok && fn.Recv == nil && isTestFunc(fn) {
				names[fn.Name.Name] = true
			}
		}
	}
	return names, nil
}

var testName = regexp.MustCompile(`^Test($|[^a-z])`)

// isTestFunc is go test's own rule: TestXxx(t *testing.T).
func isTestFunc(fn *ast.FuncDecl) bool {
	if !testName.MatchString(fn.Name.Name) || fn.Type.Params == nil || len(fn.Type.Params.List) != 1 || fn.Type.Results != nil {
		return false
	}
	star, ok := fn.Type.Params.List[0].Type.(*ast.StarExpr)
	if !ok {
		return false
	}
	sel, ok := star.X.(*ast.SelectorExpr)
	return ok && sel.Sel.Name == "T"
}

// result is how one top-level test ended: pass, fail, skip, or unfinished when its process ended first.
type result struct {
	name, outcome string
	elapsed       float64
	output        []string
}

type event struct {
	Action  string
	Test    string
	Elapsed float64
	Output  string
}

// runTests builds the test binary once and runs names in chunks through test2json. A chunk whose process
// ends early (a crash, or a test that outlives chunkTimeout) records the tests that were running as
// unfinished and runs the ones that had not started again in a later chunk.
func runTests(names []string, built map[string]bool) error {
	dir, err := os.MkdirTemp("", "windows-tests")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	binary := filepath.Join(dir, "orbit.test.exe")
	build := exec.Command("go", "test", "-c", "-o", binary, ".")
	build.Stdout, build.Stderr = os.Stdout, os.Stderr
	if err := build.Run(); err != nil {
		return fmt.Errorf("build the test binary: %w", err)
	}
	list, err := exec.Command(binary, "-test.list", ".").Output()
	if err != nil {
		return fmt.Errorf("list the test binary's tests: %w", err)
	}
	inBinary := strings.Fields(string(list))
	for _, name := range inBinary {
		if !built[name] {
			return fmt.Errorf("the test binary has %s, which the check did not find", name)
		}
	}
	if len(inBinary) != len(built) {
		return fmt.Errorf("the test binary has %d tests, the check found %d", len(inBinary), len(built))
	}

	var (
		mu       sync.Mutex
		results  = map[string]*result{}
		queue    = slices.Clone(names)
		inFlight int
		wg       sync.WaitGroup
		started  = time.Now()
	)
	// next is the next chunk to run; it waits while the queue is empty and another chunk, which may put
	// tests back on it, is still running, and answers nil once nothing is left.
	next := func() []string {
		for {
			mu.Lock()
			if len(queue) > 0 {
				n := min(chunkSize, len(queue))
				chunk := queue[:n:n]
				queue = queue[n:]
				inFlight++
				mu.Unlock()
				return chunk
			}
			idle := inFlight == 0
			mu.Unlock()
			if idle {
				return nil
			}
			time.Sleep(time.Second)
		}
	}
	for range parallel {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				chunk := next()
				if chunk == nil {
					return
				}
				got, again := runChunk(binary, chunk)
				mu.Lock()
				for _, r := range got {
					results[r.name] = r
				}
				queue = append(queue, again...)
				inFlight--
				done := len(results)
				mu.Unlock()
				fmt.Printf("[%s] %d of %d tests finished\n", time.Since(started).Round(time.Second), done, len(names))
			}
		}()
	}
	wg.Wait()
	retryFileLockFailures(binary, results)
	return report(names, results)
}

// retryFileLockFailures runs once more, alone, each test that failed only because Windows held one of its files
// (failedOnAHeldFile), which happens under the parallel load of this run and not when the test runs alone. A test
// that fails again, or fails for any other reason, stays failed.
func retryFileLockFailures(binary string, results map[string]*result) {
	for name, r := range results {
		if r.outcome != "fail" || !failedOnAHeldFile(strings.Join(r.output, "")) {
			continue
		}
		again, _ := runChunk(binary, []string{name})
		if len(again) == 1 && again[0].outcome == "pass" {
			fmt.Printf("%s failed on a file Windows held and passed alone\n", name)
			results[name] = again[0]
		}
	}
}

var (
	// testLogLine is a line t.Log, t.Error or t.Fatal wrote.
	testLogLine = regexp.MustCompile(`(?m)^\s+\S+\.go:\d+: .*$`)
	// tempDirNotEmpty is t.TempDir failing to remove its directory because a file deleted from it is still there.
	tempDirNotEmpty = regexp.MustCompile(`^\s+testing\.go:\d+: TempDir RemoveAll cleanup: .*The directory is not empty\.\s*$`)
)

// failedOnAHeldFile reports whether a failed test's output says another process, such as the virus scanner, held a
// file of its: git could not write into its repository ("unable to write file ... Permission denied"), or every
// check passed and only the removal of its temporary directory failed. A test that logged anything else beside the
// removal is not taken for the second, since what it logged may be a failed check.
func failedOnAHeldFile(output string) bool {
	if strings.Contains(output, "unable to write file") && strings.Contains(output, "Permission denied") {
		return true
	}
	lines := testLogLine.FindAllString(output, -1)
	return len(lines) > 0 && !strings.Contains(output, "panic:") &&
		!slices.ContainsFunc(lines, func(line string) bool { return !tempDirNotEmpty.MatchString(line) })
}

func runChunk(binary string, chunk []string) ([]*result, []string) {
	pattern := "^(" + strings.Join(chunk, "|") + ")$"
	cmd := exec.Command("go", "tool", "test2json", "-t", "-p", "orbit", binary,
		"-test.v=test2json", "-test.count=1", "-test.timeout="+chunkTimeout.String(), "-test.run="+pattern)
	cmd.Dir, _ = os.Getwd()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, _ := cmd.Output()
	byName := map[string]*result{}
	var order []*result
	var crash []string
	scanner := bufio.NewScanner(bytes.NewReader(out))
	scanner.Buffer(make([]byte, 1<<20), 16<<20)
	for scanner.Scan() {
		var e event
		if json.Unmarshal(scanner.Bytes(), &e) != nil {
			continue
		}
		top, _, sub := strings.Cut(e.Test, "/")
		if e.Test == "" {
			if e.Action == "output" {
				crash = append(crash, e.Output)
			}
			continue
		}
		r := byName[top]
		if r == nil {
			r = &result{name: top}
			byName[top] = r
			order = append(order, r)
		}
		switch e.Action {
		case "output":
			if len(r.output) < 200 {
				r.output = append(r.output, e.Output)
			}
		case "pass", "fail", "skip":
			if !sub {
				r.outcome, r.elapsed = e.Action, e.Elapsed
			} else if e.Action == "skip" && r.outcome == "" {
				// A subtest that skips itself is a skipped test too.
				r.output = append(r.output, "subtest "+e.Test+" skipped\n")
				r.outcome = "skip-sub"
			}
		}
	}
	var again []string
	for _, name := range chunk {
		r := byName[name]
		switch {
		case r == nil:
			again = append(again, name)
		case r.outcome == "":
			r.outcome = "unfinished"
			r.output = append(r.output, crash...)
			r.output = append(r.output, stderr.String())
		case r.outcome == "skip-sub":
			r.outcome = "skip"
		}
	}
	// Nothing ran and nothing was running: the process could not start them, so they are not run again.
	if len(again) == len(chunk) {
		var results []*result
		for _, name := range chunk {
			results = append(results, &result{name: name, outcome: "unfinished", output: append(crash, stderr.String())})
		}
		return results, nil
	}
	var results []*result
	for _, r := range order {
		if slices.Contains(chunk, r.name) {
			results = append(results, r)
		}
	}
	return results, again
}

// report writes every result to resultsFile and prints the ones that did not pass.
func report(names []string, results map[string]*result) error {
	var buf bytes.Buffer
	counts := map[string]int{}
	var bad []*result
	for _, name := range names {
		r := results[name]
		if r == nil {
			r = &result{name: name, outcome: "unfinished"}
		}
		counts[r.outcome]++
		fmt.Fprintf(&buf, "%-10s %7.2fs %s\n", r.outcome, r.elapsed, r.name)
		if r.outcome != "pass" {
			bad = append(bad, r)
		}
	}
	if len(bad) > 0 {
		buf.WriteString("\n# Skip-list lines for the tests that did not pass, to fill in:\n")
		for _, r := range bad {
			fmt.Fprintf(&buf, "%s | ? | %s: %s\n", r.name, r.outcome, firstFailure(r.output))
		}
		buf.WriteString("\n# Their output:\n")
		for _, r := range bad {
			fmt.Fprintf(&buf, "\n=== %s (%s)\n%s", r.name, r.outcome, strings.Join(r.output, ""))
		}
	}
	if err := os.WriteFile(resultsFile, buf.Bytes(), 0o644); err != nil {
		return err
	}
	fmt.Printf("ran %d tests on Windows: %d passed, %d failed, %d skipped themselves, %d did not finish\n",
		len(names), counts["pass"], counts["fail"], counts["skip"], counts["unfinished"])
	for _, r := range bad {
		fmt.Printf("  %-10s %s: %s\n", r.outcome, r.name, firstFailure(r.output))
	}
	if len(bad) > 0 {
		return fmt.Errorf("%d tests did not pass on Windows; each is in %s with its output", len(bad), resultsFile)
	}
	return nil
}

// firstFailure is the line of a test's output that says what went wrong, for a skip-list reason: the first
// line a t.Error, t.Fatal or t.Skip wrote (it starts with the test file's name), else the first line at all.
func firstFailure(output []string) string {
	first := ""
	for _, line := range output {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "=== ") || strings.HasPrefix(line, "--- ") {
			continue
		}
		if testLine.MatchString(line) {
			first = line
			break
		}
		if first == "" {
			first = line
		}
	}
	if first == "" {
		return "no output"
	}
	if len(first) > 160 {
		first = first[:160]
	}
	return first
}

var testLine = regexp.MustCompile(`^\w+_test\.go:\d+: `)
