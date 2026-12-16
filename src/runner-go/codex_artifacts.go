package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
)

// artifactUploader sends a file already opened and judged (localFileScope.open). path is what the reply called it, for
// its name; nothing reads it again.
type artifactUploader func(ctx context.Context, file *os.File, path, mimeType string) (string, error)

var markdownAttachmentRE = regexp.MustCompile(`(!?)\[([^\]]*)\]\((<?[^)\s]+>?)(\s+(?:"[^"]*"|'[^']*'))?\)`)

func rewriteLocalMarkdownImages(ctx context.Context, t *Transport, sessionID, text string, roots []string) string {
	return rewriteLocalMarkdownImagesWithUploader(ctx, text, roots, func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
		return t.uploadSessionAttachmentFile(ctx, sessionID, file, mimeType, filepath.Base(path))
	})
}

// replyFileScope is what a reply may link, from the roots asked for and those of them that exist. The first one asked
// for, where its relative links start, is the session's working directory, and the second is its uploads directory. Named
// under Orbit's directory, the working directory counts only when it is in this session's own checkout or uploads: a
// workspace's workDir can name any path, and what else is there is the machine's or another session's. Anywhere else it
// is the owner's project directory, which goes as any other root. When it is gone no other root takes its place: they
// stay what they are, held to their names.
func replyFileScope(asked, existing []string) localFileScope {
	workDir := existing[0]
	if workDir != absPath(asked[0]) {
		return newLocalFileScope(existing)
	}
	if !pathInsideAny(workDir, absPath(machineHome()), realPath(machineHome())) {
		return newLocalFileScope(existing[1:], workDir)
	}
	if len(asked) < 2 || !namedInSessionsOwnDirectory(workDir, asked[1]) {
		return newLocalFileScope(existing[1:])
	}
	return newLocalFileScope(existing)
}

func rewriteLocalMarkdownImagesWithUploader(ctx context.Context, text string, roots []string, upload artifactUploader) string {
	rewritten, _, _ := rewriteLocalMarkdownLinks(ctx, text, roots, upload, nil, nil)
	return rewritten
}

// rewriteLocalMarkdownLinks is rewriteLocalMarkdownImagesWithUploader, and also names, as the reply wrote them and each
// once, the links it left as written because they lead outside the session's directories (localFileOutsideTheSession),
// and the links to a local file that does not exist (missing). A relative link is looked for in each root in turn, the
// working directory first: an agent told it may link a file in its uploads directory links one it saved there by name.
// A link with a colon in it is no file this misses: `session.go:77` is a place in code, `orbit-task:…` an Orbit object.
// A file:// link is the exception, since it can only name a local file: left as written, a client drops its scheme and
// shows a broken image, and the agent would never be told.
// windowsDrivePath is whether raw is a path on a Windows drive (C:\x, C:/x): a file, whose colon is not a URL
// scheme's. Always false elsewhere.
func windowsDrivePath(raw string) bool {
	return runtime.GOOS == "windows" && filepath.VolumeName(raw) != "" && filepath.IsAbs(raw)
}

// rewriteLocalMarkdownLinks: unstyled hears, for each HTML page a link names, what that page links that could not be put inside the copy uploaded
// (standaloneHTML). Nil leaves an HTML link as written: Codex's early pass, which keeps no account of what failed,
// leaves the page to the shared reply flush, which does.
func rewriteLocalMarkdownLinks(ctx context.Context, text string, roots []string, upload artifactUploader,
	resolveDrive func(context.Context, string) (string, error), unstyled func(link string, problems []string)) (string, []string, []string) {
	if text == "" {
		return text, nil, nil
	}
	cleanRoots := cleanExistingRoots(roots)
	var scope localFileScope
	if len(cleanRoots) > 0 {
		scope = replyFileScope(roots, cleanRoots)
	}
	mounted := sync.OnceValue(driveMounted)
	driveIDs := map[string]string{}
	uploaded := map[string]string{}
	var outside, missing []string
	rewritten := markdownAttachmentRE.ReplaceAllStringFunc(text, func(match string) string {
		parts := markdownAttachmentRE.FindStringSubmatch(match)
		if len(parts) < 5 {
			return match
		}
		raw := strings.Trim(parts[3], "<>")
		if skipMarkdownAttachmentSrc(raw) {
			return match
		}
		// A file: link names a local file as surely as its path does, so it goes on as that path, to the same checks.
		src, isFileURL := fileURLPath(raw)
		if lookup, err := url.PathUnescape(src); err == nil && !strings.ContainsAny(src, "?#") {
			if _, isDrive := driveMountRelative(lookup); isDrive && mounted() {
				// Codex's early attachment pass leaves these for the shared reply flush.
				p, err := normalizeDrivePath(lookup)
				if err != nil || resolveDrive == nil {
					return match
				}
				id, seen := driveIDs[p]
				if !seen {
					id, _ = resolveDrive(ctx, p)
					driveIDs[p] = id
				}
				if id == "" {
					return match
				}
				return fmt.Sprintf("%s[%s](%s%s)", parts[1], parts[2], driveLink(id), parts[4])
			}
		}
		if len(cleanRoots) == 0 || upload == nil {
			return match
		}
		path := localMarkdownLinkTarget(src, cleanRoots)
		if path == "" {
			return match
		}
		file, info, err := scope.open(path)
		if err != nil {
			var refused *localFileRefused
			if errors.As(err, &refused) && refused.reason == localFileOutsideTheSession && !slices.Contains(outside, raw) {
				outside = append(outside, raw)
			}
			if errors.Is(err, fs.ErrNotExist) && (isFileURL || !strings.Contains(raw, ":") || windowsDrivePath(raw)) && !slices.Contains(missing, raw) {
				missing = append(missing, raw)
			}
			return match
		}
		defer file.Close()
		isImage := parts[1] == "!"
		mimeType := attachmentMimeOf(file, path)
		if isImage && !strings.HasPrefix(mimeType, "image/") {
			return match
		}
		send := file
		if isHTMLPath(path) {
			if unstyled == nil {
				return match
			}
			if uploaded[path] == "" {
				standalone, problems, err := standaloneHTML(file, info, path, scope)
				if err != nil {
					logln("could not put the stylesheets of", path, "inside it:", err)
				}
				if len(problems) > 0 {
					unstyled(raw, problems)
				}
				if standalone != nil {
					defer removeStandaloneHTML(standalone)
					send = standalone
				}
			}
		}
		id := uploaded[path]
		if id == "" {
			var err error
			id, err = upload(ctx, send, path, mimeType)
			if err != nil {
				logln("assistant attachment upload failed for", path+":", err)
				return match
			}
			uploaded[path] = id
		}
		if isImage {
			return fmt.Sprintf("![%s](orbit-attachment:%s%s)", parts[2], id, parts[4])
		}
		return fmt.Sprintf("[%s](orbit-attachment:%s %q)", parts[2], id, filepath.Base(path))
	})
	return rewritten, outside, missing
}

// codexGeneratedImagesDir is the directory Codex's image tools write into —
// CODEX_HOME/generated_images, outside both the worktree and the session's uploads dir. A reply
// linking one of those files would otherwise carry a path only the runner can read (every client
// renders it as an unreachable file), so it counts as an upload root. Empty when the home can't be
// resolved, or is named in a session's checkout or uploads, where a root would stand for that whole
// directory (sessionRoot); cleanExistingRoots drops that, and any root that doesn't exist yet.
func codexGeneratedImagesDir(env []string, cwd string) string {
	home, err := effectiveCodexHome(env, cwd)
	if err != nil {
		return ""
	}
	for _, orbit := range []string{absPath(machineHome()), realPath(machineHome())} {
		if pathInsideAny(home, filepath.Join(orbit, "worktrees"), filepath.Join(orbit, "uploads")) {
			return ""
		}
	}
	return filepath.Join(home, "generated_images")
}

// stageCodexGeneratedImage keeps a generated image in the session's own uploads directory when
// the control-plane attachment upload is temporarily unavailable. The uploads directory is both
// outside the worktree (so it cannot enter a commit) and an allowed legacy-artifact root (so the
// clients can fetch the bytes while the normal flush or artifact-request path retries the
// attachment upload.
func stageCodexGeneratedImage(path, generatedRoot, uploadRoot string) string {
	if path == "" || generatedRoot == "" || uploadRoot == "" {
		return ""
	}
	file, _, err := newLocalFileScope([]string{generatedRoot}).open(path)
	if err != nil {
		return ""
	}
	defer file.Close()
	if !strings.HasPrefix(attachmentMimeOf(file, path), "image/") {
		return ""
	}
	destination, err := saveLocalFile(filepath.Dir(uploadRoot), []string{filepath.Base(uploadRoot)}, filepath.Base(path), func(w io.Writer) error {
		_, err := io.Copy(w, file)
		return err
	})
	if err != nil {
		return ""
	}
	return destination
}

func skipMarkdownAttachmentSrc(src string) bool {
	lower := strings.ToLower(strings.TrimSpace(src))
	return lower == "" ||
		strings.HasPrefix(lower, "data:") ||
		strings.HasPrefix(lower, "http://") ||
		strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "orbit-attachment:") ||
		strings.HasPrefix(lower, "orbit-drive:") ||
		strings.HasPrefix(lower, "orbit-document:")
}

// fileURLPath is the absolute path a file: link names on this machine, still percent-encoded as the link wrote it,
// and whether the link is one: `file:///abs/path`, `file://localhost/abs/path` or `file:/abs/path`. A query or a
// fragment is no part of the file's name (`preview.html#logo` is preview.html) and is dropped, and a Windows path
// loses the slash a URL puts before its drive (`file:///C:/work/a.png` is `C:/work/a.png`). Any other link comes back
// as it is, and so does a file: link naming another host, whose file is not here to read.
func fileURLPath(src string) (string, bool) {
	const scheme = "file:"
	if len(src) < len(scheme) || !strings.EqualFold(src[:len(scheme)], scheme) {
		return src, false
	}
	rest := src[len(scheme):]
	if strings.HasPrefix(rest, "//") {
		host, path, ok := strings.Cut(rest[2:], "/")
		if !ok || (host != "" && !strings.EqualFold(host, "localhost")) {
			return src, false
		}
		rest = "/" + path
	}
	if !strings.HasPrefix(rest, "/") {
		return src, false
	}
	if at := strings.IndexAny(rest, "?#"); at >= 0 {
		rest = rest[:at]
	}
	if len(rest) >= 3 && rest[2] == ':' && (len(rest) == 3 || rest[3] == '/') &&
		(rest[1] >= 'A' && rest[1] <= 'Z' || rest[1] >= 'a' && rest[1] <= 'z') {
		rest = rest[1:]
	}
	return rest, true
}

// localMarkdownLinkTarget is the file a link names: an absolute path as it is, and a relative one under the first root
// that has it, or under the first root when none does.
func localMarkdownLinkTarget(src string, roots []string) string {
	path := localMarkdownImagePath(src, roots[0])
	if path == "" {
		return path
	}
	if _, err := os.Lstat(path); err == nil {
		return path
	}
	for _, root := range roots[1:] {
		candidate := localMarkdownImagePath(src, root)
		if _, err := os.Lstat(candidate); err == nil {
			return candidate
		}
	}
	return path
}

func localMarkdownImagePath(src, baseDir string) string {
	if strings.ContainsAny(src, "?#") {
		return ""
	}
	unescaped, err := url.PathUnescape(src)
	if err != nil {
		unescaped = src
	}
	if filepath.IsAbs(unescaped) {
		return filepath.Clean(unescaped)
	}
	return filepath.Clean(filepath.Join(baseDir, unescaped))
}

func cleanExistingRoots(roots []string) []string {
	out := make([]string, 0, len(roots))
	seen := map[string]bool{}
	for _, root := range roots {
		if root == "" {
			continue
		}
		clean, err := filepath.Abs(root)
		if err != nil {
			clean = filepath.Clean(root)
		}
		if seen[clean] {
			continue
		}
		if st, err := os.Stat(clean); err == nil && st.IsDir() {
			out = append(out, clean)
			seen[clean] = true
		}
	}
	return out
}

// attachmentMimeOf says what an opened file is: by its name, or by sniffing the handle, which moves no offset. A sniff
// never opens by path, which may mean something else by now.
func attachmentMimeOf(file *os.File, name string) string {
	if typ := mime.TypeByExtension(strings.ToLower(filepath.Ext(name))); typ != "" {
		return typ
	}
	buf := make([]byte, 512)
	n, _ := file.ReadAt(buf, 0)
	if n == 0 {
		return "application/octet-stream"
	}
	return http.DetectContentType(buf[:n])
}
