package main

import (
	"bufio"
	"context"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// Acceptance tool preflight: before a task run's first turn, the runner the task is assigned to looks up the plain
// program names its EXECUTABLE acceptance command calls, in the same `bash -lc` environment runShellTurn will run the
// check in (same directory, same agent env). A name the shell cannot find is reported as a warning: to the
// transcript, and to the control plane, which tells the task's owner and coordinator and hands the warning to the run
// with its opening message. It never blocks the run: shell text cannot be parsed perfectly, and the work itself may
// install the tool. So the parser is biased toward silence: anything it cannot read as a plain name is left out.

// acceptancePreflightTimeout bounds the lookup. A login shell whose profile hangs must not hold the first turn.
const acceptancePreflightTimeout = 15 * time.Second

// acceptancePreflightMaxNames caps how many names one command is checked for.
const acceptancePreflightMaxNames = 32

// acceptancePreflightMissingPrefix marks the lookup's own lines, so whatever a login profile prints is not read as a
// missing name.
const acceptancePreflightMissingPrefix = "orbit-acceptance-preflight-missing:"

// acceptancePreflightScript prints one marked line per name `type -t` cannot resolve. `type` answers for files on
// PATH, builtins, keywords, aliases and functions the login profile defines alike.
const acceptancePreflightScript = `for n in "$@"; do type -t -- "$n" >/dev/null 2>&1 || printf '` +
	acceptancePreflightMissingPrefix + `%s\n' "$n"; done`

// plainProgramName is what a name has to look like to be checked at all.
var plainProgramName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.+-]*$`)

var shellAssignment = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=`)

// shellFunctionDefinition finds `name()` and `function name` definitions inside the command itself.
var shellFunctionDefinition = regexp.MustCompile(`(?:^|[\s;&|(){}])(?:function\s+([A-Za-z_][A-Za-z0-9_.:-]*)|([A-Za-z_][A-Za-z0-9_.:-]*)\s*\(\s*\))`)

// Words that open or close shell syntax rather than name a program. The ones in shellSkipSegment introduce words
// that are not commands (`for x in a b`), so the whole simple command is left out.
var shellReservedWords = map[string]bool{
	"!": true, "{": true, "}": true, "if": true, "then": true, "else": true, "elif": true, "fi": true,
	"do": true, "done": true, "while": true, "until": true, "[[": true, "]]": true, "function": true, "coproc": true,
}

var shellSkipSegment = map[string]bool{"for": true, "select": true, "in": true, "esac": true}

// shellWord is one word of a simple command: its text with quotes removed, and whether it is literal (no expansion,
// glob or tilde the shell would rewrite before running it).
type shellWord struct {
	text    string
	literal bool
}

// acceptanceCommandPrograms returns the plain program names `command` runs, in order, without duplicates. A name is
// left out when it is a path, when the shell would expand it, or when it is defined as a function in the command.
// Builtins and keywords are not filtered here: the lookup answers for them.
func acceptanceCommandPrograms(command string) []string {
	segments, ok := shellSimpleCommands(command)
	if !ok {
		return nil
	}
	defined := map[string]bool{}
	for _, m := range shellFunctionDefinition.FindAllStringSubmatch(command, -1) {
		defined[m[1]+m[2]] = true
	}
	seen := map[string]bool{}
	var names []string
	for _, words := range segments {
		for _, name := range segmentPrograms(words) {
			if defined[name] || seen[name] || !plainProgramName.MatchString(name) {
				continue
			}
			seen[name] = true
			names = append(names, name)
			if len(names) == acceptancePreflightMaxNames {
				return names
			}
		}
	}
	return names
}

// segmentPrograms names the programs one simple command runs: its first word after any assignments, and the program
// a wrapper (env, command, exec, nohup, time, timeout) runs after its own options.
func segmentPrograms(words []shellWord) []string {
	var out []string
	i := 0
	for i < len(words) && (shellAssignment.MatchString(words[i].text) || shellReservedWords[words[i].text]) {
		if words[i].text == "function" {
			i++ // the name it defines
		}
		i++
	}
	if i < len(words) && shellSkipSegment[words[i].text] {
		return nil
	}
	for i < len(words) {
		w := words[i]
		if !w.literal || strings.Contains(w.text, "/") {
			return out
		}
		out = append(out, w.text)
		i++
		switch w.text {
		case "env":
			for i < len(words) {
				t := words[i].text
				if t == "-u" || t == "-C" || t == "-S" || t == "--unset" || t == "--chdir" || t == "--split-string" {
					i += 2
				} else if strings.HasPrefix(t, "-") || shellAssignment.MatchString(t) {
					i++
				} else {
					break
				}
			}
		case "command":
			for i < len(words) && strings.HasPrefix(words[i].text, "-") {
				if words[i].text == "-v" || words[i].text == "-V" {
					return out // a lookup, not a run
				}
				i++
			}
		case "exec":
			for i < len(words) && strings.HasPrefix(words[i].text, "-") {
				if words[i].text == "-a" {
					i++
				}
				i++
			}
		case "time":
			for i < len(words) && strings.HasPrefix(words[i].text, "-") {
				i++
			}
		case "nohup":
		case "timeout":
			for i < len(words) && strings.HasPrefix(words[i].text, "-") {
				if words[i].text == "-s" || words[i].text == "-k" {
					i++
				}
				i++
			}
			i++ // the duration
		default:
			return out
		}
	}
	return out
}

// shellSimpleCommands splits shell text into simple commands — the words between `;`, `&`, `|`, newlines and
// parentheses — dropping redirections and comments. It answers false for text it will not guess at (a `case`), and
// stops at the first here-document, whose body is not commands.
func shellSimpleCommands(command string) ([][]shellWord, bool) {
	var segments [][]shellWord
	var words []shellWord
	var cur strings.Builder
	inWord, literal := false, true
	skipNextWord := false // the target of a redirection
	heredoc := false
	endWord := func() {
		if !inWord {
			return
		}
		if skipNextWord {
			skipNextWord = false
		} else {
			words = append(words, shellWord{text: cur.String(), literal: literal})
		}
		cur.Reset()
		inWord, literal = false, true
	}
	endSegment := func() {
		endWord()
		skipNextWord = false
		if len(words) > 0 {
			segments = append(segments, words)
		}
		words = nil
	}
	r := []rune(command)
	for i := 0; i < len(r); i++ {
		c := r[i]
		switch {
		case c == '\\':
			inWord = true
			if i+1 < len(r) {
				i++
				if r[i] == '\n' {
					continue
				}
				cur.WriteRune(r[i])
			}
		case c == '\'':
			inWord = true
			j := i + 1
			for j < len(r) && r[j] != '\'' {
				cur.WriteRune(r[j])
				j++
			}
			i = j
		case c == '"':
			inWord = true
			j := i + 1
			for j < len(r) && r[j] != '"' {
				if r[j] == '\\' && j+1 < len(r) {
					j++
				}
				if r[j] == '$' || r[j] == '`' {
					literal = false
				}
				cur.WriteRune(r[j])
				j++
			}
			i = j
		case c == '#' && !inWord:
			for i < len(r) && r[i] != '\n' {
				i++
			}
			i--
		case c == ' ' || c == '\t':
			endWord()
		case c == '\n':
			endSegment()
			if heredoc {
				return segments, true
			}
		case c == '>' || c == '<' || (c == '&' && i+1 < len(r) && r[i+1] == '>'):
			// A file descriptor number written before the operator belongs to it.
			if inWord && isDigits(cur.String()) {
				cur.Reset()
				inWord, literal = false, true
			}
			endWord()
			j := i + 1
			for j < len(r) && (r[j] == '>' || r[j] == '<' || r[j] == '&' || r[j] == '|' || r[j] == '-') {
				j++
			}
			op := string(r[i:j])
			if strings.HasPrefix(op, "<<") && !strings.HasPrefix(op, "<<<") {
				heredoc = true
			}
			i = j - 1
			// `>&2` and `2>&-` carry their target in the operator's next characters.
			skipNextWord = true
		case c == ';' || c == '&' || c == '|' || c == '(' || c == ')':
			endSegment()
		default:
			if c == '$' || c == '`' || c == '*' || c == '?' || c == '[' || (c == '~' && !inWord) {
				literal = false
			}
			inWord = true
			cur.WriteRune(c)
		}
	}
	endSegment()
	for _, s := range segments {
		if s[0].text == "case" {
			return nil, false
		}
	}
	return segments, true
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// lookupMissingPrograms answers which of names the login shell in execDir, with the agent's env, cannot resolve. An
// error means the lookup itself did not run to its end, and says nothing about the names.
func lookupMissingPrograms(ctx context.Context, execDir string, env map[string]string, names []string) ([]string, error) {
	if len(names) == 0 {
		return nil, nil
	}
	cctx, cancel := context.WithTimeout(ctx, acceptancePreflightTimeout)
	defer cancel()
	args := append([]string{"-lc", acceptancePreflightScript, "orbit-acceptance-preflight"}, names...)
	cmd := exec.CommandContext(cctx, agentBash(), args...)
	cmd.Dir = execDir
	cmd.Env = envWithAgent(env)
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	asked := map[string]bool{}
	for _, n := range names {
		asked[n] = true
	}
	var missing []string
	sc := bufio.NewScanner(strings.NewReader(string(out)))
	for sc.Scan() {
		name, ok := strings.CutPrefix(sc.Text(), acceptancePreflightMissingPrefix)
		if ok && asked[name] {
			missing = append(missing, name)
			asked[name] = false
		}
	}
	return missing, nil
}

// acceptancePreflightNotice is the transcript's line for what the lookup found missing.
func acceptancePreflightNotice(missing []string) string {
	quoted := make([]string, len(missing))
	for i, n := range missing {
		quoted[i] = "`" + n + "`"
	}
	return fmt.Sprintf("This task's acceptance command calls %s, which this machine's login shell cannot find. "+
		"The run goes ahead; the check will fail unless the work installs it or the command is changed.",
		strings.Join(quoted, ", "))
}

// runAcceptancePreflight is the preflight for one claim, run before the engine fetches its first turn. It does
// nothing for a claim that carries no acceptance command. Every failure is logged and swallowed: the run never waits
// on it beyond the lookup's own timeout.
func runAcceptancePreflight(ctx context.Context, t *Transport, job *ClaimedSession, execDir string, emit emitFn) {
	if strings.TrimSpace(job.AcceptanceCommand) == "" {
		return
	}
	names := acceptanceCommandPrograms(job.AcceptanceCommand)
	missing, err := lookupMissingPrograms(ctx, execDir, job.Agent.Env, names)
	if err != nil {
		logln(fmt.Sprintf("acceptance preflight: session %s: the lookup did not finish (%v); no warning", job.SessionID, err))
		return
	}
	if len(missing) == 0 {
		return
	}
	emit(evSystem, map[string]interface{}{"notice": acceptancePreflightNotice(missing)})
	if t == nil {
		return
	}
	receipt, err := t.acceptancePreflight(job.SessionID, missing)
	if err != nil {
		logln(fmt.Sprintf("acceptance preflight: session %s: reporting %v failed: %v", job.SessionID, missing, err))
		return
	}
	logln(fmt.Sprintf("acceptance preflight: session %s is missing %v (%s)", job.SessionID, missing, receipt.Outcome))
}
