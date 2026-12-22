import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import { AutoRetryService } from './auto-retry.service';
import { SessionsService } from './sessions.service';

/**
 * The door the transcript's Retry button asks: what would a manual retry re-send?
 *
 * It used to ask nobody. Both clients paint a session from a 200-event TAIL window and worked the
 * answer out themselves, by looking for a user message inside it. That is right for a conversation
 * and wrong for a run: a task session is one message followed by thousands of tool events — the
 * one this was reported on held 1,740 events with its only user event at seq 1 — so the message
 * sat far outside the window, the clients concluded there was nothing to re-send, and the button
 * was not rendered at all. On exactly the sessions a provider outage kills.
 *
 * So each case below is written so that ANSWERING FROM A TAIL WINDOW is what turns it red: the
 * message to find is older than any window a client paints, and the session's own opening prompt
 * is different text, so a fallback cannot stand in for having found it.
 */
const PG_URL =
  process.env.COORDINATOR_PG_URL ?? process.env.DATABASE_URL ?? process.env.PG_URL ?? '';

const OWNER_ID = '01a0b1c1-0000-7000-8000-00000000e001';
const STRANGER_ID = '01a0b1c1-0000-7000-8000-00000000e002';
const RUNNER_ID = '01a0b1c1-0000-7000-8000-00000000e003';
const WORKSPACE_ID = '01a0b1c1-0000-7000-8000-00000000e004';
const BURIED_SESSION = '01a0b1c1-0000-7000-8000-00000000e005';
const WORDLESS_SESSION = '01a0b1c1-0000-7000-8000-00000000e006';
const ANSWERED_SESSION = '01a0b1c1-0000-7000-8000-00000000e007';
const UNANSWERED_SESSION = '01a0b1c1-0000-7000-8000-00000000e008';
const CHAT_OPENING_IMAGE_SESSION = '01a0b1c1-0000-7000-8000-00000000e00d';
const UNSEEDED_OPENING_IMAGE_SESSION = '01a0b1c1-0000-7000-8000-00000000e00e';

/** What the person actually said, at seq 1. Never the session's `prompt`, which is seeded with
 *  different text below so a fallback to it cannot pass for having found this. */
const BURIED_MESSAGE = 'run the integration line end to end';
/** The tail both clients paint (TAIL_PAGE / ConsoleModel.tailPage). The noise below is more than
 *  this, so the message is outside every window a client holds. */
const CLIENT_TAIL = 200;
const NOISE_EVENTS = 2_500;

let admin: Client;
let prisma: ReturnType<typeof prismaClientFor>;
let autoRetry: AutoRetryService;

/** Every case needs the database; without it each one reports SKIP, which run-pg-spec.sh calls RED. */
function scenario(name: string, body: () => Promise<void>): void {
  test(name, { skip: PG_URL ? false : 'set COORDINATOR_PG_URL to run the retry-message suite' }, body);
}

before(async () => {
  if (!PG_URL) return;
  admin = new Client({ connectionString: PG_URL });
  await admin.connect();
  prisma = prismaClientFor(PG_URL);
  await prisma.$connect();
  await cleanUp();
  for (const [id, email] of [
    [OWNER_ID, 'retry-message-owner@example.test'],
    [STRANGER_ID, 'retry-message-stranger@example.test'],
  ]) {
    await admin.query(
      `INSERT INTO "user"(id, email, name, password_hash)
       VALUES ($1::uuid, $2, 'retry-message', 'test')`,
      [id, email],
    );
  }
  await admin.query(
    `INSERT INTO "runner"(id, name, owner_id, token_hash, status, last_heartbeat_at)
     VALUES ($1::uuid, 'retry-message', $2::uuid, 'test', 'ONLINE', clock_timestamp())`,
    [RUNNER_ID, OWNER_ID],
  );
  await admin.query(
    `INSERT INTO "workspace"(id, name, owner_id, runner_id)
     VALUES ($1::uuid, 'retry-message', $2::uuid, $3::uuid)`,
    [WORKSPACE_ID, OWNER_ID, RUNNER_ID],
  );
  const realtime = {
    notifyInbox: () => undefined,
    publish: () => undefined,
    publishSessionUpdated: () => undefined,
    publishQueuedTurnsChanged: () => undefined,
  };
  const queue = { notifySessionQueued: () => undefined };
  const sessions = new SessionsService(prisma as never, queue as never, realtime as never);
  autoRetry = new AutoRetryService(prisma as never, sessions, realtime as never);
});

after(async () => {
  try {
    if (admin) await cleanUp();
  } finally {
    await prisma?.$disconnect();
    await admin?.end();
  }
});

async function cleanUp(): Promise<void> {
  await admin.query(`DELETE FROM "session" WHERE owner_id = ANY($1::uuid[])`, [[OWNER_ID, STRANGER_ID]]);
  await admin.query(`DELETE FROM "workspace" WHERE owner_id = $1::uuid`, [OWNER_ID]);
  await admin.query(`DELETE FROM "runner" WHERE owner_id = $1::uuid`, [OWNER_ID]);
  await admin.query(`DELETE FROM "user" WHERE id = ANY($1::uuid[])`, [[OWNER_ID, STRANGER_ID]]);
}

/**
 * A session parked the way a self-healing failure leaves one, owned by `ownerId`.
 *
 * `num_turns` is 1, never 0: at zero the chooser is allowed to fall back to the opening prompt,
 * and a case that let it would pass without the buried message ever being found.
 */
async function seedSession(sessionId: string, ownerId: string): Promise<void> {
  await admin.query(
    `INSERT INTO "session"("id","owner_id","creator_id","workspace_id","assigned_runner_id",
                           "title","prompt","provider","turn_state","num_turns","started_at",
                           "runtime_session_id","retry_attempts","updated_at","finished_at")
     VALUES ($1::uuid,$2::uuid,$2::uuid,$3::uuid,$4::uuid,'parked','an opening prompt nobody asked to re-send',
             'claude',NULL,1,clock_timestamp(),gen_random_uuid(),0,clock_timestamp(),clock_timestamp())`,
    [sessionId, ownerId, WORKSPACE_ID, RUNNER_ID],
  );
}

/** One user message at seq 1, then a run's worth of tool traffic on top of it. */
async function buryTheMessage(sessionId: string): Promise<void> {
  await admin.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload")
     VALUES (gen_random_uuid(),$1::uuid,1,'user',jsonb_build_object('text',$2::text))`,
    [sessionId, BURIED_MESSAGE],
  );
  await admin.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload")
     SELECT gen_random_uuid(), $1::uuid, s, 'tool_use', '{"name":"Bash"}'::jsonb
     FROM generate_series(2, $2::int + 1) AS s`,
    [sessionId, NOISE_EVENTS],
  );
}

scenario('the words are found when a run has buried them thousands of events deep', async () => {
  await seedSession(BURIED_SESSION, OWNER_ID);
  await buryTheMessage(BURIED_SESSION);

  // The premise, asserted rather than assumed: nothing a client holds could have answered this.
  const { rows } = await admin.query<{ n: string }>(
    `SELECT count(*) AS n FROM (
       SELECT type FROM "run_event" WHERE session_id = $1::uuid ORDER BY seq DESC LIMIT $2::int
     ) tail WHERE type = 'user'`,
    [BURIED_SESSION, CLIENT_TAIL],
  );
  assert.equal(rows[0].n, '0', 'the tail a client paints must not contain the message');

  const answer = await autoRetry.retryMessage(OWNER_ID, BURIED_SESSION);
  assert.equal(answer.text, BURIED_MESSAGE);
});

scenario('a session with nothing to re-send says so, so the card offers Continue rather than a dead Retry', async () => {
  await seedSession(WORDLESS_SESSION, OWNER_ID);

  const answer = await autoRetry.retryMessage(OWNER_ID, WORDLESS_SESSION);
  assert.equal(answer.text, '', 'nothing of anybody\'s to re-send');
  assert.equal(answer.nothingToResend, true,
    'and nothing of the failure\'s own kind either — the card swaps the verb for a continue');
});

scenario("someone else's session is not a session this door knows", async () => {
  await assert.rejects(
    () => autoRetry.retryMessage(STRANGER_ID, BURIED_SESSION),
    /session not found/,
    'the message a retry would re-send is the owner\'s to read',
  );
});

/**
 * The person's message on its own turn, the workspace's reply on the same turn, and then a turn
 * the runtime started for itself — a background workflow reporting in, whose events carry no turn
 * id — failing on a rate limit. Production, 2026-09-25: that failure re-sent the answered message
 * four times over. Turn ids are written into run_event exactly as the ingest writes them.
 */
async function answeredThenBackgroundFailure(sessionId: string, reply: string): Promise<void> {
  await seedSession(sessionId, OWNER_ID);
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","content")
     VALUES (gen_random_uuid(),$1::uuid,1,'turn-the-question',$2::text) RETURNING id`,
    [sessionId, BURIED_MESSAGE],
  );
  const turnId = rows[0].id;
  await admin.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","turn_id") VALUES
       (gen_random_uuid(),$1::uuid,1,'user',jsonb_build_object('text',$2::text),$3::uuid),
       (gen_random_uuid(),$1::uuid,2,'assistant',jsonb_build_object('text',$4::text),$3::uuid),
       (gen_random_uuid(),$1::uuid,3,'assistant',jsonb_build_object('text','I sent back the report.','parentToolUseId','toolu_agent'),NULL),
       (gen_random_uuid(),$1::uuid,4,'assistant',jsonb_build_object('text',$5::text),NULL)`,
    [sessionId, BURIED_MESSAGE, turnId, reply,
     "API Error: Request rejected (429) · This request would exceed your account's rate limit."],
  );
}

scenario('a background turn failing after the message was answered offers a continue, not a re-send', async () => {
  await answeredThenBackgroundFailure(ANSWERED_SESSION, 'Here is the review you asked for.');

  const answer = await autoRetry.retryMessage(OWNER_ID, ANSWERED_SESSION);
  assert.equal(answer.text, '', 'the message was answered; re-sending it repeats a settled question');
  assert.equal(answer.nothingToResend, true,
    'so the card offers Continue — the same turn the armed retry sends at the reset');
});

scenario('a message whose own turn failed is still re-sent after a background turn fails too', async () => {
  await answeredThenBackgroundFailure(UNANSWERED_SESSION, "You've hit your session limit · resets 6:20pm (Europe/Berlin)");

  const answer = await autoRetry.retryMessage(OWNER_ID, UNANSWERED_SESSION);
  assert.equal(answer.text, BURIED_MESSAGE);
});

const PRE_INBOX_REFUSED_SESSION = '01a0b1c1-0000-7000-8000-00000000e009';
const DELEGATE_REPLY_REFUSED_SESSION = '01a0b1c1-0000-7000-8000-00000000e00a';
const PRE_INBOX_MESSAGE = 'check why the second job failed and rerun it';
const SIGNED_OUT_ERROR =
  'Failed to authenticate: Claude Code is installed on this runner but not signed in — sign in from here, or run `claude auth login` on that machine.';

scenario('a follow-up turn refused before /inbox (delivered_at NULL, outcome FAILED) is found for retry', async () => {
  await seedSession(PRE_INBOX_REFUSED_SESSION, OWNER_ID);
  await admin.query(
    `UPDATE "session" SET last_turn_outcome = 'FAILED', error = $2 WHERE id = $1::uuid`,
    [PRE_INBOX_REFUSED_SESSION, SIGNED_OUT_ERROR],
  );
  // Turn 1 was a background job wake that ran and was answered; Turn 2 is the owner's follow-up,
  // refused in engineAuthPreflight before dequeueTurn could stamp delivered_at or echo a user event.
  const wake = await admin.query<{ id: string }>(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","status","delivered_at","answered_at","outcome")
     VALUES (gen_random_uuid(),$1::uuid,1,'bg-wake:job-1','message','','ANSWERED',clock_timestamp(),clock_timestamp(),'ANSWERED')
     RETURNING id`,
    [PRE_INBOX_REFUSED_SESSION],
  );
  await admin.query(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","status","delivered_at","answered_at","outcome","error")
     VALUES (gen_random_uuid(),$1::uuid,2,'owner-followup-2','message',$2::text,'ANSWERED',NULL,clock_timestamp(),'FAILED',$3::text)`,
    [PRE_INBOX_REFUSED_SESSION, PRE_INBOX_MESSAGE, SIGNED_OUT_ERROR],
  );
  await admin.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","turn_id") VALUES
       (gen_random_uuid(),$1::uuid,1,'user','{"text":"<background-job-wake>job-1</background-job-wake>"}'::jsonb,$2::uuid),
       (gen_random_uuid(),$1::uuid,2,'assistant','{"text":"Android CI failed in both unit-test jobs."}'::jsonb,$2::uuid),
       (gen_random_uuid(),$1::uuid,3,'turn_end','{"subtype":"success"}'::jsonb,$2::uuid),
       (gen_random_uuid(),$1::uuid,4,'error',jsonb_build_object('message',$3::text),NULL)`,
    [PRE_INBOX_REFUSED_SESSION, wake.rows[0].id, SIGNED_OUT_ERROR],
  );

  const answer = await autoRetry.retryMessage(OWNER_ID, PRE_INBOX_REFUSED_SESSION);
  assert.equal(answer.text, PRE_INBOX_MESSAGE);
  assert.equal(answer.nothingToResend, undefined);
});

scenario('an unarmed sign-in refusal on a delegate reply turn offers Continue rather than hiding Retry', async () => {
  await seedSession(DELEGATE_REPLY_REFUSED_SESSION, OWNER_ID);
  await admin.query(
    `UPDATE "session" SET last_turn_outcome = 'FAILED', error = $2, retry_at = NULL WHERE id = $1::uuid`,
    [DELEGATE_REPLY_REFUSED_SESSION, SIGNED_OUT_ERROR],
  );
  const first = await admin.query<{ id: string }>(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","status","delivered_at","answered_at","outcome")
     VALUES (gen_random_uuid(),$1::uuid,1,'owner-1','message',$2::text,'ANSWERED',clock_timestamp(),clock_timestamp(),'ANSWERED')
     RETURNING id`,
    [DELEGATE_REPLY_REFUSED_SESSION, BURIED_MESSAGE],
  );
  await admin.query(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","status","delivered_at","answered_at","outcome","error")
     VALUES (gen_random_uuid(),$1::uuid,2,'session-reply:subagent-1','message','','ANSWERED',NULL,clock_timestamp(),'FAILED',$2::text)`,
    [DELEGATE_REPLY_REFUSED_SESSION, SIGNED_OUT_ERROR],
  );
  await admin.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","turn_id") VALUES
       (gen_random_uuid(),$1::uuid,1,'user',jsonb_build_object('text',$2::text),$3::uuid),
       (gen_random_uuid(),$1::uuid,2,'assistant','{"text":"Delegating to orbit-ws05..."}'::jsonb,$3::uuid),
       (gen_random_uuid(),$1::uuid,3,'turn_end','{"subtype":"success"}'::jsonb,$3::uuid),
       (gen_random_uuid(),$1::uuid,4,'error',jsonb_build_object('message',$4::text),NULL)`,
    [DELEGATE_REPLY_REFUSED_SESSION, BURIED_MESSAGE, first.rows[0].id, SIGNED_OUT_ERROR],
  );

  const answer = await autoRetry.retryMessage(OWNER_ID, DELEGATE_REPLY_REFUSED_SESSION);
  assert.equal(answer.text, '');
  assert.equal(answer.nothingToResend, true,
    'with no auto-retry armed, the sign-in card must offer Continue instead of hiding Retry');
});

const FIRST_TURN_IMAGE_SESSION = '01a0b1c1-0000-7000-8000-00000000e00b';
const REAPED_FOLLOWUP_IMAGE_SESSION = '01a0b1c1-0000-7000-8000-00000000e00c';

scenario('a first turn that failed before echoing returns its original displayPrompt and uploaded attachments', async () => {
  const originalChinese = '1. 这个帮助页和首页风格一致。\n2. 图里面的内容移到帮助页里。';
  const translatedEnglish = '1. Match the help page style to the home page.\n2. Move the content in the image into the help page.';
  await admin.query(
    `INSERT INTO "session"("id","owner_id","creator_id","workspace_id","assigned_runner_id",
                           "title","prompt","provider","turn_state","num_turns","started_at",
                           "retry_attempts","updated_at","finished_at","last_turn_outcome","error")
     VALUES ($1::uuid,$2::uuid,$2::uuid,$3::uuid,$4::uuid,'help-page',$5::text,
             'antigravity',NULL,0,clock_timestamp(),0,clock_timestamp(),clock_timestamp(),'FAILED',
             'cannot safely inspect the checkout''s .agents configuration: input/output error')`,
    [FIRST_TURN_IMAGE_SESSION, OWNER_ID, WORKSPACE_ID, RUNNER_ID, translatedEnglish],
  );
  const seeded = await admin.query<{ id: string }>(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","display_prompt","translation_state","translation_lang","status","delivered_at","answered_at","outcome","error")
     VALUES (gen_random_uuid(),$1::uuid,1,$2::text,'message',$3::text,$4::text,'DONE','zh-Hans','ANSWERED',NULL,clock_timestamp(),'FAILED','cannot safely inspect the checkout''s .agents configuration: input/output error')
     RETURNING id`,
    [FIRST_TURN_IMAGE_SESSION, SessionsService.initialTurnClientId(FIRST_TURN_IMAGE_SESSION), translatedEnglish, originalChinese],
  );
  const att = await admin.query<{ id: string }>(
    `INSERT INTO "attachment"("id","owner_id","session_id","turn_id","mime_type","size_bytes","file_name","data")
     VALUES (gen_random_uuid(),$1::uuid,$2::uuid,$3::uuid,'image/png',4,'mockup.png','\\x89504e47'::bytea)
     RETURNING id`,
    [OWNER_ID, FIRST_TURN_IMAGE_SESSION, seeded.rows[0].id],
  );

  const answer = await autoRetry.retryMessage(OWNER_ID, FIRST_TURN_IMAGE_SESSION);
  assert.equal(answer.text, originalChinese, 'returns what the person typed, not the translated English');
  assert.equal(answer.displayPrompt, originalChinese);
  assert.equal(answer.turnId, seeded.rows[0].id);
  assert.deepEqual(answer.attachments, [{ id: att.rows[0].id, mime: 'image/png', name: 'mockup.png' }]);
});

scenario('a follow-up turn reaped as runtime not initialized before /inbox returns its attachments and displayPrompt', async () => {
  const followupChinese = '把这张截图里的横线也去掉。';
  const followupEnglish = 'Remove the horizontal lines in this screenshot too.';
  await seedSession(REAPED_FOLLOWUP_IMAGE_SESSION, OWNER_ID);
  await admin.query(
    `UPDATE "session" SET last_turn_outcome = 'FAILED', error = 'antigravity runtime not initialized',
                          cancel_requested_at = clock_timestamp()
      WHERE id = $1::uuid`,
    [REAPED_FOLLOWUP_IMAGE_SESSION],
  );
  const turn1 = await admin.query<{ id: string }>(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","status","delivered_at","answered_at","outcome")
     VALUES (gen_random_uuid(),$1::uuid,1,'owner-1','message',$2::text,'ANSWERED',clock_timestamp(),clock_timestamp(),'ANSWERED')
     RETURNING id`,
    [REAPED_FOLLOWUP_IMAGE_SESSION, BURIED_MESSAGE],
  );
  const turn2 = await admin.query<{ id: string }>(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","display_prompt","translation_state","translation_lang","status","delivered_at","answered_at","outcome","error")
     VALUES (gen_random_uuid(),$1::uuid,2,'owner-2','message',$2::text,$3::text,'DONE','zh-Hans','ANSWERED',NULL,clock_timestamp(),'FAILED','antigravity runtime not initialized')
     RETURNING id`,
    [REAPED_FOLLOWUP_IMAGE_SESSION, followupEnglish, followupChinese],
  );
  const att2 = await admin.query<{ id: string }>(
    `INSERT INTO "attachment"("id","owner_id","session_id","turn_id","mime_type","size_bytes","file_name","data")
     VALUES (gen_random_uuid(),$1::uuid,$2::uuid,$3::uuid,'image/png',4,'followup.png','\\x89504e47'::bytea)
     RETURNING id`,
    [OWNER_ID, REAPED_FOLLOWUP_IMAGE_SESSION, turn2.rows[0].id],
  );
  await admin.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","turn_id") VALUES
       (gen_random_uuid(),$1::uuid,1,'user',jsonb_build_object('text',$2::text),$3::uuid),
       (gen_random_uuid(),$1::uuid,2,'assistant','{"text":"Done with part 1."}'::jsonb,$3::uuid),
       (gen_random_uuid(),$1::uuid,3,'turn_end','{"subtype":"success"}'::jsonb,$3::uuid)`,
    [REAPED_FOLLOWUP_IMAGE_SESSION, BURIED_MESSAGE, turn1.rows[0].id],
  );

  const answer = await autoRetry.retryMessage(OWNER_ID, REAPED_FOLLOWUP_IMAGE_SESSION);
  assert.equal(answer.text, followupChinese);
  assert.equal(answer.displayPrompt, followupChinese);
  assert.equal(answer.turnId, turn2.rows[0].id);
  assert.deepEqual(answer.attachments, [{ id: att2.rows[0].id, mime: 'image/png', name: 'followup.png' }]);
});

scenario('a chat seq-1 opening turn without initial- prefix and an unseeded opening upload both return their attachments', async () => {
  await admin.query(
    `INSERT INTO "session"("id","owner_id","creator_id","workspace_id","assigned_runner_id",
                           "title","prompt","provider","turn_state","num_turns","started_at",
                           "runtime_session_id","retry_attempts","last_turn_outcome","error","updated_at","finished_at")
     VALUES ($1::uuid,$2::uuid,$2::uuid,$3::uuid,$4::uuid,'wiki chat',$5::text,
             'antigravity',NULL,0,clock_timestamp(),gen_random_uuid(),0,'FAILED','antigravity runtime not initialized',
             clock_timestamp(),clock_timestamp())`,
    [CHAT_OPENING_IMAGE_SESSION, OWNER_ID, WORKSPACE_ID, RUNNER_ID, 'Move the content in the image to the help page.'],
  );
  const { rows: chatTurn } = await admin.query<{ id: string }>(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","content","display_prompt","translation_state","translation_lang","status","outcome")
     VALUES (gen_random_uuid(),$1::uuid,1,'chat-client-uuid-1','Move the content in the image to the help page.','把图里的内容移到帮助页。','DONE','zh-Hans','ANSWERED','FAILED')
     RETURNING id`,
    [CHAT_OPENING_IMAGE_SESSION],
  );
  const { rows: chatUploaded } = await admin.query<{ id: string }>(
    `INSERT INTO "attachment"("id","owner_id","session_id","turn_id","mime_type","size_bytes","file_name","data")
     VALUES (gen_random_uuid(),$1::uuid,$2::uuid,$3::uuid,'image/png',8,'chat.png','\\x89504e470d0a1a0a'::bytea)
     RETURNING id`,
    [OWNER_ID, CHAT_OPENING_IMAGE_SESSION, chatTurn[0].id],
  );

  assert.deepEqual(await autoRetry.retryMessage(OWNER_ID, CHAT_OPENING_IMAGE_SESSION), {
    text: '把图里的内容移到帮助页。',
    displayPrompt: '把图里的内容移到帮助页。',
    turnId: chatTurn[0].id,
    attachments: [{ id: chatUploaded[0].id, mime: 'image/png', name: 'chat.png' }],
  });

  await admin.query(
    `INSERT INTO "session"("id","owner_id","creator_id","workspace_id","assigned_runner_id",
                           "title","prompt","provider","turn_state","num_turns","started_at",
                           "runtime_session_id","retry_attempts","last_turn_outcome","error","updated_at","finished_at")
     VALUES ($1::uuid,$2::uuid,$2::uuid,$3::uuid,$4::uuid,'unseeded',$5::text,
             'antigravity',NULL,0,clock_timestamp(),gen_random_uuid(),0,'FAILED','antigravity runtime not initialized',
             clock_timestamp(),clock_timestamp())`,
    [UNSEEDED_OPENING_IMAGE_SESSION, OWNER_ID, WORKSPACE_ID, RUNNER_ID, 'Move the content in the image to the help page.'],
  );
  const { rows: unseededUploaded } = await admin.query<{ id: string }>(
    `INSERT INTO "attachment"("id","owner_id","session_id","turn_id","mime_type","size_bytes","file_name","data")
     VALUES (gen_random_uuid(),$1::uuid,$2::uuid,NULL,'image/png',8,'draft.png','\\x89504e470d0a1a0a'::bytea)
     RETURNING id`,
    [OWNER_ID, UNSEEDED_OPENING_IMAGE_SESSION],
  );

  assert.deepEqual(await autoRetry.retryMessage(OWNER_ID, UNSEEDED_OPENING_IMAGE_SESSION), {
    text: 'Move the content in the image to the help page.',
    displayPrompt: 'Move the content in the image to the help page.',
    turnId: null,
    attachments: [{ id: unseededUploaded[0].id, mime: 'image/png', name: 'draft.png' }],
  });
});


const PRE_ECHO_CASES = [
  {
    name: 'SOURCE_REFUSED',
    provider: 'claude',
    error: 'SOURCE_REFUSED: the selected base ref was not found',
    opening: '01a0b1c1-0000-7000-8000-00000000e00f',
    followup: '01a0b1c1-0000-7000-8000-00000000e010',
  },
  {
    name: 'runner offline',
    provider: 'antigravity',
    error: 'runner offline',
    opening: '01a0b1c1-0000-7000-8000-00000000e011',
    followup: '01a0b1c1-0000-7000-8000-00000000e012',
  },
  {
    name: 'FAILED DSH run',
    provider: 'dsh',
    error: 'DeepSeek Harness failed before accepting the turn',
    opening: '01a0b1c1-0000-7000-8000-00000000e013',
    followup: '01a0b1c1-0000-7000-8000-00000000e014',
  },
] as const;

for (const failure of PRE_ECHO_CASES) {
  scenario(`${failure.name}: opening and pre-inbox follow-up turns return displayPrompt and turnId`, async () => {
    for (const opening of [true, false]) {
      const sessionId = opening ? failure.opening : failure.followup;
      const delivered = `${failure.name}: ${opening ? 'opening' : 'follow-up'} delivered text`;
      const original = `${failure.name}: ${opening ? 'opening' : 'follow-up'} original displayPrompt`;
      const refused = failure.name === 'SOURCE_REFUSED';
      const sourceState = refused ? 'REFUSED' : 'UNBOUND';
      const refusalCode = refused ? 'BASE_REF_NOT_FOUND' : null;
      await admin.query(
        `INSERT INTO "session"("id","owner_id","creator_id","workspace_id","assigned_runner_id",
                                "title","prompt","provider","turn_state","num_turns","started_at",
                                "retry_attempts","updated_at","finished_at","last_turn_outcome","error",
                                "source_state","source_refusal_code","source_kind","source_revision_sha","source_ref_authority")
         VALUES ($1::uuid,$2::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,$7::text,
                 NULL,$8::int,clock_timestamp(),0,clock_timestamp(),clock_timestamp(),'FAILED',$9::text,$10::text,$11::text,
                 $12::text,$13::text,$14::text)`,
        [sessionId, OWNER_ID, WORKSPACE_ID, RUNNER_ID, failure.name, delivered, failure.provider,
          opening ? 0 : 1, failure.error, sourceState, refusalCode,
          refused ? 'SESSION_FORK' : null, refused ? 'a'.repeat(40) : null, refused ? 'RUNNER_LOCAL' : null],
      );
      let previousTurnId: string | null = null;
      if (!opening) {
        const first = await admin.query<{ id: string }>(
          `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","status","delivered_at","answered_at","outcome")
           VALUES (gen_random_uuid(),$1::uuid,1,'answered-opening','message','already answered','ANSWERED',clock_timestamp(),clock_timestamp(),'ANSWERED')
           RETURNING id`,
          [sessionId],
        );
        previousTurnId = first.rows[0].id;
      }
      const failed = await admin.query<{ id: string }>(
        `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","kind","content","display_prompt",
                                        "translation_state","translation_lang",
                                        "status","delivered_at","answered_at","outcome","error")
         VALUES (gen_random_uuid(),$1::uuid,$2::int,$3::text,'message',$4::text,$5::text,'DONE','en',
                 'ANSWERED',NULL,clock_timestamp(),'FAILED',$6::text)
         RETURNING id`,
        [sessionId, opening ? 1 : 2, opening ? SessionsService.initialTurnClientId(sessionId) : `followup-${sessionId}`,
          delivered, original, failure.error],
      );
      if (previousTurnId) {
        await admin.query(
          `INSERT INTO "run_event"("id","session_id","seq","type","payload","turn_id") VALUES
             (gen_random_uuid(),$1::uuid,1,'user','{"text":"already answered"}'::jsonb,$2::uuid),
             (gen_random_uuid(),$1::uuid,2,'assistant','{"text":"done"}'::jsonb,$2::uuid),
             (gen_random_uuid(),$1::uuid,3,'turn_end','{"subtype":"success"}'::jsonb,$2::uuid)`,
          [sessionId, previousTurnId],
        );
      }

      assert.deepEqual(await autoRetry.retryMessage(OWNER_ID, sessionId), {
        text: original,
        displayPrompt: original,
        turnId: failed.rows[0].id,
      });
    }
  });
}
