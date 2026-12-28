package main

import (
	"encoding/base64"
	"encoding/hex"
	"io"
	"net/url"
	"sort"
	"strings"
)

// Streaming exact-value secret redactor for hosted service logs (docs/cloud-services-design.md §3.4).
//
// For each non-empty secret value, secretMatcher compiles a prefix trie over its raw form and its
// standard encodings (base64 padded/unpadded, base64url padded/unpadded, lowercase/uppercase hex,
// and URL percent-encoded variants). Each output stream (stdout and stderr) wraps its destination
// in its own streamRedactor so writes from different streams never interleave inside a pending
// prefix window.
//
// Leftmost-longest semantics:
//   - Bytes that cannot begin any pattern are emitted immediately (zero holdback on ordinary logs).
//   - When the end of a write lands inside a valid prefix of a longer pattern, only that suffix is
//     held back until the next Write or Flush determines whether the pattern completes.
//   - Because held-back bytes are always a proper prefix of a pattern in the trie, pending memory
//     is strictly bounded by maxPatternLen - 1.

var redactionReplacement = []byte("[REDACTED]")

type trieEdge struct {
	b    byte
	next int32
}

type trieNode struct {
	edges    []trieEdge
	terminal bool
}

// secretMatcher is an immutable prefix trie safe for concurrent use by any number of streamRedactors.
type secretMatcher struct {
	empty     bool
	firstByte [256]int32
	nodes     []trieNode
	maxLen    int
}

func newSecretMatcher(secrets map[string]string) *secretMatcher {
	m := &secretMatcher{empty: true}
	for i := range m.firstByte {
		m.firstByte[i] = -1
	}
	if len(secrets) == 0 {
		return m
	}

	seen := map[string]struct{}{}
	var patterns [][]byte
	for _, val := range secrets {
		if val == "" {
			continue
		}
		for _, variant := range secretVariants(val) {
			if len(variant) == 0 {
				continue
			}
			key := string(variant)
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			patterns = append(patterns, variant)
			if len(variant) > m.maxLen {
				m.maxLen = len(variant)
			}
		}
	}
	if len(patterns) == 0 {
		return m
	}

	m.empty = false
	m.nodes = make([]trieNode, 1, len(patterns)*4) // node 0 is the root
	for _, pat := range patterns {
		m.insert(pat)
	}
	for i := range m.nodes {
		edges := m.nodes[i].edges
		if len(edges) > 1 {
			sort.Slice(edges, func(a, b int) bool { return edges[a].b < edges[b].b })
		}
	}
	for _, e := range m.nodes[0].edges {
		m.firstByte[e.b] = e.next
	}
	return m
}

func (m *secretMatcher) insert(pat []byte) {
	node := int32(0)
	for _, b := range pat {
		next := int32(-1)
		for _, e := range m.nodes[node].edges {
			if e.b == b {
				next = e.next
				break
			}
		}
		if next < 0 {
			next = int32(len(m.nodes))
			m.nodes = append(m.nodes, trieNode{})
			m.nodes[node].edges = append(m.nodes[node].edges, trieEdge{b: b, next: next})
		}
		node = next
	}
	m.nodes[node].terminal = true
}

func (m *secretMatcher) nextChild(node int32, b byte) int32 {
	edges := m.nodes[node].edges
	if len(edges) <= 8 {
		for _, e := range edges {
			if e.b == b {
				return e.next
			}
		}
		return -1
	}
	lo, hi := 0, len(edges)-1
	for lo <= hi {
		mid := int(uint(lo+hi) >> 1)
		eb := edges[mid].b
		if eb == b {
			return edges[mid].next
		}
		if eb < b {
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	return -1
}

// secretVariants returns every encoded form of a secret value that the redactor must scrub:
// raw, standard base64 (padded and unpadded), base64url (padded and unpadded), hex (lower and upper),
// and URL-encoded forms (QueryEscape, RFC 3986 unreserved, PathEscape, encodeURIComponent, and full
// percent-encoding, each with both uppercase and lowercase percent hex digits).
func secretVariants(secret string) [][]byte {
	raw := []byte(secret)
	out := make([][]byte, 0, 18)
	add := func(s string) {
		if s != "" {
			out = append(out, []byte(s))
		}
	}

	// Raw exact bytes.
	add(secret)

	// Standard base64 (padded & unpadded).
	add(base64.StdEncoding.EncodeToString(raw))
	add(base64.RawStdEncoding.EncodeToString(raw))

	// URL-safe base64 (padded & unpadded).
	add(base64.URLEncoding.EncodeToString(raw))
	add(base64.RawURLEncoding.EncodeToString(raw))

	// Hex (lowercase & uppercase).
	hexLower := hex.EncodeToString(raw)
	add(hexLower)
	add(strings.ToUpper(hexLower))

	// URL-encoded forms: QueryEscape (+ for space), PathEscape, RFC 3986 strict (%20 for space),
	// JS encodeURIComponent, and full percent-encoding; both uppercase (%2F) and lowercase (%2f).
	addPercentForms := func(encoded string) {
		add(encoded)
		add(lowercasePercentHex(encoded))
	}
	addPercentForms(url.QueryEscape(secret))
	addPercentForms(url.PathEscape(secret))
	addPercentForms(percentEncode(raw, isRFC3986Unreserved))
	addPercentForms(percentEncode(raw, isEncodeURIComponentSafe))
	addPercentForms(percentEncode(raw, func(byte) bool { return false }))

	return out
}

func isRFC3986Unreserved(b byte) bool {
	return (b >= 'A' && b <= 'Z') ||
		(b >= 'a' && b <= 'z') ||
		(b >= '0' && b <= '9') ||
		b == '-' || b == '_' || b == '.' || b == '~'
}

func isEncodeURIComponentSafe(b byte) bool {
	if isRFC3986Unreserved(b) {
		return true
	}
	switch b {
	case '!', '\'', '(', ')', '*':
		return true
	}
	return false
}

const upperHex = "0123456789ABCDEF"

func percentEncode(raw []byte, unreserved func(byte) bool) string {
	var b strings.Builder
	b.Grow(len(raw) * 3)
	for _, c := range raw {
		if unreserved(c) {
			b.WriteByte(c)
		} else {
			b.WriteByte('%')
			b.WriteByte(upperHex[c>>4])
			b.WriteByte(upperHex[c&0x0f])
		}
	}
	return b.String()
}

// lowercasePercentHex converts only the two hex digits after each '%' to lowercase,
// leaving literal unescaped characters in their original case.
func lowercasePercentHex(s string) string {
	if !strings.ContainsRune(s, '%') {
		return s
	}
	b := []byte(s)
	for i := 0; i+2 < len(b); i++ {
		if b[i] == '%' {
			b[i+1] = lowerASCIIHex(b[i+1])
			b[i+2] = lowerASCIIHex(b[i+2])
			i += 2
		}
	}
	return string(b)
}

func lowerASCIIHex(c byte) byte {
	if c >= 'A' && c <= 'F' {
		return c + ('a' - 'A')
	}
	return c
}

// streamRedactor wraps dst and redacts every match from matcher across arbitrary Write boundaries.
// Call Flush when the input stream reaches EOF to emit or redact any held-back prefix bytes.
type streamRedactor struct {
	matcher *secretMatcher
	dst     io.Writer
	pending []byte
	scratch []byte
}

func newStreamRedactor(matcher *secretMatcher, dst io.Writer) *streamRedactor {
	return &streamRedactor{matcher: matcher, dst: dst}
}

func (r *streamRedactor) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if r.matcher == nil || r.matcher.empty {
		return r.dst.Write(p)
	}
	r.pending = append(r.pending, p...)
	if err := r.drain(false); err != nil {
		return len(p), err
	}
	return len(p), nil
}

func (r *streamRedactor) Flush() error {
	if r.matcher == nil || r.matcher.empty || len(r.pending) == 0 {
		return nil
	}
	return r.drain(true)
}

func (r *streamRedactor) drain(eof bool) error {
	buf := r.pending
	if len(buf) == 0 {
		return nil
	}
	out := r.scratch[:0]
	m := r.matcher

	i := 0
	emitStart := 0
	for i < len(buf) {
		node := m.firstByte[buf[i]]
		if node < 0 {
			i++
			continue
		}
		j := i + 1
		longestEnd := -1
		if m.nodes[node].terminal {
			longestEnd = j
		}
		for j < len(buf) {
			next := m.nextChild(node, buf[j])
			if next < 0 {
				break
			}
			node = next
			j++
			if m.nodes[node].terminal {
				longestEnd = j
			}
		}
		if j == len(buf) && !eof && len(m.nodes[node].edges) > 0 {
			// Reached the end of buf while still on a proper prefix of a longer pattern:
			// emit everything before i and retain buf[i:] for the next write or Flush.
			if i > emitStart {
				out = append(out, buf[emitStart:i]...)
			}
			n := copy(r.pending, buf[i:])
			r.pending = r.pending[:n]
			r.scratch = out[:0]
			if len(out) > 0 {
				_, err := r.dst.Write(out)
				return err
			}
			return nil
		}
		if longestEnd != -1 {
			if i > emitStart {
				out = append(out, buf[emitStart:i]...)
			}
			out = append(out, redactionReplacement...)
			i = longestEnd
			emitStart = i
			continue
		}
		i++
	}

	if emitStart < len(buf) {
		out = append(out, buf[emitStart:]...)
	}
	r.pending = r.pending[:0]
	r.scratch = out[:0]
	if len(out) > 0 {
		_, err := r.dst.Write(out)
		return err
	}
	return nil
}
