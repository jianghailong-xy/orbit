package main

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"testing"
)

func redactAll(m *secretMatcher, input string, chunkSize int) string {
	var out bytes.Buffer
	r := newStreamRedactor(m, &out)
	b := []byte(input)
	if chunkSize <= 0 {
		_, _ = r.Write(b)
	} else {
		for len(b) > 0 {
			n := chunkSize
			if n > len(b) {
				n = len(b)
			}
			_, _ = r.Write(b[:n])
			b = b[n:]
		}
	}
	_ = r.Flush()
	return out.String()
}

func TestRedactorCoversEveryEncodingAcrossEverySplitBoundary(t *testing.T) {
	// Chosen so:
	// - std base64 contains '+' and '/' (differs from base64url '-' and '_') and '=' padding
	// - raw contains spaces, '/', '+', '=', '&', '!' so QueryEscape, PathEscape, RFC 3986,
	//   and encodeURIComponent all produce distinct encodings
	// - hex contains letters a-f so lowercase and uppercase hex differ
	secret := "s3cr?t/+\xff\xfe val=1&2!~"
	m := newSecretMatcher(map[string]string{
		"API_TOKEN": secret,
	})

	stdB64 := base64.StdEncoding.EncodeToString([]byte(secret))
	rawStdB64 := base64.RawStdEncoding.EncodeToString([]byte(secret))
	urlB64 := base64.URLEncoding.EncodeToString([]byte(secret))
	rawURLB64 := base64.RawURLEncoding.EncodeToString([]byte(secret))
	if stdB64 == urlB64 || stdB64 == rawStdB64 {
		t.Fatalf("test fixture must produce distinct base64 variants: std=%q rawStd=%q url=%q", stdB64, rawStdB64, urlB64)
	}
	hexLower := hex.EncodeToString([]byte(secret))
	hexUpper := strings.ToUpper(hexLower)
	if hexLower == hexUpper {
		t.Fatalf("test fixture must produce distinct hex case variants")
	}

	queryEsc := url.QueryEscape(secret)
	queryEscLower := lowercasePercentHex(queryEsc)
	pathEsc := url.PathEscape(secret)
	pathEscLower := lowercasePercentHex(pathEsc)
	rfc3986Esc := percentEncode([]byte(secret), isRFC3986Unreserved)
	rfc3986EscLower := lowercasePercentHex(rfc3986Esc)
	jsEsc := percentEncode([]byte(secret), isEncodeURIComponentSafe)
	jsEscLower := lowercasePercentHex(jsEsc)
	fullEsc := percentEncode([]byte(secret), func(byte) bool { return false })
	fullEscLower := lowercasePercentHex(fullEsc)

	cases := []struct {
		name    string
		encoded string
	}{
		{"raw", secret},
		{"base64-std-padded", stdB64},
		{"base64-std-unpadded", rawStdB64},
		{"base64url-padded", urlB64},
		{"base64url-unpadded", rawURLB64},
		{"hex-lower", hexLower},
		{"hex-upper", hexUpper},
		{"url-query-upper", queryEsc},
		{"url-query-lower", queryEscLower},
		{"url-path-upper", pathEsc},
		{"url-path-lower", pathEscLower},
		{"url-rfc3986-upper", rfc3986Esc},
		{"url-rfc3986-lower", rfc3986EscLower},
		{"url-encodeURIComponent-upper", jsEsc},
		{"url-encodeURIComponent-lower", jsEscLower},
		{"url-full-upper", fullEsc},
		{"url-full-lower", fullEscLower},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			line := "prefix:" + tc.encoded + ":suffix\n"
			want := "prefix:[REDACTED]:suffix\n"

			// Single write.
			if got := redactAll(m, line, 0); got != want {
				t.Fatalf("whole write: got %q, want %q", got, want)
			}
			// Byte-by-byte streaming.
			if got := redactAll(m, line, 1); got != want {
				t.Fatalf("byte-by-byte: got %q, want %q", got, want)
			}
			// Split at every single boundary inside the encoded value.
			for split := 1; split < len(line); split++ {
				var out bytes.Buffer
				r := newStreamRedactor(m, &out)
				_, _ = r.Write([]byte(line[:split]))
				_, _ = r.Write([]byte(line[split:]))
				_ = r.Flush()
				if got := out.String(); got != want {
					t.Fatalf("split at %d (%q | %q): got %q, want %q", split, line[:split], line[split:], got, want)
				}
			}
			// Small prime chunk sizes.
			for _, sz := range []int{2, 3, 5, 7, 13} {
				if got := redactAll(m, line, sz); got != want {
					t.Fatalf("chunk size %d: got %q, want %q", sz, got, want)
				}
			}
		})
	}
}

func TestRedactorPrefixLongestMatchAndOverlapAcrossWrites(t *testing.T) {
	m := newSecretMatcher(map[string]string{
		"S1": "secret-short",
		"S2": "secret-short-extended",
		"S3": "alpha-beta",
		"S4": "beta",
	})

	// Split right after the shorter secret when the longer secret actually follows.
	var out bytes.Buffer
	r := newStreamRedactor(m, &out)
	_, _ = r.Write([]byte("before secret-short"))
	// "before " should flush immediately; "secret-short" must be held waiting for "-extended".
	if got := out.String(); got != "before " {
		t.Fatalf("expected immediate flush of non-matching prefix, got %q", got)
	}
	_, _ = r.Write([]byte("-extended after\n"))
	if got := out.String(); got != "before [REDACTED] after\n" {
		t.Fatalf("expected longest match redaction, got %q", got)
	}

	// Same prefix, but followed by non-extending text -> shorter secret redacted cleanly.
	out.Reset()
	r = newStreamRedactor(m, &out)
	_, _ = r.Write([]byte("tok=secret-short"))
	_, _ = r.Write([]byte(" next\n"))
	if got := out.String(); got != "tok=[REDACTED] next\n" {
		t.Fatalf("shorter match: got %q", got)
	}

	// Same prefix ending at EOF -> Flush redacts shorter secret.
	out.Reset()
	r = newStreamRedactor(m, &out)
	_, _ = r.Write([]byte("end=secret-short"))
	_ = r.Flush()
	if got := out.String(); got != "end=[REDACTED]" {
		t.Fatalf("EOF shorter match: got %q", got)
	}

	// Overlapping prefix "alpha-beta" vs inner "beta":
	// "alpha-bet" + "a" -> "[REDACTED]"
	out.Reset()
	r = newStreamRedactor(m, &out)
	_, _ = r.Write([]byte("alpha-bet"))
	_, _ = r.Write([]byte("a!"))
	_ = r.Flush()
	if got := out.String(); got != "[REDACTED]!" {
		t.Fatalf("overlap complete: got %q", got)
	}

	// "alpha-bet" + "a" not completed ("alpha-bet" + "z"): "alpha-" plain, "betz" plain.
	// "alpha-beta" not completed at "alpha-be" + "ta": still redacts whole "alpha-beta".
	// "alpha-bet" where "beta" is NOT yet complete, followed by "x": no match at all.
	out.Reset()
	r = newStreamRedactor(m, &out)
	_, _ = r.Write([]byte("alpha-bet"))
	_, _ = r.Write([]byte("x"))
	_ = r.Flush()
	if got := out.String(); got != "alpha-betx" {
		t.Fatalf("false alarm prefix: got %q", got)
	}

	// Inner match when outer fails: "alpha-b" vs "alpha-beta" where outer prefix "alpha-beta"
	// is tested against "alpha-b" + "eta" (matches outer) vs "xalpha-beta" vs partial outer + inner.
	m2 := newSecretMatcher(map[string]string{
		"OUTER": "abcd",
		"INNER": "bc",
	})
	for _, tc := range []struct {
		p1, p2, want string
	}{
		{"abc", "d", "[REDACTED]"},
		{"abc", "x", "a[REDACTED]x"},
		{"abc", "", "a[REDACTED]"},
	} {
		out.Reset()
		r = newStreamRedactor(m2, &out)
		_, _ = r.Write([]byte(tc.p1))
		if tc.p2 != "" {
			_, _ = r.Write([]byte(tc.p2))
		}
		_ = r.Flush()
		if got := out.String(); got != tc.want {
			t.Errorf("p1=%q p2=%q: got %q, want %q", tc.p1, tc.p2, got, tc.want)
		}
	}
}

func TestRedactorFlushesOrdinaryLinesImmediately(t *testing.T) {
	m := newSecretMatcher(map[string]string{
		"TOKEN": "super-secret-token-value-1234567890",
	})
	var out bytes.Buffer
	r := newStreamRedactor(m, &out)
	line := "listening on 127.0.0.1:8080\n"
	_, err := r.Write([]byte(line))
	if err != nil {
		t.Fatal(err)
	}
	// Must be flushed immediately without calling Flush()!
	if out.String() != line {
		t.Fatalf("ordinary line was held back: got %q, want %q", out.String(), line)
	}
}

func TestRedactorRepeatedPrefixBytesAndEmptySecrets(t *testing.T) {
	m := newSecretMatcher(map[string]string{
		"EMPTY": "",
		"REP":   "aaab",
	})
	if got := redactAll(m, "aaaaab", 1); got != "aa[REDACTED]" {
		t.Fatalf("repeated prefix: got %q, want %q", got, "aa[REDACTED]")
	}

	// Matcher with only empty secrets passes everything through untouched.
	empty := newSecretMatcher(map[string]string{"EMPTY": ""})
	if got := redactAll(empty, "hello world\n", 3); got != "hello world\n" {
		t.Fatalf("empty matcher: got %q", got)
	}
}

func TestRedactorConcurrentStreamsSharingMatcher(t *testing.T) {
	secret := "concurrent-secret-xyz/987+654="
	m := newSecretMatcher(map[string]string{"K": secret})
	b64 := base64.StdEncoding.EncodeToString([]byte(secret))
	hx := hex.EncodeToString([]byte(secret))

	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			payload := fmt.Sprintf("g=%d raw=%s b64=%s hex=%s\n", id, secret, b64, hx)
			got := redactAll(m, payload, (id%5)+1)
			want := fmt.Sprintf("g=%d raw=[REDACTED] b64=[REDACTED] hex=[REDACTED]\n", id)
			if got != want {
				t.Errorf("goroutine %d: got %q, want %q", id, got, want)
			}
		}(g)
	}
	wg.Wait()
}
