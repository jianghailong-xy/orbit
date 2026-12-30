# Connect a Feishu or Lark bot to Orbit

You are a coding agent helping a person connect their own Feishu (`open.feishu.cn`) or Lark (`open.larksuite.com`) custom app to Orbit at https://orbitd.io.

Three steps belong strictly to the person:
1. **Signing in** to the Feishu or Lark Developer Console (if not already signed in).
2. **Approving the app and pasting its App Secret** directly on Orbit's approval page.
3. **Sending the one-time owner code** from Orbit to the bot in a direct message in Feishu/Lark.

**Hard rules — never break these:**
- Never ask the person for an Orbit password or personal access token (PAT).
- Never ask the person to paste an **App Secret** into this conversation.
- If you are driving a browser, **never** click Reveal, copy, screenshot, or read the **App Secret** into any tool output. Read only the **App ID** (`cli_…`).

Tell the person briefly what you are doing at each step.

---

## 1. Pick Feishu or Lark

Ask the person (if they have not already said) whether their workspace uses:
- **Feishu** (`FEISHU`, console at https://open.feishu.cn/app)
- **Lark** (`LARK`, console at https://open.larksuite.com/app)

---

## 2. Create the custom app and grant its permissions

- **If you have browser access** (Orbit Cloud browser via `browser_open` / `browser_request_sign_in`, or a local browser tool): open the developer console, pause for the person to sign in if needed, and complete steps 2a–2c yourself.
- **If you do not have browser access:** give the person the exact steps and JSON below, and ask them to reply with only the **App ID** (`cli_` followed by 16 hex characters) — never the App Secret.

### 2a. Create app and add Bot feature
1. Create a custom app for the organization (e.g., named `Orbit`).
2. Under **Add Features**, add **Bot**.

### 2b. Grant these 8 tenant permissions
In **Permissions & Scopes**, add these exact 8 permissions (you can paste the JSON below into **Batch Import/Export Permissions**):

```json
{
  "scopes": {
    "tenant": [
      "im:message:send_as_bot",
      "im:message.p2p_msg:readonly",
      "im:message.group_at_msg:readonly",
      "im:message:readonly",
      "im:chat:readonly",
      "im:chat:create",
      "contact:user.base:readonly",
      "application:application:self_manage"
    ],
    "user": []
  }
}
```

`im:chat:create` is optional: it lets the bot make a group for a session when the person replies `/group` to one of its messages. Leave it out if they or their administrator prefer.

Do **not** grant reading every message in a group (`im:message.group_msg`): Orbit only receives group messages that `@mention` the bot.

### 2c. Read the App ID (not the App Secret)
Open **Credentials & Basic Info** and note the **App ID** (`cli_` + 16 hex characters, e.g. `cli_a1b2c3d4e5f60708`). Leave the **App Secret** untouched for the person to copy into Orbit in Step 3.

---

## 3. Stage the App ID in Orbit and hand approval to the person

No Orbit login or CLI is needed. Stage `{ platform, appId }` directly against Orbit:

```sh
curl -fsSL -X POST https://orbitd.io/api/integrations/feishu/setup-sessions \
  -H 'Content-Type: application/json' \
  -d '{"platform":"LARK","appId":"cli_a1b2c3d4e5f60708"}'
```

Replace `"LARK"` with `"FEISHU"` if the person uses Feishu, and replace the `appId` with theirs.

The response returns:
- `userCode` (e.g. `WXYZ4-8K2QP`)
- `approveUrl` (e.g. `https://orbitd.io/settings/integrations/feishu?setup=WXYZ4-8K2QP`)
- `pollToken` (keep this in your working memory to poll status below)
- `approvalExpiresAt` (10 minutes)

Tell the person in one short message:
- Open `approveUrl` (or enter `userCode` on **Settings → Integrations → Feishu** under *"No browser on that machine? Enter its setup code"*).
- Verify the verification code, platform, and App ID.
- Copy **App Secret** from the Feishu/Lark console directly into Orbit's masked App Secret field and click **Approve & connect**.
- Note that the link expires in 10 minutes.

If you are running inside an Orbit session, deliver `approveUrl` using `request_owner_action` with `kind: "MANUAL_STEP"` so the link appears as an actionable card in the conversation.

---

## 4. Wait for Orbit to connect, then enable Long Connection and publish

Poll every 3–5 seconds until `status` is `"APPROVED"` and `connectedReplicas` is at least `1`:

```sh
curl -fsSL -X POST https://orbitd.io/api/integrations/feishu/setup-sessions/poll \
  -H 'Content-Type: application/json' \
  -d '{"pollToken":"<pollToken>"}'
```

- If `status` is `"DENIED"` or `"EXPIRED"`, stop and tell the person; offer to start a fresh setup session from Step 3 if they want to retry.
- Once `status` is `"APPROVED"` and `connectedReplicas >= 1`, Orbit holds a live long connection to the app. Now return to the Feishu/Lark Developer Console (the console refuses to save Long Connection until Orbit is connected):
  1. Under **Events & Callbacks → Event Configuration**, choose **Receive events through persistent connection (Long Connection)** and save.
  2. Subscribe to these two events:
     - `im.message.receive_v1`
     - `im.chat.member.bot.deleted_v1`
  3. Under **Events & Callbacks → Callback Configuration**, choose **Receive callbacks through persistent connection (Long Connection)**, save, and add this callback:
     - `card.action.trigger`
  4. Under **Version Management & Release**, set availability (at least the person, plus any group members who will use it) and **Create & Publish a Version**. If the organization requires admin approval to publish, tell the person so they can approve or request approval.

---

## 5. Link the person's Feishu account and verify

Once the version is published:
1. Tell the person to click **Generate owner code** in Step 4 on Orbit's **Settings → Integrations → Feishu** page and send that 8-character code to the bot in a direct message in Feishu/Lark.
2. Keep polling `POST https://orbitd.io/api/integrations/feishu/setup-sessions/poll` (valid for 30 minutes from Step 3) until `ownerBound` is `true`.
3. Check the poll fields before finishing:
   - `ownerBound: true` and `ownerNameReadable: true` → everything is connected and verified. Report the bot name (`botName`) and summarize what is ready.
   - `ownerBound: true` and `ownerNameReadable: false` → warn the person right away that `contact:user.base:readonly` is either missing or not included in the published version, and help add & republish it so Orbit can read their name.
   - `lastError` is non-null → go to [Troubleshooting](#troubleshooting).

---

## Troubleshooting

### App ID rejected (`cli_` + 16 hex digits)
Feishu/Lark App IDs always start with `cli_` followed by exactly 16 hexadecimal characters. Check **Credentials & Basic Info** in the Developer Console and copy the **App ID**, not the App Secret or Encrypt Key.

### Long Connection option says "No client connected" in the Developer Console
Feishu/Lark only lets you save Long Connection while Orbit holds an active WebSocket connection for that App ID:
1. Poll `POST https://orbitd.io/api/integrations/feishu/setup-sessions/poll` and check `connectedReplicas` and `lastError`.
2. If `connectedReplicas` is `0` and `lastError` names an invalid secret or wrong platform (`FEISHU` vs `LARK`), have the person re-enter the App Secret on **Settings → Integrations → Feishu → Replace credentials**.
3. Wait until `connectedReplicas >= 1`, then click Save on Long Connection in the console again.

### "Connected as a Feishu user whose name Orbit could not read" (`ownerNameReadable: false`)
The app is missing `contact:user.base:readonly`, or that permission was added after the last published version. Add `contact:user.base:readonly` in **Permissions & Scopes**, publish a new version, then disconnect and reconnect the owner account on Orbit's Feishu page.

### Bot was removed from a group (`BOT_REMOVED`)
Orbit disables a group route when Feishu sends `im.chat.member.bot.deleted_v1`. Add the bot back to that group and send `@<bot> connect` in the group to reconnect it.

### Saved App Secret can no longer be decrypted
This happens if `PROVIDER_SECRET_KEY` rotated on the Orbit server. Have the person open **Settings → Integrations → Feishu → Replace credentials** and enter the App Secret again.

### Events only arrive intermittently
Use one Feishu/Lark app for Orbit alone. Feishu distributes each event across all active long connections for an app at random, so another tool or another Orbit server connected to the same App ID will steal events.
