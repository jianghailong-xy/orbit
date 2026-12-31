# Creating a team and getting people into it: design

Status: draft for the owner's review (2026-12-31). Nothing here is built. Boards: `docs/mocks/team-create/`.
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
page they came from. The request carries a key made when the page opens, so a retry after a lost answer returns the
same team instead of making a second one with the same name.

**Get started** (board 2 ②) is the team's home for owners and admins until there is a workspace:

| Line | Done when |
| --- | --- |
| Invite people | a second person is in the team |
| Set up a workspace | the team has a workspace; connecting a machine is its first half |
| Share the first work | something is shared with the team; needs a workspace |

A machine alone is not enough: only an owner or admin can make a workspace, so until there is one a member can start
no session. The third line counts shared work only, so it reveals nothing private.

It takes the place of `DefaultLanding`'s pages for an account with no workspace, for a team's owners and admins. Once
there is a workspace, `/` opens it as today, and Get started stays in the sidebar until its last line is done.

Where billing is on and the plan has not started, the machine line says so and who can start it.

## 4. Inviting

| | Link | Email |
| --- | --- | --- |
| For | a group chat | named people |
| Who can use it | anybody with it, to ask | only that address |
| Getting in | an owner or admin lets each person in and picks the role | directly, with the role in the invitation |
| Lasts | until replaced or turned off | 7 days, as today |

- One link per team, made when an owner or admin first copies it. Replacing it stops the old one.
- A request is a card in Waiting on you and a notification for owners and admins. The first answer counts. A declined
  person is told, and can ask again only through a new link.
- Email takes several addresses at once, as Member or Viewer. Admin and Owner are given to people already in the team.
- A request takes no seat. Letting somebody in as Member does, and is refused when seats are full, with the reason.
- An invitation to an address that already has an Orbit account also shows in that person's account menu.
- Members (board 3 ④) lists who asked, who was invited (Send again, Withdraw) and who is in.
- A link's requests are limited per person and per link, so a leaked one cannot flood the owners and admins. The card
  leads with the email address, because anybody can choose their name.
- A server that sends no email shows each address's own link to copy, as today.

## 5. The person who joins

- **Before signing in** (board 4 ⑤): the team, who invited, one button. The link shows no other fact about the team.
- **With no Orbit account:** a server opens accounts by Google or Apple sign-in only, and by default not at all. The page
  says which it is. Where accounts are closed, it says to ask the server's administrator for one. An emailed invitation
  says before sign-in which address to use.
- **Signed in** (⑥): what the team will see and what it will not, then Ask to join (link) or Join (email).
- **After asking:** the page says who was told. Being let in sends a notification or an email that opens the team.
- **First visit** (⑦): what is shared with the team, before their own empty lists. With nothing shared, or no
  workspace, it says so and names who can change that. New session is there only once there is a workspace.

## 6. What changes on the server

An idempotency key on `POST /accounts`; a public read of what a link or an invitation is for; the team link; join
requests with their card, notification and limits; expired invitations in the members' list; a count of shared work;
and invitations by address for a signed-in person. Send again is the invitation there is, sent anew: it counts towards
the 50 a day.

## 7. Order

1. `/teams/new`, Get started, several addresses at once, Send again, and an invitation page that names the team,
   inviter and role. Until phase 2 the first line of Get started offers email only.
2. The team link, join requests and invitations in the account menu.

The link is `/join/<token>`, a new address: the apps open `/team-invite` themselves and would offer Join for a request.
They take over `/join` when they can draw it; until then it opens in the browser.

Web first, then iPhone, Android and Mac with the same pages: full screen on phones, the main window on the Mac.

## 8. Questions for the owner

1. **Must every person who comes by the link be let in by hand?** Recommended: yes, with no switch to turn it off.
2. **May a MEMBER invite?** Recommended: not now. Owners and admins only, as today.
