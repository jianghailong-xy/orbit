package main

import (
	"context"
	"encoding/base64"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTestFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, body := range files {
		path := filepath.Join(dir, name)
		mkdirForTest(t, filepath.Dir(path))
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// standaloneOf is the page at root/name as it would be uploaded, "" when it goes as it is, and what could not be put
// in. Only root is in scope.
func standaloneOf(t *testing.T, root, name string) (string, []string) {
	t.Helper()
	scope := newLocalFileScope(nil, root)
	path := filepath.Join(root, name)
	file, info, err := scope.open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	standalone, problems, err := standaloneHTML(file, info, path, scope)
	if err != nil {
		t.Fatal(err)
	}
	if standalone == nil {
		return "", problems
	}
	defer removeStandaloneHTML(standalone)
	data, err := io.ReadAll(standalone)
	if err != nil {
		t.Fatal(err)
	}
	return string(data), problems
}

// The board that drew unstyled in the preview: its stylesheet is a file beside it. The copy uploaded carries the
// stylesheet, what it imports from another directory, and the font and picture they point to, each found from the
// stylesheet that names it. A stylesheet on another site, the page's own picture and a url() in a comment stay as
// written, and the file on disk is not touched.
func TestStandaloneHTMLPutsLinkedStylesheetsInside(t *testing.T) {
	root := t.TempDir()
	page := `<!doctype html><html><head><link rel="stylesheet" href="board.css">` +
		`<link rel=stylesheet href="print.css" media="print"><link rel="stylesheet" href="https://cdn.example/x.css">` +
		`</head><body><img src="shot.png"><h1>Board</h1></body></html>`
	writeTestFiles(t, root, map[string]string{
		"boards/board.html":     page,
		"boards/board.css":      "@charset \"utf-8\";\n@import \"../kit/base.css\" screen;\n.card { background: url(dot.svg#a); }",
		"boards/print.css":      "h1 { color: black } .x::after { content: '</style>' }",
		"boards/dot.svg":        "<svg/>",
		"kit/base.css":          "/* url(nothing.png) */ @font-face { src: url('fonts/inter.woff2?v=2') } body { color: red }",
		"kit/fonts/inter.woff2": "FONT",
	})
	got, problems := standaloneOf(t, root, "boards/board.html")
	if len(problems) != 0 {
		t.Fatalf("problems = %q", problems)
	}
	for _, want := range []string{
		"<style>\n@media screen {\n/* url(nothing.png) */ @font-face { src: url(\"data:font/woff2;base64," +
			base64.StdEncoding.EncodeToString([]byte("FONT")) + "\") } body { color: red }\n}\n.card { background: url(\"data:image/svg+xml;base64," +
			base64.StdEncoding.EncodeToString([]byte("<svg/>")) + "#a\"); }</style>",
		`<style media="print">h1 { color: black } .x::after { content: '<\/style>' }</style>`,
		`<link rel="stylesheet" href="https://cdn.example/x.css">`,
		`<img src="shot.png">`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("standalone page lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, `href="board.css"`) || strings.Contains(got, "@charset") {
		t.Errorf("standalone page still links its stylesheet:\n%s", got)
	}
	if on, _ := os.ReadFile(filepath.Join(root, "boards/board.html")); string(on) != page {
		t.Errorf("the page on disk changed: %s", on)
	}
}

// What cannot be put in is named, and left linked as written: a stylesheet that is not there, one outside the scope
// the page itself is read in, and one a <base> on another site points elsewhere.
func TestStandaloneHTMLNamesWhatItCannotPutIn(t *testing.T) {
	outside := t.TempDir()
	writeTestFiles(t, outside, map[string]string{"private.css": "body{}"})
	root := t.TempDir()
	rel, err := filepath.Rel(root, filepath.Join(outside, "private.css"))
	if err != nil {
		t.Fatal(err)
	}
	writeTestFiles(t, root, map[string]string{
		"a.html":     `<link rel="stylesheet" href="gone.css"><link rel="stylesheet" href="` + rel + `">`,
		"based.html": `<base href="https://example.com/"><link rel="stylesheet" href="board.css">`,
		"board.css":  "body{}",
		"plain.html": `<p>no styles</p>`,
	})
	got, problems := standaloneOf(t, root, "a.html")
	if got != "" {
		t.Errorf("a page with nothing put in was rewritten:\n%s", got)
	}
	if len(problems) != 2 || problems[0] != "`gone.css` does not exist" || !strings.HasPrefix(problems[1], "`"+rel+"` is outside") {
		t.Errorf("problems = %q", problems)
	}
	for _, name := range []string{"based.html", "plain.html"} {
		if got, problems := standaloneOf(t, root, name); got != "" || len(problems) != 0 {
			t.Errorf("%s: got %q, problems %q", name, got, problems)
		}
	}
}

// Through the shared reply flush: the page is uploaded under its own name with its stylesheet inside, the same bytes
// keep their id when the reply is linked again, and what could not be put in reaches the agent's next turn without
// queueing a turn of its own. Codex's early pass leaves the page to the flush.
func TestReplyLinkedHTMLIsUploadedStandalone(t *testing.T) {
	dir := t.TempDir()
	writeTestFiles(t, dir, map[string]string{
		"board.html": `<link rel="stylesheet" href="board.css"><link rel="stylesheet" href="kit.css"><h1>Board</h1>`,
		"board.css":  "h1 { color: red }",
	})
	text := "The board: [board.html](board.html)"
	if got := rewriteLocalMarkdownImagesWithUploader(context.Background(), text, []string{dir},
		func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
			t.Fatalf("Codex's early pass uploaded %s", path)
			return "", nil
		}); got != text {
		t.Errorf("early pass rewrote %q", got)
	}

	memo := newReplyAttachmentIDs()
	var sent []string
	upload := func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
		key := replyFileVersion(file, path)
		if id, ok := memo.ids[key]; ok {
			return id, nil
		}
		data, _ := io.ReadAll(file)
		sent = append(sent, filepath.Base(path)+"="+string(data))
		memo.ids[key] = "att-board"
		return "att-board", nil
	}
	for range 2 {
		got, _, _ := rewriteLocalMarkdownLinks(context.Background(), text, []string{dir}, upload, nil,
			func(link string, problems []string) {
				memo.rememberUnstyled([]string{"`" + link + "`: " + strings.Join(problems, "; ")})
			})
		if want := `The board: [board.html](orbit-attachment:att-board "board.html")`; got != want {
			t.Fatalf("text = %q, want %q", got, want)
		}
	}
	if len(sent) != 1 || sent[0] != `board.html=<style>h1 { color: red }</style><link rel="stylesheet" href="kit.css"><h1>Board</h1>` {
		t.Fatalf("uploads = %q", sent)
	}
	if note := memo.selfFix("turn-1"); note != "" {
		t.Errorf("a missing stylesheet queued a turn: %q", note)
	}
	note := memo.takeCorrection()
	if !strings.Contains(note, "`board.html`: `kit.css` does not exist") || !strings.Contains(note, "<style>") {
		t.Errorf("correction = %q", note)
	}
	if again := memo.takeCorrection(); again != "" {
		t.Errorf("the correction was given twice: %q", again)
	}
}
