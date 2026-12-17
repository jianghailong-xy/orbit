package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

type googleProbeRecording struct {
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	ExitCode int    `json:"exit_code"`
}

func loadGoogleProbeRecording(t *testing.T, name string) googleProbeRecording {
	t.Helper()
	body, err := os.ReadFile(filepath.Join("..", "..", "docs", "evidence", "antigravity-cli-1.2.16", name))
	if err != nil {
		t.Fatal(err)
	}
	var recording googleProbeRecording
	if err := json.Unmarshal(body, &recording); err != nil {
		t.Fatal(err)
	}
	return recording
}

func TestAntigravityGoogleUsageRecordings(t *testing.T) {
	for _, name := range []string{"google-auth-print-usage.json", "google-auth-usage-after-concurrency.json"} {
		t.Run(name, func(t *testing.T) {
			recording := loadGoogleProbeRecording(t, name)
			result := parseAntigravityGoogleProbe([]byte(recording.Stdout), recording.Stderr, recording.ExitCode)
			if result.auth != authYes || result.usage == nil || result.usage.Provider != providerAntigravity {
				t.Fatalf("successful usage recording did not authenticate: %+v", result)
			}
			if len(result.usage.Buckets) != 4 {
				t.Fatalf("want four buckets, without duplicating command_result and result: %+v", result.usage.Buckets)
			}
			wantIDs := []string{"gemini-weekly", "gemini-5h", "3p-weekly", "3p-5h"}
			for i, bucket := range result.usage.Buckets {
				if bucket.ID != wantIDs[i] || bucket.RemainingFraction <= 0 || bucket.RemainingFraction > 1 || bucket.ResetTime == "" {
					t.Fatalf("bucket %d lost a recorded quota field: %+v", i, bucket)
				}
				wantWindow := "weekly"
				if i%2 == 1 {
					wantWindow = "5h"
				}
				if bucket.Window != wantWindow {
					t.Fatalf("bucket %s window = %q, want %q", bucket.ID, bucket.Window, wantWindow)
				}
			}
			if name == "google-auth-print-usage.json" && result.usage.Buckets[0].RemainingFraction != 0.9999245405197144 {
				t.Fatalf("remaining fraction was rounded or turned into utilization: %v", result.usage.Buckets[0].RemainingFraction)
			}
		})
	}
}

func TestAntigravityGoogleAuthThreeStates(t *testing.T) {
	for _, name := range []string{"google-auth-invalid-refresh.json", "google-auth-post-logout.json", "google-auth-held-stream.json"} {
		t.Run(name, func(t *testing.T) {
			recording := loadGoogleProbeRecording(t, name)
			result := parseAntigravityGoogleProbe([]byte(recording.Stdout), recording.Stderr, recording.ExitCode)
			if result.auth != authNo || result.usage != nil {
				t.Fatalf("recorded authentication failure = %+v, want no without quota", result)
			}
		})
	}
	no := loadGoogleProbeRecording(t, "google-auth-invalid-refresh.json")
	for _, test := range []struct {
		name, stdout, stderr string
		exitCode             int
	}{
		{"zero-is-not-success", "", "", 0},
		{"network-error", no.Stdout, "connection timed out", 1},
		{"generic-auth-error", no.Stdout, "authentication failed or timed out", 1},
		{"missing-second-message", no.Stdout, "authentication required", 1},
		{"wrong-exit", no.Stdout, no.Stderr, 2},
		{"already-initialized", "{\"event\":\"init\"}\n" + no.Stdout, no.Stderr, 1},
		{"unparseable", "not-json", no.Stderr, 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			if result := parseAntigravityGoogleProbe([]byte(test.stdout), test.stderr, test.exitCode); result.auth != authUnknown || result.usage != nil {
				t.Fatalf("ambiguous probe = %+v, want unknown", result)
			}
		})
	}
}

func TestAntigravityGoogleUsageReportWhitelist(t *testing.T) {
	stdout := `{"event":"command_result","command":{"name":"usage","data":{"email":"private@example.invalid","token":"private-token","groups":[{"email":"private@example.invalid","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0,"reset_time":"2026-10-04T05:00:00Z","token":"private-token"}]}]}}}` + "\n" +
		`{"event":"result","result":{"status":"SUCCESS","response":"private@example.invalid private-token"}}`
	result := parseAntigravityGoogleProbe([]byte(stdout), "", 0)
	body, err := json.Marshal(EngineHealthReport{Engine: providerAntigravity, Auth: authWord(result.auth), AuthSource: "google", PlanUsage: result.usage})
	if err != nil {
		t.Fatal(err)
	}
	for _, private := range []string{"private@example.invalid", "private-token", "email", "token", "response"} {
		if strings.Contains(string(body), private) {
			t.Fatalf("usage report retained a private/irrelevant field %q", private)
		}
	}
	if !strings.Contains(string(body), `"remainingFraction":0`) || !strings.Contains(string(body), `"resetTime":"2026-10-04T05:00:00Z"`) {
		t.Fatalf("public quota wire fields missing: %s", body)
	}
}

func TestExtractAntigravityGoogleError(t *testing.T) {
	const code = "4/0AfrIepC_SECRET_CODE_NEVER_LEAK"
	const callbackURL = "https://antigravity.google/oauth-callback?state=abc&code=" + code + "&scope=email"

	t.Run("network error from agy 1.5.27", func(t *testing.T) {
		raw := "\r\x1b[7d\x1b[11M\x1b[K\n \x1b[31mGot an error:\x1b[m token exchange failed: Post \"https://oauth2.googleapis.com/token\": dial tcp: lookup oauth2.googleapis.com on 8.8.8.8:53: connect: network is unreachable\r\n\x1b[K\n Press any key to go back."
		got := extractAntigravityGoogleError(stripANSI(raw), code)
		want := `token exchange failed: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com on 8.8.8.8:53: connect: network is unreachable`
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("wrapped lines and ESC control sequence", func(t *testing.T) {
		raw := "\x1bM Got an error: token exchange failed:\r\n  proxyconnect tcp: Bad Gateway\r\n\n Press any key to go back."
		got := extractAntigravityGoogleError(stripANSI(raw), code)
		want := "token exchange failed: proxyconnect tcp: Bad Gateway"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("refuses to echo submitted code or fragment", func(t *testing.T) {
		for _, leaked := range []string{
			"Got an error: bad code " + code + "\r\n\n Press any key to go back.",
			"Got an error: bad prefix " + code[:8] + "\r\n\n Press any key to go back.",
			"Got an error: bad suffix " + code[len(code)-8:] + "\r\n\n Press any key to go back.",
		} {
			if got := extractAntigravityGoogleError(leaked, code); got != "" {
				t.Fatalf("secret leaked in error extraction: %q", got)
			}
			if got := extractAntigravityGoogleError(leaked, callbackURL); got != "" {
				t.Fatalf("callback URL code param leaked in error extraction: %q", got)
			}
		}
	})

	t.Run("truncates overly long errors", func(t *testing.T) {
		long := "Got an error: " + strings.Repeat("x", antigravityGoogleErrorMaxLen+50) + "\r\n\n Press any key to go back."
		got := extractAntigravityGoogleError(long, code)
		if !strings.HasSuffix(got, "…") || len([]rune(got)) != antigravityGoogleErrorMaxLen+1 {
			t.Fatalf("unexpected truncation: len=%d got=%q", len([]rune(got)), got)
		}
	})

	t.Run("missing prefix returns empty", func(t *testing.T) {
		if got := extractAntigravityGoogleError("Something went wrong\r\n\n Press any key to go back.", code); got != "" {
			t.Fatalf("got %q, want empty", got)
		}
	})

	t.Run("chunked write captures full line once error page appears", func(t *testing.T) {
		o := &antigravityGoogleLoginOutput{url: "https://accounts.google.com/o/oauth2/auth?state=x"}
		if !o.protect(code) {
			t.Fatal("protect failed")
		}
		for _, chunk := range []string{
			"\r\n \x1b[31mGot an error:\x1b[m token exchange failed: ",
			`Post "https://oauth2.googleapis.com/token": Bad Gateway`,
			"\r\n\n Press any key to go back.",
		} {
			_, _ = o.Write([]byte(chunk))
		}
		if !o.left || o.refused {
			t.Fatalf("left=%v refused=%v, want left=true refused=false", o.left, o.refused)
		}
		want := `token exchange failed: Post "https://oauth2.googleapis.com/token": Bad Gateway`
		if o.errorText != want {
			t.Fatalf("errorText = %q, want %q", o.errorText, want)
		}
	})
}

// agy's errors that mean the machine did not reach Google, and ones that are Google's own answer.
func TestAgyProblemLooksNetwork(t *testing.T) {
	for problem, want := range map[string]bool{
		// A MacBook that could not reach Google, 2026-12-16.
		`Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF`: true,
		`Post "https://oauth2.googleapis.com/token": dial tcp 142.250.0.1:443: connect: connection refused`:         true,
		`Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host`:          true,
		`Post "https://oauth2.googleapis.com/token": proxyconnect tcp: dial tcp 127.0.0.1:7890: i/o timeout`:        true,
		"agy did not answer /usage in time":                                                   false,
		"Antigravity is not available in your region":                                         false,
		"Individual quota reached. Please upgrade your subscription to increase your limits.": false,
	} {
		if got := agyProblemLooksNetwork(problem); got != want {
			t.Errorf("agyProblemLooksNetwork(%q) = %v, want %v", problem, got, want)
		}
	}
}

// A failed read reports agy's first line, cut to planUsageReadErrorMax, and no buckets.
func TestAntigravityUsageReadError(t *testing.T) {
	tried := time.Date(2026, 12, 16, 12, 30, 0, 0, time.FixedZone("CST", 8*3600))
	usage := antigravityUsageReadError("  first line\nsecond line", true, tried)
	if usage.Provider != providerAntigravity || len(usage.Buckets) != 0 || usage.ReadError == nil ||
		usage.ReadError.Message != "first line" || !usage.ReadError.Network || usage.ReadError.At != "2026-12-16T04:30:00Z" {
		t.Fatalf("read error = %+v %+v", usage, usage.ReadError)
	}
	long := antigravityUsageReadError(strings.Repeat("é", planUsageReadErrorMax), false, tried).ReadError.Message
	if !strings.HasSuffix(long, "…") || len(long) > planUsageReadErrorMax+len("…") || !utf8.ValidString(long) {
		t.Fatalf("long message not cut cleanly: %d bytes", len(long))
	}
}
