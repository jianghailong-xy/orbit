package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"syscall"
)

// The program rules of Auto's routine classifier (routineShellCommandAllowed, behind dshAutoRoutineEscalation and
// cursorAutoAllows). dshCommandStaysInWorkspace parses a command line into simple commands, and each one is judged
// here by the program it runs and what that program is told to do, read from the words as the shell hands them over:
// after quote removal and escapes, so `g''it "pu\sh"` is git push and `d\ocker` is docker, and through the words that
// only start another program (env, nice, timeout, xargs, …), so `command docker run` is docker. The raw-text rules
// (codexAutoCommandNeedsApproval, dshToolGateMatch) still run first; these close what quoting, wrappers and option
// spellings hid from them. A program whose words this cannot read asks; an unfamiliar program with nothing in it that
// these rules name stays routine, as it did.

// dshScanState is what one command line's scan carries across its simple commands, subshells, substitutions and
// nested `sh -c` scripts: the files it writes and the files it runs, so that a script written and run in the same line
// asks — nothing reviews a script's contents.
type dshScanState struct {
	command    string
	written    []string
	writtenRaw []string // as written, for following the links on disk
	executed   []string
}

func dshPathKey(path string) string { return strings.ToLower(filepath.Clean(path)) }

func (st *dshScanState) wrote(path string) {
	st.written = append(st.written, dshPathKey(path))
	st.writtenRaw = append(st.writtenRaw, path)
}
func (st *dshScanState) ran(path string) { st.executed = append(st.executed, dshPathKey(path)) }

// wroteIntoGitDir reports a write into a repository's own directory, through a link on disk or not: its config, hooks
// and attributes start programs at git's next routine command (core.fsmonitor at git status, a pre-commit hook at git
// commit), as `git config` writing them would.
func (st *dshScanState) wroteIntoGitDir() bool {
	for i, path := range st.written {
		if dshNamesGitDir(path) {
			return true
		}
		raw := st.writtenRaw[i]
		if runtime.GOOS == "windows" || strings.HasPrefix(raw, "/dev/") {
			continue // links are not followed on Windows here, and a device is no file of a repository's
		}
		if physical, ok := dshPhysicalPath(raw); !ok || dshNamesGitDir(physical) {
			return true
		}
	}
	return false
}

// dshNamesGitDir is a path with a .git component, read as Windows and macOS read one: in any case, and on Windows
// with trailing dots and spaces dropped.
func dshNamesGitDir(path string) bool {
	return slices.ContainsFunc(strings.Split(filepath.ToSlash(path), "/"), func(part string) bool {
		return strings.TrimRight(strings.ToLower(part), ". ") == ".git"
	})
}

// wroteAndRan reports a file the line runs after writing it, or one it runs from a directory it wrote into.
func (st *dshScanState) wroteAndRan() bool {
	for _, ran := range st.executed {
		for _, wrote := range st.written {
			if ran == wrote || strings.HasPrefix(ran, wrote+string(filepath.Separator)) {
				return true
			}
		}
	}
	return false
}

// pathsFrom is a word as the paths it names from each directory the command may run in; none for a word whose path
// the shell computes.
func dshPathsFrom(word string, cwds []string) []string {
	if word == "" {
		return nil
	}
	paths := make([]string, 0, len(cwds))
	for _, cwd := range cwds {
		path := dshPWDExpansion.ReplaceAllLiteralString(word, cwd)
		if strings.ContainsAny(path, "$`") {
			return nil
		}
		if !filepath.IsAbs(path) {
			path = filepath.Join(cwd, path)
		}
		paths = append(paths, path)
	}
	return paths
}

func dshWordSet(words ...string) map[string]bool {
	set := make(map[string]bool, len(words))
	for _, word := range words {
		set[word] = true
	}
	return set
}

// dshProgramIdentity is the program a word names, as these rules compare it: its last path element, in lower case
// (macOS and Windows find GIT as git), without a Windows executable suffix.
func dshProgramIdentity(word string) string {
	name := strings.ToLower(word)
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	for _, suffix := range []string{".exe", ".cmd", ".bat", ".com"} {
		if trimmed, ok := strings.CutSuffix(name, suffix); ok && trimmed != "" {
			return trimmed
		}
	}
	return name
}

// dshAsksPrograms are programs that are never routine, whatever they are told: they reach another system (remote
// shells and copies, raw network senders, downloads, mail, tunnels, name lookups, clouds, databases), run containers or
// machines, change privileges, services, schedules, power, permissions or disks, start a command they are handed in
// a way these rules do not read (watch, parallel, strace, tmux, …), run code in a language these rules do not parse
// (fish, PowerShell, osascript, R, Lisp, dc, gnuplot, sqlite3's .shell, …), or are shell builtins that run text as
// code or change what a later word runs.
var dshAsksPrograms = dshWordSet(
	"ssh", "scp", "sftp", "mosh", "rsh", "rlogin", "rexec", "rcp", "ssh-keyscan", "ssh-copy-id", "telnet", "ftp", "tftp",
	"lftp", "nc", "ncat", "netcat", "nc.openbsd", "nc.traditional", "socat", "websocat", "wscat", "nmap", "masscan",
	"hping3", "tcpdump", "tshark", "wget", "aria2c", "axel", "http", "https", "xh", "xhs", "curlie", "grpcurl", "ab",
	"wrk", "hey", "siege", "iperf", "iperf3", "mail", "mailx", "sendmail", "mutt", "msmtp", "ssmtp", "swaks", "smbclient",
	"rclone", "ngrok", "cloudflared", "lt", "localtunnel", "tailscale", "zerotier-cli", "wg", "wg-quick", "dig",
	"nslookup", "host", "drill", "whois", "nsupdate", "getent", "ping", "ping6", "traceroute", "traceroute6", "tracepath",
	"mtr", "arping", "fping", "cryptcat", "pwncat", "sbd", "lynx", "links", "w3m", "elinks", "chromium",
	"chromium-browser", "google-chrome", "google-chrome-stable", "firefox", "yt-dlp", "youtube-dl", "s3cmd", "azcopy",
	"svn", "hg", "hub", "glab",
	"aws", "gcloud", "gsutil", "az", "doctl", "flyctl", "fly", "heroku", "vercel", "netlify", "wrangler", "firebase",
	"eksctl", "oc", "argocd", "ansible", "ansible-playbook", "pulumi", "packer",
	"docker", "docker-compose", "podman", "podman-compose", "nerdctl", "buildah", "buildctl", "skopeo", "ctr", "crictl",
	"runc", "crun", "runsc", "lxc", "lxd", "incus", "colima", "lima", "limactl", "orb", "orbctl", "minikube", "kind",
	"k3d", "k3s", "k0s", "kubeadm", "microk8s", "multipass", "vagrant", "virsh", "virt-install", "systemd-nspawn",
	"machinectl", "apptainer", "singularity", "toolbox", "distrobox", "firecracker", "finch", "container",
	"sudo", "doas", "su", "sg", "newgrp", "pkexec", "run0", "runuser", "setpriv", "capsh", "chroot", "unshare", "nsenter",
	"bwrap", "firejail", "fakeroot", "proot", "systemctl", "service", "launchctl", "initctl", "rc-service", "rc-update",
	"update-rc.d", "chkconfig", "sv", "supervisorctl", "pm2", "crontab", "at", "batch", "shutdown", "reboot", "poweroff",
	"halt", "init", "telinit", "chmod", "chown", "chgrp", "chattr", "setfacl", "mount", "umount", "losetup", "fdisk",
	"sfdisk", "parted", "wipefs", "mkswap", "swapon", "dd",
	"watch", "watchexec", "entr", "parallel", "sem", "script", "strace", "ltrace", "valgrind", "gdb", "lldb", "rlwrap",
	"catchsegv", "chrt", "taskset", "flock", "unbuffer", "expect", "numactl", "prlimit", "cgexec", "systemd-run",
	"daemonize", "start-stop-daemon", "chpst", "setuidgid", "softlimit", "ssh-agent", "dbus-launch", "dbus-run-session",
	"xvfb-run", "faketime", "torsocks", "proxychains", "proxychains4", "tsocks", "trickle", "cpulimit", "tmux", "screen",
	"byobu", "nq", "tsp", "cross-env", "dotenv", "env-cmd", "concurrently", "npm-run-all", "run-p", "run-s", "nodemon",
	"wine", "caffeinate", "arch", "eatmydata", "ccache", "sccache", "distcc", "perf", "hyperfine", "lockf", "daemon",
	"cmd", "wsl", "wscript", "cscript", "mshta", "rundll32", "regsvr32",
	"fish", "csh", "tcsh", "nu", "elvish", "xonsh", "pwsh", "powershell", "osascript", "tclsh", "wish", "r", "rscript",
	"julia", "erl", "escript", "elixir", "iex", "irb", "jshell", "groovy", "scala", "vi", "vim", "nvim", "view", "ex",
	"ed", "emacs", "emacsclient", "open", "xdg-open", "printenv", "guile", "racket", "sbcl", "clisp", "ecl", "ghci",
	"runghc", "runhaskell", "kotlin", "kotlinc", "jrunscript", "clojure", "clj", "octave", "gnuplot", "dc",
	"psql", "mysql", "mariadb", "redis-cli", "mongo", "mongosh", "sqlcmd", "clickhouse-client", "cqlsh", "pgcli", "mycli",
	"usql", "sqlite3", "httpie",
	"source", ".", "eval", "alias", "trap", "enable", "hash", "fc", "let", "coproc", "function", "repeat", "foreach",
)

// dshStdinArgPrograms are what xargs and find -exec may start: programs that only read what they are named, whatever
// options the input adds, since the names come from the input, where these rules cannot see them (rg is not one: an
// input of --pre=sh runs every file it searches).
var dshStdinArgPrograms = dshWordSet("cat", "grep", "egrep", "fgrep", "wc", "head", "tail", "ls", "file", "stat", "ps",
	"basename", "dirname", "echo", "printf", "du", "md5sum", "sha1sum", "sha224sum", "sha256sum", "sha384sum",
	"sha512sum", "shasum", "b2sum", "cksum", "realpath", "readlink", "true", "false")

// dshShellNames are shells whose -c script these rules read as they read the command line.
var dshShellNames = dshWordSet("sh", "bash", "dash", "zsh", "ksh", "mksh", "pdksh", "lksh", "oksh", "ash", "yash", "posh", "rbash")

func dshIsPosixShellName(prog string) bool { return dshShellNames[prog] }

// dshProgramWordUnread is a program word whose program cannot be read from it: one the line computes ($X, $(…)),
// globs, spells as an assignment the parser does not model (BASH_CMDS[git]=…), or names the zsh way (=git, -).
func dshProgramWordUnread(tok dshShellToken) bool {
	word := tok.value
	if word == "[" || word == "[[" || word == "}" {
		return false
	}
	return word == "" || strings.HasPrefix(word, "-") || strings.HasPrefix(word, "=") || len(tok.substBodies) > 0 ||
		tok.hasGlob || strings.ContainsAny(word, "$`*?[]=(){}")
}

// dshWrapperStep reads words[pos] as a program that only starts the one named after its own options: env, nice,
// timeout, xargs and the like. It returns where that program's name is (wrapper true), or wrapper false when
// words[pos] runs a program of its own. ok is false for a wrapper whose options it cannot read, or one that starts
// nothing it can name. stdinArgs is set for xargs, whose program takes more arguments from its input.
func dshWrapperStep(tokens []dshShellToken, words []int, pos int) (next int, stdinArgs, wrapper, ok bool) {
	n := len(words)
	value := func(i int) string { return tokens[words[i]].value }
	// options skips a wrapper's options: flags are the ones that stand alone, values the ones that take the next word
	// (or one attached, -n5 or --adjustment=5). Anything else starting with - is not read here.
	options := func(at int, flags, values []string) (int, bool) {
		for at < n {
			w := value(at)
			switch {
			case w == "--":
				return at + 1, true
			case slices.Contains(flags, w):
				at++
			case slices.Contains(values, w):
				at += 2
			case strings.HasPrefix(w, "-") && w != "-":
				name, _, attached := strings.Cut(w, "=")
				short := !strings.HasPrefix(w, "--") && len(w) > 2 && slices.Contains(values, w[:2])
				if !(attached && slices.Contains(values, name)) && !short {
					return 0, false
				}
				at++
			default:
				return at, true
			}
		}
		return at, true
	}
	switch dshProgramIdentity(value(pos)) {
	case "nohup", "noglob", "nocorrect":
		return pos + 1, false, true, true
	case "builtin":
		pos++
		if pos < n && value(pos) == "--" {
			pos++
		}
		return pos, false, true, true
	case "command":
		at := pos + 1
		for at < n && value(at) == "-p" {
			at++
		}
		if at < n && (value(at) == "-v" || value(at) == "-V") {
			return pos, false, false, true // a lookup: it names a program and starts nothing
		}
		if at < n && value(at) == "--" {
			at++
		}
		return at, false, true, true
	case "exec":
		at, ok := options(pos+1, []string{"-c", "-l"}, []string{"-a"})
		return at, false, true, ok
	case "time":
		at, ok := options(pos+1, []string{"-p", "-a", "-v", "-q", "--portability", "--append", "--verbose", "--quiet"},
			[]string{"-f", "-o", "--format", "--output"})
		return at, false, true, ok
	case "timeout":
		at, ok := options(pos+1, []string{"--foreground", "--preserve-status", "-v", "--verbose"},
			[]string{"-k", "--kill-after", "-s", "--signal"})
		if ok && at < n {
			at++ // the duration
		}
		return at, false, true, ok
	case "nice":
		at := pos + 1
		for at < n && dshNiceOption.MatchString(value(at)) {
			at++
		}
		at, ok := options(at, nil, []string{"-n", "--adjustment"})
		return at, false, true, ok
	case "stdbuf":
		at, ok := options(pos+1, nil, []string{"-i", "-o", "-e", "--input", "--output", "--error"})
		return at, false, true, ok
	case "ionice":
		at, ok := options(pos+1, []string{"-t", "--ignore"}, []string{"-c", "-n", "--class", "--classdata"})
		return at, false, true, ok
	case "setsid":
		at, ok := options(pos+1, []string{"-c", "-f", "-w", "--ctty", "--fork", "--wait"}, nil)
		return at, false, true, ok
	case "env":
		at, ok := options(pos+1, []string{"-i", "-0", "--ignore-environment", "--null", "-v", "--debug"},
			[]string{"-u", "--unset"})
		for ok && at < n && codexShellEnvAssignment(value(at)) {
			if dshRoutineEnvOverride(value(at)) {
				return 0, false, false, false
			}
			at++
		}
		return at, false, true, ok
	case "xargs":
		at, ok := dshXargsOptions(tokens, words, pos+1)
		return at, true, true, ok
	case "busybox", "toybox":
		if pos+1 < n && strings.HasPrefix(value(pos+1), "-") {
			w := value(pos + 1)
			return pos, false, false, w == "--list" || w == "--list-full" || w == "--help"
		}
		return pos + 1, false, true, true
	case "xcrun":
		at := pos + 1
		for at < n {
			switch w := value(at); w {
			case "-sdk", "--sdk", "-toolchain", "--toolchain":
				at += 2
			case "-l", "--log", "-v", "--verbose", "-n", "--no-cache", "-k", "--kill-cache", "-r", "--run":
				at++
			case "-f", "--find", "--show-sdk-path", "--show-sdk-version", "--show-sdk-build-version",
				"--show-sdk-platform-path", "--show-sdk-platform-version", "--help", "--version":
				return pos, false, false, true // a lookup
			default:
				return at, false, true, !strings.HasPrefix(w, "-")
			}
		}
		return at, false, true, true
	}
	return pos, false, false, true
}

var dshNiceOption = regexp.MustCompile(`^-n?[+-]?[0-9]+$`)

// dshXargsOptions skips xargs's own options (GNU's and BSD's), clusters included.
func dshXargsOptions(tokens []dshShellToken, words []int, at int) (int, bool) {
	for at < len(words) {
		w := tokens[words[at]].value
		switch {
		case w == "--":
			return at + 1, true
		case strings.HasPrefix(w, "--"):
			name, _, attached := strings.Cut(w, "=")
			switch name {
			case "--null", "--no-run-if-empty", "--verbose", "--exit", "--interactive", "--open-tty", "--show-limits",
				"--eof", "--replace", "--max-lines":
			case "--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-chars", "--process-slot-var":
				if !attached {
					at++
				}
			default:
				return 0, false
			}
			at++
		case strings.HasPrefix(w, "-") && len(w) > 1:
		cluster:
			for j := 1; j < len(w); j++ {
				switch c := w[j]; {
				case strings.IndexByte("0prtxo", c) >= 0:
				case strings.IndexByte("adEIJLnPRSs", c) >= 0:
					if j == len(w)-1 {
						at++
					}
					break cluster
				case strings.IndexByte("eil", c) >= 0:
					break cluster // GNU's optional value, attached
				default:
					return 0, false
				}
			}
			at++
		default:
			return at, true
		}
	}
	return at, true
}

// dshRoutineEnvOverride reports a variable assignment that changes what a routine command runs or where: the ones
// Codex's Auto refuses (codexHasDangerousEnvOverride), and the ones that pick the program a name runs (PATH,
// BASH_CMDS), where cd goes (CDPATH), the git or npm configuration and the programs it starts (HOME, GIT_CONFIG_*,
// GIT_PAGER, EDITOR, NPM_CONFIG_*), or the code an interpreter loads.
func dshRoutineEnvOverride(word string) bool {
	name, value, ok := strings.Cut(word, "=")
	if !ok {
		return false
	}
	name = strings.TrimSuffix(name, "+")
	if open := strings.IndexByte(name, '['); open > 0 {
		name = name[:open]
	}
	if codexHasDangerousEnvOverride(name + "=") {
		return true
	}
	upper := strings.ToUpper(name)
	switch upper {
	case "PAGER", "GIT_PAGER", "MANPAGER", "EDITOR", "VISUAL", "GIT_EDITOR", "GIT_SEQUENCE_EDITOR":
		// The value is a command line; one that does nothing (GIT_EDITOR=true for a rebase that goes on) stays routine.
		return !slices.Contains([]string{"", "true", ":", "cat", "less", "more"}, value)
	case "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL",
		"GIT_COMMITTER_DATE", "GIT_TERMINAL_PROMPT", "GIT_OPTIONAL_LOCKS", "GIT_FLUSH", "GIT_MERGE_AUTOEDIT",
		"GIT_MERGE_VERBOSITY", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS",
		"GIT_ADVICE", "GIT_PROGRESS_DELAY", "GIT_REFLOG_ACTION", "GIT_NO_REPLACE_OBJECTS", "GIT_CEILING_DIRECTORIES",
		"GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_DEFAULT_HASH", "GIT_ATTR_NOSYSTEM",
		// Paths of git's own files, which the line's path checks keep in the workspace; none holds a setting.
		"GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE":
		return false
	case "PATH", "CDPATH", "HOME", "XDG_CONFIG_HOME", "PROMPT_COMMAND",
		"SHELLOPTS", "BASHOPTS", "PS4", "IFS", "SHELL", "BROWSER", "RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "RUSTFLAGS",
		"RUSTDOCFLAGS", "CC", "CXX", "CPP", "LD", "AR", "AS", "FC", "MAKE", "MAKEFLAGS", "MFLAGS", "CGO_CFLAGS",
		"CGO_CPPFLAGS", "CGO_CXXFLAGS", "CGO_FFLAGS", "CGO_LDFLAGS", "GOROOT", "GOENV", "GOTOOLCHAIN", "GOPROXY", "GOSUMDB",
		"GOINSECURE", "GONOPROXY", "GONOSUMDB", "GOPRIVATE", "GOVCS", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "FTP_PROXY",
		"PYTHONHOME", "PYTHONINSPECT", "NODE_PATH", "PERL5LIB", "PERLLIB", "RUBYLIB", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS",
		"JDK_JAVA_OPTIONS", "MAVEN_OPTS", "GRADLE_OPTS", "DOTNET_STARTUP_HOOKS", "LESSOPEN", "LESSCLOSE", "GCONV_PATH":
		return true
	case "GOFLAGS":
		return strings.Contains(value, "exec") || strings.Contains(value, "vettool")
	case "CARGO_TARGET_DIR", "CARGO_INCREMENTAL", "CARGO_TERM_COLOR", "CARGO_TERM_VERBOSE", "CARGO_BUILD_JOBS":
		return false
	}
	if strings.HasPrefix(upper, "GIT_TRACE") {
		return !slices.Contains([]string{"", "0", "1", "2", "true", "false"}, strings.ToLower(value)) // a path is a file it writes
	}
	// Any other GIT_ variable can pick the repository, its config, hooks or a program git starts (GIT_DIR,
	// GIT_COMMON_DIR, GIT_TEMPLATE_DIR, GIT_EXEC_PATH, GIT_PROXY_COMMAND).
	for _, prefix := range []string{"BASH_", "GIT_", "NPM_CONFIG_", "YARN_", "PIP_", "UV_", "CARGO_"} {
		if strings.HasPrefix(upper, prefix) {
			return true
		}
	}
	return false
}

// dshAssignmentHoldsCommand is a NAME=value whose value is a command line rather than a word: make reads its
// variables from its arguments and the environment, and a recipe that runs $(GO) runs whatever GO holds.
func dshAssignmentHoldsCommand(word string) bool {
	_, value, ok := strings.Cut(word, "=")
	return ok && strings.ContainsAny(value, " \t\n;|&<>$`()")
}

// routineProgram judges one simple command: words index its program and its arguments in tokens, once the words that
// only start another program are behind it (dshWrapperStep). cwds are the directories it may run in; stdinArgs says
// xargs gives it more arguments from its input.
func (st *dshScanState) routineProgram(tokens []dshShellToken, words []int, cwds, roots []string, stdinArgs bool) bool {
	if len(words) == 0 {
		return true
	}
	program := tokens[words[0]]
	if dshProgramWordUnread(program) {
		return false
	}
	ident := dshProgramIdentity(program.value)
	args := words[1:]
	values := make([]string, len(args))
	for i, idx := range args {
		values[i] = tokens[idx].value
	}
	if strings.ContainsAny(program.value, `/\`) {
		for _, path := range dshPathsFrom(program.value, cwds) {
			st.ran(path)
		}
	}
	if stdinArgs && !dshStdinArgPrograms[ident] {
		return false
	}
	if dshAsksPrograms[ident] || strings.HasPrefix(ident, "mkfs") || strings.HasPrefix(ident, "qemu-") {
		return false
	}
	if pm, ok := dshPackageManagers[ident]; ok && ident != "deno" {
		return st.packageManagerRoutine(pm, tokens, args, cwds, roots)
	}
	if dshCompilers[ident] {
		// Compiling is the first step of running: a source the line wrote is code nothing reviewed.
		for _, v := range values {
			if !strings.HasPrefix(v, "-") {
				for _, path := range dshPathsFrom(v, cwds) {
					st.ran(path)
				}
			}
		}
	}
	if dshPipProgram.MatchString(ident) {
		return dshPipRoutine(values)
	}
	if spec, ok := dshInterpreterFor(ident); ok {
		return st.interpreterRoutine(spec, tokens, args, cwds)
	}
	if dshShellNames[ident] {
		return st.shellRoutine(tokens, args, cwds, roots)
	}
	switch ident {
	case "git":
		return st.gitRoutine(values, cwds)
	case "ln":
		return st.linkRoutine(values, cwds, roots)
	case "cp", "mv", "install", "tee", "rsync":
		return st.copyRoutine(ident, values, cwds)
	case "tar", "bsdtar", "gtar":
		return dshTarRoutine(values)
	case "unzip":
		return len(values) > 0 && slices.Contains([]string{"-l", "-t", "-v", "-Z", "-z", "-lv", "-tq", "-qt", "-h", "-hh"}, values[0])
	case "7z", "7za", "7zr", "7zz":
		return len(values) == 0 || (values[0] != "x" && values[0] != "e")
	case "cpio", "pax":
		// Extracting (cpio -i or -p, pax -r) can make links anywhere the archive says.
		extract := "r"
		if ident == "cpio" {
			extract = "ip"
		}
		return !slices.ContainsFunc(values, func(v string) bool {
			return v == "--extract" || v == "--pass-through" ||
				strings.HasPrefix(v, "-") && !strings.HasPrefix(v, "--") && strings.ContainsAny(v[1:], extract)
		})
	case "find":
		return dshFindRoutine(values)
	case "swift":
		// swift build, test, run and package, or a script file, stay routine; with no script, -, repl or an option
		// swift reads its code from the input or a flag this does not read.
		return len(values) > 0 && (slices.Contains([]string{"build", "test", "run", "package", "--version", "-version",
			"--help", "-help", "-h"}, values[0]) || !strings.HasPrefix(values[0], "-") && values[0] != "repl")
	case "zip":
		// -TT names the command that tests the archive.
		return !slices.ContainsFunc(values, func(v string) bool {
			return strings.HasPrefix(v, "-TT") || strings.HasPrefix(v, "--unzip-command")
		})
	case "cmake":
		// cmake -E env, chdir and time start the command after them.
		for i, v := range values {
			if v == "-E" && i+1 < len(values) && slices.Contains([]string{"env", "chdir", "time"}, values[i+1]) {
				return false
			}
		}
	case "awk", "gawk", "mawk", "nawk", "goawk", "original-awk":
		return dshAwkRoutine(values)
	case "sed", "gsed":
		return dshReadOnlySed(tokens, args)
	case "rg":
		return !slices.ContainsFunc(values, func(v string) bool {
			return v == "--pre" || strings.HasPrefix(v, "--pre=") || strings.HasPrefix(v, "--pre-glob")
		})
	case "sort", "gsort":
		return !slices.ContainsFunc(values, func(v string) bool { return strings.HasPrefix(v, "--compress-program") })
	case "curl":
		// Only the bounded loopback health probe (codexAutoLocalHealthProbe) is routine.
		return codexAutoLocalHealthProbe(st.command)
	case "gh":
		return dshGitHubRoutine(values)
	case "kubectl", "helm", "terraform", "tofu":
		return len(values) > 0 && dshClusterReads[ident][values[0]]
	case "openssl":
		return len(values) == 0 || !slices.Contains([]string{"s_client", "s_server", "s_time", "ocsp"}, values[0])
	case "make", "gmake":
		return st.makeRoutine(values, cwds)
	case "go":
		return st.goRoutine(values, cwds)
	case "deno":
		// deno run takes a script, one it would fetch included; the rest of its subcommands are read as a package
		// manager's.
		if len(values) > 0 && values[0] == "run" {
			for _, v := range values[1:] {
				if !strings.HasPrefix(v, "-") {
					return st.interpreterScript(v, cwds)
				}
			}
			return false
		}
		return st.packageManagerRoutine(dshPackageManagers["deno"], tokens, args, cwds, roots)
	case "npx", "bunx":
		return st.packageRunRoutine(tokens, args, cwds, roots)
	case "set":
		// -P makes cd follow links physically, which the cwd tracking does not model; -k lets an assignment anywhere in
		// a line set the environment.
		for i, v := range values {
			if (strings.HasPrefix(v, "-") || strings.HasPrefix(v, "+")) && !strings.HasPrefix(v, "--") && strings.ContainsAny(v, "Pk") ||
				(v == "-o" || v == "+o") && i+1 < len(values) && (values[i+1] == "physical" || values[i+1] == "keyword") {
				return false
			}
		}
	case "shopt":
		// expand_aliases lets an alias stand in for a command; cdable_vars lets cd go where a variable says.
		return !slices.Contains(values, "expand_aliases") && !slices.Contains(values, "cdable_vars")
	case "declare", "typeset", "local", "readonly", "export":
		for _, v := range values {
			if strings.HasPrefix(v, "-") && strings.ContainsAny(v, "in") || dshRoutineEnvOverride(v) {
				return false // an integer attribute evaluates its value as arithmetic, which can run a command; a nameref
			}
		}
	case "[[":
		return !slices.ContainsFunc(values, func(v string) bool { return strings.Contains(v, "$(") || strings.Contains(v, "`") })
	case "mapfile", "readarray":
		return !slices.ContainsFunc(values, func(v string) bool { return strings.HasPrefix(v, "-C") })
	}
	return true
}

// forwardedRoutine judges words as a command of its own, the way a package or script runner starts it.
func (st *dshScanState) forwardedRoutine(tokens []dshShellToken, words []int, cwds, roots []string) bool {
	if len(words) > 0 && tokens[words[0]].value == "--" {
		words = words[1:]
	}
	pos, stdinArgs := 0, false
	for pos < len(words) {
		next, xargs, wrapper, ok := dshWrapperStep(tokens, words, pos)
		if !ok {
			return false
		}
		if !wrapper {
			break
		}
		pos, stdinArgs = next, stdinArgs || xargs
	}
	return st.routineProgram(tokens, words[pos:], cwds, roots, stdinArgs)
}

// ── git ──────────────────────────────────────────────────────────────────────────────────────────────────────────

// dshGitRoutineSubcommands are the git subcommands that stay routine: local work on the checkout's repository. Any
// other one asks — a push, fetch, pull, clone, ls-remote or send-email reaches another system; submodule, worktree,
// clean, update-ref and filter-branch reach past the checkout or discard work; difftool, mergetool, hook and
// maintenance start programs; and a name git does not know runs an alias or a git-<name> program from PATH.
var dshGitRoutineSubcommands = dshWordSet("add", "am", "annotate", "apply", "archive", "bisect", "blame", "branch",
	"bundle", "cat-file", "check-attr", "check-ignore", "check-mailmap", "check-ref-format", "checkout", "checkout-index",
	"cherry", "cherry-pick", "column", "commit", "commit-graph", "commit-tree", "config", "count-objects", "describe",
	"diff", "diff-files", "diff-index", "diff-tree", "fast-export", "fmt-merge-msg", "for-each-ref", "format-patch",
	"fsck", "gc", "get-tar-commit-id", "grep", "hash-object", "help", "index-pack", "init", "interpret-trailers", "log",
	"ls-files", "ls-tree", "mailinfo", "mailsplit", "merge", "merge-base", "merge-file", "merge-tree", "mktag", "mktree",
	"multi-pack-index", "mv", "name-rev", "notes", "pack-objects", "pack-refs", "patch-id", "prune", "prune-packed",
	"range-diff", "read-tree", "rebase", "reflog", "remote", "repack", "replace", "rerere", "reset", "restore", "rev-list",
	"rev-parse", "revert", "rm", "shortlog", "show", "show-branch", "show-index", "show-ref", "sparse-checkout", "stage",
	"stash", "status", "stripspace", "switch", "symbolic-ref", "tag", "unpack-file", "unpack-objects", "update-index",
	"update-server-info", "var", "verify-commit", "verify-pack", "verify-tag", "version", "whatchanged", "write-tree")

// gitRoutine judges a git command by its global options and its subcommand, as git reads them.
func (st *dshScanState) gitRoutine(args, cwds []string) bool {
	i := 0
	for ; i < len(args); i++ {
		w := args[i]
		if w == "--git-dir" || strings.HasPrefix(w, "--git-dir=") {
			return false // a repository directory of the caller's choosing, whose config this line may have written
		}
		if _, needsNext, matched := codexGitPathOption(w); matched {
			if needsNext {
				i++
			}
			continue
		}
		switch {
		case w == "-c":
			// A setting for this one command: only ones that start no program and reach nothing else
			// (dshGitSafeSetting). core.sshCommand, core.pager, alias.* and the like ask.
			i++
			if i < len(args) && !dshGitSafeSetting(args[i]) {
				return false
			}
		case strings.HasPrefix(w, "-c"):
			if !dshGitSafeSetting(w[2:]) {
				return false
			}
		case w == "--namespace" || w == "--attr-source":
			i++
		case strings.HasPrefix(w, "--namespace=") || strings.HasPrefix(w, "--attr-source=") || strings.HasPrefix(w, "--list-cmds="):
		case w == "-h" || w == "--help" || w == "-v" || w == "--version":
			return true
		case codexGitBooleanGlobalOption(w):
		case strings.HasPrefix(w, "-"):
			// --exec-path=<dir> runs git's commands from a directory of the caller's; --config-env sets a setting from
			// the environment; and an option git does not know cannot be read.
			return false
		default:
			return st.gitSubcommandRoutine(strings.ToLower(w), args[i+1:], cwds)
		}
	}
	return true // git alone prints its usage
}

// dshGitSafeSetting is a `-c name=value` that changes how git shows or records local work and nothing else: its
// identity, colours, advice and the like. A setting that names a program (core.pager, core.sshCommand, core.editor,
// core.fsmonitor, diff.external, credential.helper, gpg.program, *.command, filter.*), redirects git (core.hooksPath,
// url.*, include.*, remote.*, http.*) or defines an alias is not one.
func dshGitSafeSetting(setting string) bool {
	name, value, _ := strings.Cut(setting, "=")
	name = strings.ToLower(name)
	switch name {
	case "user.name", "user.email", "core.quotepath", "core.autocrlf", "core.safecrlf", "core.filemode", "core.ignorecase",
		"core.precomposeunicode", "core.abbrev", "init.defaultbranch", "merge.conflictstyle", "diff.noprefix",
		"diff.renames", "diff.algorithm", "diff.mnemonicprefix", "status.showuntrackedfiles", "log.decorate", "column.ui",
		"gc.auto", "maintenance.auto", "rebase.autosquash", "rebase.autostash", "i18n.commitencoding",
		"i18n.logoutputencoding":
		return true
	case "commit.gpgsign", "tag.gpgsign":
		return slices.Contains([]string{"false", "no", "off", "0"}, strings.ToLower(value))
	case "core.hookspath":
		return value == "/dev/null" // no hooks at all
	}
	return strings.HasPrefix(name, "color.") || strings.HasPrefix(name, "advice.")
}

func (st *dshScanState) gitSubcommandRoutine(sub string, args, cwds []string) bool {
	if !dshGitRoutineSubcommands[sub] {
		return false
	}
	operands := func(each func(path string) bool) bool {
		for _, v := range args {
			if v == "--" || strings.HasPrefix(v, "-") {
				continue
			}
			for _, path := range dshPathsFrom(v, cwds) {
				if !each(path) {
					return false
				}
			}
		}
		return true
	}
	shortFlag := func(v string, letters string) bool {
		return strings.HasPrefix(v, "-") && !strings.HasPrefix(v, "--") && strings.ContainsAny(v[1:], letters)
	}
	switch sub {
	case "apply", "am":
		// A patch can make links, which the links on disk now cannot show: one written in the same line asks.
		operands(func(path string) bool { st.ran(path); return true })
		// --unsafe-paths lets a patch write outside the work tree; git takes any unambiguous prefix down to --uns.
		// --directory alone stays routine: git refuses a root that leaves the work tree unless --unsafe-paths is given.
		return !slices.ContainsFunc(args, func(v string) bool {
			return len(v) >= len("--uns") && strings.HasPrefix("--unsafe-paths", v)
		})
	case "mv":
		return operands(func(path string) bool { return !dshEscapableLink(path) })
	case "config":
		return dshGitConfigRoutine(args)
	case "remote":
		// Listing the remotes and reading one's URL stay routine; adding one, changing its URL and the rest ask, and
		// `remote show`, `update` and `prune` reach the remote itself.
		for _, v := range args {
			if v == "get-url" {
				return true
			}
			if v != "-v" && v != "--verbose" {
				return false
			}
		}
	case "branch":
		return !slices.ContainsFunc(args, func(v string) bool {
			return v == "--delete" || v == "--edit-description" || shortFlag(v, "dD")
		})
	case "reset":
		return !slices.Contains(args, "--hard")
	case "rebase":
		// --exec runs a command after each commit; an interactive rebase runs the sequence editor.
		for _, v := range args {
			if v == "--interactive" || v == "--exec" || strings.HasPrefix(v, "--exec=") || v == "--edit-todo" {
				return false
			}
			if strings.HasPrefix(v, "-") && !strings.HasPrefix(v, "--") {
				for _, c := range v[1:] {
					if c == 'i' || c == 'x' {
						return false
					}
					if strings.ContainsRune("CsSX", c) {
						break // the rest is the option's value
					}
				}
			}
		}
	case "bisect":
		return len(args) == 0 || args[0] != "run"
	case "archive":
		return !slices.ContainsFunc(args, func(v string) bool { return strings.HasPrefix(v, "--remote") || strings.HasPrefix(v, "--exec") })
	case "init":
		// A template copies hooks in; a bare or separate repository directory has no .git in its path to keep writes
		// to its config apart from the rest.
		return !slices.ContainsFunc(args, func(v string) bool {
			return strings.HasPrefix(v, "--template") || v == "--bare" || strings.HasPrefix(v, "--separate-git-dir")
		})
	case "grep":
		return !slices.ContainsFunc(args, func(v string) bool {
			return v == "-O" || strings.HasPrefix(v, "--open-files-in-pager") || strings.HasPrefix(v, "-O")
		})
	}
	return true
}

// dshGitConfigRoutine lets `git config` read any setting, and write only the identity commits are made under to this
// repository's own config. Every other write asks: an alias, a hook path, a pager or any core setting runs code
// later, a remote URL sends work elsewhere, and --global or --system writes outside the checkout.
func dshGitConfigRoutine(args []string) bool {
	var operands []string
	read, wide := false, false
	for i := 0; i < len(args); i++ {
		w := args[i]
		switch {
		case w == "--":
			operands = append(operands, args[i+1:]...)
			i = len(args)
		case slices.Contains([]string{"--get", "--get-all", "--get-regexp", "--get-urlmatch", "-l", "--list", "--get-color",
			"--get-colorbool"}, w):
			read = true
		case w == "--global" || w == "--system":
			wide = true
		case slices.Contains([]string{"--local", "--worktree", "--show-origin", "--show-scope", "--name-only", "-z", "--null",
			"--bool", "--int", "--bool-or-int", "--path", "--expiry-date", "--includes", "--no-includes", "--fixed-value"}, w):
		case slices.Contains([]string{"-f", "--file", "--blob", "--type", "--default", "--comment"}, w):
			i++
		case slices.ContainsFunc([]string{"--file=", "--blob=", "--type=", "--default=", "--comment="}, func(p string) bool { return strings.HasPrefix(w, p) }):
		case strings.HasPrefix(w, "-"):
			return false // --add, --replace-all, --unset, --rename-section, --edit and the rest write
		default:
			operands = append(operands, w)
		}
	}
	writable := func(key string) bool {
		key = strings.ToLower(key)
		return !wide && (key == "user.name" || key == "user.email")
	}
	if len(operands) > 0 {
		switch operands[0] { // git 2.46's subcommands
		case "get", "list":
			return true
		case "set":
			return len(operands) >= 2 && writable(operands[1])
		case "unset", "rename-section", "remove-section", "edit":
			return false
		}
	}
	switch {
	case read || len(operands) <= 1:
		return true
	case len(operands) == 2:
		return writable(operands[0])
	}
	return false
}

// ── packages ─────────────────────────────────────────────────────────────────────────────────────────────────────

// dshPackageManager is a package manager by the subcommands that stay routine — testing, building, running the
// project's own scripts and reading what is installed. One that installs, adds, upgrades, links, downloads and runs a
// package, publishes, logs in or changes configuration asks, as does one these rules do not know.
type dshPackageManager struct {
	// values are options before the subcommand that take the next word; denied are option prefixes that ask
	// anywhere (a script shell, a config file).
	values, denied []string
	// routine subcommands, or "subcommand word" pairs; asks lists the ones that ask where scripts would take them.
	routine, asks map[string]bool
	// forward subcommands run the rest of the line as a command, judged as one (exec, run).
	forward map[string]bool
	// scripts: an unknown subcommand runs a package script or binary by that name (pnpm, yarn, bun), judged as a
	// command of its own.
	scripts bool
	// bare: no subcommand at all stays routine (a bare yarn installs).
	bare bool
	// manifest is the file whose scripts a routine subcommand runs, for a script written in the same line.
	manifest string
}

// dshNodeConfigFiles sit beside package.json and configure the shell its scripts run in, the code node preloads and
// hooks that run at install: one the line wrote is code nothing reviewed, as the manifest is.
var dshNodeConfigFiles = []string{".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", ".pnpmfile.mjs", "bunfig.toml"}

// dshNodeDeniedOptions name the shell scripts run in, code to preload, another configuration, or another registry,
// which can be an address the request itself carries data to.
var dshNodeDeniedOptions = []string{"--script-shell", "--node-options", "--userconfig", "--globalconfig", "--call",
	"--shell-mode", "--registry", "--@"}

var dshPackageManagers = map[string]dshPackageManager{
	"npm": {values: []string{"--prefix", "-w", "--workspace", "--loglevel", "--cache", "--tag", "--before",
		"--omit", "--include", "--location"}, denied: dshNodeDeniedOptions,
		routine: dshWordSet("test", "t", "tst", "run", "run-script", "rum", "urn", "start", "stop", "restart", "ls", "list",
			"la", "ll", "outdated", "view", "v", "info", "show", "explain", "why", "query", "root", "prefix", "bin", "help",
			"help-search", "pack", "doctor", "search", "find", "s", "se", "fund", "version", "get", "audit", "config get",
			"config list", "config ls", "pkg get", "-v", "--version", "-h", "--help"),
		forward: dshWordSet("exec", "x"), manifest: "package.json"},
	"pnpm": {values: []string{"-C", "--dir", "--filter", "-F", "--reporter", "--loglevel", "--workspace-concurrency",
		"--test-pattern", "--changed-files-ignore-pattern", "--resume-from"}, denied: dshNodeDeniedOptions,
		routine: dshWordSet("test", "t", "tst", "run", "run-script", "start", "ls", "list", "ll", "la", "why", "outdated",
			"licenses", "root", "bin", "help", "audit", "config get", "config list", "store path", "store status", "-v",
			"--version", "-h", "--help"),
		asks: dshWordSet("add", "install", "i", "ci", "update", "up", "upgrade", "link", "ln", "unlink", "import", "rebuild",
			"rb", "fetch", "install-test", "it", "dedupe", "patch", "patch-commit", "patch-remove", "dlx", "create", "env",
			"setup", "self-update", "deploy", "publish", "server", "store", "remove", "rm", "uninstall", "un", "prune",
			"approve-builds", "config", "set", "init", "catalog", "pack", "login", "logout", "adduser"),
		forward: dshWordSet("exec"), scripts: true, manifest: "package.json"},
	"yarn": {values: []string{"--cwd", "--modules-folder", "--cache-folder", "--mutex", "--network-timeout"},
		denied: dshNodeDeniedOptions,
		routine: dshWordSet("test", "run", "start", "why", "list", "info", "outdated", "audit", "bin", "licenses",
			"versions", "help", "explain", "config get", "config list", "-v", "--version", "-h", "--help"),
		asks: dshWordSet("install", "add", "up", "upgrade", "upgrade-interactive", "dlx", "global", "link", "unlink",
			"import", "create", "set", "plugin", "npm", "publish", "login", "logout", "policies", "self-update", "patch",
			"patch-commit", "rebuild", "remove", "dedupe", "autoclean", "cache", "config", "generate-lock-entry", "init",
			"owner", "tag", "team", "workspace", "workspaces", "pack", "unplug", "stage"),
		forward: dshWordSet("exec", "node"), scripts: true, manifest: "package.json"},
	"bun": {values: []string{"--cwd", "--config", "-c"}, denied: dshNodeDeniedOptions,
		routine: dshWordSet("test", "run", "build", "outdated", "-v", "--version", "-h", "--help"),
		asks: dshWordSet("install", "i", "add", "a", "remove", "rm", "update", "link", "unlink", "pm", "upgrade", "create",
			"c", "init", "publish", "patch", "patch-commit", "exec", "repl", "-e", "--eval", "-p", "--print"),
		forward: dshWordSet("x"), scripts: true, manifest: "package.json"},
	"pipx":       {routine: dshWordSet("list", "environment", "--version", "-h", "--help")},
	"uv":         {values: []string{"--directory", "--project", "--cache-dir", "--color"}, routine: dshWordSet("tree", "version", "help", "--version", "-V", "-h", "--help", "pip list", "pip show", "pip freeze", "pip check", "pip tree", "python list", "python find", "python dir", "cache dir"), forward: dshWordSet("run")},
	"uvx":        {},
	"poetry":     {routine: dshWordSet("show", "check", "about", "env info", "env list", "--version", "-V", "-h", "--help"), forward: dshWordSet("run")},
	"pdm":        {routine: dshWordSet("list", "show", "info", "--version", "-V", "-h", "--help"), forward: dshWordSet("run")},
	"hatch":      {routine: dshWordSet("version", "status", "--version", "-h", "--help"), forward: dshWordSet("run")},
	"pipenv":     {routine: dshWordSet("graph", "--where", "--venv", "--py", "--version", "-h", "--help"), forward: dshWordSet("run")},
	"rye":        {routine: dshWordSet("list", "show", "version", "--version", "-h", "--help"), forward: dshWordSet("run")},
	"pixi":       {routine: dshWordSet("list", "info", "tree", "--version", "-V", "-h", "--help"), forward: dshWordSet("run")},
	"conda":      {routine: dshWordSet("list", "info", "search", "env list", "--version", "-V", "-h", "--help"), forward: dshWordSet("run")},
	"mamba":      {routine: dshWordSet("list", "info", "search", "env list", "--version", "-V", "-h", "--help"), forward: dshWordSet("run")},
	"micromamba": {routine: dshWordSet("list", "info", "search", "env list", "--version", "-h", "--help"), forward: dshWordSet("run")},
	"cargo": {values: []string{"--color", "-Z", "--manifest-path"}, denied: []string{"--config"},
		routine: dshWordSet("build", "b", "check", "c", "test", "t", "run", "r", "bench", "doc", "d", "clean", "fmt",
			"clippy", "tree", "metadata", "fetch", "update", "generate-lockfile", "locate-project", "pkgid", "verify-project",
			"version", "help", "search", "report", "vendor", "package", "new", "init", "fix", "nextest",
			"-V", "--version", "--list", "-h", "--help")},
	"gem": {routine: dshWordSet("list", "search", "info", "contents", "env", "which", "specification", "spec", "help",
		"query", "dependency", "outdated", "-v", "--version", "-h", "--help")},
	"bundle": {routine: dshWordSet("check", "list", "show", "outdated", "info", "platform", "version", "--version", "doctor",
		"licenses", "help", "-h", "--help"), forward: dshWordSet("exec")},
	"composer": {routine: dshWordSet("show", "info", "validate", "diagnose", "depends", "why", "prohibits", "why-not",
		"licenses", "outdated", "audit", "check-platform-reqs", "run-script", "run", "dump-autoload", "dumpautoload", "list",
		"help", "test", "--version", "-V", "-h", "--help"), forward: dshWordSet("exec"), manifest: "composer.json"},
	"dotnet": {routine: dshWordSet("build", "test", "run", "format", "restore", "clean", "publish", "pack", "list", "sln",
		"msbuild", "vstest", "help", "watch", "new list", "new search", "--info", "--version", "--list-sdks",
		"--list-runtimes", "-h", "--help")},
	"brew": {routine: dshWordSet("list", "ls", "info", "search", "--prefix", "--cellar", "--repository", "--version", "-v",
		"config", "doctor", "outdated", "deps", "uses", "leaves", "desc", "log", "cat", "commands", "help", "shellenv",
		"formulae", "casks", "-h", "--help")},
	"apt":      {routine: dshWordSet("list", "search", "show", "policy", "depends", "rdepends", "--version", "help", "-h", "--help")},
	"apt-get":  {routine: dshWordSet("--version", "-v", "help", "-h", "--help", "changelog")},
	"aptitude": {routine: dshWordSet("search", "show", "--version", "-h", "--help")},
	"dnf":      {routine: dshWordSet("list", "info", "search", "repolist", "--version", "help", "-h", "--help")},
	"yum":      {routine: dshWordSet("list", "info", "search", "repolist", "--version", "help", "-h", "--help")},
	"microdnf": {routine: dshWordSet("repoquery", "--version", "--help")},
	"zypper":   {routine: dshWordSet("search", "se", "info", "if", "--version", "-V", "help", "-h", "--help")},
	"apk":      {routine: dshWordSet("info", "search", "list", "policy", "--version", "-V", "-h", "--help")},
	"snap":     {routine: dshWordSet("list", "info", "find", "version", "--version", "help", "-h", "--help")},
	"flatpak":  {routine: dshWordSet("list", "info", "search", "--version", "-h", "--help")},
	"port":     {routine: dshWordSet("installed", "info", "search", "version", "-v", "help")},
	"nix-env":  {routine: dshWordSet("-q", "--query", "--version", "-h", "--help")},
	"nix":      {routine: dshWordSet("--version", "search", "flake show", "flake metadata", "-h", "--help")},
	"choco":    {routine: dshWordSet("list", "search", "info", "--version", "-v", "help", "-h", "-?")},
	"winget":   {routine: dshWordSet("list", "search", "show", "--version", "-v", "--info", "-h", "-?", "--help")},
	"scoop":    {routine: dshWordSet("list", "search", "info", "status", "which", "--version", "help")},
	"rustup":   {routine: dshWordSet("show", "which", "--version", "-V", "help", "-h", "--help", "toolchain list", "target list", "component list")},
	"corepack": {routine: dshWordSet("--version", "-v", "-h", "--help")},
	"asdf":     {routine: dshWordSet("list", "current", "which", "version", "--version", "help"), forward: dshWordSet("exec")},
	"mise":     {routine: dshWordSet("ls", "list", "current", "which", "version", "--version", "-v", "doctor", "help", "-h", "--help")},
	"rtx":      {routine: dshWordSet("ls", "list", "current", "which", "version", "--version", "help")},
	"volta":    {routine: dshWordSet("list", "which", "--version", "-v", "help", "-h", "--help"), forward: dshWordSet("run")},
	"fnm":      {routine: dshWordSet("list", "ls", "current", "--version", "-V", "help", "-h", "--help")},
	"pyenv":    {routine: dshWordSet("versions", "version", "which", "root", "prefix", "--version", "help")},
	"rbenv":    {routine: dshWordSet("versions", "version", "which", "root", "prefix", "--version", "help")},
	"nodenv":   {routine: dshWordSet("versions", "version", "which", "root", "prefix", "--version", "help")},
	"opam":     {routine: dshWordSet("list", "show", "switch list", "--version", "help")},
	"cabal":    {routine: dshWordSet("build", "test", "run", "bench", "check", "list", "info", "--version", "help")},
	"stack":    {routine: dshWordSet("build", "test", "run", "bench", "ls", "path", "--version", "help"), forward: dshWordSet("exec")},
	"luarocks": {routine: dshWordSet("list", "show", "search", "--version", "help")},
	"cpan":     {},
	"cpanm":    {},
	"deno": {routine: dshWordSet("test", "bench", "task", "fmt", "lint", "check", "info", "doc", "compile", "cache",
		"coverage", "types", "help", "--version", "-V", "-h", "--help"), manifest: "deno.json"},
}

// ranManifest notes the manifest whose scripts the command runs, and the config files beside a package.json.
func (st *dshScanState) ranManifest(pm dshPackageManager, cwds []string) {
	if pm.manifest == "" {
		return
	}
	for _, cwd := range cwds {
		st.ran(filepath.Join(cwd, pm.manifest))
		if pm.manifest == "package.json" {
			for _, name := range dshNodeConfigFiles {
				st.ran(filepath.Join(cwd, name))
			}
		}
	}
}

// packageManagerRoutine judges a package manager's command line by its subcommand (dshPackageManager).
func (st *dshScanState) packageManagerRoutine(pm dshPackageManager, tokens []dshShellToken, args []int, cwds, roots []string) bool {
	values := make([]string, len(args))
	for i, idx := range args {
		values[i] = tokens[idx].value
		if slices.ContainsFunc(pm.denied, func(prefix string) bool { return strings.HasPrefix(values[i], prefix) }) {
			return false
		}
	}
	i := 0
	for ; i < len(values); i++ {
		w := values[i]
		if strings.HasPrefix(w, "+") && len(w) > 1 {
			continue // cargo +nightly
		}
		if !strings.HasPrefix(w, "-") || w == "-" {
			break
		}
		if w == "--" {
			i++
			break
		}
		if pm.asks[w] {
			return false // bun -e
		}
		if pm.routine[w] && i == len(values)-1 {
			return true // --version, --help
		}
		if !strings.Contains(w, "=") && slices.Contains(pm.values, w) {
			i++
		}
	}
	if i >= len(values) {
		return pm.bare
	}
	sub := strings.ToLower(values[i])
	next := ""
	if i+1 < len(values) {
		next = strings.ToLower(values[i+1])
	}
	routine := pm.routine[sub+" "+next] || pm.routine[sub]
	switch {
	case pm.routine[sub+" "+next]:
	case pm.asks[sub]:
		return false
	case pm.forward[sub]:
		// The program it starts is judged as a command of its own: `npx vitest` stays routine, `exec git push` asks.
		rest := args[i+1:]
		switch {
		case (sub == "exec" || sub == "x") && pm.manifest == "package.json":
			return st.packageRunRoutine(tokens, rest, cwds, roots)
		case sub == "node":
			rest = args[i:] // yarn node runs node itself
		case len(rest) > 0 && tokens[rest[0]].value != "--" && strings.HasPrefix(tokens[rest[0]].value, "-"):
			return false // a runner's own options are not read here (uv run --with installs)
		}
		return st.forwardedRoutine(tokens, rest, cwds, roots)
	case routine && sub == "audit" && slices.ContainsFunc(values[i+1:], func(v string) bool { return v == "fix" || v == "--fix" }):
		return false // audit fix installs
	case routine:
	case pm.scripts:
		// pnpm build, yarn vitest, bun x.ts: a script of the project's, a program it installed, or a file, by that name.
		st.ranManifest(pm, cwds)
		for _, path := range dshPathsFrom(values[i], cwds) {
			st.ran(path)
		}
		return st.forwardedRoutine(tokens, args[i:], cwds, roots)
	default:
		return false
	}
	st.ranManifest(pm, cwds)
	return true
}

// packageRunRoutine: npx, bunx, npm exec start a package's program — one installed in the workspace, or one they would
// fetch first, unasked when there is no terminal to ask on. One they are told to fetch (a version, a URL, a path,
// --package, --yes), one not installed where they look (dshInstalledPackage), or a shell line (-c, --call) asks;
// otherwise the program and its arguments are judged as a command of their own.
func (st *dshScanState) packageRunRoutine(tokens []dshShellToken, args []int, cwds, roots []string) bool {
	installs := true
	for i := 0; i < len(args); i++ {
		w := tokens[args[i]].value
		switch {
		case w == "--":
			if i+1 < len(args) && installs && !dshInstalledPackage(tokens[args[i+1]].value, cwds, roots) {
				return false
			}
			return st.forwardedRoutine(tokens, args[i+1:], cwds, roots)
		case w == "--no" || w == "--no-install":
			installs = false
		case w == "-q" || w == "--quiet" || w == "--silent":
		case w == "--prefix" || w == "-w" || w == "--workspace":
			i++
		case strings.HasPrefix(w, "--prefix=") || strings.HasPrefix(w, "--workspace="):
		case strings.HasPrefix(w, "-"):
			return false // -y, --yes, -p, --package, -c, --call and options not read here
		default:
			if !dshLocalPackageName(w) || installs && !dshInstalledPackage(w, cwds, roots) {
				return false
			}
			return st.forwardedRoutine(tokens, args[i:], cwds, roots)
		}
	}
	return true
}

// dshInstalledPackage is whether npx finds name installed from each directory the command may run in: a
// node_modules/.bin program or a node_modules package by that name, there or in a directory above it, as a project's
// own and a workspace root's are; a directory the line has yet to make is looked at from its nearest parent on disk.
// A workspace that is not on disk cannot be looked in (a test's, a checkout since removed), and the name's reading
// stands there.
func dshInstalledPackage(name string, cwds, roots []string) bool {
	if len(roots) > 0 {
		if _, err := os.Stat(roots[0]); err != nil {
			return true
		}
	}
	for _, cwd := range cwds {
		found := false
		for dir := cwd; !found; {
			for _, path := range []string{filepath.Join(dir, "node_modules", ".bin", name),
				filepath.Join(dir, "node_modules", ".bin", name+".cmd"), filepath.Join(dir, "node_modules", name, "package.json")} {
				if _, err := os.Stat(path); err == nil {
					found = true
				}
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
		if !found {
			return false
		}
	}
	return true
}

// dshLocalPackageName is a package's bare name (vitest, @playwright/test), not a version, a URL or a path to fetch.
func dshLocalPackageName(spec string) bool {
	name := spec
	if strings.HasPrefix(spec, "@") {
		scope, rest, ok := strings.Cut(spec[1:], "/")
		if !ok || scope == "" {
			return false
		}
		name = rest
	}
	return name != "" && !strings.ContainsAny(name, `@:/\`) && !strings.HasPrefix(name, ".")
}

var dshPipProgram = regexp.MustCompile(`^pip-?[0-9.]*$`) // pip3.12, pip-3.12

// dshPipRoutine lets pip read what is installed; installing, downloading, building wheels, uninstalling and changing
// its configuration ask.
func dshPipRoutine(args []string) bool {
	values := []string{"--proxy", "--retries", "--timeout", "--exists-action", "--trusted-host", "--cert", "--client-cert",
		"--cache-dir", "--log", "--python", "--use-feature", "--use-deprecated", "--keyring-provider"}
	if slices.ContainsFunc(args, func(w string) bool {
		return strings.Contains(w, "://") || slices.Contains([]string{"-i", "--index-url", "--extra-index-url", "--find-links"}, strings.SplitN(w, "=", 2)[0])
	}) {
		return false // another index, which can be an address the request itself carries data to
	}
	for i := 0; i < len(args); i++ {
		w := args[i]
		switch {
		case w == "--version" || w == "-V" || w == "-h" || w == "--help":
			return true
		case strings.HasPrefix(w, "-"):
			if !strings.Contains(w, "=") && slices.Contains(values, w) {
				i++
			}
		default:
			return slices.Contains([]string{"list", "show", "freeze", "check", "inspect", "help"}, w)
		}
	}
	return false
}

// dshCompilers compile, and some at once run, the source files they are named.
var dshCompilers = dshWordSet("gcc", "cc", "c++", "g++", "clang", "clang++", "tcc", "rustc", "zig", "javac", "java",
	"swiftc", "swift", "ghc", "crystal", "nim", "dart", "gfortran", "gccgo")

// goRoutine lets go build, test, vet, run the workspace's packages and read its modules. go install and go get
// fetch and install programs; go run of a pkg@version runs code fetched from elsewhere; go env -w changes every
// session's environment; -exec, -toolexec and -vettool run a program of the caller's choosing; and clearing the
// shared build and module caches reaches every session on the runner.
func (st *dshScanState) goRoutine(args, cwds []string) bool {
	if len(args) == 0 {
		return true
	}
	sub := args[0]
	if !slices.Contains([]string{"build", "test", "vet", "fmt", "run", "list", "doc", "version", "mod", "work", "env",
		"generate", "tool", "clean", "fix", "help", "-h", "--help"}, sub) {
		return false
	}
	for _, v := range args[1:] {
		flag := strings.TrimPrefix(v, "-")
		switch {
		case strings.HasPrefix(flag, "-exec") || strings.HasPrefix(flag, "exec") || strings.HasPrefix(flag, "-toolexec") ||
			strings.HasPrefix(flag, "toolexec") || strings.HasPrefix(flag, "-vettool") || strings.HasPrefix(flag, "vettool"):
			if strings.HasPrefix(v, "-") {
				return false
			}
		case sub == "run" && !strings.HasPrefix(v, "-") && strings.Contains(v, "@"):
			return false
		case !strings.HasPrefix(v, "-") && strings.HasSuffix(v, ".go"):
			for _, path := range dshPathsFrom(v, cwds) {
				st.ran(path)
			}
		case sub == "env" && (v == "-w" || v == "-u"):
			return false
		case sub == "clean" && (v == "-cache" || v == "-modcache" || v == "-fuzzcache" || v == "--cache" || v == "--modcache"):
			return false
		case sub == "tool" && v == "dist":
			return false // builds and installs a toolchain into GOROOT
		}
	}
	return true
}

// ── interpreters ─────────────────────────────────────────────────────────────────────────────────────────────────

// dshInterpreterSpec is how an interpreter is told to run code from its command line or its input instead of from a
// script file, which is what asks: an option that carries code (python -c, node -e, perl -e, php -r), one that reads
// it from the input or a terminal (-, -i), or no script at all.
type dshInterpreterSpec struct {
	code      string   // short options, alone or in a cluster, that carry code, load it, or read it from the input
	takes     string   // short options that take a value: the rest of the cluster, or the next word when they end it
	attached  string   // short options whose optional value can only be the rest of the cluster
	digits    string   // short options whose value is only the digits after them; the cluster goes on past those
	flags     string   // short options that take nothing
	codeLong  []string // long options that carry code
	takesLong []string // long options that take the next word unless written name=value
	flagLong  []string // long options that take nothing; one ending in - names a family (--no-)
	noScript  []string // options that need no script: they print and exit, or find the tests themselves
	module    bool     // python's -m
}

var dshInterpreterFamilies = []struct {
	pattern *regexp.Regexp
	spec    dshInterpreterSpec
}{
	{regexp.MustCompile(`^(?:python|pypy|ipython|jython|micropython|graalpy)|^py$`), // python3.12, python3-dbg, pypy3
		dshInterpreterSpec{code: "ci", takes: "WXQ", flags: "bBdEhIOPqRsSuvVx0123456789.",
			takesLong: []string{"--check-hash-based-pycs"}, flagLong: []string{"--help-env", "--help-xoptions", "--help-all"},
			noScript: []string{"-V", "--version", "-h", "--help", "--help-env", "--help-xoptions", "--help-all"}, module: true}},
	{regexp.MustCompile(`^(?:node|nodejs)[0-9.]*$|^(?:tsx|ts-node|ts-node-esm|esno|vite-node)$`),
		dshInterpreterSpec{code: "epi", takes: "rC", flags: "vhc", codeLong: []string{"--eval", "--print", "--interactive",
			"--inspect", "--inspect-brk", "--inspect-wait", "--inspect-port", "--inspect-publish-uid", "--debug-port"},
			takesLong: []string{"--require", "--import", "--loader", "--experimental-loader", "--conditions", "--input-type",
				"--title", "--icu-data-dir", "--openssl-config", "--redirect-warnings", "--report-dir",
				"--report-filename", "--diagnostic-dir", "--env-file", "--test-name-pattern", "--test-skip-pattern",
				"--test-reporter", "--test-reporter-destination", "--test-concurrency", "--test-timeout", "--test-shard",
				"--max-old-space-size", "--stack-size", "--watch-path"},
			flagLong: []string{"--experimental-", "--no-", "--trace-", "--harmony", "--enable-", "--expose-", "--allow-",
				"--test", "--test-only", "--watch", "--watch-preserve-output", "--check",
				"--preserve-symlinks", "--preserve-symlinks-main", "--pending-deprecation", "--throw-deprecation",
				"--abort-on-uncaught-exception", "--frozen-intrinsics", "--prof", "--cpu-prof", "--heap-prof", "--report-",
				"--use-", "--unhandled-rejections", "--force-", "--disable-", "--zero-fill-buffers", "--version", "--help"},
			noScript: []string{"-v", "--version", "-h", "--help", "--test"}}},
	{regexp.MustCompile(`^perl[0-9.]*$`), dshInterpreterSpec{code: "eEMmdS", takes: "I", attached: "FixCD", digits: "l0",
		flags: "napsTtUuvVwWXch", noScript: []string{"-v", "-V", "-h", "--version", "--help"}}},
	{regexp.MustCompile(`^(?:ruby|jruby|truffleruby)[0-9.]*$`), dshInterpreterSpec{code: "eS", takes: "IrCE",
		attached: "xF", digits: "0WTK", flags: "acdhlnpsvwyU", flagLong: []string{"--verbose", "--yydebug", "--jit", "--jit-", "--yjit",
			"--yjit-", "--disable-", "--enable-", "--disable=", "--enable=", "--copyright", "--backtrace-limit="},
		noScript: []string{"--version", "-h", "--help", "--copyright"}}},
	{regexp.MustCompile(`^php[0-9.]*(?:-cli)?$`), dshInterpreterSpec{code: "rRBEaSdzFf", takes: "ct", flags: "nehHilmqsvw",
		noScript: []string{"-v", "--version", "-h", "--help", "-m", "-i"}}},
	{regexp.MustCompile(`^(?:lua|luajit)[0-9.]*$`), dshInterpreterSpec{code: "ei", takes: "l", flags: "vEW", noScript: []string{"-v"}}},
}

func dshInterpreterFor(ident string) (dshInterpreterSpec, bool) {
	for _, family := range dshInterpreterFamilies {
		if family.pattern.MatchString(ident) {
			return family.spec, true
		}
	}
	return dshInterpreterSpec{}, false
}

// dshPythonModules are the modules `python -m` may run as routine: test runners, linters and formatters, the compiler.
var dshPythonModules = dshWordSet("pytest", "unittest", "py_compile", "compileall", "json.tool", "mypy", "pyflakes",
	"flake8", "pylint", "black", "ruff", "isort", "pycodestyle", "coverage")

// interpreterRoutine lets an interpreter run a script file, and asks for code it is handed on its command line or
// its input. The words after the script are the script's own. An option this does not know may take the next word,
// so after one a word is not yet taken for the script: the options after it are read too.
func (st *dshScanState) interpreterRoutine(spec dshInterpreterSpec, tokens []dshShellToken, args []int, cwds []string) bool {
	known := func(list []string, name string) bool {
		return slices.ContainsFunc(list, func(entry string) bool {
			return entry == name || strings.HasSuffix(entry, "-") && strings.HasPrefix(name, entry) || strings.HasSuffix(entry, "=") && strings.HasPrefix(name, entry)
		})
	}
	noScript, ambiguous := false, false
	for i := 0; i < len(args); i++ {
		w := tokens[args[i]].value
		switch {
		case w == "-":
			return false // the program comes from the input
		case w == "--":
			if i+1 < len(args) {
				return st.interpreterScript(tokens[args[i+1]].value, cwds)
			}
			return noScript
		case strings.HasPrefix(w, "--"):
			name, value, attached := strings.Cut(w, "=")
			switch {
			case slices.Contains(spec.codeLong, name) || attached && dshFetchedCode(value):
				return false
			case slices.Contains(spec.noScript, w):
				noScript = true
			case attached || known(spec.flagLong, name):
			case slices.Contains(spec.takesLong, name):
				i++
				if i < len(args) && dshFetchedCode(tokens[args[i]].value) {
					return false // node --import data:…, --loader https://…
				}
			default:
				ambiguous = true
			}
		case strings.HasPrefix(w, "-") && len(w) > 1:
			noScript = noScript || slices.Contains(spec.noScript, w)
		cluster:
			for j := 1; j < len(w); j++ {
				c := w[j]
				switch {
				case strings.IndexByte(spec.code, c) >= 0:
					return false
				case spec.module && c == 'm':
					module := w[j+1:]
					rest := args[i+1:]
					if module == "" && len(rest) > 0 {
						module, rest = tokens[rest[0]].value, rest[1:]
					}
					if module == "pip" {
						values := make([]string, len(rest))
						for k, idx := range rest {
							values[k] = tokens[idx].value
						}
						return dshPipRoutine(values)
					}
					return dshPythonModules[module]
				case strings.IndexByte(spec.takes, c) >= 0:
					value := w[j+1:]
					if j == len(w)-1 {
						i++
						if i < len(args) {
							value = tokens[args[i]].value
						}
					}
					if dshFetchedCode(value) {
						return false
					}
					break cluster
				case strings.IndexByte(spec.attached, c) >= 0:
					break cluster
				case strings.IndexByte(spec.digits, c) >= 0:
					// perl -l0 and -0777 (-0x1F), ruby -W2: the digits are the value, and the letters after them are
					// options again, so -le is -l -e.
					k := j + 1
					if c == '0' && k < len(w) && (w[k] == 'x' || w[k] == 'X') {
						for k++; k < len(w) && strings.IndexByte("0123456789abcdefABCDEF", w[k]) >= 0; k++ {
						}
					} else {
						for ; k < len(w) && w[k] >= '0' && w[k] <= '9'; k++ {
						}
					}
					j = k - 1
				case strings.IndexByte(spec.flags, c) < 0:
					ambiguous = true
					break cluster
				}
			}
		case ambiguous:
			ambiguous = false // perhaps the value of the option before it
		default:
			return st.interpreterScript(w, cwds)
		}
	}
	return noScript // with no script the code comes from the input, or a terminal
}

// dshFetchedCode is a value an interpreter loads code from that is no file of the workspace's: a URL, or a data:
// URL that is the code itself.
func dshFetchedCode(value string) bool {
	return strings.Contains(value, "://") || strings.HasPrefix(strings.ToLower(value), "data:")
}

// interpreterScript notes the script an interpreter runs. One it would fetch from elsewhere asks, as does one read
// from the input or a terminal (/dev/stdin, /dev/fd/0, /proc/self/fd/0), which is code the line itself hands over.
func (st *dshScanState) interpreterScript(path string, cwds []string) bool {
	if dshFetchedCode(path) || strings.HasPrefix(path, "/dev/") || strings.HasPrefix(path, "/proc/") {
		return false
	}
	for _, p := range dshPathsFrom(path, cwds) {
		st.ran(p)
	}
	return true
}

// shellRoutine lets a POSIX shell run a -c script written in the command line itself, read here like the rest of the
// line. A script file, the shell's input or an interactive shell is never reviewed, and asks.
func (st *dshScanState) shellRoutine(tokens []dshShellToken, args []int, cwds, roots []string) bool {
	command := false
	for i := 0; i < len(args); i++ {
		w := tokens[args[i]].value
		switch {
		case w == "--version" || w == "--help":
			return true
		case w == "--" || w == "-":
			if i+1 >= len(args) {
				return false
			}
			i++
		case strings.HasPrefix(w, "--"):
			if !slices.Contains([]string{"--login", "--noprofile", "--norc", "--posix", "--noediting", "--verbose", "--restricted"}, w) {
				return false // --rcfile, --init-file and options not read here
			}
			continue
		case (strings.HasPrefix(w, "-") || strings.HasPrefix(w, "+")) && len(w) > 1:
			for j := 1; j < len(w); j++ {
				switch w[j] {
				case 'c':
					command = true
				case 'i', 's':
					return false // an interactive shell, or one reading its input
				case 'o', 'O':
					if j == len(w)-1 {
						i++
					}
				}
			}
			continue
		}
		operand := tokens[args[i]]
		if !command {
			for _, p := range dshPathsFrom(operand.value, cwds) {
				st.ran(p)
			}
			return false // a script file, whose contents nothing reviews
		}
		if !operand.staticQuoted {
			return false
		}
		script, ok := dshStripQuotedHeredocs(operand.value)
		return ok && dshCommandStaysInWorkspaceFromCwds(script, cwds, roots, false, st)
	}
	return false // no script: the shell reads its input, or a terminal
}

// dshAwkRoutine lets awk run a program written in the command line that only reads and prints. One that runs a
// command (system, a pipe), reads another file or the environment (getline, ENVIRON, ARGV), writes a file (print >)
// or loads or calls code by a name it computes (@load, @include, @fn, -f, -l, -i) asks.
func dshAwkRoutine(args []string) bool {
	program := ""
	for i := 0; i < len(args); i++ {
		w := args[i]
		switch {
		case w == "--":
			if i+1 < len(args) && program == "" {
				if dshAwkProgramRuns(args[i+1]) {
					return false
				}
				program = args[i+1]
			}
			i = len(args)
		case w == "-F" || w == "-v" || w == "--field-separator" || w == "--assign":
			i++
		case w == "-e" || w == "--source":
			if i+1 >= len(args) || dshAwkProgramRuns(args[i+1]) {
				return false
			}
			program = args[i+1]
			i++
		case strings.HasPrefix(w, "--source="):
			if dshAwkProgramRuns(strings.TrimPrefix(w, "--source=")) {
				return false
			}
			program = w
		case strings.HasPrefix(w, "-F") || strings.HasPrefix(w, "-v") || strings.HasPrefix(w, "--field-separator=") ||
			strings.HasPrefix(w, "--assign="):
		case slices.Contains([]string{"-b", "-c", "-C", "-g", "-h", "-n", "-N", "-O", "-P", "-r", "-s", "-S", "-t", "-V",
			"--characters-as-bytes", "--traditional", "--copyright", "--gen-pot", "--help", "--non-decimal-data",
			"--use-lc-numeric", "--optimize", "--posix", "--re-interval", "--no-optimize", "--sandbox", "--lint-old",
			"--version"}, w):
		case strings.HasPrefix(w, "-"):
			return false // -f, -E, -i, -l, -W and options not read here
		default:
			if program == "" {
				if dshAwkProgramRuns(w) {
					return false
				}
				program = w
			}
		}
	}
	return true
}

// An indirect call (@fn, gawk) can name system by a string it builds.
var dshAwkCodeRuns = regexp.MustCompile(`\bsystem\b|(?:^|[^|])\|(?:[^|]|$)|\|&|\bgetline\b|\bENVIRON\b|\bARGV\b|\bARGC\b|@[A-Za-z_]|\bprintf?\b[^;{}\n]*>`)

func dshAwkProgramRuns(program string) bool { return dshAwkCodeRuns.MatchString(program) }

// ── files and links ──────────────────────────────────────────────────────────────────────────────────────────────

// linkRoutine lets ln make a link only where it points inside the roots: a symbolic link's target is resolved from the
// directory the link is made in, as the system resolves it, not from the command's own directory. `cd sub && ln -s
// .. ../up` makes up point at the workspace's parent, though every word in it names a path inside.
func (st *dshScanState) linkRoutine(args []string, cwds, roots []string) bool {
	symbolic, relative, noTargetDir := false, false, false
	targetDir := ""
	var operands []string
	for i := 0; i < len(args); i++ {
		w := args[i]
		switch {
		case w == "--":
			operands = append(operands, args[i+1:]...)
			i = len(args)
		case w == "--symbolic":
			symbolic = true
		case w == "--relative":
			relative = true
		case w == "--no-target-directory":
			noTargetDir = true
		case w == "-t" || w == "--target-directory" || w == "-S" || w == "--suffix":
			if i+1 >= len(args) {
				return false
			}
			if w == "-t" || w == "--target-directory" {
				targetDir = args[i+1]
			}
			i++
		case strings.HasPrefix(w, "--target-directory="):
			targetDir = strings.TrimPrefix(w, "--target-directory=")
		case slices.Contains([]string{"--force", "--interactive", "--no-dereference", "--verbose", "--logical", "--physical",
			"--directory", "--backup"}, w) || strings.HasPrefix(w, "--backup=") || strings.HasPrefix(w, "--suffix="):
		case strings.HasPrefix(w, "-") && len(w) > 1 && !strings.HasPrefix(w, "--"):
			for j := 1; j < len(w); j++ {
				switch c := w[j]; c {
				case 's':
					symbolic = true
				case 'r':
					relative = true
				case 'T':
					noTargetDir = true
				case 'f', 'i', 'n', 'v', 'b', 'L', 'P', 'd', 'F', 'h', 'w':
				case 't', 'S':
					value := w[j+1:]
					if value == "" {
						if i+1 >= len(args) {
							return false
						}
						i++
						value = args[i]
					}
					if c == 't' {
						targetDir = value
					}
					j = len(w)
				default:
					return false
				}
			}
		case strings.HasPrefix(w, "-") && w != "-":
			return false
		default:
			operands = append(operands, w)
		}
	}
	type link struct{ target, name string }
	var links []link
	switch {
	case targetDir != "":
		for _, target := range operands {
			links = append(links, link{target, filepath.Join(targetDir, filepath.Base(target))})
		}
	case len(operands) == 1:
		links = append(links, link{operands[0], filepath.Base(operands[0])})
	case len(operands) == 2:
		links = append(links, link{operands[0], operands[1]})
		if !noTargetDir {
			// The name may be a directory, which the link is then made in.
			links = append(links, link{operands[0], filepath.Join(operands[1], filepath.Base(operands[0]))})
		}
	case len(operands) > 2:
		dir := operands[len(operands)-1]
		for _, target := range operands[:len(operands)-1] {
			links = append(links, link{target, filepath.Join(dir, filepath.Base(target))})
		}
	default:
		return false
	}
	for _, l := range links {
		if strings.ContainsAny(l.target+l.name, "$`*?[~") || dshNamesGitDir(l.target) {
			return false // a link into a repository's own directory is a way to write its config and hooks
		}
		for _, cwd := range cwds {
			name := l.name
			if !filepath.IsAbs(name) {
				name = filepath.Join(cwd, name)
			}
			st.wrote(name)
			target := l.target
			if symbolic && (relative || !filepath.IsAbs(target) && slices.Contains(strings.Split(filepath.ToSlash(target), "/"), "..")) {
				return false // inside from here, perhaps not once the link is moved (dshEscapableLink); -r writes such a target
			}
			switch {
			case filepath.IsAbs(target):
			case !symbolic || relative:
				target = cwd + string(filepath.Separator) + target // a hard link's, or ln -r's, from the command's directory
			default:
				target = filepath.Dir(name) + string(filepath.Separator) + target
			}
			if !codexPathWithinRoots(filepath.Clean(target), roots) || !dshPathResolvesWithinRoots(target, roots) ||
				!codexPathWithinRoots(name, roots) || !dshPathResolvesWithinRoots(filepath.Dir(name), roots) {
				return false
			}
		}
	}
	return true
}

// copyRoutine records the files cp, mv, install, tee and a local rsync write, and refuses the ways they make links
// (cp -s, or moving a link that climbs with ..) or reach another system (an rsync host:path, or its remote shell).
func (st *dshScanState) copyRoutine(ident string, args []string, cwds []string) bool {
	for i := 0; i < len(args); i++ {
		w := args[i]
		switch {
		case w == "--":
		case ident == "cp" && (w == "--symbolic-link" || strings.HasPrefix(w, "-") && !strings.HasPrefix(w, "--") && dshShortOptionBefore(w, 's', "St")):
			return false
		case ident == "rsync" && (w == "-e" || strings.HasPrefix(w, "--rsh") || strings.HasPrefix(w, "--rsync-path") ||
			strings.HasPrefix(w, "-") && !strings.HasPrefix(w, "--") && dshShortOptionBefore(w, 'e', "")):
			return false
		case ident == "rsync" && !strings.HasPrefix(w, "-") && strings.Contains(w, ":"):
			return false
		case strings.HasPrefix(w, "-"):
		default:
			for _, path := range dshPathsFrom(w, cwds) {
				if dshEscapableLink(path) {
					return false
				}
				st.wrote(path)
			}
		}
	}
	return true
}

// dshEscapableLink is an existing link whose target climbs with ..: it leads inside where it is, and may lead outside
// once moved or copied as a link to a shallower directory.
func dshEscapableLink(path string) bool {
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&os.ModeSymlink == 0 {
		return false
	}
	target, err := os.Readlink(path)
	return err != nil || !filepath.IsAbs(target) && slices.Contains(strings.Split(filepath.ToSlash(target), "/"), "..")
}

// dshShortOptionBefore reports a short-option cluster that holds letter before any option that takes the rest of the
// cluster as its value.
func dshShortOptionBefore(cluster string, letter byte, takesRest string) bool {
	for j := 1; j < len(cluster); j++ {
		if cluster[j] == letter {
			return true
		}
		if strings.IndexByte(takesRest, cluster[j]) >= 0 {
			return false
		}
	}
	return false
}

// dshTarRoutine lets tar create and list archives. Extracting one can make links anywhere its entries say, so it asks,
// as do the options that start a program (-I, --to-command, --checkpoint-action, -F) and an archive on another host.
func dshTarRoutine(args []string) bool {
	archiveNext := false
	forceLocal := slices.Contains(args, "--force-local")
	for i, w := range args {
		if archiveNext {
			if strings.Contains(w, ":") && !forceLocal {
				return false
			}
			archiveNext = false
			continue
		}
		switch {
		case i == 0 && !strings.HasPrefix(w, "-"):
			// The traditional bundle of options, such as xzf.
			if strings.ContainsAny(w, "xIF") {
				return false
			}
			archiveNext = strings.HasSuffix(w, "f")
		case w == "--extract" || w == "--get" || w == "--file":
			if w != "--file" {
				return false
			}
			archiveNext = true
		case strings.HasPrefix(w, "--file="):
			if strings.Contains(strings.TrimPrefix(w, "--file="), ":") && !forceLocal {
				return false
			}
		case slices.ContainsFunc([]string{"--to-command", "--use-compress-program", "--checkpoint-action", "--info-script",
			"--new-volume-script", "--rsh-command", "--rmt-command"}, func(p string) bool { return strings.HasPrefix(w, p) }):
			return false
		case strings.HasPrefix(w, "-") && !strings.HasPrefix(w, "--"):
			for j := 1; j < len(w); j++ {
				c := w[j]
				if c == 'x' || c == 'I' || c == 'F' {
					return false
				}
				if strings.IndexByte("fCTXbKLNgVH", c) >= 0 {
					archiveNext = c == 'f' && j == len(w)-1
					break
				}
			}
		}
	}
	return true
}

// dshFindRoutine lets find search and print. -delete deletes what it finds; -exec and -ok start a program on the
// names it finds, which stays routine only for a program that reads them (dshStdinArgPrograms) — never a shell.
func dshFindRoutine(args []string) bool {
	for i, w := range args {
		switch w {
		case "-delete":
			return false
		case "-exec", "-execdir", "-ok", "-okdir":
			if i+1 >= len(args) {
				return false
			}
			ident := dshProgramIdentity(args[i+1])
			if !dshStdinArgPrograms[ident] || ident == "rg" {
				return false
			}
		}
	}
	return true
}

// makeRoutine notes the makefile make runs, for one written in the same line, and refuses a makefile given as text.
func (st *dshScanState) makeRoutine(args []string, cwds []string) bool {
	dirs := cwds
	var files []string
	for i := 0; i < len(args); i++ {
		w := args[i]
		switch {
		case w == "-E" || strings.HasPrefix(w, "--eval"):
			return false
		case codexShellEnvAssignment(w) && (dshRoutineEnvOverride(w) || dshAssignmentHoldsCommand(w) || strings.HasPrefix(w, ".SHELL")):
			return false
		case w == "-f" || w == "--file" || w == "--makefile":
			if i+1 >= len(args) || args[i+1] == "-" {
				return false
			}
			files = append(files, args[i+1])
			i++
		case w == "-C" || w == "--directory":
			if i+1 < len(args) {
				var moved []string
				for _, cwd := range dirs {
					moved = append(moved, dshPathsFrom(args[i+1], []string{cwd})...)
				}
				dirs = moved
				i++
			}
		}
	}
	if len(files) == 0 {
		files = []string{"Makefile", "makefile", "GNUmakefile"}
	}
	for _, file := range files {
		for _, path := range dshPathsFrom(file, dirs) {
			st.ran(path)
		}
	}
	return true
}

// ── other systems ────────────────────────────────────────────────────────────────────────────────────────────────

// dshClusterReads are the cluster and infrastructure subcommands that only read; every other one asks.
var dshClusterReads = map[string]map[string]bool{
	"kubectl":   dshWordSet("get", "describe", "logs", "top", "version", "explain", "api-resources", "api-versions", "cluster-info"),
	"helm":      dshWordSet("list", "ls", "status", "get", "history", "show", "search", "template", "lint", "version", "env"),
	"terraform": dshWordSet("validate", "fmt", "version", "show", "output", "providers", "graph"),
	"tofu":      dshWordSet("validate", "fmt", "version", "show", "output", "providers", "graph"),
}

// dshGitHubRoutine lets gh read: pull requests, issues, runs, releases, workflows, a repository, search and GET
// requests to the API. Every change asks, as do a token print, a browser and an extension gh does not ship.
func dshGitHubRoutine(args []string) bool {
	if len(args) == 0 {
		return true
	}
	reads := map[string][]string{
		"pr":       {"view", "list", "diff", "checks", "status"},
		"issue":    {"view", "list", "status"},
		"run":      {"view", "list", "watch"},
		"release":  {"view", "list"},
		"workflow": {"view", "list"},
		"repo":     {"view", "list"},
		"auth":     {"status"},
		"secret":   {"list"},
		"variable": {"list"},
		"label":    {"list"},
		"cache":    {"list"},
		"search":   nil,
		"status":   nil,
		"api":      nil,
	}
	allowed, known := reads[args[0]]
	switch {
	case args[0] == "--version" || args[0] == "--help" || args[0] == "help":
		return true
	case !known:
		return false
	case args[0] == "api":
		for i, w := range args[1:] {
			switch {
			case w == "-X" || w == "--method":
				if i+2 >= len(args) || !strings.EqualFold(args[i+2], "GET") {
					return false
				}
			case strings.HasPrefix(w, "-X") && len(w) > 2:
				if !strings.EqualFold(strings.TrimPrefix(w[2:], "="), "GET") {
					return false
				}
			case strings.HasPrefix(w, "--method="):
				if !strings.EqualFold(strings.TrimPrefix(w, "--method="), "GET") {
					return false
				}
			case w == "-f" || w == "-F" || strings.HasPrefix(w, "--field") || strings.HasPrefix(w, "--raw-field") ||
				strings.HasPrefix(w, "--input") || strings.HasPrefix(w, "-f") || strings.HasPrefix(w, "-F"):
				return false
			}
		}
		return true
	case allowed == nil:
		return true
	}
	return len(args) > 1 && slices.Contains(allowed, args[1]) && !slices.Contains(args, "--show-token") && !slices.Contains(args, "--web")
}

// ── links on disk ────────────────────────────────────────────────────────────────────────────────────────────────

// dshPathResolvesWithinRoots reports whether an absolute path that names a place inside the roots as written is still
// inside them once the links on its existing part are followed, as the system follows them: `up/x` with up a link to
// the workspace's parent is outside, and so is `up/../x`. The part that does not exist yet cannot pass through a link
// that exists now. A link that cannot be read, a loop, or too many links is not inside.
func dshPathResolvesWithinRoots(path string, roots []string) bool {
	if runtime.GOOS == "windows" {
		return true // drive, junction and reparse-point rules are not followed here; the lexical checks stand
	}
	physical, ok := dshPhysicalPath(path)
	if !ok {
		return false
	}
	if codexPathWithinRoots(physical, roots) {
		return true
	}
	// A root may sit behind a link itself (macOS's /tmp is /private/tmp).
	for _, root := range roots {
		if resolved, ok := dshPhysicalPath(root); ok && codexPathWithinRoots(physical, []string{resolved}) {
			return true
		}
	}
	return false
}

// dshWordResolvesWithinRoots applies dshPathResolvesWithinRoots to a word that may name a path from cwd. An option,
// a URL and the shell's own devices are not paths here, and on Windows, where this reading does not follow the
// drive and junction rules, links are not followed.
func dshWordResolvesWithinRoots(word, cwd string, roots []string) bool {
	if runtime.GOOS == "windows" || word == "" || strings.HasPrefix(word, "-") || strings.Contains(word, "://") ||
		word == "/dev/null" || word == "/dev/stdout" || word == "/dev/stderr" || word == "/dev/stdin" || strings.HasPrefix(word, "/dev/fd/") {
		return true
	}
	path := word
	if !filepath.IsAbs(path) {
		path = cwd + string(filepath.Separator) + word
	}
	return dshPathResolvesWithinRoots(path, roots)
}

// dshGlobStaysInRoots reads an unquoted glob the way the shell expands it, and requires every name it matches to
// resolve inside the roots: u* is up when up is the only name it matches. The part before the first wildcard is
// resolved as the system resolves it, links and .. included, and the rest is matched from there. A pattern this cannot
// expand as the shell would (an escape, a variable, a .. after a wildcard) asks. ** is matched as one level, which is
// what it means to bash without globstar.
func dshGlobStaysInRoots(pattern, cwd string, roots []string) bool {
	if runtime.GOOS == "windows" {
		return true
	}
	pattern = dshPWDExpansion.ReplaceAllLiteralString(pattern, cwd)
	if strings.ContainsAny(pattern, "\\$`") {
		return false
	}
	if !filepath.IsAbs(pattern) {
		pattern = cwd + string(filepath.Separator) + pattern
	}
	parts := strings.Split(pattern, string(filepath.Separator))
	first := slices.IndexFunc(parts, func(part string) bool { return strings.ContainsAny(part, "*?[") })
	if first < 0 {
		return true
	}
	rest := parts[first:]
	if slices.Contains(rest, "..") {
		return false
	}
	// Every match lies under the fixed prefix, so a prefix a link takes out of the roots asks before anything is
	// expanded: a link to / must not have the classifier walk the whole disk.
	dir, ok := dshPhysicalPath(strings.Join(parts[:first], string(filepath.Separator)) + string(filepath.Separator))
	if !ok || !dshPathResolvesWithinRoots(dir, roots) {
		return false
	}
	for i, part := range rest {
		rest[i] = strings.ReplaceAll(part, "**", "*")
	}
	matches, err := filepath.Glob(filepath.Join(append([]string{dir}, rest...)...))
	if err != nil {
		// The shell leaves a pattern it cannot read as it is: [ is test.
		return filepath.Base(pattern) == "[" || filepath.Base(pattern) == "[["
	}
	if len(matches) > 4096 {
		return false
	}
	for _, match := range matches {
		if !dshPathResolvesWithinRoots(match, roots) {
			return false
		}
	}
	return true
}

// dshPhysicalPath follows the links on an absolute path component by component, .. included, the way the system
// resolves it; from the first component that does not exist the rest is joined as written.
func dshPhysicalPath(path string) (string, bool) {
	path = filepath.FromSlash(path)
	if !filepath.IsAbs(path) {
		return "", false
	}
	sep := string(filepath.Separator)
	volume := filepath.VolumeName(path)
	resolved := volume + sep
	pending := strings.Split(path[len(volume):], sep)
	for hops := 0; len(pending) > 0; {
		part := pending[0]
		pending = pending[1:]
		switch part {
		case "", ".":
			continue
		case "..":
			resolved = filepath.Dir(resolved)
			continue
		}
		next := filepath.Join(resolved, part)
		info, err := os.Lstat(next)
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
			return filepath.Join(append([]string{next}, pending...)...), true
		}
		if err != nil {
			return "", false
		}
		if info.Mode()&os.ModeSymlink == 0 {
			resolved = next
			continue
		}
		if hops++; hops > 40 {
			return "", false
		}
		target, err := os.Readlink(next)
		if err != nil {
			return "", false
		}
		target = filepath.FromSlash(target)
		if filepath.IsAbs(target) {
			volume = filepath.VolumeName(target)
			resolved = volume + sep
			target = target[len(volume):]
		}
		pending = append(strings.Split(target, sep), pending...)
	}
	return resolved, true
}
