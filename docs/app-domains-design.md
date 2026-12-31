# Your own domain on an app: design

Status: revision 1 (2026-12-31), in review. Nothing is built.
It replaces §3 of [cloud-services-capacity-deploys-domains-plan.md](cloud-services-capacity-deploys-domains-plan.md)
where the two differ (§9), and builds on [cloud-services-design.md](cloud-services-design.md).

## 1. The problem

An app's address is `https://p-3000-99bb83f9922e4bc787aa11171b8bf594.orbitd.app`. Nobody can remember it, say it aloud
or trust it. The owner has `example.com` and wants `app.example.com` to open the app.

The person doing this may never have edited a DNS record. The three places it goes wrong are:

1. **The records.** Several of them, at a provider Orbit does not control, with feedback that takes minutes.
2. **The app itself.** An app often holds its own address. The one app hosted today has
   `AUTH_URL=https://p-3000-….orbitd.app`: with a domain in front of it and nothing else changed, sign-in breaks.
3. **Later.** The record is changed or the domain expires, and nobody hears of it until a visitor complains.

## 2. Principles

1. **One record.** Everything Orbit can find out or do itself, it does not ask for.
2. **Say what Orbit sees.** "Waiting for DNS" always comes with what was found and what was expected.
3. **A domain is an address, not a permission.** Adding one never makes an app public.
4. **The Orbit address never goes away.** It is the way back when a domain breaks.
5. **DNS decides who owns a name.** A name typed into Orbit reserves nothing.

## 3. Scope

| In the first version | Not in it |
| --- | --- |
| Apps (hosted services) that have a URL | Sandbox previews: they stop after two hours. Their row says to ask an agent to make it an app |
| Exact names: `app.example.com`, `www.example.com` | A bare `example.com` (§8), wildcards |
| Up to 3 domains on an app, one of them the main address | Buying a domain; editing DNS from Orbit's side |
| Web, the agent tools and the CLI | Native screens: Apps has none there today. Links in the native clients show the main address |

A bare `example.com` is recognised as it is typed: "Use www.example.com, and forward example.com to it where you bought
the domain." with a button that fills in `www.`.

## 4. The flow

### 4.1 Where

Settings → Apps → the app → **Address & access**. Under the Orbit address there is **Add your domain**. When the app has
domains, the section is a list: the main address first, the Orbit address last.

### 4.2 Add

One field, `app.example.com`. A pasted URL is cut down to its host. **Continue** checks the name and shows the record:

> **Add this record where you manage example.com** (Cloudflare)
>
> | Type | Name | Value |
> | --- | --- | --- |
> | CNAME | `app` | `p-3000-99bb….orbitd.app` |
>
> Set it to **DNS only** (grey cloud). [Open Cloudflare DNS ↗]
>
> Orbit checks every minute. You can close this page: we will tell you when it is live.

- Each value has its own Copy button. The name is relative to the zone, as most providers want it; the full name is
  below it for those that do not.
- The provider's name comes from the zone's NS records. A provider Orbit does not know gets the same table and no link.
- The value is **the app's own Orbit address**. There is nothing new to explain, and because it is different for every
  app it also proves which app the owner of the DNS chose (§6.2). No TXT record is needed.
- **Ask an agent to do it** opens a session with the record filled in, for owners whose agent can edit their DNS.

### 4.3 States

| State | What the row says | What Orbit does |
| --- | --- | --- |
| Waiting for DNS | "No record found for app.example.com yet" or "app.example.com points to 203.0.113.5. Change it to …" | Looks every minute for an hour, then every 10 minutes; **Check now** at any time |
| Getting a certificate | "DNS is right. Getting the certificate, usually a few minutes" | Asks Cloudflare; names the reason when it is refused (a CAA record, a blocked name) |
| Live | "Live" and, if the app is private, "Only you can open it" | Checks every hour |
| DNS changed | "app.example.com stopped pointing to this app on 4 Jan" | Tells the owner once; the Orbit address takes over as main (§4.4) |
| Not finished | After 7 days of waiting | Stops looking. **Try again** starts over |

Reasons with a known fix get that fix as the sentence: the proxy is on at Cloudflare; an A or AAAA record for the same
name is in the way; the name was entered twice (`app.example.com.example.com`); a CAA record forbids the certificate.

### 4.4 Live, and then the app's own settings

When a domain goes live Orbit sends a notification and the panel offers one step:

> **app.example.com is live**
>
> Make it the main address? Orbit will:
> - show and link this address everywhere
> - send people who open the old address in a browser to it
> - change `AUTH_URL` of web to the new address and restart the app (offline for about a minute)
>
> Orbit cannot see inside secrets. If the app signs people in with Google, GitHub or similar, add
> `https://app.example.com` there first.
>
> [Make it the main address] [Not now]

- Variables are found by looking for the app's current main host in the values of its components. The dialog lists each
  one, ticked. An app with none does not restart.
- The main address changes only once the app is healthy with the new values. If it does not get healthy, the old values
  come back and the dialog says so.
- The redirect is a 302 and only for page loads (`GET`, `Accept: text/html`). Webhooks and API calls to the Orbit address
  keep working. It stops while the domain is not Live, so a broken domain never makes the app unreachable.
- The Orbit address of an app with a live main domain is `noindex`, so search engines list one address.

### 4.5 Private and public

A domain on a private app is private: a visitor is sent to sign in to Orbit, and only the owner gets in. That is what a
personal tool wants and a surprise for a website, so the live message adds, for a private app, "Only you can open it.
Make it public". The public switch, its 24 hours and "Public until I turn it off" apply to the app, on every address.

### 4.6 What visitors see when the app is down

The page for a stopped app says "This preview is stopped" and links to Orbit. On an owner's domain it says "This site is
not available right now" and no more. A page load that finds no app on the name gives a plain 404.

### 4.7 Remove

**Remove** confirms: "app.example.com stops opening this app at once. Delete the CNAME record too." If it was the main
address, the dialog offers the same change of variables back. Deleting the app removes its domains.

## 5. Agents

"Put this app on app.example.com" is how most owners will ask.

| Tool | Does | Approval |
| --- | --- | --- |
| `service_domain_add` | Records the name; answers with the record to add and what was found | A card, in every mode |
| `service_domain_remove` | Removes it | A card, in every mode |
| `service_domain_main` | §4.4, with the variables to change | A card, in every mode |
| `service_get` | Also returns `domains`, each with its state, the record, and what was found | None |

An agent with access to the owner's DNS (a `cf` CLI, say) can then add the record itself, under that tool's own
permission. It never needs Orbit to hold a DNS credential. A watch on the domain wakes the session when it is live.

## 6. How it works

### 6.1 The path

Cloudflare for SaaS on the `orbitd.app` zone, as already planned: it issues and renews the certificate, 100 names are
free and each more is $0.10 a month.

```
app.example.com ─CNAME→ p-3000-….orbitd.app ─→ Cloudflare (custom hostname) ─→ fallback origin
  ─→ tunnel ─→ gateway :8082 (preview listener) ─→ /api/preview/authorize ─→ edge ─→ app
```

- **A listener of its own.** The gateway's port 80 gives an unknown Host to the main server, which is Orbit's own web
  client. A custom name that arrived there would show Orbit on somebody else's domain. The tunnel's catch-all therefore
  goes to a separate port whose only server is the preview listener, as the `orbitd.cn` origin already does.
- **HTTP.** `.app` names are HTTPS only in browsers; other names are not. Plain HTTP is redirected to HTTPS at Cloudflare
  for custom names. Today `http://` on an app's address answers without a redirect.

### 6.2 Who owns a name

1. Adding a name writes a row and nothing at Cloudflare. Several accounts can wait for the same name.
2. Orbit asks the zone's own name servers for the CNAME. Only when it is **this app's address** is the custom hostname
   made at Cloudflare and the row verified.
3. At most one verified row exists for a name (a partial unique index). If DNS later names another app that is also
   waiting, that app gets it and the first becomes "DNS changed".

A record left behind after an app is deleted points to an address that no other account can have, so it cannot be taken
over. With one shared target, any account could claim it.

After 7 days of "DNS changed" Orbit deletes the custom hostname and keeps the row, with **Try again**.

### 6.3 Data

`managed_service_domain`: `id`, `service_id`, `host`, `state`, `verified_at`, `is_main`, `cloudflare_id`, `found` (what the
last look saw), `checked_at`, `next_check_at`, `dns_changed_at`, `created_by_session_id`. Unique on `host` where verified;
unique on `service_id` where main. The route keeps its one `host`; `storedPreviewHost` gains a lookup from a verified
name to its route.

### 6.4 What stays as it is

The owner sign-in, its cookies and the WebSocket origin check are already bound to the actual host. Request limits, the
administrator's revoke and `/.orbit/report` are per route, so they cover every address of the app.

## 7. Rules

| Subject | Rule |
| --- | --- |
| Who | Team: owners and admins, as for the public switch |
| Refused names | Orbit's own domains, IP addresses, public suffixes, names under another hosting platform |
| Non-English names | Accepted, stored as punycode, shown in both forms |
| Limits | 3 on an app. Free to the owner |
| Administrators | Admin → Apps lists an app's domains and can remove one |
| A server without Cloudflare settings | **Add your domain** is not shown |
| Accounts of orbitd.work | Can add a domain; it is served through Cloudflare, not through the `orbitd.cn` route, and the dialog says it may be slow in mainland China |

## 8. Order

1. **Lab.** One name on a test zone, end to end: certificate from the CNAME alone, the tunnel's catch-all keeps the Host,
   WebSocket, HTTP redirect, removal, a proxied record at Cloudflare, and a flattened bare domain.
2. **First version**: §3, web and agent tools together.
3. **Bare domains**, with a TXT record as proof since a flattened CNAME cannot be seen, and `www` paired with it.
4. **If asked for**: moving a live site with no gap (certificate before the switch), adding the record by one click at
   providers that support Domain Connect.

## 9. Changes to the earlier plan

| Earlier plan | Now | Why |
| --- | --- | --- |
| `_cf-custom-hostname` TXT, CNAME and delegated DCV | One CNAME | Cloudflare can validate the name and the certificate from a CNAME that points to the zone |
| One target, `apps.orbitd.app` | The app's own address | It proves the app, not only the platform, and leaves nothing to take over |
| `default_server` on the preview listener | A port of its own | Port 80's default is Orbit's web client |
| Skip the warning page | Nothing | The page was removed on 2026-12-29 |

## 10. For the owner to decide

| | Question | Recommendation |
| --- | --- | --- |
| D1 | Leave bare `example.com` out of the first version? | Yes, with the `www` suggestion |
| D2 | Redirect browsers from the Orbit address once a domain is main? | Yes; it follows from apps that know one address |
| D3 | Free, 3 on an app? | Yes, until the 100 free names are nearly used |
