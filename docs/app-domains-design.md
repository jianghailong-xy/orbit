# Your own domain on an app: design

Status: revision 2 (2026-12-31), after a review by Claude Fable 5.2 and Gemini 4 Carbon (§10). Nothing is built.
Boards: `docs/mocks/app-domains/`. It replaces §3 of
[cloud-services-capacity-deploys-domains-plan.md](cloud-services-capacity-deploys-domains-plan.md) where the two differ
(§9), and builds on [cloud-services-design.md](cloud-services-design.md).

## 1. The problem

An app's address is `https://p-3000-99bb83f9922e4bc787aa11171b8bf594.orbitd.app`. Nobody can remember it, say it aloud
or trust it. The owner has `example.com` and wants `app.example.com` to open the app.

The person doing this may never have edited a DNS record. The three places it goes wrong are:

1. **The record.** It is made at a provider Orbit does not control, with feedback that takes minutes.
2. **The app itself.** An app often holds its own address. The one app hosted today has
   `AUTH_URL=https://p-3000-….orbitd.app`: with a domain in front of it and nothing else changed, sign-in there breaks.
3. **Later.** The record is changed or the domain expires, and nobody hears of it until a visitor complains.

## 2. Principles

1. **One record.** Everything Orbit can find out or do itself, it does not ask for.
2. **Say what Orbit sees.** "Waiting for DNS" always comes with what was found and what was expected.
3. **A domain is an address, not a permission.** Adding one never makes an app public.
4. **The Orbit address never goes away.** It is the way back when a domain breaks.
5. **DNS decides who may add a name, and a name that left does not come back by itself.** The next owner of an expired
   domain must not inherit the app.

## 3. Scope

| In the first version | Not in it |
| --- | --- |
| Apps (hosted services) that have a URL | Sandbox previews: they stop after two hours. Ask an agent to make it an app |
| One name on each app: `app.example.com`, `www.example.com` | A bare `example.com` (§8), wildcards, several names on one app |
| Web, the agent tools and the CLI | Native screens: Apps has none there today. Links in the native clients show the domain |
| | Buying a domain; Orbit editing DNS; redirecting the Orbit address (§4.4) |

A bare `example.com` is recognised as it is typed: "Orbit needs a prefix, such as www.example.com." with a button that
fills it in, and "To send example.com there too, your domain provider must be able to forward it over HTTPS."

## 4. The flow

### 4.1 Add

Settings → Apps → the app → **Address & access** → **Add your domain**. One field; a pasted URL is cut down to its host.
**Continue** shows the record:

> **Add this record where you manage example.com**
>
> | Type | Name | Value |
> | --- | --- | --- |
> | CNAME | `app` | `p-3000-99bb….orbitd.app` |
>
> If app.example.com already opens a site, that site stops when you change the record, and this app can take some minutes
> to appear.
>
> Orbit checks every minute. You can close this page: we will tell you when it is live.

- The value is **the app's own Orbit address**, always the `orbitd.app` form. It is different for every app, so it also
  proves which app the owner of the DNS chose (§6.2). No TXT record is needed.
- Name and value each have a Copy button. The full name stands below for providers that want it.
- When the zone's name servers are Cloudflare's, a fourth line says **Proxy: DNS only (grey cloud)**.

### 4.2 States

| State | What the row says | What Orbit does |
| --- | --- | --- |
| Waiting for DNS | "No record found for app.example.com yet", or what is wrong and the fix | Looks every minute for an hour, then every 10 minutes; **Check now** at any time. Stops after 7 days, with **Try again** |
| Getting a certificate | "DNS is right. Getting the certificate, usually a few minutes." The name is not a link yet: it would open an error | Asks Cloudflare, and names the reason when it is refused |
| Live | "Live", as a link, and who can open it | Checks every hour |
| DNS changed | "app.example.com stopped pointing to this app on 4 Jan. It no longer opens the app." | Stops serving the name at once, tells the owner once, shows the Orbit address again. **Use it again** starts from the record |

What is wrong, and its sentence:

| Found | The row says |
| --- | --- |
| An A or AAAA record | "app.example.com points to 203.0.113.5. Delete that A record, then add the CNAME" |
| Cloudflare proxy addresses | "The Cloudflare proxy is on. Set the record to DNS only (grey cloud)" |
| `app.example.com.example.com` has the record | "The name was entered twice. Enter only app" |
| A CNAME to something else | "It points to other.host. Change it to …" |
| A CAA record that forbids the certificate | "example.com allows certificates only from … Add …" |

### 4.3 Live

Orbit sends a notification. The app's address in Settings, in the app list, in Shared links and in what agents are told is
now the domain. The Orbit address stands below it and still works.

### 4.4 The app's own settings

Under the address, whenever a variable names an address of this app other than the one Orbit shows:

> **AUTH_URL still uses the old address**
>
> web · `https://p-3000-99bb….orbitd.app` → `https://app.example.com`
>
> Sign-in may fail at app.example.com until this changes. The app restarts and is offline for about a minute. If people sign in with Google
> or GitHub, add the new address there first. Orbit cannot see inside secrets or addresses built into the app's files.
>
> [Update and restart]

- It is worked out from the current variables, not remembered from the day the domain went live. So it also appears after
  going back to an earlier version (which brings that version's variables back), and in the other direction after the
  domain is removed or its DNS changed.
- It does two things Orbit can already do, one after the other: set the variables, restart. If the app does not come back
  healthy, the panel offers **Put the old values back**.
- The search covers the app's `orbitd.app`, `orbitd.cn` and own-domain addresses.
- **The Orbit address does not redirect.** Webhooks, embeds and sign-ins under way there keep working, and there is
  always a way in. It is marked `noindex` while a domain is live, so that search engines list one address.

### 4.5 Private and public

The app's one setting applies to all its addresses. A domain on a private app is private: visitors are sent to sign in to
Orbit. That suits a personal tool and is a surprise for a website, so a live row on a private app says "Only you can open
it" ("Only the team's owners and admins" in a team) with **Make it public**.

On an app with a domain, that button and the switch mean **Public until I turn it off**. Today's switch lasts 24 hours,
after which the website would turn into an Orbit sign-in page. A server without backups still refuses it, and says so.

### 4.6 What visitors see

| Case | On the owner's domain |
| --- | --- |
| Stopped or failed | "This site is not available right now. Please try again later." No Orbit words, no session link, in the JSON answer too |
| Private | Orbit's sign-in page, which says "app.example.com is private" |
| Signed-in owner, first time in 8 hours | "Open app.example.com?" with a button. On an Orbit address there is no such question (§6.3) |
| Removed, or the app deleted, with the record left in DNS | Cloudflare's own error page. The remove and delete dialogs say to delete the record |

### 4.7 Remove

"app.example.com stops opening this app at once. Delete its CNAME record too." Deleting the app says the same, and that
an app made again has another address and needs a new record.

## 5. Agents

"Put this app on app.example.com" is how most owners will ask. The gates are the ones the other app tools have; Plan and
Don't Ask refuse all writes.

| Tool | Does | Approval |
| --- | --- | --- |
| `service_domain_add` | Records the name; answers with the record to add and what was found | As `service_deploy`: a card, or direct in Auto and Bypass. It has no effect until DNS agrees |
| `service_domain_remove` | Removes it | As `service_delete`: always a card |
| `service_get` | Also returns `domain`: its state, the record, what was found, and the variables that name another address | None |

An agent that can already edit the owner's DNS (a `cf` CLI, say) adds the record itself, under that tool's own permission.
Orbit never holds a DNS credential. Variables are changed with `service_deploy`, as today. Asking for public still takes
the owner.

## 6. How it works

### 6.1 The path

Cloudflare for SaaS on the `orbitd.app` zone: it issues and renews the certificate. 100 names are free, each more is
$0.10 a month.

```
app.example.com ─CNAME→ p-3000-….orbitd.app ─→ Cloudflare (custom hostname) ─→ fallback origin
  ─→ tunnel ─→ gateway 10.251.7.2:8082 ─→ /api/preview/authorize ─→ edge ─→ app
```

- **A listener of its own.** Port 80 gives an unknown Host to the main server, which is Orbit's own web client: a custom
  name that arrived there would show Orbit on somebody else's domain. The tunnel's catch-all goes to a port that has only
  the preview listener, bound to the private tunnel network's address so that no other container reaches it.
- **HTTPS.** Browsers open `.app` names over HTTPS only; other names not. Cloudflare must redirect plain HTTP for custom
  names (the zone's Always Use HTTPS, to be proved in the lab), because the gateway behind the tunnel sees HTTP either way.
- **`X-Forwarded-Proto`.** For the same reason apps behind the tunnel are told `http` today. An app that builds its own
  links or insists on HTTPS then goes wrong. The listener must pass on what the trusted tunnel says. This is worth fixing
  now, without domains.
- **Request limits.** The gateway counts by Host, the apiserver by route. The gateway's must count by route too, or a
  second name doubles them. Its log must name the Host, and an abuse report must keep the reported one.

### 6.2 Who may add a name

1. Adding a name writes a row and nothing at Cloudflare. Several accounts can wait for the same name; none reserves it.
2. Orbit asks the zone's own name servers. The name's own CNAME must be this app's address, not reach it through another
   name. Only then is the custom hostname made at Cloudflare.
3. At most one row holds a name (a partial unique index). When DNS names another app that is waiting for it, the name and
   its Cloudflare id move to that app in one transaction.

The address is made from the app's id and is never used again, so a record left behind cannot be taken over. With one
shared target, any account could claim it.

### 6.3 When a domain changes hands

A private app's owner is signed in to a custom name by a code sent there through the browser. Whoever controls the name's
DNS could receive that code and use it, so an expired domain must lose the right quickly and for good:

- `authorize`, `grant` and `redeem` accept a custom name only while it is Live. Every other state is refused, whatever
  cookie the browser has.
- `grant` looks the CNAME up again and refuses if it is not this app's address, and `/preview/open` names the custom
  address and waits for a press. Today it goes on by itself.
- **DNS changed is final until the owner says so.** The Cloudflare hostname is deleted at once, and pointing the record
  back does not restore it: only **Use it again** does.
- A name server that fails to answer is not a change. Two looks in a row that get another answer, or no such name, are.
- If the owner turns the Cloudflare proxy on later, the CNAME can no longer be seen. A public app stays up while Cloudflare
  reports the name active. A private one asks for DNS only, or the Orbit address.

What remains: someone who takes the domain and copies the old record between two hourly looks is not noticed. They
still need the signed-in owner to press Open on that name.

### 6.4 Data

`managed_service_domain`: `id`, `service_id` (unique), `host`, `state`, `cloudflare_id`, `found` (what the last look saw),
`checked_at`, `next_check_at`, `live_at`, `changed_at`, `created_by_session_id`. Unique on `host` where verified.

`storedPreviewHost` stays as it is: `publicOrigin` takes any host it changes for an orbitd.work one, and would send every
custom name there to sign in. The name is resolved to its route beside it, and the sign-in site comes from the account.

## 7. Rules

| Subject | Rule |
| --- | --- |
| Who | Owners and admins of a team, as for the public switch |
| Limit | One on an app, so 3 on an account at today's 3 apps. Free. An administrator is told at 80 names on the server |
| Refused names | Orbit's own domains, IP addresses, public suffixes, names over 64 characters |
| Administrators | Admin → Apps shows an app's domain and can remove it; the revoke of public access covers it |
| A server without Cloudflare settings | **Add your domain** is not shown |
| Accounts of orbitd.work | Can add one. It goes through Cloudflare, not the `orbitd.cn` route, and the dialog says it may be slow in mainland China |

## 8. Order

1. **Lab first**, on a test zone. The design rests on three things no document states:
   - a CNAME to a name under the `*.orbitd.app` wildcard is enough for Cloudflare to validate the name and its certificate;
   - the tunnel's catch-all passes the Host on unchanged and leaves its other routes alone;
   - HTTP is redirected for custom names.

   If the first fails, the target becomes `<the app's id>.<a target zone name>`, still one record and still one for each app.
2. **First version**: §3, web and agent tools together, with a help article.
3. **If asked for**: bare domains (needs a TXT record as proof, and Cloudflare supports them fully only on Enterprise),
   `www` paired with one, several names on an app, moving a live site with no gap.

## 9. Changes to the earlier plan

| Earlier plan | Now | Why |
| --- | --- | --- |
| `_cf-custom-hostname` TXT, CNAME and delegated DCV | One CNAME | Cloudflare validates a name and its certificate once traffic points to it |
| One target, `apps.orbitd.app` | The app's own address | It proves the app and leaves nothing to take over |
| The preview listener's `server_name` takes any name | A port of its own | Port 80's default is Orbit's web client |
| Skip the warning page | Nothing | The page was removed on 2026-12-29 |

## 10. The review

Both said: build with changes.

| Finding | Fable | Carbon | Now |
| --- | --- | --- | --- |
| A domain that changed hands could sign its new owner in to a private app | Blocker | | §6.3 |
| The `storedPreviewHost` lookup would send sign-ins to orbitd.work | Should fix | Blocker | §6.4 |
| An hourly CNAME check would take down a proxied site, or one whose name server did not answer | | Blocker | §6.3 |
| "Make it the main address" promised a revert that does not exist | Should fix | Blocker | Replaced by the notice in §4.4 |
| Apps are told `http` | Noted | Blocker | §6.1 |
| The 24-hour switch does not suit a website | Should fix | Should fix | §4.5 |
| Stopped pages name Orbit and link to the session | Should fix | Should fix | §4.6 |
| Gateway limits count by Host | Should fix | Minor | §6.1 |
| The port must be on the tunnel network only | Minor | Blocker | §6.1 |
| Several domains, a provider link, "Ask an agent" button | Cut | Cut the button | Cut |

Where they disagreed:

- **Redirecting the Orbit address.** Fable: yes, for page loads. Carbon: no, it breaks sign-ins under way, embeds and the
  way back. Taken: no.
- **Changing variables.** Fable: keep it, on what exists. Carbon: only warn. Taken: keep it. The one app hosted today
  needs it, and it is two existing operations behind one button.
- **CNAME chains.** Fable: follow them. Carbon: refuse them. Taken: refuse; a name in the middle could be taken over.

Not taken from Carbon: that production has backups off. They are on.

## 11. For the owner to decide

| | Question | Recommendation |
| --- | --- | --- |
| D1 | Leave bare `example.com` out of the first version? | Yes, with the `www` suggestion. Both reviewers agree |
| D2 | Leave the Orbit address without a redirect? | Yes. The reviewers differ (§10) |
| D3 | One domain on an app, free? | Yes. Both agree it should be free |
