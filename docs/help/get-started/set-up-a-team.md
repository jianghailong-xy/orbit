---
title: Set up a team and invite members
summary: The four Get started steps for a team, which ones you can skip, and how sharing works.
category: get-started
routes: [/get-started, /teams/new, /invite, /settings/team/members]
errors: []
platforms: [web, macos, ios, android]
common: false
updated: 2027-01-02
---

Creating a team from the account menu asks only for a name. Your personal account and its machines stay private; everything else is set up inside the team on **Get started** ([open Get started](orbit:/get-started)).

**Get started** stays near the top of the sidebar for team owners and admins until all four steps are done. You can complete them in any order or come back later.

## 1 · Connect a model (can be skipped for now)

[Step 1: Connect model](orbit:/get-started#model) gives the team a model to run agents with:

- **Shared with the team (recommended):** [Add a team API key](orbit:/settings/providers/new) or [configure an account pool](orbit:/settings/providers/pools). Keys are write-only once saved and work for every member and background task.
- **Your own subscription on a machine:** Signing in to Claude Code or Codex on the team's machine runs only sessions you start yourself and is never shared with teammates.
- **Skip for now:** Press **Use free model for now** (where offered) or **Skip for now** to set up your workspace and invite teammates first. If the team still has no shared model when a member starts a session, Orbit asks them to sign in or use the trial.

## 2 · Create a team workspace

[Step 2: Create workspace](orbit:/get-started#workspace) clones a GitHub repository or picks a folder on the team's Cloud Machine or an [added team machine](orbit:/settings/machines/new). Before a workspace exists, **Skip setup** leaves Get started in the sidebar for later. Once a workspace exists, any member can start work in it ([open workspace](orbit:/workspaces/:id)).

## 3 · Invite people (can be skipped anytime)

[Step 3: Invite people](orbit:/get-started#invite) never blocks you from using the workspace:

- **Group link:** Copy the `/join#…` link and post it in your team chat. Anyone who opens it can ask to join; an owner or admin approves each request and assigns **Member** (can run agents) or **Viewer** (reads shared work only).
- **Email invitation:** [Invite by email](orbit:/invite) sends address-specific links that let named people join directly with the chosen role.

You can skip this step now and manage members, join requests and invitations anytime under [Settings → Team → Members](orbit:/settings/team/members).

## 4 · Share first work (can be skipped anytime)

New sessions, projects and tasks in a team are **private by default**—only the person who created them sees them. [Step 4: Share first work](orbit:/get-started#share) starts a team-visible session or lets you share a [project](orbit:/projects) or [task](orbit:/tasks) so new members have work to read on their first visit. It is optional right now and can be done whenever you are ready.
