# Your own domain on an app: design

Status: revision 8 (2027-01-02), after both labs (§8.1) and a third review (§10). The owner decided §11 on 2026-12-31 and asked for bare domains and for guidance at the
DNS provider. On 2027-01-02 they decided that a bare domain must work with its DNS at any provider (§4.8, §6.5). Claude Fable 5.2 and Gemini 4 Carbon reviewed revisions 1, 2 and 6.
Nothing is built.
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

1. **As few records as the name allows**: one, or two for a bare domain. Everything Orbit can find out or do itself, it
   does not ask for.
2. **Say what Orbit sees.** "Waiting for DNS" always comes with what was found and what was expected.
3. **A domain is for a public app.** Adding one never makes an app public, and it opens the app only while it is public.
4. **The Orbit address never goes away.** It is the way back when a domain breaks.
5. **DNS decides who may add a name, and nothing private depends on it.** Domains expire and are sold.

## 3. Scope

| In the first version | Not in it |
| --- | --- |
| Apps (hosted services) that have a URL | Sandbox previews: they stop after two hours. Ask an agent to make it an app |
| One name on each app: `app.example.com`, `www.example.com` or a bare `example.com`, with its DNS at any provider (§4.8) | Wildcards; several names on one app, `example.com` with `www` included |
| Steps for the owner's own DNS provider (§4.9) | Opening a private app at the domain (§6.3) |
| Web, the agent tools and the CLI | Native screens: Apps has none there today. Links in the native clients show the domain |
| | Buying a domain; Orbit editing DNS; redirecting the Orbit address (§4.4) |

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
  proves which app the owner of the DNS chose (§6.2). A name with a prefix needs no TXT record.
- Name and value each have a Copy button. The full name stands below for providers that want it.
- The steps for the owner's DNS provider stand with the record (§4.9).

### 4.2 States

| State | What the row says | What Orbit does |
| --- | --- | --- |
| Waiting for DNS | "No record found for app.example.com yet", or what is wrong and the fix | Looks every minute for an hour, then every 10 minutes; **Check now** at any time, which also makes Cloudflare try again. Stops after 7 days, with **Try again** |
| Getting a certificate | "DNS is right. Getting the certificate, usually a few minutes." The name is not a link yet: it would open an error | Asks Cloudflare, and names the reason when it is refused |
| Live | "Live", as a link; on a private app "Ready", §4.5 | Checks every hour |
| DNS changed | "app.example.com stopped pointing to this app on 4 Jan", with what was found | Tells the owner once and shows the Orbit address again. If the record comes back within 7 days, so does the domain; after that, **Try again** |

Only an answer that names something else, or says the name does not exist, is a change: a name server that fails to answer
is not. After the first such answer Orbit looks again within a minute before it says so.

**Live is proved, not concluded.** Before it says Live, and at each hourly look, Orbit opens `https://<name>/.orbit/…` on
the name itself and expects an answer only this app's route can give. DNS alone can mislead: every site behind
Cloudflare's proxy has Cloudflare's addresses, the owner's old one too. At the entry the same request makes the certificate
be issued, which otherwise waits for a first visitor who never comes, because the name is not a link yet.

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

Under the address, when a variable holds an address of this app other than the one Orbit shows:

> **AUTH_URL still uses the old address**
>
> web · `https://p-3000-99bb….orbitd.app` → `https://app.example.com`
>
> Sign-in may fail at app.example.com until this changes. The app restarts and is offline for about a minute. If people
> sign in with Google or GitHub, add the new address there first. Orbit cannot see inside secrets or addresses built into
> the app's files.
>
> [Update and restart]

- It is worked out from the current variables, not from the day the domain went live. So it also appears after going back
  to an earlier version (which brings that version's variables back), and the other way round after the domain is removed
  or its DNS changed. The "DNS changed" notification says so: until the variables go back, sign-in can fail at the Orbit
  address too. A removed name is remembered for this.
- Orbit changes a value only when it is one URL at such an address, and keeps its path. A value that holds an old address
  among other things, such as a list of allowed origins, is named without a button. One that already holds the shown
  address is left alone.
- One request sets the variables and restarts. A stopped app is not started: the values apply at its next start. If the
  app does not come back healthy, **Put the old values back** makes the opposite change.
- **The Orbit address does not redirect.** Webhooks and embeds there keep working. It is `noindex` while a domain is
  live, so that search engines list one address.

### 4.5 Private and public

The domain opens the app only while the app is public. On a private app the row is marked "Ready" and says "The app is private, so
app.example.com shows that it is not available. Open it at the Orbit address." with **Make it public**. The owner can set
up the domain first and publish later.

On an app with a domain, that button and the switch mean **Public until I turn it off**. Today's switch lasts 24 hours,
after which the website would disappear. A server without backups still refuses it, and says so. The confirmation says
what public means: "Anyone can open the app. Orbit's sign-in no longer protects it; only the app's own does."

### 4.6 What visitors see

| Case | On the owner's domain |
| --- | --- |
| Stopped, failed or private | "This site is not available right now. Please try again later." No Orbit words and no session link, in the JSON answer too |
| Removed, or the app deleted, with the record left in DNS | Cloudflare's own error page. The remove and delete dialogs say to delete the record |

### 4.7 Remove

"app.example.com stops opening this app at once. Delete its CNAME record too." Deleting the app says the same, and that
an app made again has another address and needs a new record.

### 4.8 A bare domain

`example.com` works wherever its DNS is. It takes two records, and the first depends on the provider, so Orbit reads the
name servers before it shows them:

| DNS is at | Type | Name | Value |
| --- | --- | --- | --- |
| Cloudflare | CNAME | `@` | `p-3000-99bb….orbitd.app` |
| Anywhere else | A | `@` | the address of Orbit's entry (§6.5), such as `203.0.113.80` |
| Both | TXT | `_orbit` | `orbit-app=99bb83f9922e4bc787aa11171b8bf594` |

- **Why two kinds.** Most providers allow no CNAME on a bare name, and Cloudflare refuses a bare name whose DNS is
  elsewhere, whatever its owner adds (§8.1). An address always works.
- **Why the TXT record.** The address is the same for every app, so it does not say which app was meant. The TXT record
  does. It has to stay, and the row says so.
- Each record has its own tick, so the owner sees which one is missing.
- Other A and AAAA records on `example.com` are listed as the ones to delete: with one of them left, some visitors reach
  the old site and the certificate can fail. The A record gets its tick only when they are gone. Mail records are named
  as the ones to leave alone.
- The TXT record must be on `_orbit.example.com` itself, not behind a CNAME, and hold one `orbit-app=` value. With two,
  two waiting apps would take the name from each other in turn; the row asks to delete one.
- **When the DNS moves** to or from Cloudflare, the first record has to change. The row says "example.com's DNS moved to
  GoDaddy. Replace the CNAME with this A record", and not only "DNS changed". The records found decide which path the
  name takes; the name servers decide only which steps are shown. An A record to the entry that was carried along to
  Cloudflare goes on working.
- `www.example.com` does not open the app unless the owner forwards it. The live row says so once.

### 4.9 At the DNS provider

This is where most people get lost, so the page holds their hand for the provider they really use.

**Which provider.** DNS is often not where the domain was bought. Orbit reads the name servers and says "example.com's DNS
is at **Cloudflare**", with **Not right?** to choose another. A domain whose name servers do not answer gets "example.com
has no working DNS yet. Set its name servers where you bought it first."

**What it shows**, in one numbered list with the record in place:

1. **Open Cloudflare DNS ↗**: the provider's own page for DNS records, or its front page and the menu path.
2. What to press there, in the provider's own words: "Add record".
3. The record as **that provider's form**: its field names in its order, and the name in the form it wants (`app`, `@`), each with Copy. Fields to leave as they are say so.
4. What to delete first, from what Orbit found in DNS.
5. "Save, then come back." **I've added it** checks at once and then goes on every minute.

| Provider | Name field | Value field | Its own trap |
| --- | --- | --- | --- |
| Cloudflare | Name | Target | Proxy status must be DNS only |
| GoDaddy | Name; adds the domain itself | Value | |
| Namecheap | Host | Value | Remove the URL redirect or parking record on that host first; only with Namecheap's own DNS |
| Porkbun | Host | Answer | |
| Route 53 | Record name | Value | |
| Alibaba Cloud | 主机记录 | 记录值 | |
| Tencent Cloud DNSPod | 主机记录 | 记录值 | |
| Any other | The general table | | |

- The guides are one data file: name-server patterns, link, menu path, fields, whether it can forward `www` to a bare domain, date checked.
  The page, the agent tools and the help article all read it, so a provider is one entry and not one screen.
- Words and a copy of the form, no screenshots: those go out of date without anyone noticing.
- A field name in Chinese is quoted as the provider's own label; the sentence around it is English. The data file is JSON,
  because `copyLanguage.test.ts` counts Chinese in source files.
- **Every entry is walked through in a real account before it ships.** The table above comes from the providers' help
  pages and partly from memory; the first version ships the entries that were checked, and the rest use the general table.
- **Copy instructions** gives the same steps as text, for whoever looks after the domain.
- An agent gets the same guide from `service_domain_add`, so it can lead the owner through it in the conversation.

## 5. Agents

"Put this app on app.example.com" is how most owners will ask. The gates are the ones the other app tools have; Plan and
Don't Ask refuse all writes.

| Tool | Does | Approval |
| --- | --- | --- |
| `service_domain_add` | Records the name; answers with the record to add and what was found | Always a card, as `service_create` |
| `service_domain_remove` | Removes it | Always a card, as `service_delete` |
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
- **Cloudflare's cache.** The rule that turns it off matches `*.orbitd.app`, so files on a custom name are cached without
  Orbit being asked (measured, §8.1). An app made private would go on giving out its files there. The rule has to cover
  every name of the zone before the first domain is added.
- **Request limits.** The gateway counts by Host, the apiserver by route. After authorization the gateway must count by
  route too, open streams included, or a second name doubles the budget; its first ceiling runs before the route is
  known and stays by Host. Its log must name the Host, and an abuse report must keep the reported one (today it stores
  the route's).

This is the path of every name with a prefix, and of a bare name whose DNS is at Cloudflare. The others take §6.5.

### 6.2 Who may add a name

1. Adding a name writes a row and nothing at Cloudflare. Several accounts can wait for the same name; none reserves it.
2. Orbit asks the zone's own name servers. The name's own CNAME must be this app's address, not reach it through another
   name; for a bare domain the TXT record must name this app. Only then is the custom hostname made at Cloudflare.
3. At most one row holds a name (a partial unique index). When DNS names another app that is waiting for it, the name and
   its Cloudflare id move to that app in one transaction. The cleanup after 7 days takes the same lock and looks for a
   waiting app first.

The address is made from the app's id and is never used again, so a record left behind cannot be taken over. With one
shared target, any account could claim it.

### 6.3 Why a private app does not open at the domain

Orbit signs an owner in to another address by sending a one-time code there through the browser. Whoever controls the
name's DNS can receive that code and open the app with it. After a domain expires that is a stranger, and Orbit cannot
tell: their name servers can give Orbit the old record and give browsers their own machine. A press on "Open
app.example.com?" does not help, because the owner knows the name.

So `authorize` never starts a sign-in on a custom name, ignores an Orbit cookie there, and `grant` and `redeem` refuse one.
It asks whether the app is public **before** whether it runs. Today it is the other way round, and the stopped page
answers 404 for an app that runs: a private one would show that, and a stranger could tell its state. A stranger who takes the
domain can then reach only what was public already.

**Orbit looks at DNS itself.** Cloudflare still reported a name active 31 hours after its record was deleted, so its state says when a name starts to work and not when it stops. For a bare domain Orbit never sees the CNAME:
"DNS changed" is then the TXT record gone, or addresses that are not Cloudflare's (at the entry: not the entry's).

This leaves the owner's Cloudflare proxy harmless as well. If it is turned on after the domain is live, Orbit can no
longer see the CNAME, and the domain stays Live while the name still answers with Cloudflare's addresses.

### 6.4 Data

`managed_service_domain`: `id`, `service_id` (unique), `host`, `via` (`cloudflare` or `entry`), `state`, `cloudflare_id`, `found` (what the last look saw),
`checked_at`, `next_check_at`, `live_at`, `changed_at`, `previous_host`, `created_by_session_id`. Unique on `host` where
verified. Removing a domain empties the row and keeps `previous_host`.

`storedPreviewHost` stays as it is: `publicOrigin` takes any host it changes for an orbitd.work one. A custom name is
resolved to its route beside it.

`via` changes only after the new path has passed the check of §4.2; until then both are accepted. `cloudflare_id` is
emptied only after Cloudflare has deleted the name, with retries. Otherwise the name is left there and a later
registration is refused as a duplicate. Deleting an app or an account does the same.

### 6.5 The entry for bare domains outside Cloudflare

A small proxy of Orbit's own, on a fixed public address:

```
example.com ─A→ entry (certificate, HTTPS redirect, limits) ─HTTPS→ apps-entry.orbitd.app
  ─→ Cloudflare ─→ tunnel ─→ gateway ─→ /api/preview/authorize ─→ edge ─→ app
```

- **The way back exists.** `orbitd.cn` already reaches the gateway like this: a fixed name through the tunnel, a secret
  header, and headers with the original Host and the visitor's address (`gateway/preview-listener`, ESA). The entry gets
  the same, with its own name and its own secret, and no machine opens a new port to it.
- **The gateway knows who is asking.** The ESA way back hands on only the Host, so `authorize` could not tell the entry from
  anybody else. The entry's listener refuses every domain of Orbit's own and sets an `X-Orbit-Preview-Via: entry` header
  that all other listeners blank. `authorize` accepts it only for a name whose row allows that path.
- **If the entry is broken into**, its holder sees the traffic of the domains on it, including what visitors type. They
  reach no private app, no `orbitd.app` name and no Orbit sign-in.
- **Certificates.** Caddy gets and renews them from Let's Encrypt and keeps them on its disk. Before it uses or asks for
  one it asks whether the name is allowed. **A small program beside it answers, not Orbit.** It fetches the list of
  allowed names from Orbit every 10 seconds, keeps the last one on its disk and answers from that. The lab showed why:
  asked directly, Caddy took every site down when it restarted while Orbit did not answer, certificates on disk or not,
  and each invented name became a question to Orbit.
- Orbit puts a name on the list when its records are right, and opens it (§4.2) after the next fetch. The CAA check of §4.2
  names Let's Encrypt here and comes first: a refused certificate leaves the visitor's connection hanging.
- **The visitor's address.** Cloudflare overwrites `CF-Connecting-IP` with the entry's. The gateway must replace it with the
  one the entry hands on, as the ESA listener does.
- **At Cloudflare**, all these sites arrive under one name and from one address. `apps-entry.orbitd.app` needs the cache
  bypass (or one site's file could be served on another) and no bot challenge.
- **What is lost.** Cloudflare's protection does not stand in front of it. A large attack on one such domain can take down all
  of them. Names with a prefix and Orbit addresses do not depend on it. The dialog says to prefer
  `www.example.com` or DNS at Cloudflare for a site that must withstand attacks.
- **The address is a promise.** Owners write it into their DNS, and Orbit cannot change it there. Leaving the provider
  that gives it means asking every owner to change a record.
- **Watched**: the entry answering from outside, certificates that end within 14 days, and its traffic.

Where it runs: on **wikova** (217.216.108.220), which the owner offered on 2027-01-02. Seen there that day, read-only:

- It has a fixed public address, 8 processors with a load of about 2, 17 GB of memory available, and nothing on port 443.
- Production does not depend on it: the private network's hub is production itself. It does hold the wikova site and Orbit's
  QA stack, which an attack on a customer's domain would reach. Its disk is 82% full; the entry needs very little.
- The wikova site had port 80. The owner moved it to 8088 the same day, so the entry has both 80 and 443 and redirects plain
  HTTP itself.

What it was chosen over:

| Way | For | Against |
| --- | --- | --- |
| **Another server of ours with a fixed public address** (wikova) | Apart from production; nothing new to rent; certificates on one disk | One machine: while it is down, so are these domains. It has to stay for years |
| Production, a second address | Port 443 of the runners is not touched | Shares machine and line: an attack on a customer's domain reaches Orbit |
| Production, the address it has | No address to add | As above. And 443 there is the runner link, so a switch by name would stand in front of every runner; 80 is closed |
| Fly.io, two machines and an address of our own | A lost machine is replaced behind the same address. About $10 a month and $0.02 to $0.04 for a GB in most regions | A new provider. The two machines need one shared store for certificates: a disk there belongs to one machine, and a challenge can reach the one that did not ask |
| A service such as Approximated | Nothing to run. From $50 a month | It holds the certificates and sees the traffic |
| Cloudflare apex proxying | One path for every name, with full protection | Only for some customers, price on request |

The production address is public already: `c1.link.orbitd.io`, the runner link, names it. So keeping it secret is no
argument; keeping an attack away from Orbit is.

Two simpler ways were looked at and left:

- **Fly's own certificates** in place of Caddy (Fable). Fly's documentation wants a second proof beside the A record, an
  AAAA or a TXT record of its own, so the owner would add three records and not two.
- **An entry that only redirects** `example.com` to `www.example.com`. It carries no app traffic, but the name in the browser is
  then not the one the owner asked for.

## 7. Rules

| Subject | Rule |
| --- | --- |
| Who | Owners and admins of a team, as for the public switch |
| Limit | One on an app, so 3 on an account at today's 3 apps. Free. An administrator is told at 80 names on the server |
| Non-English names | Turned into their ASCII form (punycode), and shown so |
| Refused names | Orbit's own domains, IP addresses, public suffixes, names over 64 characters |
| Administrators | Admin → Apps shows an app's domain and can remove it; the revoke of public access covers it |
| A server without Cloudflare settings | **Add your domain** is not shown |
| Accounts of orbitd.work | Can add one. It goes through Cloudflare, not the `orbitd.cn` route, and the dialog says it may be slow in mainland China |

## 8. Order

### 8.1 The lab

`orbitd.app` plays itself and `news-less.com`, an empty zone of ours, plays the owner's domain. The fallback origin is a
name and a tunnel of the lab's own, so no request to an existing app passes through anything new. Everything is removed
afterwards.

Cloudflare for SaaS was turned on for `orbitd.app` on 2026-12-31, in the dashboard, by the owner of the Cloudflare account.

| # | Question | Passes when |
| --- | --- | --- |
| 1 | Is a CNAME to a name under the `*.orbitd.app` wildcard enough? | The name and its certificate become active with that one record |
| 2 | Does the tunnel's catch-all keep the Host? | The lab's origin receives `app.news-less.com`, and other routes of a tunnel answer as before |
| 3 | A bare, flattened domain | Active with the CNAME alone, or with Cloudflare's own TXT record as well. The second would make it three records |
| 4 | Plain HTTP for a custom name | Redirected to HTTPS, and the certificate still renews |
| 5 | WebSocket and a long response | Work as on an Orbit address |
| 6 | The owner turns their proxy on | What Orbit can still see, and that the site stays up |
| 7 | The record is removed, comes back, moves to another app | The states Cloudflare reports, and how fast |
| 8 | Before the certificate, and after removal | What a visitor sees, for the copy in §4.6 |

**Results (2026-12-31 to 2027-01-02).** The lab ran on `orbitd.app` with a tunnel of its own, and is removed.

| # | Result |
| --- | --- |
| 1 | Passed, for DNS at Cloudflare and at Alibaba Cloud. With one CNAME to a name under the wildcard, the name was active within seconds and its certificate in one to a few minutes |
| 2 | Passed. The origin receives the custom Host; a named route of the same tunnel still answers by its own rule, and an existing app answered as before |
| 3 | DNS at Cloudflare: passed, with the flattened CNAME alone. **DNS anywhere else: not possible** (below) |
| 4 | Not redirected by itself. The tunnel does tell the origin `X-Forwarded-Proto: http` or `https` correctly, so the gateway can redirect once it believes the tunnel (§6.1). No setting of the whole zone is needed |
| 5 | Passed: a WebSocket, and five events one second apart |
| 6 | The site stays up, and the CNAME disappears from DNS, as §6.3 expects |
| 7 | A second registration of a name is refused ("Duplicate custom hostname"). A deleted record goes unnoticed: still active and still served after 31 hours. Moved to another app's address: active and served throughout, and Cloudflare reports nothing, so only Orbit's own look at the CNAME can move the name |
| 8 | Name not active: HTTP 530, "error code: 1016". Removed with the record left: whatever the Cloudflare zone of the owner answers, here a 404 |
| | Not asked, found: a `.js` file without cache headers was served from Cloudflare's cache on the custom name (MISS, then HIT) and never on an `orbitd.app` name |

A bare domain outside Cloudflare looks like a name with an A record to Cloudflare's addresses. Three orders were tried:

| Order | Result |
| --- | --- |
| The address first, then Cloudflare's own TXT proof (Alibaba Cloud) | Refused: "The hostname is using Cloudflare and cannot be activated with an TXT or HTTP validation token" |
| The TXT proof first, then the address | Active, then "moved" and no longer served within about two minutes of the change |
| The TXT proof and the certificate first, then the address, and nothing touched after | Active and serving, then "moved" and no longer served 69 seconds after the change |

The last two ran on `news-less.com`, whose zone is at Cloudflare, with an A record in place of a CNAME; the message is the
same as for the name at Alibaba Cloud. What Cloudflare sells for this is apex proxying, for Enterprise only. The other way
is an address and certificates of our own beside Cloudflare, which gives up its protection in front of those apps.
The owner chose the second on 2027-01-02 (§6.5).

**The second lab**, on 2027-01-02, for the entry:

| # | Question | Passes when |
| --- | --- | --- |
| 9 | A bare domain at Alibaba Cloud, through the entry | HTTPS works with the A and TXT records alone, plain HTTP redirects, and the app receives the right Host, visitor address and `https` |
| 10 | WebSocket, a stream, and a large upload | As on an Orbit address |
| 11 | Orbit does not answer, and the entry restarts; a renewal falls due meanwhile | Names with a certificate go on working; no new one is issued |
| 12 | A name nobody added, many invented names, a removed name | No certificate is asked for or renewed, nothing of Orbit's is shown, and Orbit is not flooded |
| 13 | The entry is rebuilt from nothing | The address stays, and sites come back by themselves |
| 14 | Forgery: `apps-entry` without the secret or with a wrong one; `X-Orbit-*` headers from a visitor; an Orbit domain, or a name on the other path, as Host; a Host other than the name of the handshake | All refused |
| 15 | Two domains ask for the same file path; many requests through the entry | Each gets its own file; no challenge from Cloudflare |
| 16 | DNS moves to Cloudflare and back; a second A or an AAAA record stays; a CAA record forbids Let's Encrypt | The site stays up where the records allow it, and the row names the cause where not |

Caddy 2.11.9 ran on wikova. A tunnel of the lab's own led to stand-ins for the gateway, Orbit and the app, so
production's gateway had no part in it. `news-less.com` had nothing but an A record and the TXT record.

| # | Result |
| --- | --- |
| 9 | Passed. The first visit got its certificate and the page in 9 seconds, the next took 0.35. Plain HTTP redirects with its path. The app receives the right Host, visitor address and `https`. Also passed for a name whose DNS is not at Cloudflare (`sslip.io`). Not tried: a bare domain at Alibaba Cloud itself; the entry sees only the A record |
| 10 | Passed: a WebSocket, five events one second apart, 60 MB up. 110 MB is refused with 413 by Cloudflare, whose limit holds for Orbit addresses too |
| 11 | **Failed with Caddy asking Orbit**, passed with the program beside it: both restarted while Orbit was away, every site opened. A certificate made to fall due then was renewed |
| 12 | Passed with that program: 120 invented names, no question to Orbit (before: one each). A removed name gets 404 at once from Orbit's answer and no certificate after a restart |
| 13 | Passed: certificates and list deleted, sites back in 7 to 11 seconds each. Let's Encrypt allows five new certificates a week for one name, so this is for emergencies |
| 14 | Passed, all refused: 403 without the secret or with a wrong one, 400 for an Orbit domain or no visitor address, 404 for a name on the other path, 421 for another Host than the handshake's. Forged headers from a visitor are dropped |
| 15 | Passed: no file from a cache (the rule for `*.orbitd.app` covers this name), and 800 requests, 20 at a time, without a challenge. Real volume is not known |
| 16 | In part. A CAA record for another issuer: refused, with the reason in Caddy's log. A wrong AAAA record: **the certificate came all the same**, so only Orbit's own look at the records finds it. Moving the name servers was not tried |

The entry used 13 MB of memory and its helper 16. Everything of this lab was removed.

### 8.2 After it

1. **First version**: §3, web and agent tools together, with a help article. Before the first domain is added: the cache
   rule for every name, `X-Forwarded-Proto` and the HTTPS redirect (§6.1). The entry is a step of its own beside the
   other names, and neither waits for the other.
2. **If asked for**: `www` paired with a bare domain, several names on an app, moving a live site with no gap, adding the
   record by one press at providers that support Domain Connect.

## 9. Changes to the earlier plan

| Earlier plan | Now | Why |
| --- | --- | --- |
| `_cf-custom-hostname` TXT, CNAME and delegated DCV | One CNAME, and a TXT record for a bare domain | Cloudflare validates a name and its certificate once traffic points to it |
| One target, `apps.orbitd.app` | The app's own address | It proves the app and leaves nothing to take over |
| The preview listener's `server_name` takes any name | A port of its own | Port 80's default is Orbit's web client |
| Skip the warning page | Nothing | The page was removed on 2026-12-29 |

## 10. The review

Both said in both rounds: build with changes.

| Finding | Fable | Carbon | Now |
| --- | --- | --- | --- |
| Whoever takes over a domain could sign in to a private app | Blocker, round 1 | Blocker, round 2 | Private apps do not open at the domain (§6.3) |
| The `storedPreviewHost` lookup would send sign-ins to orbitd.work | Should fix | Blocker | §6.4 |
| An hourly CNAME check would take down a proxied site, or one whose name server did not answer | | Blocker | §4.2, §6.3 |
| "Make it the main address" promised a revert that does not exist | Should fix | Blocker | Replaced by the notice in §4.4 |
| That notice would spoil lists of addresses, forget a removed name and start a stopped app | Should fix | Blocker | §4.4 |
| Apps are told `http` | Noted | Blocker | §6.1 |
| The 24-hour switch does not suit a website | Should fix | Should fix | §4.5 |
| Stopped pages name Orbit and link to the session | Should fix | Should fix | §4.6 |
| Gateway limits count by Host | Should fix | Should fix | §6.1 |
| The port must be on the tunnel network only | Minor | Blocker | §6.1 |
| "Ask an agent" button | Cut | Cut | Cut, with several domains on an app |
| Naming the DNS provider and linking to it | Cut | | Kept and enlarged: the owner asked for guidance (§4.9) |

On the first of these, both proposed keeping private apps on the domain, with more checks (Fable) or a written warning
(Carbon). Taken instead: leave it out. Neither has reviewed that choice.

**Round three, on revision 6.** Both again: build with changes. Neither found a way to take over a name or open a private app.

| Finding | Fable | Carbon | Now |
| --- | --- | --- | --- |
| Two machines do not share certificates | Blocker | Blocker | One machine, or a shared store (§6.5) |
| No certificate is issued until somebody connects | | Blocker | Orbit opens the name itself (§4.2) |
| The secret's limit to entry names cannot be enforced | Should fix | Blocker | A header of the listener's own (§6.5) |
| A private app that runs answers 404 on its domain | | Blocker | Confirmed in the code; §6.3 |
| "Live" can be wrong for a name behind Cloudflare's proxy | Should fix | Should fix | §4.2 |
| When `via` changes, and what becomes of `cloudflare_id` | Should fix | Should fix | §4.8, §6.4 |
| The certificate question must not look at DNS | Should fix | Should fix | §6.5 |
| Sites go down if the entry restarts while Orbit is away | Should fix | | Confirmed in the lab; §6.5 |
| More tests | Yes | Yes | 11, 12, 14 to 16 |

Where they disagreed:

- **Redirecting the Orbit address.** Fable at first: yes, for page loads. Carbon: no, it breaks sign-ins under way,
  embeds and the way back. Taken: no; Fable then accepted it.
- **Changing variables.** Fable: keep it, on what exists. Carbon: only warn. Taken: keep it. The one app hosted today
  needs it.
- **CNAME chains.** Fable: follow them. Carbon: refuse them. Taken: refuse; a name in the middle could be taken over.
  Fable then accepted it.
- **A card for `service_domain_add` in Auto.** Carbon: no. Fable: yes. Taken: yes; it is rare, and the name is public.

## 11. What the owner decided (2026-12-31)

| | Question | Decision |
| --- | --- | --- |
| D1 | Open the domain only while the app is public? | Yes. The price: a private tool cannot use its owner's domain |
| D2 | Bare `example.com` in the first version? | **Yes**, against the recommendation and both reviewers. The lab then showed that Cloudflare does it only with DNS at Cloudflare (§8.1) |
| D3 | One domain on an app, free? | Yes |
| D4 | Leave the Orbit address without a redirect? | Yes |
| D5 | Guidance for the owner's DNS provider? | Yes (§4.9) |
| D6 | The lab before anything is built? | Yes (§8.1) |
| D7 | Bare domains whose DNS is not at Cloudflare? | **Yes** (2027-01-02), against the recommendation to send them to `www`. They go through an entry of Orbit's own (§6.5) |
| D8 | Where does the entry run? | On wikova, which the owner offered on 2027-01-02, tested there the same day (§8.1) |
