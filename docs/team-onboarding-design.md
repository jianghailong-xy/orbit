# Creating a team and getting people into it: design

Status: revision 2 (2026-12-31), reviewed by Claude Fable 5.2 and Gemini 4 Carbon (§9). Both phases of §7
are built on the web, the server, and the Mac, iPhone and Android apps. Boards: `docs/mocks/team-create/`.
It builds on [team-design.md](team-design.md), whose decisions on roles, visibility and machines it does not change.

## 1. The problem

A team is worth having once a second person has done something in it. Creating one takes a name; everything hard comes
after. Today:

| Moment | What happens today |
| --- | --- |
| Create | A dialog, then Settings → Members |
| Set up | Members says nothing of what comes next. The team's home sends its owner to the setup pages of a new personal account |
| Invite | One address at a time, by email; the link works only for that address |
| Wait | A pending invitation can be withdrawn. Sending it again means typing the address again, and an expired one disappears |
| Decide to join | The page names neither the team, the inviter nor the role (`TeamInvitePage.tsx`) |
| First visit | Work is private by default (team-design §7), so a new member can find an empty team |

## 2. Principles

1. Creating asks for one thing, the name. Everything else can wait and is done inside the team.
2. Pages, not dialogs. Each step has an address and survives a reload.
3. A list of what is missing, not a wizard. It reads the team's real state, so any owner or admin can finish it.
4. A leaked link lets nobody in. A MEMBER can run agents on the team's machines.
5. The person who joins is designed for as carefully as the person who creates.

## 3. The person who creates

**`/teams/new`** (board 2 ①), opened from the account menu. Name, live mark, and two facts: your own account stays
unseen, and what you make in the team is private until shared. Create team opens the team. Cancel and Back go to the
page they came from. It opens in whichever account the person is in and switches only on Create team. The request carries a key made when the page opens, so a retry after a lost answer returns the
same team instead of making a second one with the same name.

**Get started** (board 2 ②) is the team's home for owners and admins until there is a workspace:

| Line | Done when |
| --- | --- |
| Invite people | a second person is in the team |
| Set up a workspace | the team has a workspace; connecting a machine is its first half |
| Share the first work | a session, task or project is shared with the team |

A machine alone is not enough: only an owner or admin can make a workspace, so until there is one a member can start
no session. The third line's New session waits for the workspace and starts shared with the team, whatever the person's
default is, since sharing is the point of it. A shared task or project counts too and needs no workspace. The line counts shared work only, so it reveals nothing private.

It takes the place of `DefaultLanding`'s pages for an account with no workspace, for a team's owners and admins. Once
there is a workspace, `/` opens it as today, and Get started stays in the sidebar until its last line is done.

Where billing is on and the plan has not started, the machine line will say so and who can start it. That waits for
billing to land.

## 4. Inviting

| | Link | Email |
| --- | --- | --- |
| For | a group chat | named people |
| Who can use it | anybody with it, to ask | only that address |
| Getting in | an owner or admin lets each person in and picks the role | directly, with the role in the invitation |
| Lasts | until replaced or turned off | 7 days, as today |

- One link per team, made when an owner or admin first copies it. Replacing it stops the old one, and so does its maker
  leaving or no longer being an owner or admin, because the page names them as the inviter.
- A request is a card in Waiting on you and a notification for owners and admins, which opens on that card. The first
  answer counts. A declined
  person is told, and can ask again only through a new link.
- Email takes several addresses at once, as Member or Viewer. Admin and Owner are given to people already in the team.
- A request takes no seat. Letting somebody in as Member does, and is refused when seats are full, with the reason.
- An invitation to an address that already has an Orbit account also shows in that person's account menu, and somebody
  who asked by the link as well stops asking once they join by it.
- Members (board 3 ④) lists who asked, who was invited (Send again, Withdraw) and who is in.
- A link's requests are limited, 10 a day per person and 50 a day per link, so a leaked one cannot flood the owners and
  admins. Only a person's first request by a link is a notification. The card
  leads with the email address, because anybody can choose their name.
- A server that sends no email shows each address's own link to copy, as today.

## 5. The person who joins

- **Before signing in** (board 4 ⑤): the team, who invited, one button. The link shows no other fact about the team.
- **With no Orbit account:** a server opens accounts by Google or Apple sign-in only, and by default not at all. The page
  says which it is. Where accounts are closed, it says to ask the server's administrator for one. An emailed invitation
  says before sign-in which address to use, partly hidden (l•@acme.com), since anybody may hold a forwarded link.
- **Signing in elsewhere:** a chat app's browser may send the person to another one to sign in, which does not know the
  link. The page says to open the link again after signing in.
- **Signed in** (⑥): what the team will see and what it will not, then Ask to join (link) or Join (email).
- **After asking:** the page says the owners and admins were told, and lets the person withdraw the request. Being let in sends a notification or an email that opens the team.
- **First visit** (⑦): what is shared with the team, before their own empty lists. With nothing shared, or no
  workspace, it says so and names who can change that. New session is there only once there is a workspace, and never for
  a VIEWER. If the team has no key for the AI model, the session asks the member to sign in with their own, as today.

## 6. What changes on the server

Built in phase 1: the key, the public read of an email invitation (`POST /accounts/invites/view`), and expired
invitations in the members' list for 30 days. Whether work is shared is read from the existing lists (`scope=team`), so
there is no count of its own.

Built in phase 2 (`accounts/team-join.service.ts`, migration 2540): the link (`GET`, `POST` and `DELETE
/account/join-link`), its public read (`POST /accounts/join/view`), asking, reading and withdrawing one's own request
(`POST /accounts/join`, `POST /accounts/join/mine`, `DELETE /accounts/join/:id`), answering it (`/account/join-requests`),
and the invitations sent to one's own address (`GET /accounts/invites`, `POST /accounts/invites/:id/accept`). `GET
/accounts` says how many ask to join each team one manages (`joinRequests`), apart from `waitingCount`: an app
adds that one up for its badge, and one from before the join requests has nowhere to answer them. The answer is a notification and, where the server
sends email, an email (`JOIN_ANSWER`).

In all: an idempotency key on `POST /accounts`; a public read of what a link or an invitation is for; the team link; join
requests with their card, notification and limits; expired invitations in the members' list;
and invitations by address for a signed-in person. Send again is the invitation there is, sent anew: it counts towards
the 50 a day.

## 7. Order

1. `/teams/new`, Get started, several addresses at once, Send again, and an invitation page that names the team,
   inviter and role, and the first visit. In the apps, a signed-out person who opens an invitation sees that page too.
   Until phase 2 the first line of Get started offers email only.
2. The team link, join requests and invitations in the account menu.

The link is `/join#<token>`: what follows a `#` reaches no server log and no chat preview, as with `/team-invite`. It is
a new address because the apps of before phase 1 open `/team-invite` themselves and would offer Join for a request. They
hand a `/join` link to the browser; the apps that draw its page open it themselves.

Web first, then iPhone, Android and Mac with the same pages: full screen on phones, the main window on the Mac. In
the apps they are one layer over everything, signed in or not (`TeamPages.swift`, `TeamPages.kt`), and going anywhere
else closes them.

## 8. The owner's decisions (2026-12-31)

1. **Everybody who comes by the link is let in by hand.** There is no setting that turns this off.
2. **A MEMBER cannot invite for now.** Owners and admins only, as today.

## 9. What the reviews changed

Both reviewers said to build it with changes. Taken from both: what a server without open accounts says, the workspace
in place of the machine, email only in phase 1, limits on requests, and what `/` opens. From Carbon also: the token
after the `#`, the hidden address, withdrawing a request, a VIEWER's first visit, and a first session that is shared.

Not taken:

- **An email invitation that opens an account on a closed server** (Carbon). Who gets an account is the server
  administrator's rule, and a team's owner should not be able to go round it.
- **Leaving invitations out of the account menu** (Fable). Somebody who already uses Orbit may miss the email.
- **No first visit page** (Carbon). Without it the first thing a member sees is their own empty list.
