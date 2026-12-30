package main

import (
	"os"
	"slices"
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

// unmappedTopLevelSrcDirs returns every top-level src/<dir> present in tracked paths that has at least one path no
// declared scope covers.
func unmappedTopLevelSrcDirs(scopes *landingScopes, tracked []string) []string {
	missing := map[string]bool{}
	for _, path := range tracked {
		rest, ok := strings.CutPrefix(path, "src/")
		if !ok {
			continue
		}
		dir, _, hasFile := strings.Cut(rest, "/")
		if !hasFile || dir == "" {
			continue
		}
		if _, refusal := scopes.scopesOf("tracked", []string{path}); refusal != nil {
			missing["src/"+dir] = true
		}
	}
	dirs := make([]string, 0, len(missing))
	for dir := range missing {
		dirs = append(dirs, dir)
	}
	slices.Sort(dirs)
	return dirs
}

// Every top-level src/* directory must match a declared scope so landing fast-carry never fails with UNMAPPED_PATH
// when a new package or daemon is added under src/.
func TestOrbitLandingScopesCoverAllSrcDirectories(t *testing.T) {
	t.Parallel()
	_, scopes := orbitLandingScopes(t)
	tracked := strings.Split(strings.TrimSuffix(mustGit(t, "../..", "ls-files", "-z"), "\x00"), "\x00")

	t.Run("every tracked src/* directory is mapped", func(t *testing.T) {
		t.Parallel()
		if missing := unmappedTopLevelSrcDirs(scopes, tracked); len(missing) > 0 {
			t.Fatalf("%s leaves top-level src/* directories unmapped: %v", landingScopesFile, missing)
		}
	})

	t.Run("unmapped src/<dir>/file fails the guard", func(t *testing.T) {
		t.Parallel()
		const synthetic = "src/unmapped-drift-guard/main.go"
		got := unmappedTopLevelSrcDirs(scopes, append(append([]string(nil), tracked...), synthetic))
		if !slices.Equal(got, []string{"src/unmapped-drift-guard"}) {
			t.Fatalf("unmappedTopLevelSrcDirs() = %v, want [src/unmapped-drift-guard]", got)
		}
		if _, _, refusal := scopes.compare([]string{synthetic}, []string{"docs/design/plan.md"}); refusal == nil || refusal.Code != fastCarryUnmappedPath {
			t.Fatalf("compare(%s) = %+v, want %s", synthetic, refusal, fastCarryUnmappedPath)
		}
	})
}

func TestOrbitLandingScopesDecideWhatIsDisjoint(t *testing.T) {
	t.Parallel()
	_, scopes := orbitLandingScopes(t)
	const (
		orbitKit    = "src/macos/OrbitKit/Sources/OrbitKit/Cards/LandingCard.swift"
		server      = "src/apiserver/src/tasks/tasks.service.ts"
		runner      = "src/runner-go/integrate.go"
		page        = "src/web/src/pages/SettingsPage.tsx"
		android     = "src/android/core/src/main/kotlin/A.kt"
		shared      = "src/shared/src/enums.ts"
		vmInitMac   = "src/vm-init/cmd/orbit-mac-agent/serve.go"
		vmInitWin   = "src/vm-init/cmd/orbit-win-init/bake.go"
		sandboxInit = "src/sandbox-init/ingress_test.go"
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
		// Independent src/* scopes are disjoint from unrelated client, docs, deploy and shared changes.
		{page, "src/drive-mount/main.go", ""},
		{page, "src/emu-init/main.go", ""},
		{page, "src/mac-netfilter/policy.go", ""},
		{page, "src/preview-edge/relay.go", ""},
		{vmInitMac, page, ""},
		{vmInitWin, orbitKit, ""},
		{vmInitMac, android, ""},
		{vmInitMac, "docs/self-hosting.md", ""},
		{vmInitMac, "docs/design/plan.md", ""},
		{vmInitMac, "deploy/compose/app.yml", ""},
		{sandboxInit, page, ""},
		{sandboxInit, orbitKit, ""},
		{sandboxInit, android, ""},
		{sandboxInit, "docs/self-hosting.md", ""},
		{sandboxInit, "docs/design/plan.md", ""},
		{sandboxInit, "deploy/compose/app.yml", ""},
		// src/shared/** is disjoint from independent scopes (docs, deploy, vm-init, sandbox-init, drive-mount, emu-init, mac-netfilter, preview-edge).
		{shared, "docs/self-hosting.md", ""},
		{shared, "docs/design/plan.md", ""},
		{shared, "deploy/compose/app.yml", ""},
		{shared, vmInitMac, ""},
		{shared, sandboxInit, ""},
		{shared, "src/drive-mount/main.go", ""},
		{shared, "src/emu-init/main.go", ""},
		{shared, "src/mac-netfilter/policy.go", ""},
		{shared, "src/preview-edge/relay.go", ""},
		// The same tree, and the trees whose tests read each other.
		{page, "src/web/src/components/Other.tsx", fastCarryScopeOverlap},
		{server, runner, fastCarryScopeOverlap},
		{runner, "docs/evidence/cursor-cli/usage.json", fastCarryScopeOverlap},
		{server, "docs/help/projects/landing.md", fastCarryScopeOverlap},
		{server, "docs/api-reference.md", fastCarryScopeOverlap},
		{server, "deploy/managed-runner/sandbox/network-policy.template.json", fastCarryScopeOverlap},
		{runner, "deploy/managed-runner/image/Dockerfile", fastCarryScopeOverlap},
		{runner, "src/sandbox-init/mount_fuse.go", fastCarryScopeOverlap},
		{sandboxInit, "src/apiserver/src/managed-runners/managed-sandbox-admission.fixture.json", fastCarryScopeOverlap},
		{vmInitMac, "src/mac-netfilter/policy.go", fastCarryScopeOverlap},
		{vmInitMac, "deploy/managed-runner/mac-channel/channel.example.json", fastCarryScopeOverlap},
		{"deploy/compose/app.yml", "docs/self-hosting.md", fastCarryScopeOverlap},
		{"docs/design/plan.md", "docs/README.md", fastCarryScopeOverlap},
		// OrbitKit's tests read the web client, the boards and the evidence.
		{orbitKit, "src/macos/OrbitApp/Sources/OrbitApp/Views/Other.swift", fastCarryScopeOverlap},
		{orbitKit, "src/ios/Sources/OrbitApp.swift", fastCarryScopeOverlap},
		{orbitKit, page, fastCarryScopeOverlap},
		{orbitKit, android, fastCarryScopeOverlap},
		{orbitKit, "docs/mocks/wiki/41-home-setup.html", fastCarryScopeOverlap},
		{orbitKit, "docs/evidence/antigravity-google-login/frames.json", fastCarryScopeOverlap},
		// src/shared/** invalidates apiserver, runner-go, web, orbitkit and android via dependsOn.
		{server, shared, fastCarryScopeOverlap},
		{runner, shared, fastCarryScopeOverlap},
		{page, shared, fastCarryScopeOverlap},
		{orbitKit, shared, fastCarryScopeOverlap},
		{android, shared, fastCarryScopeOverlap},
		{shared, "docs/wiki-contract.md", fastCarryScopeOverlap},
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
