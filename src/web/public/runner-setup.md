# Add this machine to Orbit

You are a coding agent (Claude Code, Codex, Kimi or similar) on the machine a person wants to add to
their Orbit at https://orbitd.io as a **runner**: a machine Orbit sends coding sessions to. Do the setup
yourself. Exactly one step belongs to the person: **approving the machine**. Never try to do it for
them, never ask them for a token or a password to get around it, and never pass `--token` to
`orbit register`.

Run every command below yourself, and tell the person what you did as you go.

## 1. Check whether it is already done

```sh
orbit status
```

- Registered to https://orbitd.io and online: tell the person, and stop.
- Registered to https://orbitd.io but not online: go to [Troubleshooting](#troubleshooting). Do not
  register again first: that gives the machine a new credential, and the old one stops working.
- `orbit` not found, not registered, or registered to another server: go on.

## 2. Install the orbit CLI, without registering

macOS and Linux:

```sh
curl -fsSL https://orbitd.io/install.sh | ORBIT_NO_REGISTER=1 bash
```

`ORBIT_NO_REGISTER=1` matters: without it the installer attaches `orbit register` to a terminal,
where it would stop at a prompt you cannot answer.

On macOS and Linux the installer ends with `✓ Orbit <version> installed to <path>`; on Windows it prints
`Orbit <version> installed to <path>` (no `✓`) and then `Next:  orbit register`. If `orbit` is not on your
`PATH` afterwards, use that `<path>` in the commands below.

Windows (PowerShell, as the person's normal user; no administrator needed):

```powershell
$env:ORBIT_NO_REGISTER = '1'; irm https://orbitd.io/install.ps1 | iex
```

Agents on Windows need Git for Windows (`git` and its Git Bash). If `git --version` fails, install it
first (the installer only offers to, and cannot ask a question you cannot answer):

```powershell
winget install --id Git.Git --exact --source winget --scope user --accept-package-agreements --accept-source-agreements
```

If winget is not available, tell the person to install Git for Windows from https://git-scm.com/download/win,
and continue once they have. Open a new PowerShell afterwards, or use the `<path>` the installer printed:
it adds `%LOCALAPPDATA%\orbit\bin` to the person's PATH.

The Windows runner is not code-signed. If Windows stops the installer because Smart App Control, an
application control policy or Microsoft Defender blocked it, the installer says which. Tell the person
exactly that, and stop: allowing it is their decision. Do not change security settings yourself.

## 3. Register, in the background

Run it from the person's home folder (`cd ~`): the folder it runs in becomes the runner's default
working folder. Give it no stdin, so it never waits at a prompt:

```sh
cd ~ && orbit register < /dev/null
```

On Windows, in PowerShell (use the full path if `orbit` is not found in this window yet):

```powershell
Set-Location ~; cmd /c "orbit register < NUL"
```

Start it **in the background** (or with a timeout of at least 12 minutes) and read its output as it
arrives (on Windows over SSH, a background child is killed when the SSH command returns: keep the one
command running for the whole wait instead, with a timeout of at least 12 minutes): it waits up to 10 minutes for the person's approval, longer than most command timeouts.

- If `https_proxy` or `http_proxy` is set in your environment, add `--proxy`, so the coding CLIs on
  the runner can reach their APIs.
- If the person asked for a particular name for this machine, add `--name <name>`.

## 4. Hand the approval to the person

`orbit register` prints:

```
To finish registering this machine, open this link and approve it:

  https://orbitd.io/enroll?code=XXXXX-XXXXX

  Verification code: XXXXX-XXXXX
```

and tries to open that link in a browser on this machine. Tell the person, in one short message:

- that approving this machine is their step, in the browser tab that just opened;
- if no tab opened (this machine has no browser, or you are on it over SSH), the link above, to open
  in any browser where they are signed in to Orbit. The Add a machine page in Orbit also takes the
  code, under "No browser on that machine? Enter its code";
- that the link expires in 10 minutes.

Then wait for `orbit register` to finish.

## 5. Check it is online

`orbit register` says the machine is online once its background service has reached the server, and
exits 0. Confirm with:

```sh
orbit status
```

If it exited 1 or the status is not online, go to [Troubleshooting](#troubleshooting).

## 6. Check the coding CLIs

```sh
orbit doctor
```

Report which coding CLIs it lists as installed (Claude Code, Codex, Kimi Code and the others). It does
not say whether each is signed in: the person sees that on the Add a machine page, under "Engines
checked", so point them there rather than guessing. Offer to install a missing one, and do it only if
the person agrees.
A sign-in is theirs to complete in their browser; never ask them to paste a password or key into
this conversation.

## 7. Report

Tell the person, briefly: the machine's name in Orbit, that it is online, its coding CLIs, and
anything you left for them to do.

## Troubleshooting

Run `orbit status` and `orbit doctor` first, and read what `orbit register` printed: when the
service does not come online it says why and which log to read.

### The installer or register asks for a password (sudo)

Do not try to get around it. Give the person the exact command to run in their own terminal, and
continue from the next step once they have.

### The background service keeps exiting

Read the log that `orbit register` named. Common causes: a coding CLI that is not on the service's
`PATH`, a missing CLI, or a folder the account cannot write. Fix the cause, then run step 3 again.

### The request expired, or was denied

A code works once, for 10 minutes. Run step 3 again and bring the person the new link. Never reuse
an old one.

### The approval page says the name is already on the account

Another runner of that name exists. If it is this same machine, approving replaces its old
credential, which is what the person wants. If it is a different computer, the person should deny
the request; then run step 3 again with `--name <another-name>`.

### Behind a proxy

Run step 3 again with `--proxy`, or `--proxy <url>` if the proxy is not in your environment.

### Still stuck

Tell the person what you ran, what it printed, and what you think is wrong. Do not keep retrying the
same command.
