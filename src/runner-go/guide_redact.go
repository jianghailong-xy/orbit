package main

import (
	"net/netip"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

// What a guide check's output loses before it leaves this machine (docs/guide-in-ask-design.md §4.4, §6; board
// docs/mocks/guide-in-ask 02 ③: "Paths, names and keys removed on build-box"). The output goes to the Orbit server,
// which shows it to the person and, once they agree, to the model that server uses. So it is redacted here, by the
// runner, and the server stores only an answer that says so (guideRedactionV1).
//
// Three things are removed:
//
//   - keys: a value after a name that says it is one (API_KEY=, "password":, Bearer), a token in a form a provider
//     issues, a URL's user and password, and any long opaque string;
//   - paths: every path and URL is cut down to the folder and file names in guidePathWords, which name a system
//     directory, an engine's own configuration or a program Orbit runs. Any other name is the person's — a home
//     directory, a repository, a source file — and a run of them reads [path];
//   - names: this machine's user and host name, the folder names of its workspaces, e-mail addresses and network
//     addresses.
//
// It removes too much rather than too little: a line that reads oddly is a worse answer, a line that names the
// person's code is a leak.
const guideRedactionV1 = "guide-redact/v1"

// The longest line a check answers with, in characters, applied after redaction so a key cut in half cannot slip
// past its pattern.
const guideProbeLineChars = 300

const (
	guideKeyMark   = "[key]"
	guidePathMark  = "[path]"
	guideNameMark  = "[name]"
	guideEmailMark = "[email]"
	guideIPMark    = "[ip]"
)

// Stand-ins for an IPv6 address while the other passes run, so that a path or a git address with one in it is still
// read as one. No text brings its own: guideControlChars has removed them.
const (
	guideIPv6Removed = "\x01" // becomes guideIPMark
	guideIPv6Any     = "\x02" // the "::" of "::/0", which would otherwise read as a colon and the path /0
)

// guidePathWords are the folder and file names a redacted path keeps: system directories, the engines' and Orbit's own
// configuration, and the programs the runner starts. Compared without case.
var guidePathWords = func() map[string]bool {
	words := map[string]bool{}
	for _, word := range strings.Fields(`
		bin sbin usr local lib lib64 libexec opt etc var tmp log logs run dev proc sys private share snap
		library launchagents homebrew cellar node_modules .bin npm node nodejs npx
		.orbit worktrees runs engines runner.log
		.claude .codex .gemini .cursor .kimi .pi .opencode .config .local .cache .npm .nvm .ssh .git .gitconfig
		settings.json settings.local.json config.json config.toml auth.json credentials.json .credentials.json
		claude codex orbit git bash sh zsh agy kimi opencode cursor-agent pi gemini
		@anthropic-ai claude-code @openai`) {
		words[word] = true
	}
	return words
}()

// Account names that say nothing about who uses the machine, left in the text so a log about "the runner" still reads.
var guideGenericNames = map[string]bool{
	"root": true, "admin": true, "administrator": true, "ubuntu": true, "user": true, "runner": true,
	"orbit": true, "nobody": true, "daemon": true, "localhost": true, "ec2-user": true,
}

var (
	guideControlChars = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]`)
	// scheme://user:password@host
	guideURLUserinfo = regexp.MustCompile(`([A-Za-z][A-Za-z0-9+.-]*://)[^\s/@"'<>]+@`)
	// NAME=value, "name": "value", name: value — where the name says the value is a secret.
	guideNamedKey = regexp.MustCompile(
		`(?i)\b([A-Za-z0-9_.-]*(?:api[_-]?key|access[_-]?key|private[_-]?key|token|secret|password|passwd|credential|authorization)[A-Za-z0-9_-]*["']?)(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)`)
	guideBearer = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}`)
	// Tokens in the forms their issuers give them: Anthropic, OpenAI and Stripe (sk-, pk-, rk-), GitHub, Slack, AWS,
	// Google, Orbit's own, and a JSON Web Token.
	guideIssuedKey = regexp.MustCompile(
		`\b(?:(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}` +
			`|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|orbit_[a-z]+_[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})`)
	guidePlainWord = regexp.MustCompile(`^[A-Za-z]?[a-z]+$`)
	guidePEM       = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----.*`)
	// In one pass, leftmost first: a URL, a git address (user@host:path), an e-mail address, a Windows path, and a Unix
	// path after a character a path can follow.
	guideLocation = regexp.MustCompile(
		`[A-Za-z][A-Za-z0-9+.-]*://[^\s"'<>]+` +
			`|[A-Za-z0-9._-]+@(?:[A-Za-z0-9.-]+|\x01):[^\s"'<>]+` +
			`|[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+|\x01)` +
			`|\b[A-Za-z]:\\[^\s"'<>|]*` +
			`|\\\\[^\s"'<>|]+` +
			`|(?:^|[\s"'=(\[:,\x01])~?/[^\s"'()\[\]<>|,;]*`)
	guideURL     = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9+.-]*://)([^/\s?#]*)(.*)$`)
	guideHexKey  = regexp.MustCompile(`\b[A-Fa-f0-9]{32,}\b`)
	guideLongKey = regexp.MustCompile(`[A-Za-z0-9+/_=-]{40,}`)
	guideIPv4    = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	// A run of word characters, dots and colons that may hold an IPv6 address, then a zone (%en0, or %25en0 in a URL)
	// and a prefix length. guideIPv6Spans says what in the run is an address.
	guideIPv6Run = regexp.MustCompile(
		`([0-9A-Za-z_.:]*:[0-9A-Za-z_.:]*)(%[\p{L}\p{N}_%~-]+(?:\.[\p{L}\p{N}_%~-]+)*)?(/\d{1,3}\b)?`)
	guideAnyPort = regexp.MustCompile(`^:::\d{1,5}$`) // netstat's [::]:8080
)

// The longest an IPv6 address is written, without its zone: six groups and an IPv4 address.
const guideIPv6Chars = 45

// guideRedactor redacts one collection's text. Its names are this machine's own: who runs the runner, what the machine
// is called, and what its workspaces' folders are called.
type guideRedactor struct {
	names *regexp.Regexp
}

// newGuideRedactor takes the names to remove wherever they stand as a word. A name shorter than three characters, or
// one every machine has (guideGenericNames), is not a name the text could be told by and would cut ordinary words.
func newGuideRedactor(names ...string) *guideRedactor {
	seen := map[string]bool{}
	var words []string
	for _, name := range names {
		name = strings.ToLower(strings.TrimSpace(name))
		if utf8.RuneCountInString(name) < 3 || guideGenericNames[name] || seen[name] {
			continue
		}
		seen[name] = true
		words = append(words, regexp.QuoteMeta(name))
	}
	if len(words) == 0 {
		return &guideRedactor{}
	}
	// Longest first, so "mia-macbook" is taken whole before "mia".
	sort.Slice(words, func(i, j int) bool { return len(words[i]) > len(words[j]) })
	return &guideRedactor{names: regexp.MustCompile(`(?i)(^|[^A-Za-z0-9])(?:` + strings.Join(words, "|") + `)($|[^A-Za-z0-9])`)}
}

// text is s with its keys, paths and names removed, on one line, at most guideProbeLineChars long.
func (r *guideRedactor) text(s string) string {
	s = guideControlChars.ReplaceAllString(s, " ")
	s = strings.ReplaceAll(s, "\n", " ")
	// Before every other pass: a name (a folder called "cafe"), a path (the /64 of "2001:db8::/64") or a key would
	// take a piece of an address and leave the rest in a form that no longer reads as one.
	s = redactGuideIPv6(s)
	s = guidePEM.ReplaceAllString(s, guideKeyMark)
	s = guideURLUserinfo.ReplaceAllString(s, "${1}"+guideKeyMark+"@")
	// Before the named values: "Authorization: Bearer <key>" would otherwise lose the word and keep the key.
	s = guideBearer.ReplaceAllStringFunc(s, func(found string) string {
		parts := strings.Fields(found)
		// "basic configuration" and "Bearer Token" are words, not a header.
		if len(parts) == 2 && guidePlainWord.MatchString(parts[1]) {
			return found
		}
		return parts[0] + " " + guideKeyMark
	})
	s = guideNamedKey.ReplaceAllString(s, "${1}${2}"+guideKeyMark)
	s = guideIssuedKey.ReplaceAllString(s, guideKeyMark)
	s = guideLocation.ReplaceAllStringFunc(s, redactGuideLocation)
	s = guideHexKey.ReplaceAllString(s, guideKeyMark)
	s = guideLongKey.ReplaceAllStringFunc(s, func(found string) string {
		if looksOpaque(found) {
			return guideKeyMark
		}
		return found
	})
	if r.names != nil {
		// Twice: two names with one character between them share it, and one pass takes only the first.
		for i := 0; i < 2; i++ {
			s = r.names.ReplaceAllString(s, "${1}"+guideNameMark+"${2}")
		}
	}
	s = guideIPv4.ReplaceAllStringFunc(s, func(found string) string {
		if strings.HasPrefix(found, "127.") || found == "0.0.0.0" {
			return found
		}
		return guideIPMark
	})
	s = strings.NewReplacer(guideIPv6Removed, guideIPMark, guideIPv6Any, "::").Replace(s)
	if utf8.RuneCountInString(s) > guideProbeLineChars {
		s = string([]rune(s)[:guideProbeLineChars]) + "…"
	}
	return strings.TrimSpace(s)
}

// redactGuideIPv6 puts guideIPv6Removed in the place of every IPv6 address, with its zone, its prefix length and the
// brackets around it. Loopback and unspecified stay, as 127.0.0.1 and 0.0.0.0 do.
func redactGuideIPv6(s string) string {
	var out strings.Builder
	done := 0
	for _, m := range guideIPv6Run.FindAllStringSubmatchIndex(s, -1) {
		run := s[m[2]:m[3]]
		if guideAnyPort.MatchString(run) {
			continue
		}
		for _, span := range guideIPv6Spans(run) {
			from, to := m[2]+span[0], m[2]+span[1]
			zone := false
			if to == m[3] { // the zone and the prefix length belong to an address that ends the run
				zone, to = m[4] >= 0, m[1]
			}
			if !zone && guideIPv6Local(run[span[0]:span[1]]) {
				if strings.HasPrefix(s[from:to], "::/") && (to == len(s) || !strings.ContainsRune("/.-", rune(s[to]))) {
					out.WriteString(s[done:from] + guideIPv6Any)
					done = from + len("::")
				}
				continue
			}
			if from > done && s[from-1] == '[' && to < len(s) && s[to] == ']' {
				from, to = from-1, to+1
			}
			out.WriteString(s[done:from] + guideIPv6Removed)
			done = to
		}
	}
	return out.String() + s[done:]
}

// guideIPv6Spans is where run holds IPv6 addresses. One may follow a label or a line number ("peer:2001:db8::1") and be
// followed by a port or a full stop, so every piece between separators is tried, and pieces that overlap are one span:
// which of them is the address cannot be told. A piece never starts or ends inside a word, so "std::cafe" holds none;
// "dead::beef" is an address as much as a name, and is taken. An underscore ends a word only for a piece with a digit
// in it: "peer_fe80::1", not "read_fd::add_ref".
func guideIPv6Spans(run string) [][2]int {
	var spans [][2]int
	if strings.Count(run, ":") < 2 {
		return nil
	}
	for from := range run {
		if from > 0 && run[from-1] != ':' && run[from-1] != '_' {
			continue
		}
		for to := min(len(run), from+guideIPv6Chars); to > from; to-- {
			if to < len(run) && !strings.ContainsRune(":._", rune(run[to])) {
				continue
			}
			piece := run[from:to]
			if (from > 0 && run[from-1] == '_' || to < len(run) && run[to] == '_') && !strings.ContainsAny(piece, "0123456789") {
				continue
			}
			if addr, err := netip.ParseAddr(piece); err != nil || !addr.Is6() {
				continue
			}
			if last := len(spans) - 1; last >= 0 && from < spans[last][1] {
				spans[last][1] = max(spans[last][1], to)
			} else {
				spans = append(spans, [2]int{from, to})
			}
			break
		}
	}
	return spans
}

// guideIPv6Local is whether an address says nothing about a network: ::1, ::, and 127.0.0.1 or 0.0.0.0 mapped to IPv6.
func guideIPv6Local(address string) bool {
	addr, err := netip.ParseAddr(address)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	return addr.IsLoopback() || addr.IsUnspecified()
}

// looksOpaque is whether a long run of key characters reads as a key rather than as words: it mixes digits with both
// cases, as an encoded secret does and a long identifier or a dashed phrase does not.
func looksOpaque(s string) bool {
	var digit, upper, lower bool
	for _, c := range s {
		switch {
		case c >= '0' && c <= '9':
			digit = true
		case c >= 'A' && c <= 'Z':
			upper = true
		case c >= 'a' && c <= 'z':
			lower = true
		}
	}
	return digit && upper && lower
}

// redactGuideLocation redacts one match of guideLocation.
func redactGuideLocation(found string) string {
	// What ends a sentence is not part of the address or the path.
	trimmed := strings.TrimRight(found, ":.,;")
	tail := found[len(trimmed):]
	found = trimmed
	if url := guideURL.FindStringSubmatch(found); url != nil {
		// The scheme and the host say what was being reached; the rest names what was asked for there.
		if url[3] == "" || url[3] == "/" {
			return found + tail
		}
		return url[1] + url[2] + "/" + guidePathMark + tail
	}
	if at := strings.Index(found, "@"); at > 0 && !strings.ContainsAny(found[:at], `/\`) {
		if strings.Contains(found[at:], ":") {
			return guideEmailMark + ":" + guidePathMark + tail // a git address: user@host:owner/repository
		}
		return guideEmailMark + tail
	}
	// A Unix path is matched with the character before it, which stays.
	lead := ""
	if found == "" {
		return tail
	}
	if c := found[0]; c != '/' && c != '~' && c != '\\' && !(len(found) > 1 && found[1] == ':') {
		lead, found = found[:1], found[1:]
	}
	return lead + redactGuidePath(found) + tail
}

// redactGuidePath keeps a path's known folder and file names and replaces every run of other names with [path].
func redactGuidePath(path string) string {
	separator := "/"
	if strings.Contains(path, `\`) {
		separator = `\`
	}
	var out []string
	unknown := false
	for i, part := range strings.Split(path, separator) {
		switch {
		case part == "":
			if i == 0 {
				out = append(out, "") // a leading separator
			}
		case part == "~" && i == 0, guidePathWords[strings.ToLower(part)]:
			out = append(out, part)
			unknown = false
		default:
			if !unknown {
				// A path that starts with the person's names starts with the mark, with no separator before it.
				if len(out) == 1 && out[0] == "" {
					out = out[:0]
				}
				out = append(out, guidePathMark)
			}
			unknown = true
		}
	}
	if len(out) == 1 && out[0] == "" {
		return separator
	}
	return strings.Join(out, separator)
}
