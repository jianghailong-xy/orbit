# The multi-key SECRET card on a real apiserver

One SECRET request asking for two keys (board `docs/mocks/owner-request-multi-secret`, task 35Bbfm9zCCsrnqlA8LFJH),
shot on this checkout's built web against this checkout's apiserver on PostgreSQL instead of the web tests' fixtures.
It reuses the running-mode kit's stack. Loopback only; nothing runs an engine.

```sh
bash scripts/worktree-overlay.sh                      # once per checkout: node_modules, Prisma client, shared dist
(cd src/apiserver && npm run build)
export PMA_STACK_DIR=/var/tmp/owner-request-multi-secret-stack
bash scripts/permission-mode-actual-stack/stack.sh up # an empty database: capture.mjs bootstraps its own owner
(cd src/web && npx vite build --outDir "$PMA_STACK_DIR/dist")
node scripts/owner-request-multi-secret-stack/capture.mjs "$PMA_STACK_DIR/dist" "$PMA_STACK_DIR/shots"
bash scripts/permission-mode-actual-stack/stack.sh down
```

## Where each state comes from

The owner's side goes through the stack's HTTP API: `POST /auth/bootstrap`, `/runners/enrollment-tokens`,
`/runner/register`, `/workspaces`, `/sessions`, `/account-secrets` (the saved key) and `/owner-requests/:id/secret`. In
states ③–⑤ these are the page's own clicks: typing, picking the saved key, pressing **Provide 2 keys**.

The runner's side uses the production classes from `src/apiserver/dist`, as `owner-secrets.pg.spec.ts` uses them:
- `RunnerApiController.heartbeat` beats for HPC, and `QueueService.claimSessionForRunner` gives the session its runner;
- `OwnerRequestsService.file` files the request with `secretSpecs`;
- `OwnerSecretsService.fetch` and `.ack` play the runner's fetch and acknowledgement, and `.removed` its word that the key
  it fetched is gone after the other key failed (between ⑥a and ⑥b).

The runner's heartbeat goes through `RunnerApiController.heartbeat` with the `owner-secret/v1` capabilities header a
runner holding secrets sends. One runner fact is written directly, because the presence sweep that would write it is not
part of this stack: HPC going offline (`status`, `lastHeartbeatAt`) before ⑤.

`capture.mjs` writes the following to `<outDir>`:
- one PNG per state;
- `payloads/<state>.json`, the owner-request answers the page itself received;
- `shots.json`, what each card drew and where any provided value was found.

The values are searched for in:
- every answer the page received;
- the page's HTML;
- the apiserver's log;
- the `owner_request` rows;
- the read-back.

The run exits 1 if a value turns up in any of them. The page's own POST of a typed value is the one place a value
belongs, and it is not searched.
