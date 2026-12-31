---
title: See an app you built
summary: Open a web app an agent built on Orbit Cloud, on any device, and start it again after it stops.
category: workspaces-and-sessions
routes: [/workspaces/:id/*, /sessions/:id]
errors: []
platforms: [web]
common: false
updated: 2026-12-31
---

Ask an agent on an Orbit Cloud machine for a web app, and it answers with a link that ends in `orbitd.app`. The app runs in a sandbox, a separate computer on Orbit Cloud, not on yours.

## Open it

- Press the link in the agent's reply. If the browser is not signed in to Orbit, it asks you to sign in first.
- To use it on your phone, open the same link there and sign in to Orbit.
- You can also open it from its session: press **Sandboxes** above the composer, then **Open** or **Copy URL**.

Only you can open the link. Anyone else you send it to cannot see the app.

A link that starts with `http://localhost` does not work: it names the agent's machine, not yours. Ask the agent for a link you can open.

## See your changes as you edit

Ask the agent: "I want to see my changes as I edit." It gives you a link that follows the session's files, and a saved change usually shows up in a second or two. Only you can open that link too.

On an **Orbit Cloud runner**, the link stays up while the sandbox runs. A failed agent turn does not disconnect the files; the preview stops when the sandbox stops or you end, complete or delete the session. **Start again** on the Sandboxes row reconnects those files by itself, then starts the app again at the same link. No agent or model is needed. The row says what it is waiting for (for example **Connecting the app's files**). If something fails, **Try again** beside the reason does the same.

On **your own machine**, or for a preview made **before** this was released, Orbit does not reconnect the files for you. The link also stops when the agent's run fails for good. Ask the agent to start it again; the link stays the same.

## When it stops

The app keeps running if the agent's turn fails, for example when a free model reaches its usage limit. It stops when:

- nobody has used it for 15 minutes
- its time runs out: two hours, unless the agent asked for longer
- you press **Stop** on its row under **Sandboxes**, or you end, complete or delete the session

The link then shows **This preview is stopped**. A page left open there opens the app by itself once you start it again. Some apps tell your browser to keep a copy for a while. If you still see the app, reload the page.

## Start it again

1. On that page, press **Open the session**. (Or open the session in Orbit on the web.)
2. Press **Sandboxes** above the composer.
3. On the app's row, press **Start again**.

It usually starts within a minute, at the same link, and runs for two more hours. On a busy machine the app itself may take up to three minutes: the row says **Starting** until it is up. If Orbit Cloud is full, the row says **Waiting for room, then it starts**. If your managed runner was asleep, **Start again** wakes it; the row says so beside the button. No agent or model is needed, so this works when your model is out of usage, including a link that [follows your changes](#see-your-changes-as-you-edit) on an Orbit Cloud runner.

- If the row says that no start command was saved, **Start again** wakes the sandbox, but you have to ask the agent to start the app.
- If it says that the session was ended, send the session a message to reopen it first.
- A stopped sandbox keeps its files for 30 days. After that, ask the agent to build the link again.

Full guide: [Orbit Cloud deploys: preview URLs](../../cloud-services-design.md).
