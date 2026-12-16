package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// An HTML file a reply links is uploaded on its own, and every client draws it from that one upload: a stylesheet it
// links beside it (`<link rel="stylesheet" href="board.css">`, as half the design boards do) is not there to load, and
// the page shows unstyled. So the copy that is uploaded carries its stylesheets inside it, with what they import and
// the fonts and pictures they point to, and keeps the file's name. The file on disk is left as it is.
//
// Every file read for it goes through the same scope as the page itself (localFileScope.open: where it really is,
// Orbit's own directory refused, a file holding a secret refused), and nothing is fetched from the network: a link
// with a scheme, `//host` or only a fragment is left as written. Scripts and the page's own <img> are left alone: an
// inlined script runs differently, and a page that loads files from its scripts cannot be fixed by copying them in.

// What one standalone page may grow to and read, below the control plane's 25 MiB upload limit.
const (
	standaloneHTMLMaxBytes     = 20 << 20
	standaloneHTMLMaxResources = 200
	standaloneHTMLMaxDepth     = 8
)

// standaloneHTMLTempPrefix names the temporary file a standalone copy is written to (replyFileVersion).
const standaloneHTMLTempPrefix = "orbit-standalone-"

var (
	// A comment, a script (whose text is not markup), a <style> block, a <link> or a <base> tag.
	htmlStylePartsRE = regexp.MustCompile(`(?is)<!--.*?-->|<script\b.*?</script\s*>|<style\b([^>]*)>(.*?)</style\s*>|<link\b[^>]*>|<base\b[^>]*>`)
	htmlAttrRE       = regexp.MustCompile(`([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=` + "`" + `]+)))?`)
	// A comment, an @import, or a url().
	cssRefsRE = regexp.MustCompile(`(?is)/\*.*?\*/` +
		`|@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)')\s*([^;{}]*);` +
		`|url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))\s*\)`)
	cssCharsetRE  = regexp.MustCompile(`(?i)^\s*@charset\s+["']([^"']*)["']\s*;`)
	styleCloserRE = regexp.MustCompile(`(?i)</style`)
)

// standaloneFontTypes are the font types mime's table may not know.
var standaloneFontTypes = map[string]string{
	".woff2": "font/woff2",
	".woff":  "font/woff",
	".ttf":   "font/ttf",
	".otf":   "font/otf",
	".eot":   "application/vnd.ms-fontobject",
}

func isHTMLPath(path string) bool {
	ext := strings.ToLower(filepath.Ext(path))
	return ext == ".html" || ext == ".htm"
}

// standaloneHTML is the page in file with its stylesheets inside it, written to a temporary file the caller removes
// (removeStandaloneHTML), and what it links that could not be put in, as "`board.css` does not exist". The file is nil
// when the page links nothing to put in, or when the copy would be too large; then the page goes as it is.
func standaloneHTML(file *os.File, info os.FileInfo, path string, scope localFileScope) (*os.File, []string, error) {
	if info.Size() > standaloneHTMLMaxBytes {
		return nil, nil, nil
	}
	page, err := io.ReadAll(io.NewSectionReader(file, 0, info.Size()))
	if err != nil {
		return nil, nil, err
	}
	b := &standaloneBuilder{scope: scope, size: len(page)}
	out, changed := b.page(string(page), filepath.Dir(path))
	if b.tooLarge {
		return nil, []string{"the page with its stylesheets is larger than " + formatMiB(standaloneHTMLMaxBytes)}, nil
	}
	if !changed {
		return nil, b.problems, nil
	}
	tmp, err := os.CreateTemp("", standaloneHTMLTempPrefix+"*"+filepath.Ext(path))
	if err != nil {
		return nil, nil, err
	}
	if _, err = tmp.WriteString(out); err == nil {
		_, err = tmp.Seek(0, io.SeekStart)
	}
	if err != nil {
		removeStandaloneHTML(tmp)
		return nil, nil, err
	}
	return tmp, b.problems, nil
}

func removeStandaloneHTML(file *os.File) {
	file.Close()
	os.Remove(file.Name())
}

type standaloneBuilder struct {
	scope     localFileScope
	size      int
	resources int
	tooLarge  bool
	problems  []string
}

func (b *standaloneBuilder) problem(ref, why string) {
	line := "`" + ref + "` " + why
	for _, have := range b.problems {
		if have == line {
			return
		}
	}
	b.problems = append(b.problems, line)
}

// page puts the stylesheets a page links by a relative path inside it, and the files its <style> blocks point to.
// A <base> with a relative href moves where those paths start; one naming another site leaves the page as it is.
func (b *standaloneBuilder) page(page, dir string) (string, bool) {
	for _, m := range htmlStylePartsRE.FindAllStringSubmatch(page, -1) {
		if !strings.HasPrefix(strings.ToLower(m[0]), "<base") {
			continue
		}
		href, ok := htmlAttrs(m[0])["href"]
		if !ok {
			continue
		}
		href = html.UnescapeString(href)
		if !localRef(href) {
			return page, false
		}
		if !strings.HasSuffix(href, "/") {
			href = filepath.Dir(href) + "/"
		}
		dir = b.target(href, dir)
		break
	}
	changed := false
	out := htmlStylePartsRE.ReplaceAllStringFunc(page, func(tag string) string {
		lower := strings.ToLower(tag)
		switch {
		case strings.HasPrefix(lower, "<style"):
			m := htmlStylePartsRE.FindStringSubmatch(tag)
			css, did := b.css(m[2], dir, 0)
			if !did {
				return tag
			}
			changed = true
			return "<style" + m[1] + ">" + styleCloserRE.ReplaceAllString(css, `<\/style`) + "</style>"
		case strings.HasPrefix(lower, "<link"):
			attrs := htmlAttrs(tag)
			if !hasToken(attrs["rel"], "stylesheet") || hasToken(attrs["rel"], "alternate") {
				return tag
			}
			href := html.UnescapeString(attrs["href"])
			if !localRef(href) {
				return tag
			}
			css, ok := b.read(href, dir)
			if !ok {
				return tag
			}
			css, _ = b.css(css, filepath.Dir(b.target(href, dir)), 1)
			changed = true
			media := ""
			if m, ok := attrs["media"]; ok && m != "" {
				media = ` media="` + html.EscapeString(m) + `"`
			}
			return "<style" + media + ">" + styleCloserRE.ReplaceAllString(css, `<\/style`) + "</style>"
		}
		return tag
	})
	return out, changed
}

// css puts what a stylesheet imports inside it, and the files its url()s name as data: URLs, each found from dir,
// the directory of the stylesheet that names it.
func (b *standaloneBuilder) css(css, dir string, depth int) (string, bool) {
	changed := false
	out := cssRefsRE.ReplaceAllStringFunc(css, func(match string) string {
		if strings.HasPrefix(match, "/*") {
			return match
		}
		m := cssRefsRE.FindStringSubmatch(match)
		if strings.HasPrefix(strings.ToLower(match), "@import") {
			ref := firstNonEmpty(m[1], m[2], m[3], m[4], m[5])
			cond := strings.TrimSpace(m[6])
			if !localRef(ref) {
				return match
			}
			// A layer or a supports() condition has no @media to stand for it.
			if lc := strings.ToLower(cond); strings.Contains(lc, "layer") || strings.Contains(lc, "supports(") {
				b.problem(ref, "is imported with a layer or supports() condition")
				return match
			}
			if depth >= standaloneHTMLMaxDepth {
				b.problem(ref, "is imported too deeply")
				return match
			}
			inner, ok := b.read(ref, dir)
			if !ok {
				return match
			}
			inner, _ = b.css(inner, filepath.Dir(b.target(ref, dir)), depth+1)
			changed = true
			if cond != "" {
				return "@media " + cond + " {\n" + inner + "\n}"
			}
			return inner
		}
		ref := firstNonEmpty(m[7], m[8], m[9])
		if !localRef(ref) {
			return match
		}
		data, ok := b.dataURL(ref, dir)
		if !ok {
			return match
		}
		changed = true
		return `url("` + data + `")`
	})
	return out, changed
}

// read is a stylesheet's text, without the @charset a stylesheet inside a page may not have. False, with the reason
// kept, when it cannot be read or put in.
func (b *standaloneBuilder) read(ref, dir string) (string, bool) {
	data, ok := b.load(ref, dir)
	if !ok {
		return "", false
	}
	css := strings.TrimPrefix(string(data), "\ufeff")
	if m := cssCharsetRE.FindStringSubmatch(css); m != nil {
		if !strings.EqualFold(m[1], "utf-8") {
			b.problem(ref, "is not UTF-8")
			return "", false
		}
		css = css[len(m[0]):]
	}
	b.size += len(css)
	return css, true
}

func (b *standaloneBuilder) dataURL(ref, dir string) (string, bool) {
	data, ok := b.load(ref, dir)
	if !ok {
		return "", false
	}
	path := b.target(ref, dir)
	ext := strings.ToLower(filepath.Ext(path))
	typ := standaloneFontTypes[ext]
	if typ == "" {
		typ = mime.TypeByExtension(ext)
	}
	if typ == "" {
		typ = "application/octet-stream"
	}
	encoded := "data:" + strings.ReplaceAll(typ, " ", "") + ";base64," + base64.StdEncoding.EncodeToString(data)
	b.size += len(encoded)
	if b.size > standaloneHTMLMaxBytes {
		b.tooLarge = true
	}
	if _, frag, ok := strings.Cut(ref, "#"); ok {
		encoded += "#" + frag
	}
	return encoded, true
}

// load reads the file ref names through the page's scope, and counts it against what one page may take.
func (b *standaloneBuilder) load(ref, dir string) ([]byte, bool) {
	if b.tooLarge {
		return nil, false
	}
	if b.resources >= standaloneHTMLMaxResources {
		b.problem(ref, "is past the "+fmt.Sprint(standaloneHTMLMaxResources)+" files one page may take in")
		return nil, false
	}
	b.resources++
	file, info, err := b.scope.open(b.target(ref, dir))
	if err != nil {
		var refused *localFileRefused
		switch {
		case errors.Is(err, fs.ErrNotExist):
			b.problem(ref, "does not exist")
		case errors.As(err, &refused):
			b.problem(ref, "is "+refused.reason)
		default:
			b.problem(ref, "could not be read")
		}
		return nil, false
	}
	defer file.Close()
	if int64(b.size)+info.Size() > standaloneHTMLMaxBytes {
		b.tooLarge = true
		return nil, false
	}
	data, err := io.ReadAll(io.NewSectionReader(file, 0, info.Size()))
	if err != nil {
		b.problem(ref, "could not be read")
		return nil, false
	}
	return data, true
}

// target is the file a relative or absolute local ref names, its query and fragment dropped.
func (b *standaloneBuilder) target(ref, dir string) string {
	if at := strings.IndexAny(ref, "?#"); at >= 0 {
		ref = ref[:at]
	}
	if p, ok := fileURLPath(ref); ok {
		ref = p
	}
	if unescaped, err := url.PathUnescape(ref); err == nil {
		ref = unescaped
	}
	if filepath.IsAbs(ref) {
		return filepath.Clean(ref)
	}
	return filepath.Join(dir, ref)
}

// localRef reports whether a reference names a file on this machine: not empty, not only a fragment, not a URL of
// another scheme or another host.
func localRef(ref string) bool {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.HasPrefix(ref, "#") || strings.HasPrefix(ref, "//") {
		return false
	}
	if _, ok := fileURLPath(ref); ok {
		return true
	}
	if at := strings.IndexAny(ref, ":/?#"); at > 0 && ref[at] == ':' {
		return windowsDrivePath(ref)
	}
	return true
}

// htmlAttrs is a tag's attributes by lowercase name, their values as written.
func htmlAttrs(tag string) map[string]string {
	attrs := map[string]string{}
	inner := strings.TrimSuffix(strings.TrimSuffix(tag, ">"), "/")
	if sp := strings.IndexAny(inner, " \t\n\r\f"); sp >= 0 {
		inner = inner[sp:]
	} else {
		return attrs
	}
	for _, m := range htmlAttrRE.FindAllStringSubmatch(inner, -1) {
		name := strings.ToLower(m[1])
		if _, seen := attrs[name]; !seen {
			attrs[name] = firstNonEmpty(m[2], m[3], m[4])
		}
	}
	return attrs
}

func hasToken(list, token string) bool {
	for _, t := range strings.Fields(strings.ToLower(list)) {
		if t == token {
			return true
		}
	}
	return false
}
