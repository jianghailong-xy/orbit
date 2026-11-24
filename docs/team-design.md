# Teams in Orbit: design

Status: draft for the owner's review. Nothing here is built. The open questions in §10 need the owner's answers
before any board or migration.

## 1. Where Orbit stands today

Orbit is a multi-user server made of single-person accounts. Every row that matters carries an `ownerId` that points
at one `User`. Isolation rests on that column: about 370 apiserver files filter by it, about 535 sites read
`req.user.id` as "the owner", and `auth/tenant-isolation-census.spec.ts` fails any route that a second account can
reach.

Some cross-person pieces already exist. Each one is narrow and was built for its own case:

| Piece | What it shares | Roles |
| --- | --- | --- |
| `User.role` ADMIN | the instance: users, sign-in, email, dispatch pause | ADMIN / MEMBER, server-wide |
| `ProviderPool` (shared) + `ProviderPoolPerson` | OpenAI org keys and ChatGPT logins behind the pool gateway | ADMIN / MEMBER per pool |
| `SessionGuest` (0560) | one session: a guest reads it and sends turns, with a daily cap | none: invited or not |
| `ShareLink` | a read-only view of a session | none |
| `ProjectMember` | agents (workspaces) on a project's team, not people | `ProjectRole` |

None of these lets two people own the same project, see the same task board, or decide on the same cards. That is
what "team" has to add.

## 2. What a team has to make possible

1. Several people work in one shared space: the same projects, tasks, sessions, wiki, Files, schedules and agents.
2. The work runs on shared resources (runners, providers, secrets) that one person set up and others use, without
   the others seeing a secret.
3. Every decision that today goes to "the owner" (confirmation cards, owner-only decisions, `ask_owner`,
   `request_owner_action`, verdicts, landings) goes to a person who can make it, and the record says who made it.
4. Every write records which person did it, and every cost records whose work it was.
5. Nobody's personal space changes. A person who never joins a team sees no difference.

## 3. The core decision: a team is a kind of owner

The `ownerId` column stays the tenancy key. Its meaning changes from "the user" to "the account", and an account is
either a person's own or a team's.

```
Account (id, kind PERSONAL | TEAM, name, slug, createdAt)
  PERSONAL: id == the user's id, one per user, created with the user
  TEAM:     a new id; owned by no single user

AccountMember (accountId, userId, role OWNER | ADMIN | MEMBER | VIEWER, addedAt, addedById, removedAt)
  a PERSONAL account has exactly one member: its user, as OWNER
```

Why this shape, rather than a `teamId` next to every `ownerId`:

- **The isolation stays where it is.** The ~4,000 `ownerId` filters keep working unchanged. Only the place that
  turns a request into an `ownerId` changes, and it changes in one guard.
- **No data migration of owned rows.** A personal account's id equals its user's id, so every existing `ownerId`
  value is already a valid account id. The migration adds the `account` table, fills it with one PERSONAL row per
  user, and moves each `ownerId` foreign key from `user(id)` to `account(id)`. No owned row is rewritten.
- **The census keeps meaning something.** "A second account cannot reach this route" stays the test. Teams add cases
  to it (a member reaches, a non-member does not, a VIEWER cannot write). They do not replace it.
- **It is the model people already know** from GitHub organizations, Vercel teams and Linear workspaces: you act in
  one account at a time and switch between them.

Rejected: per-object sharing (an ACL on each project or session) as the main model. It multiplies the number of
places that decide access, so the census can no longer prove isolation. The existing session guest and share link
stay as the light way to bring one outsider into one thing.

### 3.1 Acting in an account

How a person sees which account they are in (switcher, cues, cards): board `docs/mocks/team-accounts/`.

Each request carries the account it acts in: a header (`X-Orbit-Account`) from the clients, defaulting to the
personal account. `JwtAuthGuard` checks membership once and sets two values the rest of the code reads:

- `ownerId`: the account. Every existing filter uses this, and the code stops reading `req.user.id` as the owner.
- `actorId`: the person. Every write and every decision records it.

Replacing the ~535 `req.user.id` reads with `req.ownerId` or `req.actorId` is the mechanical bulk of the work. A
census like the PAT route census can require every route to name which one it reads.

A runner, a session and an agent already belong to one owner, so the runner side needs no header: an agent working
for a team task acts in the team account because its session's `ownerId` is the team.

Personal access tokens (PATs) and device logins are issued for one account. A token made in a team account is that
team's, records its creating member as the actor, and stops working when that member leaves.

## 4. Roles

Four roles, kept as few as the decisions need:

| Role | Can |
| --- | --- |
| VIEWER | read everything in the team; comment; nothing else |
| MEMBER | create and start tasks, projects and sessions; talk to agents; decide on cards about their own work |
| ADMIN | everything a MEMBER can, plus runners, providers, pools, agents, secrets, schedules with LAND access, members up to ADMIN |
| OWNER | everything an ADMIN can, plus billing, deleting the team, and making or removing an OWNER. A team keeps at least one OWNER |

A role is a team-wide ceiling. Within it, a person's say over one piece of work comes from §5, not from extra roles.
Per-project roles are left out on purpose until a real team asks for them (§10, Q4).

`User.role` ADMIN stays what it is: the operator of the server. It does not make anyone a member of any team.

## 5. Who "the owner" is for a piece of work

This is the part that is specific to Orbit. Today every card, ask, verdict and notification has one obvious
addressee. In a team account each piece of work names its people:

- **Requester**: the member who created the task or project, or asked the agent that created it. Stored as
  `requestedById` on task, project, session and schedule.
- **Responsible**: who answers for it now. Defaults to the requester and can be handed to another member. A
  project's responsible person is its decider: they confirm criteria, accept evidence and request done.

Where each kind of decision goes:

| Decision | Goes to | Who else may decide |
| --- | --- | --- |
| Confirmation card for a task, batch or project | the responsible person of the work it lands in, or the requester of the session that filed it | any ADMIN |
| Card that widens access (agent, provider, runner, workspace write, secret, a member) | ADMINs | OWNER |
| `ask_owner`, `request_owner_action` | the responsible person | any MEMBER may answer; a secret only an ADMIN may type |
| Evidence verdict, criterion confirmation, project done | the project's responsible person | ADMINs |
| Landing to a protected branch | the responsible person, inside the team's landing rules | ADMINs |
| Notifications (`notify`, push, email) | the responsible person only, never the whole team | each member's own settings |

Every decision stores `decidedById`. When the responsible person leaves the team, their open work moves to its
requester, or to the OWNERs when the requester left too, and an open item says so.

The Agent Contract changes in one place: "the owner" becomes "the person this work answers to". Agents never pick
an addressee themselves. Orbit resolves it, so the tool surface stays the same.

## 6. Shared resources

### 6.1 Runners

A runner runs agents as an operating-system account on a real machine, with that account's files and logins.
Letting member A's agent run on member B's laptop gives A's agent B's home directory. So:

- A runner belongs to exactly one account, as today. A **team runner** is registered into the team by an ADMIN and
  should be a machine or OS account set aside for it. The multi-user Linux host setup (`orbit host setup`) already
  gives each account its own runner unit, and a team is one more account there.
- A member's personal runner is never used for team work unless its person explicitly adds it to the team. Adding it
  says, in the card, that team agents will run with that machine account's files.
- Managed runners are made for the account that asks, so a team's managed runner is the team's.

### 6.2 Providers, pools and engine logins

- API-key providers can belong to a team. ADMINs add them, and members use them through the existing key-redacting
  path. Nobody reads the key back.
- Subscription logins (Claude, ChatGPT, Kimi) are a person's. The vendors' terms usually forbid sharing them, so
  Orbit never moves one into a team. A team that wants subscription seats uses the vendor's team plan as a provider,
  or a shared pool where each member signs in their own account. `ProviderPoolPerson` already works that way for
  ChatGPT logins.
- The existing shared pool becomes a team pool: its people are the team's members, and pool ADMIN follows team
  ADMIN. Existing shared pools keep their own people lists until the owner migrates them (§9, phase 4).

### 6.3 Secrets, wiki, Files, memory

- `AccountSecret` is already per owner, so team secrets follow from §3. ADMINs type them, members' agents use them,
  and nobody reads them back.
- The wiki and Orbit Files of a team account are the team's. A member's personal wiki and drive stay private.
- An agent's engine memory (the per-runner memory directory) lives on the runner, so a team runner's memory is the
  team's. Orbit should say so on the runner's page.

## 7. Visibility inside a team

Everything in a team account is visible to every member. A private corner inside a team (a private session or task)
would mean per-object access again, which §3 rejected. Private work belongs in the person's own account, and
`session_move` already moves a session between owners. Moving work between a personal and a team account is an
explicit move, behind a card, and records who moved it.

## 8. Attribution, cost and audit

- Every write to a team-owned row records `actorId`. Many tables already have `updatedById` or `createdById`, and
  the rest gain one. A person's view in a team (their tasks, their cards, their cost) filters on it.
- Cost rows record the account and the actor. Budgets and caps can be set per account and per member, like the
  pool caps today.
- A team audit log lists membership, role, runner, provider, secret, landing-rule changes and every widening card,
  each with its actor.

## 9. Delivery, in order

Each phase is useful and safe without the next.

1. **Actor everywhere.** Add `actorId` to the request, record it on writes, and add a route census for
   `req.ownerId` against `req.actorId`. Nothing visible changes. This finds every site that conflates the two.
2. **Account table.** Migration: `account` with one PERSONAL row per user (id = user id), `account_member`, and
   each `ownerId` foreign key moved to `account(id)`. The guard resolves the header. Clients show no switcher yet.
   The tenant-isolation census gains member cases.
3. **Team accounts, read and work.** Create a team, invite by email (through the existing email outbox), switch
   accounts in every client, roles enforced, requester and responsible stored, decision routing from §5. Boards
   first, iOS as the reference.
4. **Shared resources.** Team runners, providers, secrets and pools. Shared pools migrate into teams.
5. **Cost, budgets and the audit log.**

Phases 1 and 2 are the risky ones (FK retargeting across ~55 owner relations, and ~535 call sites) and carry no
product change, so they can land and soak behind the current single-account behaviour.

## 10. Questions for the owner

1. **Who are teams for first?** A self-hosted deployment that is one team (then one default team and no switcher
   might do), or a hosted server with many teams?
2. **Is everything in a team visible to all members** (§7), or must a member keep some work private inside the team?
3. **Who may approve a confirmation card** for someone else's work: any ADMIN (as proposed), or only the
   responsible person?
4. **Are per-project roles needed now**, for example a contractor who sees one project only? Proposed: no. Such a
   person is a session guest or gets their own team.
5. **Billing:** does a team pay as one account, or does each member's cost stay on the member?
6. **Personal runners in team work:** allowed with the explicit card in §6.1, or team runners only?
