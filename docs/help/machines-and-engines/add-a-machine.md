---
title: Add a machine
summary: Install the runner on a Mac, Linux box or server and enroll it in your account.
category: machines-and-engines
routes: [/settings/machines/new, /settings/machines/:id, /runners/register, /infrastructure]
errors: [runner.enrollment-failed, runner.outdated]
platforms: [web, macos, ios, android]
common: false
updated: 2026-12-01
---

Any computer you can open a terminal on can run your agents. Each machine runs the runner, a small service, and the engines installed on it.

## Enroll it

1. Open **Settings**. Under **Machines**, press **Add a machine** (the **+** button).
2. Pick one of the two ways in:
   - **Ask the agent on that machine.** Press **Copy prompt** and paste it into Claude Code, Codex or Kimi on the new machine. The agent installs the runner, starts it in the background, checks its engines, and tells you when the machine needs your approval.
   - **Or run the command yourself.** Choose **macOS**, **Linux** or **Windows**, press **Copy**, and run the command on the new machine:

     ```bash
     curl -fsSL https://your-orbit-server/install.sh | bash
     ```

     On Windows, open PowerShell as your normal user (no administrator needed) and use the **Windows** tab's command:

     ```powershell
     irm https://your-orbit-server/install.ps1 | iex
     ```

     Windows needs Git for Windows, because agents run `git` and Git Bash. If it's missing, the command offers to install it with winget. The Windows runner isn't code-signed yet, so if Smart App Control or your antivirus blocks it, the command says which and stops.
3. Run it as the user account that should run agents (an agent runs it as the account the agent runs under). Agents get that account's access to files and credentials, so a dedicated account is a good idea on a shared machine.
4. Your browser opens to confirm the machine belongs to you. Approve it. Approving is always your step: the agent can't do it for you. If that machine has no browser, for example a server you reach over SSH, open the link it prints on any device, or press **No browser on that machine? Enter its code** on the **Add a machine** page and approve it there.
5. The page ticks off each step. Once the machine is online it lists its coding CLIs and whether each is signed in. Press **Start a session**, or **Machine settings** to see it.

If something goes wrong, press **Having trouble?** for a prompt to give the agent on that machine. If an approved machine hasn't come online after two minutes, the page offers one by itself.

::: platform ios
The iPhone app lists your machines under **Settings → Machines & models**. Enrolling a new machine needs its terminal; run the command there and approve the browser page on any device.
:::

<!-- why: runner.enrollment-failed -->
If the registration link expired, run `orbit register` again and open the new link within 10 minutes.

## Check it

On the machine:

```bash
orbit status    # the server it is registered with, and the last heartbeat
orbit doctor    # engines found, sign-in state, and the service PATH
```

## On the machine's page

Each machine's page under Settings shows whether it is **Online**, how many sessions are running out of how many it allows, its engines, and an **Actions** menu: **Rename**, **Update Runner Now**, **Update engines**, **Refresh models**, **Rotate token** and **Delete**. Orbit Cloud is part of your account, so its menu has no **Rotate token** or **Delete**.

<!-- why: runner.outdated -->
If the runner is behind, let active sessions finish so it can update, or choose **Update Runner Now**.

## Several people on one Linux server

An administrator can set the machine up once with `orbit host setup --server <url>` (as root); then each person registers their own runner on it. See the long guide.

Full guide: [Self-hosting: register a runner](../../self-hosting.md#4-register-a-runner).
