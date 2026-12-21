package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPiOwnKeylessReadsWhatIsPlainlyAbsent(t *testing.T) {
	for name, tc := range map[string]struct {
		files   map[string]string
		envKey  bool
		keyless bool
	}{
		"nothing at all":           {keyless: true},
		"empty auth.json":          {files: map[string]string{"auth.json": `{}`}, keyless: true},
		"models.json, no provider": {files: map[string]string{"models.json": `{"providers":{}}`}, keyless: true},
		"a sign-in":                {files: map[string]string{"auth.json": `{"anthropic":{"type":"api_key","key":"k"}}`}},
		"a provider of its own":    {files: map[string]string{"models.json": `{"providers":{"ollama":{"baseUrl":"http://x"}}}`}},
		"an unreadable auth.json":  {files: map[string]string{"auth.json": `not json`}},
		"a key in the environment": {envKey: true},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PI_CODING_AGENT_DIR", dir)
			for _, key := range piProviderCredentialEnv {
				t.Setenv(key, "")
			}
			if tc.envKey {
				t.Setenv("OPENAI_API_KEY", "sk-1")
			}
			for file, body := range tc.files {
				if err := os.WriteFile(filepath.Join(dir, file), []byte(body), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if got := piOwnKeyless(); got != tc.keyless {
				t.Errorf("piOwnKeyless() = %v, want %v", got, tc.keyless)
			}
		})
	}
}
