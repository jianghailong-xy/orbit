package main

// macOS sandboxes as the runner sees them (docs/macos-sandbox-plan.md §1, W§8): Windows plumbing with POSIX
// paths and bash. The checkout is seeded into /Users/orbit/work, bg_run {sandbox} runs bash -lc there, and
// wake, mounts and adb are refused here, before any local work, with the server's own words.

const (
	// macosProfile is the one macOS profile, and the default.
	macosProfile = "macos26-dev"

	// macosWorkDir is where a macOS sandbox's checkout is seeded and its jobs run.
	macosWorkDir = "/Users/orbit/work"

	sandboxMacosWakeMessage  = "macOS sandboxes are discarded on stop. Create a new macOS sandbox."
	sandboxMacosMountMessage = "Worktree mounts require a Linux sandbox. Use --seed checkout or orbit sandbox cp."
	sandboxMacosADBMessage   = "This sandbox runs macOS. Use orbit sandbox exec."
	sandboxMacosFixedMessage = "A macOS sandbox's image and size come from its profile."
)

// macosBash is how every runner-built command starts in a macOS sandbox: bash as a login shell, with the
// script after -lc.
var macosBash = []string{"bash", "-lc"}

// macosJobScript is a bg_run {sandbox} job's script on macOS: in /Users/orbit/work when it exists, then the
// command. The script is one argv word, read by bash alone.
func macosJobScript(command string) string {
	return "if [ -d '" + macosWorkDir + "' ]; then cd '" + macosWorkDir + "' || exit; fi\n" + command
}

// macosSeedPlace is the seed's placement on macOS: the clone of the bundle's branch into /Users/orbit/work, the
// deletions, and the staging directory removed. The image's Spotlight marker goes, as git clones into an empty directory only and
// the image has indexing off for the whole volume. Any other non-empty work directory is not overwritten. Exit 3: no git; 4: not empty.
const macosSeedPlace = `set -e
s=` + sandboxSeedStaging + `
w=` + macosWorkDir + `
command -v git >/dev/null 2>&1 || { echo "this image has no git" >&2; exit 3; }
rm -f "$w/.metadata_never_index"
if [ -d "$w" ] && [ -n "$(ls -A "$w" 2>/dev/null)" ]; then echo "/Users/orbit/work is not empty" >&2; exit 4; fi
git -c advice.detachedHead=false clone -q "$s/seed.bundle" "$w"
cd "$w"
git remote remove origin
if [ -s "$s/deleted" ]; then xargs -0 rm -f -- < "$s/deleted"; fi
rm -rf "$s"`
