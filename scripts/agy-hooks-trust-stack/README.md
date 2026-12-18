# Hooks trust walkthrough stack

An isolated Orbit on loopback ports for walking through the `.agents/hooks.json` trust card
(docs/antigravity-runtime-contract.md §3.7) with a real runner and the installed `agy`, answering from a scripted
Gemini (`mock-gemini.mjs`). Nothing here touches the owner's own Orbit, accounts or models.

It wraps `scripts/kimi-accounts-stack` and adds what that kit predates: the runner link (gateway and keys) and a
second runner. State lives under `/var/tmp/agy-trust-stack`; the database is the container
`agy-hooks-trust-stack-pg`.

```sh
bash stack.sh up        # build the apiserver, runner and link gateway from this checkout, start everything
node seed.mjs           # owner, the fixture provider, two runners, a workspace each with its own hooks.json
node walkthrough.mjs    # eight steps, each checked against the API and the page; screenshots in <state>/shots/walkthrough
node parent-walkthrough.mjs  # a delegated SubAgent and a created session the guard stops, decided on their parent; shots/parent.
                             # It approves a hooks.json, so it runs after walkthrough.mjs, which starts with none approved
bash stack.sh clean     # stop it all, remove the database and what was seeded
```

Needs Docker, Go, Node, `agy` on PATH, and root (the runners get their own mount namespaces). Set
`PLAYWRIGHT_CHROMIUM` to a Chromium binary when the one Playwright expects is not installed.

Two runners, because one rule depends on who the runner runs as:

- `agy-box` runs as `nobody`, like most runners. Steps 1 to 7.
- `agy-root` runs as root. Orbit never hands a root runner Bypass, so its card does not offer it. Step 8.

`stack.sh start-user` gives the unprivileged runner a `/dev/null` of its own (mode 0666, in its mount namespace only):
on a host whose `/dev/null` is not world-writable, nothing an unprivileged user runs can open it, `agy` included.
