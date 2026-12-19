package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"os/exec"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// What the snapshot repository operation reads of a checkout's default branch (wikiRepoOpSnapshot,
// contracts/wiki.contract.json `repoOps`, the sample's prep_repo.py and symbols.py): every path with its
// size, every document's headings and every source file's symbols, which the server's plan job reads in
// place of a checkout (src/apiserver/src/wiki-worker/wiki-plan-repo.ts).
//
// EVERYTHING AT ONE SHA. The checkout is fetched, the fetched commit is read once — the file list, then every
// document's and source file's blob in one `git cat-file --batch` — and nothing of the working tree is
// looked at, so everything the index says is said of the one commit it names.

// wikiPlanSourceFileBytes is the largest source file whose declarations are read (contract `repoOps.source`,
// maxFileBytes): the 2 MB a read of a file stops at, so nothing is listed of a file nobody could then read, and
// twice the largest hand-written source here, where a data repository's .sql dump or a generator's output is
// hundreds of MB. A larger one stays in the file list with its size, and its blob is not asked for. A folder's
// scan keeps no text beyond the same number (wiki_repo_folder.go).
const wikiPlanSourceFileBytes = wikiRepoOpWholeFileBytes

// wikiPlanRepo is the default branch of the space's checkout, as the snapshot reads it.
type wikiPlanRepo struct {
	root  string
	sha   string
	date  string
	files []string
	sizes map[string]int64
	// headings of every Markdown file; symbols and text of every source file; the text of every doc.
	headings map[string][]wikiPlanHeading
	symbols  map[string][]string
	// What each test file declares (wikiPlanIsTestCode), for the index's testSymbols alone: no plan reads them.
	testSymbols map[string][]string
	blobs       map[string]string
	// A folder's tree (wiki_repo_folder.go): every text there is was read with the rest, and there is no git to ask.
	folder bool
}

type wikiPlanHeading struct {
	Level int
	Text  string
}

// wikiPlanTestFile is a test, a fixture or a snapshot: not what a document explains.
var wikiPlanTestFile = regexp.MustCompile(`(\.spec\.tsx?|\.test\.tsx?|_test\.go|\.fixture\.json|\.snap)$|/Tests/|/test-support/|/__tests__/|/testdata/`)

// wikiPlanExcludedDocs are the docs a plan does not draft from: the mockups and the evidence bundles.
var wikiPlanExcludedDocs = []string{"docs/mocks/", "docs/evidence/"}

// wikiPlanLanguage is one language the index reads (contract `repoOps.source`): the extensions of its files,
// which of them are tests, and what a file of it declares.
type wikiPlanLanguage struct {
	name       string
	extensions []string
	// tests are the language's own test files, beside the ones every language shares (wikiPlanTestFile). Under
	// main — a build's main source set — nothing is one, whatever it is called: JUnit's own Test.java is source.
	// A language that names its tests is also read past vendored and built files (wikiPlanVendored,
	// wikiPlanBuildOutput); Go, TypeScript and Swift name none and are read as they always were.
	tests, main *regexp.Regexp
	symbols     func(text string, add func(string))
}

// The source sets of a JVM build (Maven, Gradle, sbt, Android, Kotlin Multiplatform): src/test, src/it,
// src/testFixtures, src/androidTest and src/commonTest hold tests; src/main and src/commonMain do not.
const (
	wikiPlanTestSets = `(^|/)src/(test|it|test[A-Z][A-Za-z0-9]*|[a-z][A-Za-z0-9]*Test([A-Z][A-Za-z0-9]*)?)/`
	wikiPlanMainSets = `(^|/)src/(main|[a-z][A-Za-z0-9]*Main)/`
)

// wikiPlanLanguageTable is every language the index reads, one row a language.
var wikiPlanLanguageTable = []*wikiPlanLanguage{
	{name: "Go", extensions: []string{".go"}, symbols: wikiPlanGoSymbols},
	{name: "TypeScript", extensions: []string{".ts", ".tsx"}, symbols: wikiPlanTSSymbols},
	{name: "Swift", extensions: []string{".swift"}, symbols: wikiPlanSwiftSymbols},
	{name: "Java", extensions: []string{".java"}, symbols: wikiPlanJavaSymbols, main: regexp.MustCompile(wikiPlanMainSets),
		tests: regexp.MustCompile(wikiPlanTestSets + `|(Test|Tests|TestCase|ITCase|[a-z0-9]IT)\.java$`)},
	{name: "Kotlin", extensions: []string{".kt", ".kts"}, symbols: wikiPlanKotlinSymbols, main: regexp.MustCompile(wikiPlanMainSets),
		tests: regexp.MustCompile(wikiPlanTestSets + `|(Test|Tests)\.kt$`)},
	{name: "Scala", extensions: []string{".scala"}, symbols: wikiPlanScalaSymbols, main: regexp.MustCompile(wikiPlanMainSets),
		tests: regexp.MustCompile(wikiPlanTestSets + `|(Spec|Test|Tests|Suite)\.scala$`)},
	{name: "Python", extensions: []string{".py"}, symbols: wikiPlanPythonSymbols,
		tests: regexp.MustCompile(`(^|/)tests/|(^|/)test_[^/]*\.py$|_test\.py$|(^|/)(conftest|tests)\.py$`)},
	{name: "SQL", extensions: []string{".sql"}, symbols: wikiPlanSQLSymbols,
		tests: regexp.MustCompile(wikiPlanTestSets + `|(^|/)tests?/`)},
}

// wikiPlanLanguages is the table keyed by extension: a file of another extension is no source file, and one of
// these is unless it is a test or something a build wrote (wikiPlanIsSource).
var wikiPlanLanguages = func() map[string]*wikiPlanLanguage {
	byExt := map[string]*wikiPlanLanguage{}
	for _, lang := range wikiPlanLanguageTable {
		for _, ext := range lang.extensions {
			byExt[ext] = lang
		}
	}
	return byExt
}()

// wikiPlanVendored are the directories that hold no source of a language that names its tests, at any depth:
// Gradle's cache, Python's bytecode and its virtual environments.
var wikiPlanVendored = regexp.MustCompile(`(^|/)(\.gradle|__pycache__|\.venv|venv)/`)

// wikiPlanBuildOutput is where a build writes, by the build file that sits beside the directory: Maven's and
// sbt's target/, Gradle's and setuptools' build/. Only beside its build file is such a directory a build's — a
// package is called build or target too (Bazel's com/google/devtools/build), and that one is source.
var wikiPlanBuildOutput = map[string][]string{
	"target": {"pom.xml", "build.sbt"},
	"build":  {"build.gradle", "build.gradle.kts", "setup.py", "pyproject.toml"},
}

// wikiPlanIsSource is what a path says of itself: a file of a language the index reads that is no test. What a
// build wrote takes the tree to tell (wikiPlanRepo.isSource).
func wikiPlanIsSource(file string) bool {
	if wikiPlanTestFile.MatchString(file) || strings.Contains(file, "node_modules/") {
		return false
	}
	lang := wikiPlanLanguages[path.Ext(file)]
	if lang == nil {
		return false
	}
	if lang.tests == nil {
		return true
	}
	if lang.tests.MatchString(file) && (lang.main == nil || !lang.main.MatchString(file)) {
		return false
	}
	return !wikiPlanVendored.MatchString(file)
}

// wikiPlanIsTestCode is what a path says of itself as a test of a language the index reads: a file of one of its
// extensions that wikiPlanIsSource calls no source because it is a test (a _test.go, a .spec.ts, a JVM build's src/test/),
// and is not vendored or under node_modules/. Its declarations go to the index's testSymbols, which wiki research
// searches by name (contract `repoOps.source.testSymbols`); what a build wrote takes the tree to tell (wikiPlanRepo.isTestCode).
func wikiPlanIsTestCode(file string) bool {
	if wikiPlanLanguages[path.Ext(file)] == nil || strings.Contains(file, "node_modules/") || wikiPlanVendored.MatchString(file) {
		return false
	}
	return !wikiPlanIsSource(file)
}

// wikiPlanBuilt says whether a file sits in a build's output directory of a tree: has answers for a path of it.
func wikiPlanBuilt(file string, has func(string) bool) bool {
	if lang := wikiPlanLanguages[path.Ext(file)]; lang == nil || lang.tests == nil {
		return false
	}
	parts := strings.Split(file, "/")
	for i := 0; i < len(parts)-1; i++ {
		for _, build := range wikiPlanBuildOutput[parts[i]] {
			if has(path.Join(strings.Join(parts[:i], "/"), build)) {
				return true
			}
		}
	}
	return false
}

// isSource is whether a file of this tree is source: what its path says, less what a build of the tree wrote. A
// folder's walk has left every such directory out already (wikiRepoFolderExclude), so its files are asked by path.
func (r *wikiPlanRepo) isSource(file string) bool {
	return wikiPlanIsSource(file) && !wikiPlanBuilt(file, func(build string) bool {
		_, ok := r.sizes[build]
		return ok
	})
}

// isTestCode is whether a file of this tree is a test whose declarations are indexed: what its path says, less what a
// build of the tree wrote, and within the size a source file's text is read at.
func (r *wikiPlanRepo) isTestCode(file string) bool {
	return wikiPlanIsTestCode(file) && r.sizes[file] <= wikiPlanSourceFileBytes && !wikiPlanBuilt(file, func(build string) bool {
		_, ok := r.sizes[build]
		return ok
	})
}

func wikiPlanIsDoc(file string) bool {
	if !strings.HasSuffix(strings.ToLower(file), ".md") || strings.Contains(file, "node_modules/") {
		return false
	}
	for _, prefix := range wikiPlanExcludedDocs {
		if strings.HasPrefix(file, prefix) {
			return false
		}
	}
	return true
}

// overSourceCap is whether a file of this tree is a source file too large to be read.
func (r *wikiPlanRepo) overSourceCap(file string) bool {
	return r.sizes[file] > wikiPlanSourceFileBytes && r.isSource(file)
}

// loadWikiPlanRepo reads ref of the checkout at root: its files, and the blobs of every document,
// contract and source file — a source file within wikiPlanSourceFileBytes.
func loadWikiPlanRepo(root, ref string) (*wikiPlanRepo, error) {
	sha, err := wikiImportGit(root, "rev-parse", "--verify", ref+"^{commit}")
	if err != nil || !wikiCommitSha.MatchString(sha) {
		return nil, fmt.Errorf("%s names no commit in %s", ref, root)
	}
	date, _ := wikiImportGit(root, "log", "-1", "--format=%cI", sha)
	listing, err := wikiPlanGitOutput(root, "ls-tree", "-r", "-z", "--long", sha)
	if err != nil {
		return nil, fmt.Errorf("git ls-tree %s in %s: %w", shortWikiHash(sha), root, err)
	}
	repo := &wikiPlanRepo{
		root: root, sha: sha, date: date, sizes: map[string]int64{},
		headings: map[string][]wikiPlanHeading{}, symbols: map[string][]string{}, testSymbols: map[string][]string{}, blobs: map[string]string{},
	}
	var wanted []string
	oids := map[string]string{}
	for _, entry := range bytes.Split(listing, []byte{0}) {
		// <mode> SP <type> SP <object> SP+ <size> TAB <path>
		tab := bytes.IndexByte(entry, '\t')
		if tab < 0 {
			continue
		}
		fields := strings.Fields(string(entry[:tab]))
		if len(fields) != 4 || fields[1] != "blob" {
			continue
		}
		file := string(entry[tab+1:])
		size, _ := strconv.ParseInt(fields[3], 10, 64)
		repo.files = append(repo.files, file)
		repo.sizes[file] = size
		oids[file] = fields[2]
	}
	sort.Strings(repo.files)
	// Once the whole tree is listed: whether a file is source takes the build files beside its directories.
	for _, file := range repo.files {
		if repo.overSourceCap(file) {
			continue
		}
		if wikiPlanIsDoc(file) || repo.isSource(file) || strings.HasPrefix(file, "contracts/") || repo.isTestCode(file) {
			wanted = append(wanted, file)
		}
	}
	blobs, err := wikiPlanCatFiles(root, wanted, oids)
	if err != nil {
		return nil, err
	}
	for file, text := range blobs {
		switch {
		case wikiPlanIsDoc(file):
			repo.blobs[file] = text
			repo.headings[file] = wikiPlanHeadings(text)
		case repo.isSource(file):
			repo.blobs[file] = text
			if symbols := wikiPlanSymbols(file, text); len(symbols) > 0 {
				repo.symbols[file] = symbols
			}
		case repo.isTestCode(file):
			// Not kept among the blobs: only its declarations are indexed, and nothing of a plan reads a test's text.
			if symbols := wikiPlanSymbols(file, text); len(symbols) > 0 {
				repo.testSymbols[file] = symbols
			}
		default:
			repo.blobs[file] = text
		}
	}
	return repo, nil
}

func wikiPlanGitOutput(dir string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	return cmd.Output()
}

// wikiPlanCatFiles reads blobs by object id in one `git cat-file --batch`.
func wikiPlanCatFiles(root string, files []string, oids map[string]string) (map[string]string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-C", root, "cat-file", "--batch")
	var input bytes.Buffer
	for _, file := range files {
		input.WriteString(oids[file] + "\n")
	}
	cmd.Stdin = &input
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	reader := bufio.NewReaderSize(out, 1<<20)
	blobs := make(map[string]string, len(files))
	for _, file := range files {
		header, err := reader.ReadString('\n')
		if err != nil {
			_ = cmd.Wait()
			return nil, fmt.Errorf("git cat-file stopped at %s: %w", file, err)
		}
		fields := strings.Fields(header)
		if len(fields) < 3 || fields[1] != "blob" {
			continue
		}
		size, _ := strconv.Atoi(fields[2])
		body := make([]byte, size+1)
		if _, err := io.ReadFull(reader, body); err != nil {
			_ = cmd.Wait()
			return nil, fmt.Errorf("git cat-file stopped inside %s: %w", file, err)
		}
		blobs[file] = string(body[:size])
	}
	if err := cmd.Wait(); err != nil {
		return nil, fmt.Errorf("git cat-file: %w", err)
	}
	return blobs, nil
}

var (
	wikiPlanFence       = regexp.MustCompile("^\\s*(```+|~~~+)")
	wikiPlanHeadingLine = regexp.MustCompile(`^(#{1,6})\s+(.*?)\s*#*\s*$`)
)

// wikiPlanHeadings are a Markdown file's ATX headings, outside fenced code.
func wikiPlanHeadings(text string) []wikiPlanHeading {
	var out []wikiPlanHeading
	fence := ""
	for _, line := range strings.Split(text, "\n") {
		if m := wikiPlanFence.FindStringSubmatch(line); m != nil {
			token := m[1][:3]
			if fence == "" {
				fence = token
			} else if token == fence {
				fence = ""
			}
			continue
		}
		if fence != "" {
			continue
		}
		if m := wikiPlanHeadingLine.FindStringSubmatch(line); m != nil && strings.TrimSpace(m[2]) != "" {
			out = append(out, wikiPlanHeading{Level: len(m[1]), Text: strings.TrimSpace(m[2])})
		}
	}
	return out
}

var (
	wikiPlanTSController = regexp.MustCompile(`@Controller\(\s*'([^']*)'`)
	wikiPlanTSClass      = regexp.MustCompile(`^export (?:default )?(?:abstract )?class (\w+)`)
	wikiPlanTSFunction   = regexp.MustCompile(`^export (?:default )?(?:async )?function\*? (\w+)`)
	wikiPlanTSConst      = regexp.MustCompile(`^export (?:const|let) (\w+)`)
	wikiPlanTSType       = regexp.MustCompile(`^export (?:interface|type|enum|declare enum|const enum) (\w+)`)
	wikiPlanTSRoute      = regexp.MustCompile(`^\s{2}@(Get|Post|Put|Patch|Delete)\(\s*'?([^')]*)'?\s*\)`)
	wikiPlanTSMethod     = regexp.MustCompile(`^\s{2}(?:public |protected |static |async |readonly |override )*(\w+)\s*(?:<[^>]*>)?\(`)
	wikiPlanGoType       = regexp.MustCompile(`(?m)^type (\w+) `)
	wikiPlanGoFunc       = regexp.MustCompile(`(?m)^func (?:\(\w+ \*?(\w+)(?:\[[^\]]*\])?\) )?(\w+)\(`)
	wikiPlanGoConst      = regexp.MustCompile(`(?m)^(?:const|var) (\w+) `)
	wikiPlanSwiftType    = regexp.MustCompile(`(?m)^\s*(?:public |internal |final |open |@MainActor )*(struct|class|enum|protocol|actor|extension) (\w+)`)
	wikiPlanSwiftFunc    = regexp.MustCompile(`(?m)^\s{0,4}((?:public |static |private |internal |fileprivate |@MainActor |nonisolated |mutating |override )*)func (\w+)`)
	wikiPlanTSKeywords   = map[string]bool{"if": true, "for": true, "while": true, "switch": true, "catch": true, "return": true,
		"constructor": true, "super": true, "function": true, "await": true, "new": true, "else": true}
)

// wikiPlanSymbols is one source file's declarations, regex-level (symbols.py), as its language lists them
// (wikiPlanLanguages). A type is its bare name, a member `Type.member`, a function of no type `name()`, a constant
// its bare name — the spelling a plan cites and the gate compares (wiki-plan-repo.ts `wikiPlanSymbolKey`).
func wikiPlanSymbols(file, text string) []string {
	lang := wikiPlanLanguages[path.Ext(file)]
	if lang == nil {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	lang.symbols(text, func(symbol string) {
		if symbol != "" && !seen[symbol] {
			seen[symbol] = true
			out = append(out, symbol)
		}
	})
	return out
}

// A TypeScript file's exported classes and their public methods — a Nest route beside its handler — functions,
// constants and types.
func wikiPlanTSSymbols(text string, add func(string)) {
	prefix := ""
	if m := wikiPlanTSController.FindStringSubmatch(text); m != nil {
		prefix = "/api/" + m[1]
	}
	class, route := "", ""
	for _, line := range strings.Split(text, "\n") {
		if m := wikiPlanTSClass.FindStringSubmatch(line); m != nil {
			class = m[1]
			add(class)
			continue
		}
		if m := wikiPlanTSFunction.FindStringSubmatch(line); m != nil {
			add(m[1] + "()")
			class = ""
			continue
		}
		if m := wikiPlanTSConst.FindStringSubmatch(line); m != nil {
			add(m[1])
			continue
		}
		if m := wikiPlanTSType.FindStringSubmatch(line); m != nil {
			add(m[1])
			continue
		}
		if class == "" {
			continue
		}
		if m := wikiPlanTSRoute.FindStringSubmatch(line); m != nil && prefix != "" {
			route = strings.ToUpper(m[1]) + " " + prefix
			if m[2] != "" {
				route += "/" + m[2]
			}
			continue
		}
		trimmed := strings.TrimSpace(line)
		if m := wikiPlanTSMethod.FindStringSubmatch(line); m != nil && !wikiPlanTSKeywords[m[1]] &&
			!strings.HasPrefix(trimmed, "private") && !strings.HasPrefix(trimmed, "//") && !strings.HasPrefix(trimmed, "*") {
			name := class + "." + m[1]
			if route != "" {
				name += " [" + route + "]"
				route = ""
			}
			add(name)
		}
	}
}

// A Go file's types, functions (a method as Type.name) and top-level names.
func wikiPlanGoSymbols(text string, add func(string)) {
	for _, m := range wikiPlanGoType.FindAllStringSubmatch(text, -1) {
		add(m[1])
	}
	for _, m := range wikiPlanGoFunc.FindAllStringSubmatch(text, -1) {
		if m[1] != "" {
			add(m[1] + "." + m[2])
		} else {
			add(m[2] + "()")
		}
	}
	for _, m := range wikiPlanGoConst.FindAllStringSubmatch(text, -1) {
		add(m[1])
	}
}

// A Swift file's types and functions.
func wikiPlanSwiftSymbols(text string, add func(string)) {
	for _, m := range wikiPlanSwiftType.FindAllStringSubmatch(text, -1) {
		if m[1] == "extension" {
			add("ext " + m[2])
		} else {
			add(m[2])
		}
	}
	for _, m := range wikiPlanSwiftFunc.FindAllStringSubmatch(text, -1) {
		if !strings.Contains(m[1], "private") {
			add(m[2] + "()")
		}
	}
}

// ── Java, Kotlin, Scala and Python: declarations as they nest ───────────────────────────────────

// wikiPlanScope is a declaration that lines nest under, by the indentation of its first line: a type, whose
// members are listed under its name, or anything else — a body, an initializer, a private type — none of whose
// lines declare what the index lists.
type wikiPlanScope struct {
	indent int
	owner  string
}

// wikiPlanNested reads a file whose declarations nest as its formatter indents them, which is how these four
// languages are told apart from their bodies at regex level: declare is asked about each line at the top level
// (owner "") or directly inside a listed type (owner its name), and answers the type the line opens — "" when it
// opens none, so that what is indented under the line is passed over: a body, a wrapped signature, an
// initializer. A comment, the inside of a string that runs over lines and a line that only closes or opens a
// bracket declare nothing and close nothing. hash is Python: `#` comments, and strings in three single quotes
// beside the ones in three double quotes.
func wikiPlanNested(text string, hash bool, declare func(line, owner string) string) {
	var scopes []wikiPlanScope
	quote, comment := "", false
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimLeft(raw, " \t")
		indent := 0
		for _, c := range raw[:len(raw)-len(line)] {
			if c == '\t' {
				indent += 4
			} else {
				indent++
			}
		}
		line = strings.TrimRight(line, " \t\r")
		if quote != "" {
			quote = wikiPlanOpenQuote(line, quote, hash)
			continue
		}
		if comment {
			comment = !strings.Contains(line, "*/")
			continue
		}
		if !hash && strings.Contains(line, "/*") {
			// A comment inside one line is not there: `/* package */ static void close()`.
			line = strings.TrimSpace(wikiPlanInlineComment.ReplaceAllString(line, " "))
		}
		switch {
		case line == "":
			continue
		case hash && line[0] == '#', !hash && (strings.HasPrefix(line, "//") || line[0] == '*'):
			continue
		case !hash && strings.HasPrefix(line, "/*"):
			comment = true
			continue
		}
		quote = wikiPlanOpenQuote(line, "", hash)
		if strings.IndexByte("{}()[]", line[0]) >= 0 {
			continue
		}
		for len(scopes) > 0 && scopes[len(scopes)-1].indent >= indent {
			scopes = scopes[:len(scopes)-1]
		}
		owner := ""
		if len(scopes) > 0 {
			if owner = scopes[len(scopes)-1].owner; owner == "" {
				continue
			}
		}
		scopes = append(scopes, wikiPlanScope{indent: indent, owner: declare(line, owner)})
	}
}

// wikiPlanOpenQuote is the triple quote a line leaves open, given the one open before it ("" for none).
func wikiPlanOpenQuote(line, open string, single bool) string {
	for {
		if open != "" {
			i := strings.Index(line, open)
			if i < 0 {
				return open
			}
			line, open = line[i+3:], ""
			continue
		}
		i, j := strings.Index(line, `"""`), -1
		if single {
			j = strings.Index(line, "'''")
		}
		switch {
		case i < 0 && j < 0:
			return ""
		case j < 0 || (i >= 0 && i < j):
			line, open = line[i+3:], `"""`
		default:
			line, open = line[j+3:], "'''"
		}
	}
}

// The modifiers a declaration starts with, annotations among them; what they are is read from the first group.
const (
	wikiPlanAnnotation = `@[\w.:]+(?:\([^)]*\))?`
	wikiPlanJavaMods   = `((?:(?:` + wikiPlanAnnotation + `|(?:public|protected|private|abstract|static|final|sealed|non-sealed|strictfp|default|synchronized|native|transient|volatile)\b)\s*)*)`
	wikiPlanKotlinMods = `((?:(?:` + wikiPlanAnnotation + `|(?:public|internal|private|protected|open|abstract|final|sealed|data|enum|annotation|inner|value|inline|expect|actual|external|override|suspend|operator|infix|tailrec|const|lateinit)\b)\s*)*)`
	wikiPlanScalaMods  = `((?:(?:` + wikiPlanAnnotation + `|(?:private|protected)(?:\[\w+\])?|(?:final|sealed|abstract|implicit|lazy|case|open|opaque|transparent|inline|override|package)\b)\s*)*)`
	// The type a Kotlin extension is declared on, as written before the name's dot: List<Foo>?, kotlin.String.
	wikiPlanKotlinReceiver = `(?:([\w.]+)(?:<[^()=;]*>)?\??\.)?`
)

var (
	wikiPlanInlineComment = regexp.MustCompile(`/\*.*?\*/`)

	wikiPlanJavaType   = regexp.MustCompile(`^` + wikiPlanJavaMods + `(?:class|interface|enum|record|@interface)\s+(\w+)`)
	wikiPlanJavaMethod = regexp.MustCompile(`^` + wikiPlanJavaMods + `(?:<[^()=;]*>\s*)?([\w.$]+)(?:<[^()=;]*>)?(?:\[\])*\s+(\w+)\s*\(`)
	wikiPlanJavaConst  = regexp.MustCompile(`^` + wikiPlanJavaMods + `[\w.$]+(?:<[^()=;]*>)?(?:\[\])*\s+([A-Z][A-Z0-9_]*)\s*=`)
	// What stands where a method's return type or name would, in a line that declares none.
	wikiPlanJavaKeywords = map[string]bool{"return": true, "new": true, "throw": true, "else": true, "case": true, "assert": true,
		"public": true, "protected": true, "private": true, "abstract": true, "static": true, "final": true, "default": true,
		"synchronized": true, "native": true, "if": true, "for": true, "while": true, "switch": true, "catch": true, "try": true,
		"do": true, "super": true, "this": true}

	wikiPlanKotlinCompanion = regexp.MustCompile(`^` + wikiPlanKotlinMods + `companion\s+object\b`)
	wikiPlanKotlinType      = regexp.MustCompile(`^` + wikiPlanKotlinMods + `(?:class|(?:fun\s+)?interface|object|typealias)\s+(\w+)`)
	wikiPlanKotlinFun       = regexp.MustCompile(`^` + wikiPlanKotlinMods + `fun\s+(?:<[^()=;]*>\s*)?` + wikiPlanKotlinReceiver + `(\w+)\s*\(`)
	wikiPlanKotlinVal       = regexp.MustCompile(`^` + wikiPlanKotlinMods + `val\s+(?:<[^()=;]*>\s*)?` + wikiPlanKotlinReceiver + `(\w+)\b`)

	wikiPlanScalaType = regexp.MustCompile(`^` + wikiPlanScalaMods + `(?:class|trait|object|enum|type)\s+(\w+)`)
	wikiPlanScalaDef  = regexp.MustCompile(`^` + wikiPlanScalaMods + `def\s+(\w+)(?:[\s(\[:=]|$)`)
	wikiPlanScalaVal  = regexp.MustCompile(`^` + wikiPlanScalaMods + `val\s+(\w+)\s*[:=]`)
	// Scala's private and private[this] are a declaration's own; private[pkg] is seen by a whole package.
	wikiPlanScalaPrivate = regexp.MustCompile(`private(?:\s|\[this\])`)

	wikiPlanPythonClass = regexp.MustCompile(`^class\s+(\w+)\s*[:(]`)
	wikiPlanPythonDef   = regexp.MustCompile(`^(?:async\s+)?def\s+(\w+)\s*\(`)
	wikiPlanPythonConst = regexp.MustCompile(`^([A-Z][A-Z0-9_]+)\s*(?::[^=]*)?=(?:[^=]|$)`)

	wikiPlanSQLName   = "(?:\"[^\"\\n]+\"|`[^`\\n]+`|\\[[^\\]\\n]+\\]|[\\w$#@]+)"
	wikiPlanSQLCreate = regexp.MustCompile(`(?im)^[ \t]*CREATE[ \t]+(?:(?:OR[ \t]+REPLACE|OR[ \t]+ALTER|GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED|EXTERNAL|MATERIALIZED|UNIQUE|VIRTUAL|FULLTEXT|SPATIAL|CLUSTERED|NONCLUSTERED)[ \t]+)*` +
		`(TABLE|VIEW|INDEX|FUNCTION|PROCEDURE)[ \t]+(?:CONCURRENTLY[ \t]+)?(?:IF[ \t]+NOT[ \t]+EXISTS[ \t]+)?((?:` + wikiPlanSQLName + `\.)*` + wikiPlanSQLName + `)`)
)

// wikiPlanMember is how a declaration inside a type is named: Type.member.
func wikiPlanMember(owner, name string) string {
	if owner == "" {
		return name
	}
	return owner + "." + name
}

// A Java file's types — classes, interfaces, enums, records and annotations, the nested ones too — each with
// its methods and constants as Type.name; nothing private, and no constructor.
func wikiPlanJavaSymbols(text string, add func(string)) {
	wikiPlanNested(text, false, func(line, owner string) string {
		if m := wikiPlanJavaType.FindStringSubmatch(line); m != nil {
			if strings.Contains(m[1], "private") {
				return ""
			}
			add(m[2])
			return m[2]
		}
		if owner == "" {
			return ""
		}
		if m := wikiPlanJavaMethod.FindStringSubmatch(line); m != nil {
			if !strings.Contains(m[1], "private") && !wikiPlanJavaKeywords[m[2]] && !wikiPlanJavaKeywords[m[3]] {
				add(owner + "." + m[3])
			}
		} else if m := wikiPlanJavaConst.FindStringSubmatch(line); m != nil && !strings.Contains(m[1], "private") {
			add(owner + "." + m[2])
		}
		return ""
	})
}

// A Kotlin file's classes, interfaces, objects and type aliases; a type's functions and constants as Type.name,
// its companion's under the type's own name; an extension as Receiver.name; and the functions and values of no
// type — `name()` and the bare name. Nothing private.
func wikiPlanKotlinSymbols(text string, add func(string)) {
	wikiPlanNested(text, false, func(line, owner string) string {
		if m := wikiPlanKotlinCompanion.FindStringSubmatch(line); m != nil {
			if strings.Contains(m[1], "private") {
				return ""
			}
			return owner
		}
		if m := wikiPlanKotlinType.FindStringSubmatch(line); m != nil {
			if strings.Contains(m[1], "private") {
				return ""
			}
			add(m[2])
			return m[2]
		}
		if m := wikiPlanKotlinFun.FindStringSubmatch(line); m != nil && !strings.Contains(m[1], "private") {
			switch {
			case m[2] != "":
				add(m[2][strings.LastIndexByte(m[2], '.')+1:] + "." + m[3])
			case owner != "":
				add(owner + "." + m[3])
			default:
				add(m[3] + "()")
			}
		} else if m := wikiPlanKotlinVal.FindStringSubmatch(line); m != nil && !strings.Contains(m[1], "private") {
			switch {
			case m[2] != "":
				add(m[2][strings.LastIndexByte(m[2], '.')+1:] + "." + m[3])
			case owner == "":
				add(m[3])
			case strings.Contains(m[1], "const"):
				add(owner + "." + m[3])
			}
		}
		return ""
	})
}

// A Scala file's classes, traits, objects, enums and type aliases; a type's methods as Type.name and its
// constants — the values named as one is, with a capital — the same way; and the methods and values of no type.
// Nothing private to its own declaration: private[pkg] is listed.
func wikiPlanScalaSymbols(text string, add func(string)) {
	wikiPlanNested(text, false, func(line, owner string) string {
		if m := wikiPlanScalaType.FindStringSubmatch(line); m != nil {
			if wikiPlanScalaPrivate.MatchString(m[1]) {
				return ""
			}
			add(m[2])
			return m[2]
		}
		// `def this(` is a constructor and `def name_=(` a setter: neither is a name a reader would cite.
		if m := wikiPlanScalaDef.FindStringSubmatch(line); m != nil && !wikiPlanScalaPrivate.MatchString(m[1]) && m[2] != "this" && !strings.HasSuffix(m[2], "_") {
			if owner != "" {
				add(owner + "." + m[2])
			} else {
				add(m[2] + "()")
			}
		} else if m := wikiPlanScalaVal.FindStringSubmatch(line); m != nil && !wikiPlanScalaPrivate.MatchString(m[1]) {
			if owner == "" {
				add(m[2])
			} else if c := m[2][0]; c >= 'A' && c <= 'Z' {
				add(owner + "." + m[2])
			}
		}
		return ""
	})
}

// A Python file's classes with their methods as Class.name, its module-level functions as `name()`, and its
// constants — a name in capitals assigned at module level, or in a class as Class.NAME. Nothing whose name
// starts with an underscore.
func wikiPlanPythonSymbols(text string, add func(string)) {
	wikiPlanNested(text, true, func(line, owner string) string {
		if m := wikiPlanPythonClass.FindStringSubmatch(line); m != nil {
			if strings.HasPrefix(m[1], "_") {
				return ""
			}
			add(m[1])
			return m[1]
		}
		if m := wikiPlanPythonDef.FindStringSubmatch(line); m != nil && !strings.HasPrefix(m[1], "_") {
			if owner != "" {
				add(owner + "." + m[1])
			} else {
				add(m[1] + "()")
			}
		} else if m := wikiPlanPythonConst.FindStringSubmatch(line); m != nil {
			add(wikiPlanMember(owner, m[1]))
		}
		return ""
	})
}

// A SQL file's tables, views and indexes by name and its functions and procedures as `name()` — what its CREATE
// statements name, with the schema where one is written and without the quotes.
func wikiPlanSQLSymbols(text string, add func(string)) {
	for _, m := range wikiPlanSQLCreate.FindAllStringSubmatch(text, -1) {
		name := strings.NewReplacer(`"`, "", "`", "", "[", "", "]", "").Replace(m[2])
		kind := strings.ToUpper(m[1])
		switch {
		case kind == "INDEX" && strings.EqualFold(name, "ON"):
			// CREATE INDEX ON t (…): an index nobody named.
		case kind == "FUNCTION" || kind == "PROCEDURE":
			add(name + "()")
		default:
			add(name)
		}
	}
}

// ── What the snapshot reads of the tree ─────────────────────────────────────────────────────────

// blobOf is a file's text at the sha, read now if it was not read with the rest; "" for a source file over the cap.
func (r *wikiPlanRepo) blobOf(file string) string {
	if text, ok := r.blobs[file]; ok || r.folder || r.overSourceCap(file) {
		return text
	}
	out, err := wikiPlanGitOutput(r.root, "show", r.sha+":"+file)
	if err != nil {
		return ""
	}
	r.blobs[file] = string(out)
	return r.blobs[file]
}

// docFiles are the documents a plan drafts from: docs/ (less the mockups and evidence) first, then every
// other Markdown file.
func (r *wikiPlanRepo) docFiles() []string {
	var docs, others []string
	for _, file := range r.files {
		if !wikiPlanIsDoc(file) {
			continue
		}
		if strings.HasPrefix(file, "docs/") {
			docs = append(docs, file)
		} else {
			others = append(others, file)
		}
	}
	return append(docs, others...)
}

// ── A heading, as two spellings of it compare ───────────────────────────────────────────────────

var (
	wikiPlanHeadingNumber = regexp.MustCompile(`^(?:§\s*)?(?:第\s*\d+\s*[章节部分]\s*|\d+(?:\.\d+)*[.、)]?\s+|[A-Z]\d*[.、)]\s+)`)
	wikiPlanMarkup        = regexp.MustCompile("[*_`]")
	wikiPlanSpaces        = regexp.MustCompile(`\s+`)
)

// wikiPlanHeadingKey is a heading as two spellings of it compare: no markup, no numbering, one case,
// one width of punctuation, one space.
func wikiPlanHeadingKey(text string) string {
	text = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(text), "§"))
	text = wikiPlanMarkup.ReplaceAllString(text, "")
	replacer := strings.NewReplacer("（", "(", "）", ")", "：", ":", "，", ",", "；", ";", "　", " ", "—", "-", "–", "-")
	text = replacer.Replace(text)
	text = wikiPlanHeadingNumber.ReplaceAllString(strings.TrimSpace(text), "")
	return strings.ToLower(strings.TrimSpace(wikiPlanSpaces.ReplaceAllString(text, " ")))
}

// wikiPlanHeadingPath is how a model names a subsection by the heading it sits under: «parent - child».
var wikiPlanHeadingPath = regexp.MustCompile(`\s+(?:-|—|–|>|›|/)\s+`)
