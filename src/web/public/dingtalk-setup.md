# Connect a DingTalk bot to Orbit

You are a coding agent helping a person connect their own DingTalk internal app to Orbit at https://orbitd.io.

Three steps belong strictly to the person:
1. **Signing in** to the DingTalk developer console (usually by scanning a QR code with DingTalk).
2. **Approving the app and pasting its Client Secret** directly on Orbit's approval page.
3. **Sending the one-time code** from Orbit to the bot in a direct message in DingTalk.

**Hard rules, never break these:**
- Never ask the person for an Orbit password or personal access token (PAT).
- Never ask the person to paste a **Client Secret** into this conversation.
- Never read, reveal, copy or screenshot the **Client Secret**. It is on the same console page as the Client ID, so do not take a screenshot or a full-page dump of that page. Read the **Client ID** alone, or ask the person for it.

Tell the person briefly what you are doing at each step.

---

## 1. Create the app, its robot and its permissions

- **If you have browser access** (Orbit Cloud browser via `browser_open` / `browser_request_sign_in`, or a local browser tool): open the developer console at https://open-dev.dingtalk.com/, pause for the person to sign in, and do steps 1a to 1d yourself.
- **If you have no browser:** give the person these steps, and ask them to reply with only the **Client ID**, never the Client Secret.

The console may be in Chinese. The names below are what each page is for; its labels may differ slightly.

### 1a. Create an internal app
Create an internal app (企业内部应用) for the person's organization, named `Orbit` for example. The organization has to let them develop apps; if it does not, a DingTalk administrator can grant that. Use an app for Orbit alone: DingTalk serves one Stream connection service per Client ID.

### 1b. Add the robot
Under the app's capabilities (应用能力), add the **Robot** (机器人) capability and turn it on. Fill in its name and description, choose **Stream mode** (Stream 模式) for receiving messages, and publish the robot. Do not choose HTTP mode: Orbit has no address for DingTalk to call.

### 1c. Grant these permissions
Under permission management (权限管理), search for and grant:

- `qyapi_robot_sendmsg`: send messages as the robot
- `AICard.Instance.Write`: send approval cards
- `qyapi_chat_manage`: make groups with `/group` (optional)

### 1d. Read the Client ID, not the Client Secret
On the app's credentials page (凭证与基础信息), note the **Client ID** (formerly AppKey, such as `dingabcdefghijklmnop`). Leave the **Client Secret** for the person to copy into Orbit in step 2.

---

## 2. Stage the Client ID in Orbit and hand approval to the person

No Orbit login or CLI is needed:

```sh
curl -sS -X POST https://orbitd.io/api/integrations/dingtalk/setup-sessions \
  -H 'Content-Type: application/json' \
  -d '{"clientId":"dingabcdefghijklmnop"}'
```

The response has:
- `userCode` (such as `WXYZ4-8K2QP`)
- `approveUrl` (such as `https://orbitd.io/settings/integrations/dingtalk?setup=WXYZ4-8K2QP`)
- `pollToken` (keep it to yourself, for step 3)
- `approvalExpiresAt` (10 minutes from now)

A `DINGTALK_NOT_ALLOWED` answer means that DingTalk bots are off on this Orbit server: see [Troubleshooting](#troubleshooting).

Tell the person in one short message to:
- Open `approveUrl`, or enter `userCode` on **Settings → Integrations → DingTalk** under *"Have a setup code from an agent?"*.
- Check that the verification code and the Client ID are the ones you name.
- Copy the **Client Secret** from the DingTalk console into Orbit's Client Secret field and click **Approve & connect**.
- Do it within 10 minutes.

If you are running inside an Orbit session, deliver `approveUrl` with `request_owner_action` and `kind: "MANUAL_STEP"`, so the link is a card in the conversation.

---

## 3. Wait for Orbit to connect, then publish the app

Poll every 3 to 5 seconds until `status` is `"APPROVED"` and `connection` is `"CONNECTED"`:

```sh
curl -sS -X POST https://orbitd.io/api/integrations/dingtalk/setup-sessions/poll \
  -H 'Content-Type: application/json' \
  -d '{"pollToken":"<pollToken>"}'
```

- `"DENIED"` or `"EXPIRED"`: stop and tell the person. Offer to start again from step 2.
- `"REPLACED"`: the account has another app, or none, by now. Ask the person what they want.
- `"APPROVED"` with `connection` `"RETRYING"`: read `lastError` and go to [Troubleshooting](#troubleshooting).

Once it is connected, go back to the DingTalk developer console and publish the app: under version management (版本管理与发布), create a version, set who can use the app (at least the person, and anyone who will use the bot in a group), and publish it. If the organization reviews versions first, tell the person who has to approve it.

---

## 4. Link the person's DingTalk account

1. Tell the person to click **Connect your DingTalk account** on Orbit's **Settings → Integrations → DingTalk** page, and to send the code it shows to the bot in a direct message in DingTalk, not in a group. The code works for 10 minutes. They should not send it to you: whoever sends it to the bot becomes its owner.
2. Keep polling as in step 3 until `ownerBound` is `true`. The poll token works for 30 minutes from step 2. If it ran out, ask the person whether Orbit shows their account as connected.
3. Then everything is set up. Tell the person that:
   - any direct message to the bot starts or continues a session;
   - **Send me a test message** on that page checks the way back;
   - alerts and approvals in DingTalk are off until they turn them on there;
   - to use the bot in a group, they add it there and mention it. Everyone in the group from their organization can then start sessions, in Plan mode (agents read and plan, and change nothing). With several workspaces, they first choose the default one on that page. Sending `@<bot> connect` in the group lets them choose the mode and who can use it.

---

## Troubleshooting

You cannot read the person's Orbit settings without a poll token. Ask them what **Settings → Integrations → DingTalk** shows, if the prompt they gave you does not say.

### `DINGTALK_NOT_ALLOWED`: DingTalk bots are not turned on for this Orbit server
An Orbit administrator turns them on under **Admin → DingTalk bots**. Then start again from step 2.

### The Client Secret is refused when the person approves
Orbit shows DingTalk's own reason and saves nothing. The setup request stays open, so the person can copy the Client Secret from the same app again and retry until it expires.

### This DingTalk app is already connected to another Orbit account
One app serves one Orbit account. Create another internal app and start again from step 1.

### Orbit does not connect, or `connection` is `RETRYING`
`lastError` has DingTalk's own reason. If it refuses the credentials, the Client Secret was probably reset in the console: have the person enter the new one under **Replace credentials**. Otherwise check that the app is not disabled in the console. Orbit tries again by itself.

### Orbit is connected, and the bot does not answer
- The robot must receive messages in **Stream mode**, not HTTP mode. Publish the robot and the app again after changing it.
- The person must be among those who can use the published version.
- Another tool, or another Orbit server, connected with the same Client ID takes some of the messages. Use an app for Orbit alone.
- Until the person connected their account with a code, the bot takes messages from nobody.

### The bot says to publish the app first
DingTalk does not say who sent a message until the app is published, or when the sender is outside the app's organization. Publish a version, then have the person send the code again from an account in that organization.

### Messages arrive, and nothing comes back
Check that `qyapi_robot_sendmsg` is granted, and publish a version after granting it. For approval cards, check `AICard.Instance.Write` too. Then use **Send me a test message** in Orbit, which shows DingTalk's reason when it fails.

### Over DingTalk's monthly quota (`quotaExceededAt` is set)
The organization used up its monthly API calls, which all its internal apps share. Until it resets, or the organization buys more, messages reach Orbit without their text and Orbit cannot reply. A code sent to the bot does not work then either.

### The bot was removed from a group
Orbit switches the group off. Add the bot back and mention it in the group, which switches the group on again as it was.

### The saved Client Secret can no longer be decrypted
`PROVIDER_SECRET_KEY` changed on the Orbit server. Have the person enter the Client Secret again under **Replace credentials**.
