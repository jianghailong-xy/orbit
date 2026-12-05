# SUP-LAB: the k3s-lab rows of plan §6.11's SUP row

Lab only, not product code. The rows run SUP's daemon (`src/sandbox-init`, image from
`deploy/managed-runner/sandbox-base/Dockerfile`) in a gVisor Pod of v1's shape (B1b's `k8s/` manifests, namespace
`sup-lab` with a copy of v1's NetworkPolicy) on the managed-runner lab VM (`scripts/managed-runner/lab/`), against
RUN's file server (`src/runner-go/mountfs`) on the VM.

- `mountlab/`: the runner side. It serves a directory through `mountfs.Server` to `ctl mount` over
  `k3s kubectl exec -i sbx -- /.orbit/init ctl mount ID`, the pods/exec path the apiserver relays in production,
  carrying ctl's frames (kind 4 for the mount, kind 3 for ctl's JSON) itself. Its control socket can stall the link
  both ways, cut the exec stream (it then attaches again at once with `ctl mount-attach`), run a barrier and
  unmount (END, then `ctl unmount`).
- `probe/`: B1c's `b1cprobe`, plus the longest single call in `watch` and an `access` subcommand.
- `sup_lab.py`: the rows (`mount`, `stale` = TestMountStalenessBound, `access` = TestMountAccessWithoutDaemon,
  `access-cached`, `local`, `reattach`, `stop`). Each check prints PASS or FAIL; each row appends a JSON line to
  `results.jsonl`.

mountlab needs `orbit/mountfs`, which is on RUN's branch and not yet on this one. Build both binaries in a tree that
has it: this branch plus RUN's `src/runner-go/mountfs` and `src/runner-go/go.mod` at `316bfb7748`, with
`run-316bfb7748-epoch.patch` applied (RUN's first stream was epoch 0; plan §6.5 says 1, and SUP's daemon refuses a
reattach otherwise). Then `CGO_ENABLED=0 go build -trimpath -o bin/X ./X` here, and `SUP_LAB_BIN=<that bin>
python3 sup_lab.py bins`.

Order: `setup`, `pod false`, `bins`, `mount stale reattach local`, `access-cached`, `pod true`, `bins`, `access`,
then `stop` last (it deletes the Pod).
