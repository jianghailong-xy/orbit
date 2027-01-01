---
title: Connect Feishu or Lark
summary: Use a Feishu or Lark app of your own as Orbit's bot, for alerts and for giving agents work from a chat.
category: integrations-and-api
routes: [/settings/integrations/feishu, /settings/integrations/feishu/connect-group, /admin/integrations]
errors: []
platforms: [web]
common: false
updated: 2026-12-31
---

You can connect a Feishu or Lark app of your own to Orbit as its bot. Orbit opens a long connection to Feishu itself, so your Orbit server needs no public address.

Your alerts, such as approvals and finished sessions, then reach you in a direct message from the bot. In a group you have connected, @mention the bot to hand it work.

Besides text, you can send the bot images, files, voice messages and videos, up to 25 MB each. In a group, put the image in the same message as the @mention.

## Before you start

Feishu bots are on by default. If [Settings → Feishu](orbit:/settings/integrations/feishu) says "An administrator has turned off Feishu bots on this Orbit server.", ask an administrator to turn on **Admin → Integrations → Allow accounts to connect Feishu bots**.

## Set up the app in Feishu

[Settings → Feishu](orbit:/settings/integrations/feishu) walks you through it under **Set up the app in Feishu**:

1. **Create a custom app** in the Feishu or Lark developer console and add the Bot feature. In a company workspace, publishing usually needs an administrator's approval.
2. **Grant it these permissions**: copy each one from the list on the page. Do not grant reading every group message: only messages that @mention the bot reach Orbit.
3. **Enter its App ID and App Secret in Orbit first**: paste them into **Your app** and press **Connect**. Wait until Orbit shows the app as connected. The secret is never shown again.
4. **Switch to the long connection**: in the console, receive events and callbacks through the long connection, and subscribe to the events listed on the page. The console only saves this once Orbit is connected, which is why step 3 comes first.
5. **Publish it**: choose who can use the app (at least you, and the members of any group you will use) and publish a version.

## Connect your Feishu account

Under **Your Feishu account**, press **Connect your Feishu account**. Send the code shown to the bot in a direct message, not in a group. The code works once, for a limited time. The card then says **Connected**.

## Continue a session you already have

Send the bot `/switch` and the session's link, which you can copy from the session's page. The bot answers with the session's title. Reply to that message to continue the session.

Send `/switch` as a new message, not as a reply. A new message that isn't a reply still starts a new session.

## Groups

Add the bot to a group. It replies with a card; open it to connect the group in Orbit. Connected groups are listed under **Groups**.

### Make a group for one session

For work that runs for days, let the bot make a group that follows one session:

1. In your direct chat with the bot, reply to any of its messages about that session with `/group`. You can add a name, such as `/group Login fix`.
2. The bot makes a private group with you in it. The session's answers go there from then on.
3. In the group, @mention the bot to continue the session. No message there starts a new one.

You can also ask in your own words, in a reply to the session: "make a group to follow this up". The agent makes the same group. This needs an up-to-date runner; if the agent says it can't, send `/group`.

Only you can give instructions there at first. To let others, add them to the group, send `@bot connect` in it, and open the link the bot sends you.

This needs the permission `im:chat:create`. If your app was set up without it, add it in the developer console and publish a new version.

### Have a connected group follow a session

In a connected group, the bot's owner sends `@bot /switch` and the session's link. In a team, an admin does. From then on every @mention there continues that session, and its answers go to the group. Only the person who switched it can give instructions at first; `@bot connect` lets them add others.

One session can have only one group. To have the group start new sessions again, remove it under **Groups** and connect it again.

### Switch the bot off in a group

To stop the bot in one group, its owner sends `@bot /off` there. In a team, an admin does. The bot takes no more requests in that group, and the work it is doing there stops. Other groups and your direct chat are not affected.

Send `@bot /on` to switch it back on with the same settings. Work that was stopped doesn't restart by itself: @mention the bot to continue it.

## If the bot says it isn't allowed to download files

Apps set up before the bot took images and files lack one permission. In the developer console, add `im:message:readonly` and publish a new version, then send the file again.

## Removing it

**Remove app** on the page disconnects the bot from Orbit.

Full guide: [Feishu bot design](../../feishu-bot-design.md).
