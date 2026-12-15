//go:build ignore

// go-test-progress reads `go test -json` on stdin and prints one line per finished top-level test,
// the full output of every test that fails, and each package's own lines (ok / FAIL / build errors).
// Without it `go test ./...` prints nothing until a package finishes, and a package that takes
// longer than a watchdog's no-output limit is killed as stalled while it is healthy.
//
//	go test -json ./... 2>&1 | go run scripts/ci/go-test-progress.go
//
// It decides nothing: the exit status is go test's, read through pipefail by the caller.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

type event struct {
	Action  string
	Package string
	Test    string
	Elapsed float64
	Output  string
}

func main() {
	out := bufio.NewWriter(os.Stdout)
	held := map[string][]string{} // package + "\x00" + test → output kept until the test ends
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 64<<20)
	for in.Scan() {
		line := in.Bytes()
		var e event
		if len(line) == 0 || line[0] != '{' || json.Unmarshal(line, &e) != nil {
			fmt.Fprintf(out, "%s\n", line) // not test2json: a go command error, say
			out.Flush()
			continue
		}
		key := e.Package + "\x00" + e.Test
		switch {
		case e.Action == "build-output":
			fmt.Fprint(out, e.Output)
		case e.Action == "output" && e.Test == "":
			fmt.Fprint(out, e.Output)
		case e.Action == "output":
			held[key] = append(held[key], e.Output)
		case e.Test != "" && (e.Action == "pass" || e.Action == "skip" || e.Action == "fail"):
			if e.Action == "fail" {
				fmt.Fprint(out, strings.Join(held[key], ""))
			} else if !strings.Contains(e.Test, "/") {
				fmt.Fprintf(out, "--- %s %s %s (%.2fs)\n", strings.ToUpper(e.Action), e.Package, e.Test, e.Elapsed)
			}
			delete(held, key)
		case e.Test == "" && e.Action == "fail":
			// A panic or a timeout ends the binary with tests still running: show what they printed.
			for k, lines := range held {
				if strings.HasPrefix(k, e.Package+"\x00") {
					fmt.Fprint(out, strings.Join(lines, ""))
					delete(held, k)
				}
			}
		}
		out.Flush()
	}
	if err := in.Err(); err != nil {
		fmt.Fprintln(os.Stderr, "go-test-progress:", err)
		os.Exit(1)
	}
}
