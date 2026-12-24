package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// Canonical candidate patch digest (docs/design/parallel-landing-queue.md §1.3):
//
// Computes SHA-256 over `orbit-patch-digest:v1\n` followed by every changed file sorted
// lexicographically by UTF-8 byte order of its repo-relative path, recording
// `(path, oldMode, newMode, status, normalizedUnifiedPatch)`.
//
// Hunk header lines (`@@ -a,b +c,d @@ ...`) are normalized to literal `@@`, and non-binary
// `index <hex>..<hex>...` header lines are omitted, so pure line-number shifts and unrelated
// edits elsewhere in the same file do not change the digest. Every content line (`+`, `-`, `\`),
// file mode, add/delete/typechange status, and binary payload is hashed byte-for-byte.

const candidatePatchDigestPrefix = "orbit-patch-digest:v1\n"

type patchDigestEntry struct {
	path    string
	oldMode string
	newMode string
	status  string
}

func parseDiffTreeEntries(raw string) ([]patchDigestEntry, error) {
	if raw == "" {
		return nil, nil
	}
	fields := strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00")
	if len(fields)%2 != 0 {
		return nil, fmt.Errorf("git diff-tree answered %d fields, not pairs", len(fields))
	}
	entries := make([]patchDigestEntry, 0, len(fields)/2)
	for i := 0; i < len(fields); i += 2 {
		meta := fields[i]
		path := fields[i+1]
		if !strings.HasPrefix(meta, ":") {
			return nil, fmt.Errorf("git diff-tree answered %q where a change record belongs", clip(meta, 80))
		}
		parts := strings.Fields(meta[1:])
		if len(parts) < 5 {
			return nil, fmt.Errorf("git diff-tree metadata %q has fewer than 5 fields", clip(meta, 80))
		}
		entries = append(entries, patchDigestEntry{
			path:    path,
			oldMode: parts[0],
			newMode: parts[1],
			status:  parts[4],
		})
	}
	return entries, nil
}

// splitDiffSections splits `git diff --unified=0` output into one section per file,
// starting at lines equal to `"diff --git ..."`, ignoring lines inside `GIT binary patch` blocks.
func splitDiffSections(raw string) []string {
	if raw == "" {
		return nil
	}
	var sections []string
	var buf strings.Builder
	inBinary := false
	inSection := false

	for len(raw) > 0 {
		nl := strings.IndexByte(raw, '\n')
		var line string
		if nl >= 0 {
			line = raw[:nl+1]
			raw = raw[nl+1:]
		} else {
			line = raw
			raw = ""
		}
		trimmed := strings.TrimSuffix(line, "\n")
		if inBinary {
			if trimmed == "" {
				inBinary = false
			}
		}
		if !inBinary && strings.HasPrefix(line, "diff --git ") {
			if inSection {
				sections = append(sections, buf.String())
				buf.Reset()
			}
			inSection = true
		} else if trimmed == "GIT binary patch" {
			inBinary = true
		}
		if inSection {
			buf.WriteString(line)
		}
	}
	if inSection {
		sections = append(sections, buf.String())
	}
	return sections
}

// normalizeUnifiedPatch canonicalizes one file's `--unified=0` diff section:
//   - omits the leading `diff --git ...` line (path is hashed explicitly in the canonical header);
//   - omits header `index <hex>..<hex>...` lines before the first `@@` or `GIT binary patch`
//     (blob SHAs change when unrelated lines elsewhere in the file move on main);
//   - replaces every non-binary hunk header line (`@@ -a,b +c,d @@...`) with `@@`;
//   - preserves `GIT binary patch` payloads and every `+`/`-`/`\` content line byte-for-byte.
func normalizeUnifiedPatch(rawSection string) string {
	if rawSection == "" {
		return ""
	}
	var out strings.Builder
	inHeader := true
	inBinary := false
	firstLine := true
	raw := rawSection

	for len(raw) > 0 {
		nl := strings.IndexByte(raw, '\n')
		var line, ending string
		if nl >= 0 {
			line = raw[:nl]
			ending = "\n"
			raw = raw[nl+1:]
		} else {
			line = raw
			ending = ""
			raw = ""
		}
		if firstLine {
			firstLine = false
			if strings.HasPrefix(line, "diff --git ") {
				continue
			}
		}
		if inBinary {
			out.WriteString(line)
			out.WriteString(ending)
			continue
		}
		if inHeader {
			if strings.HasPrefix(line, "index ") {
				continue
			}
			if line == "GIT binary patch" {
				inHeader = false
				inBinary = true
				out.WriteString(line)
				out.WriteString(ending)
				continue
			}
			if strings.HasPrefix(line, "@@ ") || line == "@@" {
				inHeader = false
				out.WriteString("@@")
				out.WriteString(ending)
				continue
			}
			out.WriteString(line)
			out.WriteString(ending)
			continue
		}
		if strings.HasPrefix(line, "@@ ") || line == "@@" {
			out.WriteString("@@")
			out.WriteString(ending)
			continue
		}
		out.WriteString(line)
		out.WriteString(ending)
	}
	return out.String()
}

// computeCandidatePatchDigest returns the canonical 64-char lowercase hex SHA-256 patch digest
// between baseSha and candidateSha.
func computeCandidatePatchDigest(ctx context.Context, dir, baseSha, candidateSha string) (string, error) {
	rawTree, err := gitCtx(ctx, dir, "diff-tree", "-r", "-z", "--no-renames", "--ignore-submodules=none", baseSha, candidateSha)
	if err != nil {
		return "", err
	}
	entries, err := parseDiffTreeEntries(rawTree)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	h.Write([]byte(candidatePatchDigestPrefix))
	if len(entries) == 0 {
		return hex.EncodeToString(h.Sum(nil)), nil
	}

	rawDiff, err := gitCtx(ctx, dir, "-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--binary", "--no-renames", "--ignore-submodules=none", "--unified=0", baseSha, candidateSha)
	if err != nil {
		return "", err
	}
	sections := splitDiffSections(rawDiff)
	sectionByPath := make(map[string]string, len(entries))
	if len(sections) == len(entries) {
		for i, entry := range entries {
			sectionByPath[entry.path] = sections[i]
		}
	} else {
		for _, entry := range entries {
			perFile, perErr := gitCtx(ctx, dir, "-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--binary", "--no-renames", "--ignore-submodules=none", "--unified=0", baseSha, candidateSha, "--", entry.path)
			if perErr != nil {
				return "", perErr
			}
			sectionByPath[entry.path] = perFile
		}
	}

	slices.SortFunc(entries, func(a, b patchDigestEntry) int {
		return strings.Compare(a.path, b.path)
	})
	for _, entry := range entries {
		norm := normalizeUnifiedPatch(sectionByPath[entry.path])
		h.Write([]byte("file\x00"))
		h.Write([]byte(entry.path))
		h.Write([]byte("\x00"))
		h.Write([]byte(entry.oldMode))
		h.Write([]byte("\x00"))
		h.Write([]byte(entry.newMode))
		h.Write([]byte("\x00"))
		h.Write([]byte(entry.status))
		h.Write([]byte("\x00"))
		h.Write([]byte(strconv.Itoa(len(norm))))
		h.Write([]byte("\n"))
		h.Write([]byte(norm))
		h.Write([]byte("\n"))
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
