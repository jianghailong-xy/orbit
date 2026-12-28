package main

import (
	"os"
	"strings"
	"testing"
)

// orbitLandingScopes is this repository's own .orbit/landing-scopes.json, as the tests below and the fast-carry jobs in
// integrate_candidate_test.go land with it.
func orbitLandingScopes(t *testing.T) (string, *landingScopes) {
	t.Helper()
	raw, err := os.ReadFile("../../" + landingScopesFile)
	if err != nil {
		t.Fatal(err)
	}
	scopes, err := parseLandingScopes(string(raw))
	if err != nil {
		t.Fatalf("%s: %v", landingScopesFile, err)
	}
	return string(raw), scopes
}

// A pattern that names no file is a rule that guards nothing: a file that was renamed or removed takes its entry with it.
func TestOrbitLandingScopesNameFilesThatExist(t *testing.T) {
	t.Parallel()
	_, scopes := orbitLandingScopes(t)
	tracked := strings.Split(strings.TrimSuffix(mustGit(t, "../..", "ls-files", "-z"), "\x00"), "\x00")
	check := func(where string, globs []landingGlob) {
		for _, glob := range globs {
			found := false
			for _, path := range tracked {
				if glob.re.MatchString(path) {
					found = true
					break
				}
			}
			if !found {
				t.Errorf("%s: %q names no tracked file", where, glob.pattern)
			}
		}
	}
	check("globalInvalidators", scopes.globalInvalidators)
	for _, scope := range scopes.scopes {
		check("scope "+scope.id, append(append([]landingGlob(nil), scope.match...), scope.exclude...))
	}
}

func TestOrbitLandingScopesDecideWhatIsDisjoint(t *testing.T) {
	t.Parallel()
	_, scopes := orbitLandingScopes(t)
	const (
		orbitKit = "src/macos/OrbitKit/Sources/OrbitKit/Cards/LandingCard.swift"
		server   = "src/apiserver/src/tasks/tasks.service.ts"
		runner   = "src/runner-go/integrate.go"
		page     = "src/web/src/pages/SettingsPage.tsx"
	)
	for _, tc := range []struct {
		candidate, upstream string
		want                string
	}{
		// Nothing depends on both.
		{runner, page, ""},
		{server, page, ""},
		{server, orbitKit, ""},
		{orbitKit, "src/link-gateway/main.go", ""},
		{"docs/mocks/x/board.html", server, ""},
		{"docs/design/plan.md", server, ""},
		{"docs/design/plan.md", "docs/mocks/x/board.html", ""},
		// The same tree, and the trees whose tests read each other.
		{page, "src/web/src/components/Other.tsx", fastCarryScopeOverlap},
		{server, runner, fastCarryScopeOverlap},
		{runner, "docs/evidence/cursor-cli/usage.json", fastCarryScopeOverlap},
		{server, "docs/help/projects/landing.md", fastCarryScopeOverlap},
		{"deploy/compose/app.yml", "docs/self-hosting.md", fastCarryScopeOverlap},
		{"docs/design/plan.md", "docs/README.md", fastCarryScopeOverlap},
		// OrbitKit's tests read the web client, the boards and the evidence.
		{orbitKit, "src/macos/OrbitApp/Sources/OrbitApp/Views/Other.swift", fastCarryScopeOverlap},
		{orbitKit, "src/ios/Sources/OrbitApp.swift", fastCarryScopeOverlap},
		{orbitKit, page, fastCarryScopeOverlap},
		{orbitKit, "src/android/core/src/main/kotlin/A.kt", fastCarryScopeOverlap},
		{orbitKit, "docs/mocks/wiki/41-home-setup.html", fastCarryScopeOverlap},
		{orbitKit, "docs/evidence/antigravity-google-login/frames.json", fastCarryScopeOverlap},
		{orbitKit, "src/shared/src/enums.ts", fastCarryGlobalInvalidator},
		{orbitKit, "contracts/wiki.contract.json", fastCarryGlobalInvalidator},
		// A file another tree's test opens by name, and two files only a third tree reads together.
		{orbitKit, "src/apiserver/src/sessions/turn-cards.ts", fastCarryScopeOverlap},
		{server, "src/web/src/App.tsx", fastCarryScopeOverlap},
		{"docs/mocks/x/board.html", "src/apiserver/src/sessions/turn-cards.ts", fastCarryScopeOverlap},
		// What every check depends on.
		{server, "src/apiserver/prisma/schema.prisma", fastCarryGlobalInvalidator},
		{page, "src/apiserver/prisma/migrations/2400_x/migration.sql", fastCarryGlobalInvalidator},
		{"docs/design/plan.md", landingScopesFile, fastCarryGlobalInvalidator},
		{"docs/design/plan.md", ".orbit/checkout-exclude", fastCarryGlobalInvalidator},
		{runner, "package-lock.json", fastCarryGlobalInvalidator},
		{runner, "src/web/package.json", fastCarryGlobalInvalidator},
		{runner, "src/web/tsconfig.app.json", fastCarryGlobalInvalidator},
		{runner, "scripts/local-ci.sh", fastCarryGlobalInvalidator},
		{runner, "src/web/src/copyLanguage.test.ts", fastCarryGlobalInvalidator},
		// Two migrations, whatever their numbers.
		{"src/apiserver/prisma/migrations/2400_a/migration.sql", "src/apiserver/prisma/migrations/2401_b/migration.sql", fastCarryCollisionDir},
		// Paths nobody has said anything about.
		{runner, ".github/workflows/ci.yml", fastCarryUnmappedPath},
		{page, "README.md", fastCarryUnmappedPath},
		{page, "src/drive-mount/main.rs", fastCarryUnmappedPath},
	} {
		// Which side is the candidate never matters.
		for _, sides := range [][2]string{{tc.candidate, tc.upstream}, {tc.upstream, tc.candidate}} {
			_, _, refusal := scopes.compare([]string{sides[0]}, []string{sides[1]})
			got := ""
			if refusal != nil {
				got = refusal.Code
			}
			if got != tc.want {
				t.Errorf("candidate %s, target %s: %q (%+v), want %q", sides[0], sides[1], got, refusal, tc.want)
			}
		}
	}

	candidate, upstream, refusal := scopes.compare([]string{runner, "docs/design/plan.md"}, []string{page})
	if refusal != nil || strings.Join(candidate, ",") != "runner-go,docs-design" || strings.Join(upstream, ",") != "web" {
		t.Fatalf("scopes = %v and %v (%+v), want runner-go, docs-design and web", candidate, upstream, refusal)
	}
	// One path that overlaps decides for all of them.
	if _, _, refusal := scopes.compare([]string{runner, "docs/design/plan.md"}, []string{page, server}); refusal == nil {
		t.Fatal("a target move that touches the candidate's scope among others was called disjoint")
	}
}

func TestLandingScopesRefuseWhatTheyCannotRead(t *testing.T) {
	t.Parallel()
	const scope = `{"id":"a","match":["a/**"],"dependsOn":[]}`
	if _, err := parseLandingScopes(`{"version":1,"scopes":[` + scope + `]}`); err != nil {
		t.Fatalf("the smallest file is refused: %v", err)
	}
	for name, raw := range map[string]string{
		"empty":                     ``,
		"not JSON":                  `{"version":1,`,
		"a symlink's target":        `../elsewhere/landing-scopes.json`,
		"more after the object":     `{"version":1,"scopes":[` + scope + `]} {}`,
		"no version":                `{"scopes":[` + scope + `]}`,
		"another version":           `{"version":2,"scopes":[` + scope + `]}`,
		"no scopes":                 `{"version":1,"scopes":[]}`,
		"an unknown key":            `{"version":1,"globalInvalidator":["b/**"],"scopes":[` + scope + `]}`,
		"an unknown scope key":      `{"version":1,"scopes":[{"id":"a","match":["a/**"],"depends":["b"]}]}`,
		"an unknown scope id":       `{"version":1,"scopes":[{"id":"a","match":["a/**"],"dependsOn":["b"]}]}`,
		"a scope declared twice":    `{"version":1,"scopes":[` + scope + `,` + scope + `]}`,
		"a scope without an id":     `{"version":1,"scopes":[{"match":["a/**"]}]}`,
		"a scope without a pattern": `{"version":1,"scopes":[{"id":"a"}]}`,
		"a bracket pattern":         `{"version":1,"globalInvalidators":["b/[ab].ts"],"scopes":[` + scope + `]}`,
		"a brace pattern":           `{"version":1,"globalInvalidators":["b/{a,b}.ts"],"scopes":[` + scope + `]}`,
		"a directory as a pattern":  `{"version":1,"globalInvalidators":["b/"],"scopes":[` + scope + `]}`,
		"a pattern from the root":   `{"version":1,"globalInvalidators":["/b/**"],"scopes":[` + scope + `]}`,
		"an empty pattern":          `{"version":1,"globalInvalidators":[""],"scopes":[` + scope + `]}`,
		"a prefix with no slash":    `{"version":1,"directoryCollisionPrefixes":["b"],"scopes":[` + scope + `]}`,
	} {
		if scopes, err := parseLandingScopes(raw); err == nil {
			t.Errorf("%s: read as %+v", name, scopes)
		}
	}
}

func TestLandingGlobs(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		pattern, path string
		want          bool
	}{
		{"scripts/**", "scripts/a.sh", true},
		{"scripts/**", "scripts/a/b.sh", true},
		{"scripts/**", "scripts", false},
		{"scripts/**", "src/scripts/a.sh", false},
		{"**/package*.json", "package.json", true},
		{"**/package*.json", "src/web/package-lock.json", true},
		{"**/package*.json", "src/web/package.json/x", false},
		{"package*.json", "package-lock.json", true},
		{"package*.json", "src/web/package.json", false},
		{"src/**/*-removal.spec.ts", "src/a/b/task-removal.spec.ts", true},
		{"src/**/*-removal.spec.ts", "src/task-removal.spec.ts", true},
		{"src/*.ts", "src/a.ts", true},
		{"src/*.ts", "src/a/b.ts", false},
		{"src/a.ts", "src/axts", false},
		{"docs/说明/**", "docs/说明/a.md", true},
		{"src/**", "src/a\nb.ts", true},
	} {
		glob, err := compileLandingGlob(tc.pattern)
		if err != nil {
			t.Fatalf("%s: %v", tc.pattern, err)
		}
		if got := glob.re.MatchString(tc.path); got != tc.want {
			t.Errorf("%s matches %q = %v, want %v", tc.pattern, tc.path, got, tc.want)
		}
	}
}
