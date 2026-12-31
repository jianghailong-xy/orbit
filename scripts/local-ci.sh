#!/usr/bin/env bash
# Run ci.yml's jobs on this machine, for the loop where waiting on a GitHub run (queueing, and a
# push cancelling the run before it) costs more than the checks themselves.
#
#   scripts/local-ci.sh                     # every Linux job below, with a 24-spec pg sample
#   scripts/local-ci.sh --fast              # the quick signal: skips go-runner, the web/apiserver
#                                           #   node tests, pg and images
#   scripts/local-ci.sh --pg-all            # all 800+ pg specs instead of the sample
#   scripts/local-ci.sh --images            # also build and boot the apiserver and web images
#   scripts/local-ci.sh gateway swift       # just the named jobs
#   scripts/local-ci.sh --list
#
# Jobs and what they run, mirroring .github/workflows/ci.yml:
#   audit         node scripts/npm-audit-gate.mjs            (Dependency audit)
#   client-audits bash scripts/ci/nav-push-gate.sh + the font-token grep   (Client CI, Linux half)
#   javascript    the JavaScript job: install, buf lint, docs and release checks, prisma, build,
#                 then the shared, apiserver and web tests
#   gateway       go test -race ./... in src/link-gateway     (Go link gateway)
#   agent-eval    scripts/agent-eval.sh deterministic          (Agent contract eval)
#   go-runner     go test -timeout $GO_TEST_TIMEOUT ./... in src/runner-go  (Go runner), as two processes
#                   side by side: one runs the tests -run matches, the other -skips that same pattern, so
#                   between them every test runs once. The package takes over 30 min in one process, mostly
#                   waiting, and its tests set the process's environment, so they cannot share one in parallel.
#                   GO_TEST_TIMEOUT (each process's; default 45m; digits then s, m or h, else refused) and
#                   GO_TEST_SKIP (a go test -skip pattern, default none) are read from the caller's environment,
#                   as is GO_TEST_TMPDIR (the tests' TMPDIR, default none; an Orbit sandbox needs one on its tmpfs,
#                   docs/sandbox-operations.md "The Go runner job in a sandbox");
#                   run with -json through scripts/ci/go-test-progress.go, which prints a line per
#                   finished test (a package can take ~30 min here, and a step with no output is
#                   killed as stalled) and the full output of each failing one; those lines go to
#                   this script's stdout as well as to the job's log
#   go-runner-sandbox, go-runner-kernel   (only when named) go-runner in two steps, for a CI whose machines are Orbit
#                   sandboxes: the first is go-runner without the tests in $kernel_tests, which gVisor cannot
#                   pass; the second runs exactly those, as root on a machine with its own Linux kernel, and
#                   fails unless every one of them passed, a skip included. Run both: neither is go-runner alone
#   swift         swift test in src/macos/OrbitKit, in swift:6.1  (Swift core)
#   pg            24 pg specs (or all, --pg-all) against a throwaway PostgreSQL
#   images        docker build of both images, then scripts/image-boot-check.sh
#
# macOS and iOS builds/tests need Xcode and do not run on this Linux host; run them on the Mac
# mini workspace (`orbit-ws05`, via Orbit `delegate`), not on GitHub Actions. Everything else a
# Linux CI runner does is in this list.
#
# Each job's full log goes to a directory under ${LOCAL_CI_LOGS:-~/.cache/orbit-local-ci/logs};
# a failing job prints the tail of its log. Exit status is non-zero if any job failed.
# While a job runs, a line with its elapsed seconds and its latest output line is printed at most
# once a minute (LOCAL_CI_PROGRESS_SECONDS), and only when the job wrote something since the last
# one: a caller that kills a step with no output for 30 minutes then stops a hung job, not a slow
# healthy one. The line is read from this run's own copy of the output, never from the log, whose
# path every run on the host shares. go-runner prints its own lines instead (below).
# test/local-ci-run.test.mjs (npm run test:local-ci) drives this helper with fake jobs.
#
# Do not edit, merge or switch this checkout while a job runs: swift and the npm build read the
# tree as it is, and a file changing under them fails as "modified during the build".
#
# go-runner runs under a clean environment (env -i with PATH, HOME and the Go cache), as CI's
# runner has: this session's *_TOKEN / ANTHROPIC_* / CLAUDE_* variables otherwise make the
# region-check tests read a login that the clean runner never has. Tests that drive an engine
# installed on this machine (agy, for the Antigravity contract) can still fail here and not on CI.
set -uo pipefail

root=$(git rev-parse --show-toplevel) || { echo "not in a git checkout" >&2; exit 2; }
cd "$root"

all_jobs=(audit client-audits gateway agent-eval swift javascript go-runner pg)
fast_skip="javascript-tests go-runner pg images"
# What a gVisor sandbox lacks, test by test: docs/sandbox-operations.md "The Go runner job in a sandbox".
kernel_tests=(
  TestManagedToolKernelOOMNotice TestReportKernelOOMReturnsTheWatchdogNotice  # a zombie's exit status in /proc
  TestClaudeShellLauncherReportsOnlyAKernelKill
  TestAPongGoesAtOnceWhileTheUploadFillsTheSendBuffer                         # SIOCOUTQ on a TCP socket
  TestMountSweep                                                              # mtime of a write through mmap on tmpfs
  TestMountW3LinkCut TestLandingStepMountSlowTree TestLandingStepMountSlowTreeReattach  # mount(2) of FUSE, as root
  TestLandingStepMountStoppedDaemonIsLost TestLandingStepMountLostSaysWhy
)
logs=${LOCAL_CI_LOGS:-$HOME/.cache/orbit-local-ci/logs}
swift_scratch=${LOCAL_CI_SWIFT_SCRATCH:-$HOME/.cache/orbit-local-ci/swift}

fast=0; pg_all=0; with_images=0; jobs=()
while [ $# -gt 0 ]; do
  case "$1" in
    --fast) fast=1 ;;
    --pg-all) pg_all=1 ;;
    --images) with_images=1 ;;
    --list) printf '%s\n' "${all_jobs[@]}" images go-runner-sandbox go-runner-kernel; exit 0 ;;
    -h|--help) sed -n '2,54p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) jobs+=("$1") ;;
  esac
  shift
done
if [ ${#jobs[@]} -eq 0 ]; then
  jobs=("${all_jobs[@]}")
  if [ "$fast" = 1 ]; then
    quick=()
    for j in "${jobs[@]}"; do case "$j" in go-runner|pg) ;; *) quick+=("$j") ;; esac; done
    jobs=("${quick[@]}")
  fi
  [ "$with_images" = 1 ] && jobs+=(images)
fi

mkdir -p "$logs"
declare -A status duration
failed=0

run() { # run [--own-progress] <job> <command...>
  local own=0; [ "$1" = --own-progress ] && { own=1; shift; }
  local job=$1; shift
  local log=$logs/$job.log start end mine out tee_pid mon= rc i
  local every=${LOCAL_CI_PROGRESS_SECONDS:-60}
  echo "==> $job: $*"
  start=$(date +%s)
  # The job writes into a pipe; tee copies it to the log and to a file of this run alone, which
  # the progress lines read: the log's path is shared with every other run on the host.
  mine=$(mktemp "${TMPDIR:-/tmp}/local-ci-$job.XXXXXX")
  exec {out}> >(exec tee "$log" >"$mine" 3>&-); tee_pid=$!
  if [ "$own" = 0 ]; then # its children write to their own pipes or /dev/null, never to stdout
    ( seen=0; next=$((start + every))
      while sleep 1 >/dev/null && kill -0 $$; do
        now=$(date +%s); [ "$now" -ge "$next" ] || continue
        size=$(stat -c %s "$mine"); [ "$size" -gt "$seen" ] || continue
        seen=$size; next=$((now + every))
        echo "    $job $((now - start))s: $(tail -c 4096 "$mine" | tr '\r' '\n' |
          tr -d '\000-\010\013-\032\034-\037\177' | # Everything a terminal acts on but colours, which the reader draws.
          sed -E 's/\x1b\[[0-9;?]*[ABCDEFGHJKhl]//g; s/^[[:space:]]+//; s/[[:space:]]+$//' |
          grep -vE $'^(\x1b\\[[0-9;]*m|[[:space:]])*$' | tail -n 1 | cut -c 1-200 |
          sed -E 's/\x1b(\[[0-9;]*)?$//; /\x1b/s/$/\x1b[0m/')"
      done ) 2>/dev/null {out}>&- 3>&- & mon=$!
  fi
  "$@" >&"$out" 2>&1 {out}>&-; rc=$?
  exec {out}>&-
  [ -z "$mon" ] || { kill "$mon"; wait "$mon"; } 2>/dev/null
  # tee ends when the last writer closes the pipe; a process the job left behind may hold it open.
  for i in $(seq 20); do kill -0 "$tee_pid" 2>/dev/null || break; sleep 0.1; done
  kill "$tee_pid" 2>/dev/null; rm -f "$mine"
  if [ "$rc" = 0 ]; then status[$job]=ok; else status[$job]=FAILED; failed=1; fi
  end=$(date +%s); duration[$job]=$((end - start))
  case ${status[$job]} in
    ok) echo "    ok ($((end - start))s)" ;;
    *)  echo "    FAILED ($((end - start))s) — log: $log"; tail -40 "$log" | sed 's/^/    | /' ;;
  esac
}

need() { # need <job> <command> — a missing tool is a refusal, not a pass
  if ! command -v "$2" >/dev/null 2>&1; then
    echo "    cannot run $1: $2 is not installed" >&2
    status[$1]=blocked; duration[$1]=0; failed=1
    return 1
  fi
}

javascript_steps=(prisma:generate build test:docs docs:check test:release-identity test:supply-chain
                  test:upgrade-source-sha test:upgrade-runner-link test:upgrade-two-stage
                  test:compose-topology test:pg-backup-offhost test:k3s-backup test:ceph-csi-metrics test:registry-prune test:macos-runner-signing
                  test:local-ci)
js() {
  bash scripts/worktree-overlay.sh || return 1
  if command -v npx >/dev/null 2>&1; then npx --yes buf lint contracts/runner-link || return 1; fi
  node --test test/already-coordinating-eval.test.mjs || return 1
  local step
  for step in "${javascript_steps[@]}"; do npm run "$step" || return 1; done
  node scripts/gen-i18n.mjs --check || return 1
  npm test -w @orbit/shared || return 1
  if [ "$fast" = 0 ]; then
    npm test -w @orbit/apiserver || return 1
    npm test -w @orbit/web || return 1
  fi
}
pg_specs() {
  local list
  if [ "$pg_all" = 1 ]; then
    list=$(git ls-files 'src/apiserver/**/*.pg.spec.ts' | sort)
  else
    local service_spec=src/apiserver/src/managed-runners/service-lifecycle.pg.spec.ts
    list=$({ git ls-files 'src/apiserver/**/*.pg.spec.ts' | sort | awk 'NR % 35 == 1' | head -24; echo "$service_spec"; } | sort -u)
  fi
  # shellcheck disable=SC2086 # the specs are paths with no spaces
  bash scripts/run-pg-spec.sh $list
}
images() {
  docker build -f src/apiserver/Dockerfile -t orbit-apiserver:local . || return 1
  docker build -f src/web/Dockerfile --build-arg ORBIT_SOURCE_SHA="$(git rev-parse HEAD)" \
    -t orbit-web:local . || return 1
  ORBIT_APISERVER_IMAGE=orbit-apiserver:local ORBIT_WEB_IMAGE=orbit-web:local \
    bash scripts/image-boot-check.sh
}

for job in "${jobs[@]}"; do
  case "$job" in
    audit)         need audit node && run audit node scripts/npm-audit-gate.mjs ;;
    client-audits) run client-audits bash -c '
        hits=$(grep -rn "system(size" src/macos/OrbitApp/Sources src/ios/Sources --include="*.swift" \
               | grep -v "Views/Typography.swift" || true)
        [ -z "$hits" ] || { echo "$hits"; echo "bare system(size:) outside Views/Typography.swift"; exit 1; }
        bash scripts/ci/nav-push-gate.sh' ;;
    javascript)    need javascript node && run javascript js ;;
    gateway)       need gateway go && run gateway bash -c 'cd src/link-gateway && go test -race ./...' ;;
    agent-eval)    need agent-eval go && run agent-eval scripts/agent-eval.sh deterministic ;;
    go-runner|go-runner-sandbox|go-runner-kernel)
                   go_skip=${GO_TEST_SKIP:-} go_only=
                   kernel_pattern="^($(IFS='|'; echo "${kernel_tests[*]}"))\$"
                   case "$job" in
                     go-runner-sandbox)
                       go_skip=$kernel_pattern${go_skip:+|$go_skip}
                       echo "go-runner-sandbox leaves ${#kernel_tests[@]} tests to go-runner-kernel: ${kernel_tests[*]}" ;;
                     go-runner-kernel)
                       if [ "$(id -u)" != 0 ] || [ ! -c /dev/fuse ] || [[ $(uname -r) == *gvisor* ]]; then
                         echo "    cannot run $job: it needs root, /dev/fuse and a Linux kernel of the machine's own" >&2
                         status[$job]=blocked; duration[$job]=0; failed=1; continue
                       fi
                       go_skip= go_only=$kernel_pattern ;;
                   esac
                   go_timeout=${GO_TEST_TIMEOUT:-45m}
                   [[ $go_timeout =~ ^[0-9]+(s|m|h)$ ]] || {
                     echo "GO_TEST_TIMEOUT=$go_timeout is not a Go duration (digits then s, m or h); refused" >&2
                     exit 2; }
                   # fd 3 is this script's stdout: the progress lines go to it as well as to the
                   # log, so a caller that kills a step with no output sees each finished test.
                   # go test and the filter get it closed, so no process they leave behind holds it.
                   # Written through fd 3 itself, not tee /dev/fd/3: reopening a file there starts at
                   # offset 0 and overwrites the lines this script has already written.
                   # --own-progress: run prints no progress lines of its own here, so none shows twice.
                   need "$job" go && run --own-progress "$job" env -i PATH="$PATH" HOME="$HOME" \
                     GOPATH="$(go env GOPATH)" GOCACHE="$(go env GOCACHE)" GOMODCACHE="$(go env GOMODCACHE)" \
                     GO_TEST_TIMEOUT="$go_timeout" GO_TEST_SKIP="$go_skip" \
                     GO_TEST_ONLY="$go_only" KERNEL_TESTS="${kernel_tests[*]}" \
                     ${GO_TEST_TMPDIR:+TMPDIR="$GO_TEST_TMPDIR"} \
                     bash -c 'set -o pipefail
                       half() {
                         (cd src/runner-go && go test -json -timeout "$GO_TEST_TIMEOUT" "$@" ./... 3>&-) 2>&1 |
                           go run scripts/ci/go-test-progress.go 3>&- |
                           while IFS= read -r l || [ -n "$l" ]; do printf "%s\n" "$l"; printf "%s\n" "$l" >&3; done
                       }
                       if [ -n "$GO_TEST_ONLY" ]; then
                         out=$(half -count=1 -run "$GO_TEST_ONLY"); rc=$?; printf "%s\n" "$out"
                         for t in $KERNEL_TESTS; do
                           grep -qE "^--- PASS [^ ]+ $t \(" <<<"$out" || { echo "$t did not pass here"; rc=1; }
                         done
                         exit "$rc"
                       fi
                       first="^Test[A-K]" # about half of the time
                       half -run "$first" ${GO_TEST_SKIP:+-skip "$GO_TEST_SKIP"} & one=$!
                       half -skip "$first${GO_TEST_SKIP:+|$GO_TEST_SKIP}"; two=$?
                       wait "$one" && [ "$two" = 0 ]' 3>&1 ;;
    swift)         need swift docker && { mkdir -p "$swift_scratch";
                     run swift docker run --rm --memory=8g -v "$root":/w:ro -v "$swift_scratch":/sb \
                       -w /w/src/macos/OrbitKit swift:6.1 swift test --scratch-path /sb; } ;;
    pg)            need pg docker && run pg pg_specs ;;
    images)        need images docker && run images images ;;
    *) echo "unknown job: $job (see --list)" >&2; exit 2 ;;
  esac
done

echo; echo "== summary"
for job in "${jobs[@]}"; do
  printf '  %-17s %-8s %ss\n' "$job" "${status[$job]:-skipped}" "${duration[$job]:-0}"
done
[ "$fast" = 1 ] && echo "  (--fast skipped: $fast_skip)"
exit "$failed"
