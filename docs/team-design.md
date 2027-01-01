# Teams in Orbit: design

Status: draft, revision 6 (2026-12-21), for the owner's review. Nothing here is built. Revision 2 checked the draft
against the code as it stands, folded in what the pricing page has promised for the Team plan since (§2.1, §6.1,
§8.1), and added the surfaces revision 1 left out (§5.1, §7.5, §8.2). Revision 3 records the owner's answers of
2026-12-21 to Q2, Q3, Q4 and Q6 (§10): work in a team is private to its person unless they share it (§7), only the
responsible person decides on their work (§5), there are no per-project roles (§4), and a personal runner may do
team work after its card (§6.1). Revision 4 records the answers to Q7, Q8 and Q9: a seat's Cloud Machine is the
team's (§6.1), a member's own subscription on a team runner stays that member's (§6.2), and a VIEWER takes no seat
(§8.1). Revision 5 records the answers given on the board: sign-in, team colour and "Waiting on you" (§3.1), moving
work out of a team (§7.4), and who sets the visibility default (§7.2, Q10). Revision 6 records the last two (Q11,
Q12): a leaving member's private work passes to the OWNERs (§7.4), and a personal runner added to a team serves
only its own person until they open it (§6.1). On 2027-01-01 the owner gave every team a Cloud Machine of its own beside
the members' (§6.1, Q13), which is not built yet. No question in §10 is open.

## 1. Where Orbit stands today

Orbit is a multi-user server made of single-person accounts. Every row that matters carries an `ownerId` that points
at one `User`. Isolation rests on that column: 142 of the 241 models carry it (60 with a foreign key to `user`),
596 handler parameters take `@CurrentUser()` and read its `userId` as "the owner", and
`auth/tenant-isolation-census.spec.ts` fails any route that a second account can reach.

The schema already keeps the two meanings of "user" apart. Rows that belong to a person, not to their work, are
keyed by `userId`: refresh tokens, identities, device tokens, avatars, pool people, session guests. Teams keep that
split and build on it: `ownerId` becomes the account, `userId` stays the person.

Some cross-person pieces already exist. Each one is narrow and was built for its own case:

| Piece | What it shares | Roles |
| --- | --- | --- |
| `User.role` ADMIN | the instance: users, sign-in, email, dispatch pause | ADMIN / MEMBER, server-wide |
| `ProviderPool` (shared) + `ProviderPoolPerson` | OpenAI org keys and ChatGPT logins behind the pool gateway | ADMIN / MEMBER per pool |
| `SessionGuest` (0560) | one session: a guest reads it and sends turns, with a daily cap | none: invited or not |
| `ShareLink` | a read-only view of a session | none |
| `ProjectMember` | agents (workspaces) on a project's team, not people | `ProjectRole` |
| Impersonation (`auth/impersonation.ts`) | an administrator reads Orbit as another account | read-only, time-limited |

Impersonation matters as a precedent: `JwtAuthGuard` already sets `req.user.userId` to an account other than the
person holding the token, and keeps the person in the credential. §3.1 does the same thing for a team member.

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

### 2.1 What the pricing page already promises

The home page has listed a Team plan as "Coming soon" since 2026-12-19 (`src/web/src/pages/HomePage.tsx`). It is
the public statement of scope, so the design has to deliver each line:

| Pricing line | What it requires |
| --- | --- |
| $20 per seat per month | a team is billed as one account, by seats (§8.1) |
| Shared projects, runners, approvals | §3, §5, §6.1 |
| AI models: shared pools, $0 markup | team pools; Orbit still never meters tokens (§6.2) |
| Your machines: unlimited, shared fleet | team runners (§6.1) |
| Cloud Machine: 4 cores, 8 GiB, 512 GiB disk per seat | one managed runner per seat, and the Team Cloud Machine beside them (§6.1) |
| Sandboxes: 200 core-hours per seat, pooled, then $0.04 per core-hour | one monthly allowance for the account (§8.1) |
| Sandbox cap: up to 16 cores, kept 30 days | a limit on each sandbox, the same as Pro's (§8.1) |
| Orbit Drive: 1 TiB per seat, shared pool | one Drive quota for the account (§8.1) |
| Past the limit: pauses, or team cap | a spend cap on the account, set by an OWNER (§8.1) |

Two of revision 1's questions are answered by this: teams are for the hosted server with many teams (Q1), and a team
pays as one account (Q5).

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
stay as the light way to bring one outsider into one thing. Visibility inside a team (§7) is not an ACL: it is one
column with two values, read by one shared predicate.

### 3.1 Acting in an account

How a person sees which account they are in (switcher, cues, cards): board `docs/mocks/team-accounts/`. Decided
there by the owner on 2026-12-21:

- Signing in opens the account last used on that device. There is no picker.
- On the web and the Mac, the bottom-left corner names the account: the person in their own account, the team while in
  one. Its menu holds the switcher and Create a team, and the Orbit name stays at the top (decided 2026-12-30, after
  the built app was seen). iPhone, iPad and Android keep the Orbit title at the top of the drawer, whose foot has
  no account menu. Somebody in a team has a small account switcher beside it (under it on an iPad); somebody in none
  sees no account there, and finds Create a team in Settings. Only the web and the Mac draw the team's colour as a line
  over the sidebar (decided 2026-12-31).
- A team's colour is derived from its name, so it needs no column, no setting and no role to pick it.
- "Waiting on you" lists the current account's items and points to the other accounts with their counts. There is
  no list merged across accounts, which keeps every list inside one account's filter.

Each request carries the account it acts in: a header (`X-Orbit-Account`) from the clients, defaulting to the
personal account. `JwtAuthGuard` checks membership once and sets two values the rest of the code reads:

- `ownerId`: the account. Every existing filter uses this, and the code stops reading `user.userId` as the owner.
- `actorId`: the person. Every write and every decision records it.

Both live on `AuthUser`, which all 596 `@CurrentUser()` sites already receive. Replacing each `user.userId` read
with `user.ownerId` or `user.actorId` is the mechanical bulk of the work. Removing `userId` from the type at the end
makes the compiler find any site that was missed, and a census like the PAT route census can require every route
to name which one it reads.

The membership check runs on every request, so it reads a cached set per person that is dropped when a membership
changes, the way `DisabledAccounts` works today. Removing a member takes effect on their next request and closes
their open streams (§8.2). PostgreSQL announces the change (migration 2357), so every apiserver drops the set at the
commit, whoever made it, and none is held while a server cannot hear the announcement (`auth/account-memberships.ts`).

A request that names an account its person is not in, or one that does not exist, is a 404 with the code
`ACCOUNT_NOT_FOUND`. A browser's `EventSource` can set no header, so on the streams that take their token from the URL
the account is `?account=` beside it.

A runner, a session and an agent already belong to one owner, so the runner side needs no header: an agent working
for a team task acts in the team account because its session's `ownerId` is the team.

Personal access tokens (PATs) and device logins are issued for one account. A token made in a team account is that
team's, records its creating member as the actor (`created_by_id`), and stops working when that member leaves. The header
does not switch it.

## 4. Roles

Four roles, kept as few as the decisions need:

| Role | Can |
| --- | --- |
| VIEWER | read what is shared with the team (§7); comment; nothing else |
| MEMBER | create and start tasks, projects and sessions; talk to agents; decide on cards about their own work |
| ADMIN | everything a MEMBER can, plus runners, providers, pools, agents, secrets, schedules with LAND access, members up to ADMIN |
| OWNER | everything an ADMIN can, plus billing, deleting the team (§4.1), and making or removing an OWNER. A team keeps at least one OWNER |

A role is a team-wide ceiling. Within it, a person's say over one piece of work comes from §5, not from extra roles.
There are no per-project roles (owner's decision, §10 Q4). A person who should see one project only is a session
guest or gets their own team.

`JwtAuthGuard` holds each request to its role in the account it acts in, a personal access token's included, by the
lowest role its route declares (`auth/team-role.ts`); a route that declares none and writes is closed to a VIEWER. The
roster of every such route is `auth/team-role-cases.ts`, which the tenant-isolation census holds to the routes. A
VIEWER's comment cannot mention an agent, since a mention starts its work. A role that changes counts from the next
request.

`User.role` ADMIN stays what it is: the operator of the server. It does not make anyone a member of any team.

### 4.1 Deleting a team

An OWNER deletes the team in Settings → Team → Members → Delete team, or with `DELETE /account` and `{ name }`: the team's name,
written as it is, capitals included, which the server checks (409 `TEAM_NAME_MISMATCH`). An ADMIN, a MEMBER and a VIEWER are refused,
and so is an access token. It cannot be undone. An only OWNER who wants to close their own account makes somebody else an
OWNER first, or deletes the team: until then they are refused (409 `TEAM_LAST_OWNER`).

It is what closing a personal account is, by the same code: closed at once, and erased by the same purge
(`users/account-purge.ts`), which starts 7 days after the deletion and promises to be done within 30.

**At once** (`accounts/accounts.service.ts#deleteTeam`, then `accounts/closed-team-work.ts`):

- Every member is out: their next request in the team is a 404 and their open streams end. So is every guest of a
  session, and whoever had a share link open.
- Open invitations and the team's link are revoked, and requests to join are dropped. The team's access tokens, service and enrollment tokens, provider keys, secrets, GitHub
  connection, Drive mount credentials and share links are deleted, and its previews are switched off.
- Its schedules end, its projects are paused, its open tasks are held from starting by themselves, its watches are
  cancelled and its sessions are stopped.
- Its own runners are refused (403 `ACCOUNT_DISABLED`), stop taking work and exit. A runner a member added (§6.1) is taken
  back: it serves that member alone again.
- Its Cloud Machines, sandboxes and hosted services are stopped within minutes, by the passes that stop a disabled account's.

What fails or races there is stopped again by the purge's hourly sweep until the team is erased.

**With the purge**, everything the team owned, whoever made it, private work included: sessions with their transcripts,
tasks, projects, schedules, lists, agents, runners, providers and pools, the wiki, Files and attachments with their
bytes, its Feishu and DingTalk apps, its audit log, its memberships and its row in `account`; its sandboxes with their
volumes, and its Cloud Machines with their disks, on Kubernetes and on Docker alike. Bytes that somebody else's row
also names are kept for them. While a disk or a volume cannot be deleted (it is still running, or the cluster does not allow
it: docs/managed-runner-kubernetes-operations.md, docs/managed-runner-docker-operations.md), the team's rows stay as well,
and the next sweep tries again.

**One exception** (owner's decision, 2026-12-29): the off-cluster copies of a hosted service lie in a bucket whose lock
nobody can shorten. Their row in `managed_service_backup_set`, which names the account, stays until they are deleted. The purge
destroys their key, so nothing opens them from then on. The lock is 15 days from each copy's upload and the backup sweep asks
every day, so with a purge on day 7 the copies and the row are gone by about day 23, inside the same 30 days. The same
holds for a personal account.

**Not touched**: a member's personal account, their own runners, their own logins and subscriptions, and the other teams
they are in. Logins that members made on the team's own runners (§6.2) go with a Cloud Machine's disk. On a machine the
team brought itself, they stay on that machine, which Orbit no longer reaches: whoever runs it signs them out there.

**Who deleted it** is one row of `activity`: type `team.deleted`, the OWNER as its actor, and in its payload the team's
name, how many members lost access and the 30 days. It holds no id of the team's, so the purge leaves it. The team's own
audit log (§8) is gone with the team, and no page or route shows this row: the server's operator reads it in the database
(`SELECT created_at, actor_id, payload FROM activity WHERE type = 'team.deleted'`). It goes when that OWNER's own
account is purged.

## 5. Who "the owner" is for a piece of work

This is the part that is specific to Orbit. Today every card, ask, verdict and notification has one obvious
addressee. In a team account each piece of work names its people:

- **Requester**: the member who created the task or project, or asked the agent that created it. Stored as
  `requestedById` on task, project, session and schedule.
- **Responsible**: who answers for it now. Defaults to the requester and can be handed to another member. A
  project's responsible person is its decider: they confirm criteria, accept evidence and request done.

What an agent makes is requested by the member whose message it is answering, and on a turn nobody sent by the
session's own person (`auth/work-people.ts`). How much is done without asking is the choice of the one who would be
asked, so a piece of work runs with its responsible person's preferences: the default permission mode, orchestration,
model routing, how many tasks may be created without a card, and when a question left unanswered is brought up again.

Where each kind of decision goes:

| Decision | Goes to | Who else may decide |
| --- | --- | --- |
| Confirmation card for a task, batch or project | the responsible person of the work it lands in, or the requester of the session that filed it | nobody |
| Card that widens access (agent, provider, runner, workspace write, secret, a member) | ADMINs | OWNER |
| `ask_owner`, `request_owner_action` | the responsible person | nobody; a secret only an ADMIN may type |
| Evidence verdict, criterion confirmation, project done | the project's responsible person | nobody |
| Landing to a protected branch | the responsible person, inside the team's landing rules | nobody |
| Notifications (`notify`, push, email) | the responsible person only, never the whole team | each member's own settings |

Only the responsible person decides on their work (owner's decision, §10 Q3). A role does not let anyone decide in
another member's place: an ADMIN who wants a different answer has to become the responsible person first. The
widening cards stay with ADMINs because they are about the team's resources, not about one person's work.

That leaves one case to solve: the responsible person is away and a card is waiting. Nobody answers it for them.
The work is handed over instead. The responsible person hands it to another member themselves, or, for work shared
with the team, an ADMIN reassigns it. The handover is recorded with its actor and the new person then decides in
their own name. Private work (§7) cannot be reassigned by an ADMIN while its person is a member, because the ADMIN
cannot see it. The route is `PATCH /account/work/:kind/:id/responsible`, and the record is the Activity
`team.work_handed_over`, which names who did it, from whom and to whom. What is under the work goes with it where it
answered to the same person. A task in a project, or a session that works on something, is handed over with what it
belongs to and not alone. Work that passed to the OWNERs when its person left (§7.4) is decided by the one recorded as
its responsible person; any OWNER may hand it on, private or not, and it stays theirs together while one of them is in
charge of it.

Every decision stores `decidedById`. When the responsible person leaves the team, their open work moves to its
requester, or to the OWNERs when the requester left too or only views the team now. Each person who receives work gets
one notification per leave, once it is done: the team's name, who left and how many pieces of work passed to them (a
project and its tasks are one). Nobody else is notified, and the work itself is not named, since it may be private.

In the code, `auth/work-decisions.ts` keeps the rule: everybody else is refused with 403 `NOT_IN_CHARGE` and told whose
the decision is. Whose a card is follows from what it asks (`sessions/card-deciders.ts`,
`owner-requests/request-deciders.ts`, `schedules/schedule-card-deciders.ts`). `auth/decision-cases.ts` lists every route
that takes a decision and the column that then names who gave it (older tables call it something else than
`decidedById`). `auth/decisions.pg.spec.ts` sends each one that is the responsible person's as an ADMIN, as another
MEMBER and as that person. The census is red for a new route that is not on the list.

The Agent Contract changes in one place: "the owner" becomes "the person this work answers to" (§0 rule 5 there, since
1.17.0). Agents never pick an addressee themselves. Orbit resolves it, so the tool surface stays the same.

### 5.1 Several people in one session

A personal session has one human voice. A team session can have several, so:

- Every user turn records the member who sent it, and the transcript shows their name when the session has had more
  than one sender. A turn already tells a person's turn from a session's, and names an outside sender (the
  `externalSender*` columns, written for Feishu). A member's turn gains the same thing as a `sentById`. It stays
  theirs when Orbit writes it again (a retry, the continuation after a runner's update) or hands it on (a comment
  that mentions an agent).
- A tool permission prompt goes to the member whose turn is running. Nobody else can answer it, whatever their
  role: otherwise one member could approve a command under another member's name.
- An agent's reply goes to the session, not to a person. Only the member whose turn it answers is notified.
- A turn sent while another member's turn is running queues behind it, as a second turn from one owner does today.

## 6. Shared resources

### 6.1 Runners

A runner runs agents as an operating-system account on a real machine, with that account's files and logins.
Letting member A's agent run on member B's laptop gives A's agent B's home directory. So:

- A runner belongs to exactly one account, as today. A **team runner** is registered into the team by an ADMIN and
  should be a machine or OS account set aside for it. The multi-user Linux host setup (`orbit host setup`) already
  gives each account its own runner unit, and a team is one more account there.
- A member's personal runner does team work only after its person adds it to the team behind a card (owner's
  decision, §10 Q6). The card says that team agents will run with that machine account's files and logins. The
  person can take the runner back at any time, and it leaves the team when they do or when the team is deleted (§4.1). An added
  personal runner takes only the work its own person requested (owner's decision, §10 Q12), and a second switch on
  the same card opens it to the rest of the team. Lending a laptop to your own team work is the common case and should not hand it to
  everyone. That switch also says that the others' work never runs on the person's own engine sign-ins (§6.2). The card and
  the runner's page are board 8 of `docs/mocks/team-accounts/`. In detail (`runners/added-runner.ts`
  is the one place every door that sends work to a machine asks):
  - **What it takes.** Not added: none of the team's work. Added: a session its person asked for, while they also answer
    for it and no message of somebody else's waits in it. Opened: any member's. Work that nobody asked for, such as the
    wiki's own upkeep, goes to it only once it is open. The same rule holds for a session's later turns, its restart, its
    merges and commits, its files and the keys entered for it, so a session that is handed over, or that another member
    writes in, waits there and says why. It holds at both ends when a session is switched to another machine
    (docs/session-folders-move-design.md §5.8): one pushes the branch and the other fetches it, so a closed runner does
    either only for its own person, in a session of theirs.
  - **Who decides.** Only its person, for each team on its own, whatever account they act in:
    `GET /runners/:id/teams`, `PUT /runners/:id/teams/:teamId` with `{ opened }`, and `DELETE` of the same. No ADMIN,
    agent or access token does it for them. Adding and opening need MEMBER; closing and taking back need no role. A runner
    from before `no-machine-login/v1` is not opened until it has updated (409 `RUNNER_TOO_OLD`, §6.2). Each press
    is an Activity row. The team reads which runners were added at `GET /runners/added`.
  - **Taking it back**, by the button, or because its person leaves the team, is removed or closes their account: no new
    team work starts there, and its places in the team's agents go. Closing it to the others does the same to their work,
    and it keeps its places. What is running there finishes: the runner is still given what that session needs, Orbit's
    tools among it, until its turn, SubAgent or workflow is over, and only while its person is in the team. What was asked
    for and not picked up is not done there: a merge or a commit ends and says so, and a look into the folder times out.
    The keys entered for those sessions are revoked. A session keeps the runner its files are on and waits there with the
    reason.
  - **Which agents use it.** Its person puts it into a team agent as one more machine, changes that and takes it out
    (`/workspaces/:id/machines`). An ADMIN does the same with one that is open, and may take out any. The agent itself is
    made on one of the team's own runners. This needs several machines per agent to be switched on
    (docs/workspace-machines-design.md, Gate G3).
  - **A personal Cloud Machine cannot be added** (409 `RUNNER_IS_CLOUD_MACHINE`): see the point on Cloud Machines below.
- Managed runners are made for the account that asks, so a team's managed runner is the team's.
- **Cloud Machines come one per seat** (§2.1) **and belong to the team** (owner's decision, §10 Q7). Each is a team
  runner, owned by the team account and assigned to one member. That member's sessions start there by default, an
  ADMIN can reassign it, and when the member leaves, the machine and its disk stay with the team and the member's
  own logins on it are signed out (§6.2). A member's personal Cloud Machine is a separate machine in their personal
  account and is not changed by joining a team. In detail (`managed-runners/team-machines.ts`):
  - **How many.** As many as the team has seats (§8.1): `Account.seats` or, while nobody has set it, the members who take
    one. The first is made without anybody asking (owner's decision, 2027-01-01): when the team is made, for the owner who
    made it, and by the pass that gives signed-in people theirs (every 5 minutes) for a team that never had one, for the
    owner longest in it. One that was deleted is not made again, and a team whose plan has not started gets its first
    once it has. Every other member asks for theirs (`POST /managed-runner/ensure`). None is made because somebody
    joined, and a viewer has none. One whose member left still counts, so once every seat has its machine
    the next member is refused (409 `MANAGED_RUNNER_SEATS_TAKEN`) and told that an ADMIN can assign one to them. Taking
    seats away removes no machine.
  - **Whose it is.** One member's or nobody's, and a member has at most one in a team. An ADMIN changes it at
    `PUT /runners/:id/assignee` with `{ userId }`, null for nobody, which the audit log records (§8). The runner list says
    whose each is, the reader's own first. `GET /managed-runner` and its writes (wake, sleep, retry, Update Now) are about
    the caller's own machine, whatever their role is.
  - **"By default"** means that of the machines an agent has, the requester's own comes first and the rest keep the agent's
    order, once several machines per agent are switched on (Gate G3, as above), and that a new agent, a Drive chat or a
    GitHub clone of theirs is made on it. Nothing adds a new machine to the agents the team already has. It is a team
    runner like any other, so another member's session may run there, on the team's keys or on a login of their own.
  - **When it changes hands**, the new member's next sessions start on it. What runs there or was asked for stays, and so
    does the disk. The former member's logins stay as well while they are in the team, for their own sessions only.
  - **Its browser is its member's alone**, an ADMIN's no more than anybody's, because it keeps that person signed in to web
    sites. Only the sessions they asked for are offered it, only they open it and answer the cards about it, and only their
    own engine sign-ins are finished in it. It is cleared when the machine changes hands. The runner does that at its next
    check-in, which is asked for at once, so the old sign-ins are there for about a second longer.
  - **When its member leaves**, is removed, closes their account or becomes a viewer, it is nobody's until an ADMIN assigns
    it to somebody.
  - A session there that waits for its requester to sign in (§6.2) keeps the machine awake, as one held back for any other
    reason does. A team's machines take stable releases only: Beta updates are a person's own setting.
- **The Team Cloud Machine** (owner's decision, 2027-01-01, §10 Q13; not built yet). Every team has one Cloud Machine that
  is the whole team's, beside the one each seat may have. Where this differs from the point above, this is what to build.
  Board 14 of `docs/mocks/team-accounts` draws it.
  - **When it is made.** With the team, a team of one person included, without anybody asking. It takes the place of the
    first machine that is made for an owner today: an owner then asks for theirs as every member does. The pass makes it
    for the teams there are already. One that was deleted is not made again, and a team whose plan has not started gets it
    once it has.
  - **Machines there are already stay as they are**, assigned to who has them. None is turned into the team's: its disk
    holds its member's logins and files.
  - **It is marked as the team's own.** A machine assigned to nobody is a different thing, a seat's that waits for its next
    member. The Team Cloud Machine takes no seat, is never assigned (409), and does not count in
    `MANAGED_RUNNER_SEATS_TAKEN`. A team has at most one.
  - **Whose work starts there.** A new agent, a Drive chat or a GitHub clone of a member is made on the member's own Cloud
    Machine when they have one, and on the team's when they do not. Among the machines of an agent the requester's own
    still comes first. A viewer starts nothing there.
  - **Who runs it.** Work for it wakes it, whoever asked, and a MEMBER may wake it by hand. Sleep, retry, Update Now,
    renaming and deleting are an ADMIN's.
  - **Only the team's keys.** No member signs an engine in there, and dispatch uses no member's login there, because every
    member's agents run under its one machine account (§6.2). A session whose team has no key for its engine waits and says
    so. While the team has no key for any engine, its OWNERs and ADMINs see "Add a team key" under the machine in the list. It offers no browser, which would keep one person signed in to web sites for everybody.
  - **Private sessions.** They may run there, and its page carries the `sharedNotice` of every shared runner (§7.3). A new private
    session there says so before it is sent, and offers the member a Cloud Machine of their own while a seat is left. It
    stops nothing.
  - **Names.** It is called "Team Cloud Machine". A seat's is called after its member, "Mei's Cloud Machine", and follows
    the member when it is assigned to another. One that is nobody's is "Cloud Machine 3", by its number. A name somebody
    gave stays. The names "Cloud Machine N" that Orbit gave before count as not given by anybody.
  - **In lists** it comes after the reader's own Cloud Machine and before the other members', and reads "Shared by the team"
    where a seat's says whom it is assigned to.
- A team runner is shared capacity, so the queue takes turns between requesters when it is full. One member's batch
  of forty tasks must not hold every slot until it ends. The next free slot goes to whoever has the fewest turns running
  there, and between two with as many, to whoever was served longest ago; each member's own work keeps its order. A
  message somebody is waiting on still goes before background work. On a member's opened runner, its person's own
  account counts as having nothing running, so their personal work goes first on a tie.
- **The runner's page says what sharing a machine means** wherever other members' agents run on it: a team's runner, and a
  personal one that is open. A private session leaves its worktree and the engine's memory there, and any agent on that
  machine can read them and act on that session (§7.3). The words come from the server (`sharedNotice` on the runner), and
  the card's second switch says the same of its person's own team sessions.

### 6.2 Providers, pools and engine logins

- API-key providers can belong to a team. ADMINs add them, and members use them through the existing key-redacting
  path. Nobody reads the key back.
- Subscription logins (Claude, ChatGPT, Kimi) are a person's. The vendors' terms usually forbid sharing them, so
  Orbit never moves one into a team. A team that wants subscription seats uses the vendor's team plan as a provider,
  or a shared pool where each member signs in their own account. `ProviderPoolPerson` already works that way for
  ChatGPT logins.
- A member's own subscription on a team runner stays that member's (owner's decision, §10 Q8). Each engine login
  on a team runner records who signed it in and is used only for sessions that member requested. There is no
  switch that turns it into the team's: a team that wants shared model access uses a team provider or a pool,
  above. Only the member, or their leaving the team, signs the login out; an ADMIN can see that it exists and whose
  it is, and nothing more. The runner already keeps several accounts per engine in slots and dispatch already
  chooses among them, so this is one more rule for that choice. A session whose requester has no login for its
  engine on that runner waits with that reason, and never borrows another member's. In detail
  (`providers/runner-logins.ts` says whose login a session runs on, `runners/team-logins.ts` who changes one):
  - **The record** is a row of `runner_login`: the runner, the engine, the account's slot and the member. A member signs in
    on the runner's page and gets an account of their own there, never Default, which is the machine account's own folder. A
    login with no such row, one made in a terminal on the machine for instance, is nobody's and runs nothing. Grok's CLI
    keeps one login on a machine, so on each runner one member at a time has it.
  - **The rule** is asked wherever an account is chosen: where a session starts, before it is claimed, when its run is built
    and for each later turn. A session with no login of its requester's stays queued and says so, and starts once they sign
    in or it is given one of the team's keys. The requester is whoever asked for the session: another member's message in
    it, or putting somebody else in charge of it (§5), does not change whose login it runs on. Work that nobody asked for
    runs on the team's keys only.
  - **On a member's own runner open to the team** (§6.1) every login is that person's, what OpenCode and Pi are set up with
    there included. The other members' sessions run there on the team's keys, and sign in to nothing.
  - **What the runner writes itself** for a session is held to the same rule. It asks a model for the message of a commit
    that Orbit makes, and to summarize a conversation too long to carry over, on the machine's own Claude login. Where that
    is not the requester's (`noMachineLogin` on the claim) it asks no model: the message lists the changed files, and the
    summary is a shortened transcript.
  - **An engine on a key does not use a login it only finds there**, which several do. Claude Code and Codex send the login
    in the folder they start in to its vendor, Kimi Code and OpenCode also spend it, and Grok runs on it instead of the
    key. So where the machine's logins are not the requester's, Claude Code is told that its provider is given
    (`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST`). It then goes by no login in its folder, and by no key, key helper, endpoint,
    model or cloud credential of a settings file, the repository's included. It passes over the network settings there as
    well, so the runner hands it the proxies and the trusted certificates that the machine's own file names. Kimi Code starts
    without the login in its home, and Codex and Grok start in a home of the session's own. On a member's own runner OpenCode
    keeps its data in a folder of Orbit's (`noMachineSetup`).
  - **Nor does it take one from the environment of the runner.** The claim hides each key, token, header and switch there that
    an engine takes ahead of what it is handed (`withoutOthersCredentials`), and has Claude Code on a member's login look for
    an Anthropic profile in that login's folder: it otherwise finds one of the machine's, and runs on it once the login stops
    working or even before. An OpenAI workload identity there is the machine's: Codex runs on it before anything else, and
    does not start when it is hidden.
  - What a team's sessions are to have of all this is set in the workspace's environment, which is the team's.
  - **Whether a member is signed in** is asked of their own folder (`loginEnv` in the runner). With a key in the runner's
    environment, Claude Code, Codex and Kimi Code answer yes for a folder nobody signed in.
  - A team's own runner from before `no-machine-login/v1` may still use a login made in the machine's terminal in some of these
    ways until it has updated. One a member made from Orbit it does not use. Nobody signs in to Grok there until then: started
    with a `GROK_HOME` of its own, such a runner would run a session on a key on that login.
  - **Who changes one.** Its member renames and pauses it, and signs it out even once they only view the team. An ADMIN
    reads that it is there and whose it is (`memberLogins` on the runner), not which account it is or what is left of its
    quota, and takes away only one that is nobody's.
  - **When its member leaves**, is removed or closes their account, it is nobody's in that same transaction, so nothing
    starts on it any more, and its runner is told to stop what still runs on it and sign it out, until it has. A runner that
    is off does so once it is back, and one from before `account-sign-out/v1` once it has updated. That deletes the
    credential from the machine and does not revoke it at the vendor. What the leaver had asked for goes on only with one of
    the team's keys.
- The same limit as §7.3 applies: the login's files sit on a machine account other members' agents also run under.
  Dispatch will not use them for anyone else, but that is Orbit's rule, not a wall on the disk. This is one more
  reason each seat's Cloud Machine is assigned to one member.
- The existing shared pool becomes a team pool: its people are the team's members, and pool ADMIN follows team
  ADMIN. Existing shared pools keep their own people lists until the owner migrates them (§9, phase 4).
- A team pool is a `provider_pool` whose owner is the team. Its people rows are kept equal to the live members by
  database triggers (migration 2401), so no route edits them: joining, leaving and changing role are the team's doors.
  Every member may use the pool, add their own key and sign in their own ChatGPT account; the pool itself, and who
  is paused in it, are the ADMINs'.
- Migrating is `GET /account/pools/:id/move-in`, the card, and `POST` to the same path with the card's `confirm`,
  acting in the team. The one who asks is the pool's owner and an ADMIN of the team. The card names who is not in
  the team and loses the pool, with the keys they put in; that keys already there will run the team's work; and that
  ChatGPT accounts are signed out, because a subscription login is never moved into a team. A person or a key that
  changes after the card was read makes it a new card.
- A key that belongs to a team is write only: the route that shows a person their own key refuses it for everyone.
- A key's gateway tokens, a pool's share caps and the record of who used it name a person: the one responsible for
  the session. When that person leaves, the running session goes on as its new responsible person.
- What a person leaves in a team's pool: their own keys, with each key's record, and their ChatGPT sign-ins go when
  their membership ends. What they spent on other members' keys stays, and still counts toward those keys' share caps.
  Once their account is erased, their id on it names nobody.

### 6.3 Secrets, wiki, Files, memory

- `AccountSecret` is already per owner, so team secrets follow from §3. ADMINs type them, members' agents use them,
  and nobody reads them back.
- The wiki and Orbit Files of a team account are the team's, with no private part. A member's personal wiki and drive
  stay private. An entry proposed by a private session says, to the agent and to whoever reviews it, that it becomes
  visible to everyone in the team once accepted.
- An agent's engine memory (the per-runner memory directory) lives on the runner, so a team runner's memory is the
  team's. Orbit should say so on the runner's page.

## 7. Visibility inside a team

Owner's decision (§10 Q2): work in a team account is visible to the person it belongs to, and that person chooses
how far it is shared.

### 7.1 The rule

Each piece of top-level work (a session, a task, a project, a schedule) carries a visibility:

```
visibility  PRIVATE | TEAM      default PRIVATE
```

- **PRIVATE**: only its people see it. Its people are the requester and the responsible person (§5).
- **TEAM**: every member sees it, and every MEMBER can work in it within their role.

Everything under a piece of work follows it and stores nothing of its own: a project's tasks, a task's sessions,
a session's turns, files, evidence, cards and cost detail. A session started from a private task is private. One
that stands alone takes the member's default.

This is one more condition on the account filter, in one shared helper, not an access list:

```
ownerId = account AND (visibility = TEAM OR requestedById = actor OR responsibleId = actor)
```

It applies to the four top-level tables and to every read that reaches their children. The tenant-isolation census
gains a case for it on each such route: a second member of the same team does not reach a PRIVATE row. That is new
proof the census has to carry, and it is the main cost of this decision. Search, the realtime stream, counts,
badges, share links and exports have to use the same helper, since each is a place a private title could leak.

What carries it:

- **The rule** is written once, as SQL and as a Prisma `where`, in `auth/work-visibility.ts`. What is under a piece of
  work is listed table by table in `auth/work-places.ts`, whose spec fails on a table it does not place.
- **A door in front of every route** (`auth/work-visibility.interceptor.ts`). A request that names, anywhere in it, work
  its person does not see or a row under it is a 404. A stream of that work ends once they no longer see it, on every
  apiserver, by a notification PostgreSQL sends at the commit (migration 2362). An answer about work they do see has
  its links to work they do not taken out.
- **A list, a search and a count** name nothing, so each asks the rule in its own query. The amount used of an allowance
  or a machine's capacity the team shares stays whole.
- **An agent reads for the people who read its answer**: on a member's message, what that member sees; on a turn nobody
  sent (a task's prompt, a wake-up), what everybody who can read the session sees. Its runner names the session in
  `X-Orbit-Caller-Session`, which says who reads, as `X-Orbit-Session-Id` says who acts. A call that names no session
  sees shared work only, and in a team it cannot make work (403 `WORK_NEEDS_A_PERSON`).
- **What Orbit writes by itself** names only what every reader of it sees. The team's wiki is made of shared work.
- **The census** has a line for every route in `auth/private-work-cases.ts`: a request that names another member's
  private work and is refused, a list or a count that says nothing of it, or why no work is in the answer.

### 7.2 Setting the scope

- **Settings → Team → Visibility of new work**, per member and per team: "Only me" (the default) or "Team". It
  sets the visibility of what that member creates from then on, and changes nothing that exists.
- An agent creates work with the effective visibility of the session it works in, including on unattended turns.
  Work under a project or task continues to follow its parent. Changing a session’s visibility affects future creations.
- **On one piece of work**, its responsible person changes the scope from its own menu: "Share with team" or "Make
  private". Sharing takes effect at once and is recorded with its actor. Making a project private is refused while
  another member is responsible for a task inside it, because it would take their own work out of their sight.
- The default is each member's own (owner's decision, §10 Q10). An ADMIN cannot set it for the team or require
  "Team".
- The server reads the member's default at `GET /account/visibility-default` and saves it at
  `PATCH /account/members/:userId/visibility-default` with `{ visibility: "PRIVATE" | "TEAM" }`.
  `PATCH /account/work/:kind/:id/visibility` takes the same body, with kind session, task, project or schedule.
  A child follows its parent, so its scope is changed on the parent. Responses about work in a team carry its effective
  visibility and its requester and responsible person.

### 7.3 What private does not cover

Private is about who can read the work in Orbit. The team's shared things stay shared:

- **Cost and allowances.** Private work runs on the team's allowances (§8.1). OWNERs and ADMINs see each member's
  totals, private work included, as amounts with no titles and no content.
- **Runners.** A private session on a team runner leaves its worktree and the engine's memory on a machine that
  other members' agents also run on. Orbit shows no member a private session, but it cannot stop an agent on the
  same machine account from reading the disk. Nor can it stop such an agent from acting on that session: an agent's
  calls name the session they come from, and Orbit checks that the machine runs that session, not which agent asked.
  The runner's page says both, and a member who needs more runs private work on their assigned Cloud Machine or their
  own runner (§6.1).
- **Wiki, Files, secrets, providers.** These belong to the team and have no private part. An entry a private
  session proposes to the team wiki is visible to the team once it is accepted, and the proposal says so.
- **Decisions about the team's resources.** A widening card filed from private work goes to the ADMINs like any
  other (§5). It shows them what is being asked for and by whom, not the session behind it. The same goes for a card
  that another member answers, such as one for a task in their project. Such a card is listed and answered by its own
  id (`GET /account/approvals`), and the session behind it stays 404 to whoever answers.
- **Links already given out.** A share link opens for whoever holds it until it is turned off or expires, and a Files
  download link until it expires, also after the work it was made from is private.

### 7.4 Leaving and moving

- The team owns the data, including private work, and it is erased with the team (§4.1). When a member leaves, their private work is not deleted. It
  passes to the OWNERs as responsible people (owner's decision, §10 Q11), which lets them see it. One remaining OWNER
  is recorded as the responsible person for routing and notifications. The other OWNERs can see and manage the handed-over work. The
  confirmation the leaving member and the OWNER both see says so before it happens. A member who wants to keep
  something asks to move it out first, under the rule below.
- Work that should never reach the team belongs in the person's own account. `session_move` already moves a session
  between workspaces in an account. Moving work between a personal and a team account is an explicit move, behind a card, and records
  who moved it. Moving in is the person's own decision, and the work stays private in the team until they share
  it. Moving out takes work away from the team (owner's decision, 2026-12-21): its responsible person asks and an
  ADMIN approves, as a card about the team's resources (§5). For private work the ADMIN sees what is asked for and
  by whom, not the content.
- The standalone-task transfer routes are `POST /account/work/task/:id/move-in` and
  `POST /account/work/task/:id/move-out`, acting in the team. The latter creates a pending move request.
  ADMINs read `GET /account/move-requests` and decide at `POST /account/move-requests/:id/approve` or
  `/decline`. The transfer currently requires an unstarted standalone task without account-bound resources or
  linked work. Moving sessions, projects, schedules and connected work needs migration of their account-bound references.

### 7.5 Finding your own work in a team

In a team account each list (sessions, tasks, cards, open items) opens on "Mine": what the member requested or is
responsible for, private or shared. "Team" is one tap away and lists what is shared with the team. Badges and counts
follow "Mine". A private item carries a small lock wherever it is listed, so a member always knows what the rest of
the team cannot see. The list endpoints accept `?scope=mine` (the default) or `?scope=team`.
Standalone badge counts use Mine in a team. A personal account keeps its ordinary list.

## 8. Attribution, cost and audit

- Every write to a team-owned row records `actorId`. Many tables already have `updatedById` or `createdById`, and
  the rest gain one. A person's view in a team (their tasks, their cards, their cost) filters on it.
- Cost rows record the account and the actor. Budgets and caps can be set per account and per member, like the
  pool caps today.
- A team audit log lists membership, role, runner, provider, secret, landing-rule changes and every widening card,
  each with its actor.
  It is the team's `team.*` rows of `activity`, each written in the transaction of the change it records
  (`accounts/team-audit.ts`): also invitations, handovers of responsibility, and work moved into and out of the team.
  An OWNER or ADMIN reads it, newest first and a page at a time, at `GET /account/audit-log` and in Settings → Team →
  Audit log on web; a MEMBER or VIEWER is refused. With `ORBIT_BILLING_ENABLED` on, only an OWNER reads an
  amount of money in it: an ADMIN reads the same entry without one ("changed the spend cap").
  A change an agent made carries the person who allowed it. What a
  runner does with its own token and nobody asked for (removing itself with `orbit unregister`, a call from no session)
  carries the member who registered it, or whose own runner it is, and says that the runner did it. A runner registered
  before the log is its team's first owner's to answer for. Signing an engine's account in or out on a runner is a change
  to the runner, and so is removing, renaming or pausing one, though a member makes these for their own login without an
  ADMIN (§6.2). So are installing an engine and assigning a Cloud Machine (§6.1), which take one. The upkeep a runner does
  by itself (its own updates and its engines', its checks, signing out somebody who left) is not.
  An entry never holds a secret's value, and says "a task" or "a project" for work the whole team cannot read.
  The log goes with the team. Who deleted a team is recorded outside it (§4.1).

### 8.1 Plans, seats and pooled allowances

Orbit has no plan or entitlement model today. Drive quota is two columns on `user`, the sandbox caps are
per-account constants (2 running, 1000 kept), and the Cloud Machine's size comes from the deployment. Teams should
not add a second scheme beside that. The plan goes on the account, for personal accounts as well:

```
Account.plan   FREE | PRO | TEAM      a PERSONAL account is FREE or PRO; a TEAM account is TEAM
Account.seats  Int                    TEAM only: the seats paid for
```

- **A seat** is a member with the role MEMBER, ADMIN or OWNER. A VIEWER takes no seat (owner's decision, §10 Q9), so
  a manager or a client can follow the shared work for free, and session guests stay free as today. Raising a
  VIEWER to MEMBER takes a seat, like an invitation. An invitation that would
  exceed the seats is refused until an OWNER adds one.
- **Allowances are computed, not stored**: sandbox core-hours = 200 × seats, Drive = 1 TiB × seats, Cloud Machines =
  seats + the Team Cloud Machine (§6.1), which the plan includes, running sandboxes = 2 × seats. Each is one number for the account. Nothing is tracked per member, so a
  heavy member can use a light member's share. That is what "pooled" means on the pricing page.
- **Each sandbox has its own cap**, the same as Pro's: up to 16 cores, and kept 30 days after it stops (owner's
  decision, 2026-12-28). It is not pooled and does not grow with seats.
- **Usage is still recorded per member** (`actorId` on each sandbox run, Drive write and LLM usage row), so an OWNER
  can see who used what, and can set an optional cap per member, like `ProviderPoolPerson` caps today.
  On the web that is the page Usage in the team's part of Settings (board 13 of `docs/mocks/team-accounts`), read from
  `GET /account/usage?month=YYYY-MM` (a month in UTC). It shows the shared allowances and each member's amounts, and no
  title of any work. Core-hours of an earlier month are shown against today's allowance, since none is stored. With
  `ORBIT_BILLING_ENABLED` on, a month's core-hours are shown against no allowance: theirs is a billing period's, which the
  page Billing shows.
- **Past the limit** is the same rule as a personal account: new cloud runs wait, running sandboxes and hosted services
  stop after a warning ([account-balance-design.md](account-balance-design.md) §5), Drive files stay readable. The spend
  cap that turns overage on is the account's, and only an OWNER sets it.
- **A self-hosted server has no billing.** Its administrator sets a team's seats and quotas, as they set a
  person's Drive quota today.
- **With `ORBIT_BILLING_ENABLED` on**, seats and the spend cap come from the period of a plan that an administrator
  started, not from `Account.seats`, and an OWNER sets neither. A team without a current period has none of these
  allowances ([account-balance-design.md](account-balance-design.md) §3 and §9, step 1).

`user.driveQuotaBytes` and `driveQuotaUnlimited` move to `account` in phase 2. Their meaning does not change.

### 8.2 What follows the person, not the account

A member is one person in several accounts. These surfaces are per person and have to span accounts:

- **Notifications and badges.** Device tokens are the person's. A push names the account it came from, the app
  badge adds up the person's accounts, and the switcher shows a count beside each. Each alert goes to the one
  person it waits on (§5): a permission prompt to the member whose turn is running, a reply to whoever sent the
  message, everything else to the one the work answers to. The counts are of the same: another member's work is not
  counted, shared or not.
- **Realtime.** The control stream is opened per owner (`realtime/open-list-hints.ts`). A client opens the stream
  of the account it is showing, and the server checks membership at subscribe and closes the stream when the
  membership ends. A stream of a team also carries the `preferences.changed` and `feedback.updates_changed` of the
  person it is for, published under their own id, and nothing else of their personal account's.
- **Settings.** Appearance, notification choices and sign-in belong to the person. Default model, landing rules,
  providers and secrets belong to the account. `settings_get` and `settings_propose` need the same split, and an
  account setting can be proposed by a MEMBER but confirmed only by an ADMIN.
  The settings tool returns each row's scope (`person` or `account`). Person and account changes have separate
  proposals. A proposal about a member's own settings is answered by that member alone. An account-setting proposal
  appears to ADMINs among the cards that wait on them (`GET /owner-requests`), a private conversation's too, and at
  `GET /owner-requests/account-settings`, with its requested values and requester. They approve it at
  `POST /owner-requests/:id/apply-account-settings`.
- **GitHub.** The GitHub App installation belongs to the account. A member's own GitHub connection stays theirs and
  is used only to attribute their landings: Push as me pushes with the connection of the member the landing answers
  to, and opens a pull request when that member has none. It also opens one when the landing runs on another member's
  own runner (§6.1): a member's connection is handed to the team's runners and to their own, never to somebody else's.
  Each member is asked once per team before that (owner's decision, 2026-12-22): until they allow it, or once they refuse
  or withdraw it, their landings open pull requests too, and none waits for the answer. The answer is the member's own,
  kept on their membership with its time: no ADMIN, OWNER, agent or access token can give it for them. They read it at
  `GET /account/push-as-me`, whose `ask` says whether to ask them now (unanswered, their connection live, and a GitHub
  workspace of the team set to Push as me), and give or change it at `PUT /account/push-as-me` with
  `{ answer: "ALLOWED" | "REFUSED" }`. A change applies from the next push. Leaving the team clears it. A VIEWER is
  never asked, and a personal account asks nothing.
- **Feishu.** A Feishu app belongs to one account, and its events already carry `openId`, the person who acted. In
  a team account `openId` has to map to a member before the action is taken, and an `openId` that maps to nobody
  is refused. The member reaches there what they see in Orbit (§7.1) and nothing more. Each member connects their own
  Feishu account to the team's app with a code from Settings (`feishu_member`, docs/feishu-bot-design.md §5.3); a
  personal account's app still acts as its one owner.

## 9. Delivery, in order

Each phase is useful and safe without the next.

1. **Actor everywhere.** Add `actorId` to the request, record it on writes, and add a route census for
   `req.ownerId` against `req.actorId`. Nothing visible changes. This finds every site that conflates the two.
2. **Account table.** Migration: `account` with one PERSONAL row per user (id = user id), `account_member`, and
   each `ownerId` foreign key moved to `account(id)`. The guard resolves the header. Clients show no switcher yet.
   The tenant-isolation census gains member cases.
3. **Team accounts, read and work.** Create a team, invite by email (through the existing email outbox), switch
   accounts in every client, roles enforced, requester and responsible stored, decision routing from §5, visibility
   and its census cases from §7. Visibility ships with this phase, not after it: the default is private, so a team
   without it would show everything. Boards first, iOS as the reference.
4. **Shared resources.** Team runners, providers, secrets and pools. Shared pools migrate into teams.
5. **Plans, seats, pooled allowances, per-member caps and the audit log** (§8.1). The Team plan can be sold when
   this phase is done, not before: phases 3 and 4 can run as the early access the pricing page offers.

`Account.plan` itself belongs to phase 2, because a paid personal plan needs the same column and should not wait
for teams.

Phases 1 and 2 are the risky ones (FK retargeting across 60 owner relations, and 596 call sites) and carry no
product change, so they can land and soak behind the current single-account behaviour.

## 10. Questions for the owner

1. ~~Who are teams for first?~~ Answered by the pricing page (§2.1): a hosted server with many teams. A self-hosted
   server gets the same model without billing.
2. ~~Is everything in a team visible to all members?~~ Answered 2026-12-21: work is visible to its own person, who
   sets the scope in Settings (§7).
3. ~~Who may approve a confirmation card for someone else's work?~~ Answered 2026-12-21: only the responsible
   person (§5).
4. ~~Are per-project roles needed now?~~ Answered 2026-12-21: no (§4).
5. ~~Billing.~~ Answered by the pricing page (§2.1): one account, per seat, with pooled allowances (§8.1).
6. ~~Personal runners in team work.~~ Answered 2026-12-21: allowed after the card (§6.1).
7. ~~Cloud Machines per seat.~~ Answered 2026-12-21: owned by the team (§6.1).
8. ~~A member's own subscription on a team runner.~~ Answered 2026-12-21: the member's own (§6.2).
9. ~~Does a VIEWER take a seat?~~ Answered 2026-12-21: no (§8.1).
10. ~~Who sets the visibility default.~~ Answered 2026-12-21: each member for themselves only (§7.2).
11. ~~A leaving member's private work.~~ Answered 2026-12-21: it passes to the OWNERs (§7.4).
12. ~~A personal runner added to a team.~~ Answered 2026-12-21: it takes only its own person's work unless they
    open it to the team (§6.1).
13. ~~A Cloud Machine for the whole team.~~ Answered 2027-01-01: every team has one from when it is made, beside each
    seat's (§6.1).
