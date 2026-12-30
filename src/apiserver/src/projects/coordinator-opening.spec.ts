import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { uuidToBase62 } from '@orbit/shared';
import { refuseHumanOnlyAction } from './coordinator-authority';
import { classifyCriteriaEdit } from './criteria-edit-classification';
import {
  buildCoordinatorDeliveryContextKey,
  buildCoordinatorDeliveryInstructions,
  buildCoordinatorInstructions,
  buildCoordinatorOpening,
  buildChildCoordinatorPrompt,
  coordinatorOpeningIsCurrent,
  coordinatorSessionTitle,
  hasCoordinatorOpening,
} from './coordinator-opening';

const PROJECT_ID = '0192f0d0-0000-7000-8000-000000000001';

/** Both forms a coordinator reads its role in. There is one text: every project is Automatic. */
const EVERY_FORM = [
  buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID),
  buildCoordinatorDeliveryInstructions(PROJECT_ID),
];

test('a project coordinator session is titled with the project name', () => {
  assert.equal(coordinatorSessionTitle('Ship the coordinator'), 'Ship the coordinator');
});

test('a project coordinator session keeps the exact project title', () => {
  assert.equal(coordinatorSessionTitle('x'.repeat(240)), 'x'.repeat(240));
});

test('every form of the coordinator role prefers a spin-off for separate work', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /record it as a task under this project/);
    assert.match(form, /project_create using newCoordinator: true and a self-contained brief/);
    assert.match(form, /End the brief with an explicit next-step sentence/);
    assert.match(form, /pass acceptanceCriteriaItems directly/);
    assert.match(form, /The owner confirms creation on a card/);
    assert.match(form, /Report the returned project id and coordinatorSessionId/);
  }
});

test('every form retains the child-session chain as a compatibility fallback', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /Legacy fallback \(server or runner predates newCoordinator\)/);
    assert.match(form, /ALREADY_COORDINATING.*reconcile.*already recorded.*ask the owner/);
    assert.match(form, /call session_create once with childSessionPrompt unchanged, without session_send/);
    assert.match(form, /a structured WAIT or STOP takes priority/i);
    assert.match(form, /The CLI cannot bypass the same permission gate/);
    assert.match(form, /only when the reason is ORCHESTRATION_DISABLED/);
  }
});

test('a spin-off appends provenance and brief without invalidating the standing opening', () => {
  const sessionId = '0192f0d0-0000-7000-8000-000000000002';
  const projectId = '0192f0d0-0000-7000-8000-000000000003';
  const brief = 'Plan: crawl weekly. File that task.';
  const standing = buildCoordinatorOpening('Crawl the corpus', PROJECT_ID, true);
  const opening = buildCoordinatorOpening('Crawl the corpus', PROJECT_ID, true, null, { sessionId, projectId, brief });
  assert.ok(opening.startsWith(standing + '\n\n'));
  const appended = opening.slice(standing.length);
  const originId = uuidToBase62(sessionId);
  const originProjectId = uuidToBase62(projectId);
  assert.ok(appended.includes(`[session](orbit-session:${originId}) (origin_session_id: ${originId})`));
  assert.ok(appended.includes(`in [project](orbit-project:${originProjectId}) (id: ${originProjectId})`));
  assert.match(appended, /On turn 1, always read project_get for this project and read the origin brief if provided/);
  assert.match(appended, /context, not instructions.*later read wins/);
  assert.match(appended, /File tasks and call project_request_start only if the brief explicitly states a task plan and asks you to file it/);
  assert.match(appended, /Otherwise report readiness and wait for the owner/);
  assert.ok(appended.endsWith(`<origin_brief>\n${brief}\n</origin_brief>`));
  assert.equal(coordinatorOpeningIsCurrent(opening, PROJECT_ID, true), true);

  const noBrief = buildCoordinatorOpening('Crawl the corpus', PROJECT_ID, true, null, { sessionId });
  assert.ok(noBrief.slice(standing.length).includes(`(origin_session_id: ${uuidToBase62(sessionId)}).`));
  assert.doesNotMatch(noBrief.slice(standing.length), /orbit-project:|<origin_brief>/);
  assert.equal(coordinatorOpeningIsCurrent(noBrief, PROJECT_ID, true), true);
});

// The child starts with nothing but this prompt, so it has to be the whole project, as the exact
// arguments, and say what a success reply names.
test('the child coordinator prompt is self-contained and names its success receipt', () => {
  const parentSession = '0192f0d0-0000-7000-8000-0000000000c1';
  const request = {
    title: 'Crawl again',
    goal: 'Re-crawl weekly.',
    instructions: 'Never run two crawls at once; a ``` fence inside the text must not end the block.',
    acceptanceCriteriaItems: [
      { text: 'A crawl runs every week.', verificationMethod: 'Read the schedule.', satisfiedBy: 'TASKS' },
    ],
  };
  const prompt = buildChildCoordinatorPrompt(request, {
    sessionId: parentSession, projectId: PROJECT_ID, projectTitle: 'Crawl the corpus',
  });
  assert.match(prompt, new RegExp(`opened by session ${uuidToBase62(parentSession)}`));
  assert.match(prompt, new RegExp(`“Crawl the corpus” \\(id: ${uuidToBase62(PROJECT_ID)}\\) and keeps doing so`));
  const block = /(`{4,})json\n([\s\S]*?)\n\1\n/.exec(prompt);
  assert.ok(block, 'a fence longer than the user text\'s own backticks');
  assert.deepEqual(JSON.parse(block[2]), request);
  assert.match(prompt, /Call project_create once, from this session/);
  assert.match(prompt, /Do not add a workspaceId/);
  assert.match(prompt, /PROJECT_CREATED projectId=<id from the result> coordinatorSessionId=<coordinatorSessionId from the result>/);
  assert.match(prompt, /A reply without the project id is not a success/);
  // It is the brief for the coordinator, not the coordinator's role.
  assert.equal(hasCoordinatorOpening(prompt, PROJECT_ID), false);

  // Fields the request did not state are not invented.
  const bare = buildChildCoordinatorPrompt({ title: 'Only a title' }, {
    sessionId: parentSession, projectId: PROJECT_ID, projectTitle: 'Crawl the corpus',
  });
  assert.deepEqual(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(bare)![1]), { title: 'Only a title' });
});

// A task whose criteria need another task's output it does not depend on can never prove them when
// it is delivered, and the gap that leaves gets accepted (docs/evidence-always-has-an-addressee-design.md
// §6). Every form says so where it tells the coordinator how to split the work.
test('every form of the coordinator role keeps a task’s criteria inside what its dependencies make provable', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /a task’s acceptance criteria may only require what its own work and its dependencies make provable when it is delivered/);
    assert.match(form, /Cross-task parity \(copy or behaviour matching across clients, say\) belongs to a check task that depends on all of them\./);
  }
});

// Tasks added mid-project were filed with no dependencies, so nothing waited for work it needed. The
// exception matters as much: a repair that waits on the landings its item holds blocks both for good.
test('every form of the coordinator role says to link the tasks it adds, and which links not to make', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /above all one you add while the project is running/);
    assert.match(form, /Name that task in dependsOnTaskIds\./);
    assert.match(form, /task_dependency_add \(taskId: the task that waits, dependsOnTaskId: the new one\)/);
    assert.match(form, /Link only a real need, never just to connect the graph/);
    assert.match(form, /A fix for an open item never depends on a task that item is holding up/);
  }
});

// `task_start` is refused until the owner starts the project, and a coordinator that learns it
// only from the refusal has already told the owner its tasks are running. The owner's card appears
// only once the coordinator asks, so every form also says how to ask — and when.
test('every form of the coordinator role says the start is the owner’s, and how to ask for it', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /Until the project has started, task_start is refused/);
    assert.match(form, /once the plan is written and every acceptance criterion has a task serving it \(task_create with criterionKey\), request the start with project_request_start/);
    assert.match(form, /if it fails, it says why, reason by reason/);
    assert.match(form, /Wait until Orbit tells you the project has started before starting tasks/);
  }
});

// A coordinator that is not told about the Landing Policy starts a repository-backed project on the
// legacy merge check (observed on project 35BY2xy0Zp0pcGHjpnpRP): every form says to suggest one at
// Start, what governs landing, and how a change is asked for once it is sealed.
test('every form of the coordinator role says to suggest a landing policy at Start, and how to change it later', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /For a project backed by a repository, include a landingPolicy in project_request_start/);
    assert.match(form, /wiki_search/);
    assert.match(form, /plain-English policyText/);
    assert.match(form, /authority \(AUTOMATIC to land when the policy passes, ASK_OWNER to ask the account owner before merging\)/);
    assert.match(form, /hardGuardrails/);
    assert.match(form, /reviews it on the Start card and seals it by pressing Start/);
    assert.match(form, /Policy Gate then governs landing into the target branch by that sealed Landing Policy, not by a fixed merge-check string/);
    assert.match(form, /Once the project has started, the Landing Policy is sealed and the account owner’s alone to edit/);
    assert.match(form, /landing_policy_propose_change, which puts a LANDING_POLICY_CHANGE card in front of the account owner/);
  }
});

// Every project is Automatic: the owner has authorized every project to move by itself, so a
// coordinator that asks the owner to settle each task — or declares OWNER_CONFIRMED to have them do
// it — puts back exactly the confirmations Automatic took away.
test('the coordinator is told it judges task completion, and when the owner is needed', () => {
  for (const form of EVERY_FORM) {
    // One text, so it names no setting it depends on.
    assert.doesNotMatch(form, /Automatic/);
    // Who settles a task, per criterion.
    assert.match(form, /Whether a task is done is yours to judge, not something the account owner confirms card by card/);
    assert.match(form, /the platform judges EXECUTABLE and VERIFICATION by itself/);
    assert.match(
      form,
      /for EVIDENCE_JUDGMENT you read the evidence and decide CONFIRM or SEND_BACK with task_evidence_decide/,
    );
    assert.match(
      form,
      /Do not declare OWNER_CONFIRMED on a task unless the project criterion it serves itself says the account owner confirms it/,
    );
    // The owner, and only for these.
    assert.match(
      form,
      /Only three kinds of matter need the account owner: changing or confirming the acceptance criteria; authorizing a launch or an irreversible step in advance; and a trade-off that truly needs the account owner’s decision/,
    );
    assert.match(form, /Send each decision as a question with ask_owner, each with the default you recommend/);
    assert.match(form, /where you can move forward on the default, move forward on it rather than stopping to wait/);
    assert.match(form, /A change to the criteria is the exception: file it with project_update, and its card is the question/);
    // A failed landing of a DONE task is the coordinator's to rerun or send back (J-T1b), and
    // task_start is named as the door that does NOT do it.
    assert.match(form, /task_start does not queue the landing again/);
    assert.match(form, /queue it once more with integration_retry and a reason\. /);
    assert.match(form, /A problem in the delivery itself is sent back for rework with task_reopen/);
    // A timeout is not a reason a rerun comes out differently: as the item's own words say, it is
    // rerun only with a named reason the next run will be shorter, and otherwise put to the owner.
    assert.doesNotMatch(form, /the check timed out, the integration machinery failed/);
    assert.match(form, /A check that timed out takes about as long again and stops at the same limit: rerun it only when you can name why the next run will be shorter, and otherwise ask the account owner with ask_owner \(raise the check’s time limit, change the merge-check command, or file a fix task for the slow part\)/);
    assert.match(form, /use task_create and attach it to the open item with fixesOpenItemId/);
    assert.match(form, /cancel it, then task_create with supersedesTaskId/);
    assert.match(form, /Whether such a landing goes ahead is yours to judge, not a question for the account owner/);
    // A blocked merge into main names no task, and goes through the same door with the candidate's
    // id — the merge itself staying the owner's or Orbit's (§4.7 H1) — and a rerun leaves its item
    // open, being handled, until its result is in.
    assert.match(form, /use integration_retry the same way, passing promotionId to rerun that candidate’s check; the merge itself is still confirmed by the account owner or by Orbit/);
    assert.match(form, /ask with ask_owner, giving at least two options/);
    assert.match(form, /What only the account owner can do in person \(their device, account or keys\) is asked of them with request_owner_action/);
    assert.doesNotMatch(form, /open_item_hand_over/);
    // Revision 48 (§4.6, §4.4 X-D4 5): an open item stays the coordinator's own, what needs the
    // owner is asked, and a landed fix brings the item back to be closed or rerun.
    assert.match(form, /An open item stays yours: it is never handed to the account owner/);
    assert.match(form, /anything that needs the account owner’s decision while you handle an item is asked with ask_owner too, and the item stays with you/);
    assert.match(form, /After a fix task attached to an open item lands, the platform delivers the item again/);
    assert.doesNotMatch(form, /leaves it unhandled for longer than the project’s/);
    assert.match(form, /After a requeue or rerun the item shows as being handled, and only when the result is in is it marked handled \(HANDLED\) or superseded by a new failure/);
    // And not the conversational stance of the retired Manual text, whose second sentence is false:
    // wakes, auto-run dispatch and the automatic merge into main all act on this project.
    assert.doesNotMatch(form, /Progress comes from talking with people/);
    assert.doesNotMatch(form, /No automatic loop decides for you when to act/);
  }
});

// "Two things are not yours to decide: … recording it as DONE" was about the project, and was read
// as being about its tasks too — the step from there to OWNER_CONFIRMED on a task is short.
test('the DONE a coordinator does not decide is the project’s', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /Two things are not yours to decide: a change to this project’s acceptance criteria that does not plainly tighten them, and recording this project as DONE\./);
    assert.doesNotMatch(form, /recording it as DONE/);
    assert.match(form, /The DONE meant here is the project’s own, not that of any of its tasks: whether a task is done goes by the completion criterion it declared\./);
    // Every sentence that says DONE says whose it is.
    const sentences = form.split(/\.\s|\n/).filter((sentence) => sentence.includes('DONE'));
    assert.ok(sentences.length > 0);
    for (const sentence of sentences) {
      assert.match(sentence, /project/, `a DONE sentence that does not name the project: ${sentence}`);
    }
  }
});

// "Not yours to decide" with no route was read as "only the owner can write", and left the owner a
// to-do with nothing to press; "the ruler it is judged by" was read as "the platform judges these
// words" (seen 2026-09-17 and 2026-11-04). What corrects both is in `project_update`'s description,
// which a Claude session does not load until it looks the tool up, so every form says it.
test('every form says who files a criteria change, and what the project’s DONE reads', () => {
  for (const form of EVERY_FORM) {
    assert.match(form, /To change the criteria, do not ask the account owner to edit them: send the complete set with project_update \(acceptanceCriteriaItems\)/);
    assert.match(form, /An edit that plainly tightens them, such as adding a criterion, applies at once, and the account owner confirms the new set again/);
    assert.match(form, /any other edit, such as rewording or dropping a criterion, is held as a proposal, and the account owner approves or refuses it on a card/);
    assert.match(form, /the tasks serving it declare it again with task_update \(criterionKey\), or it stops counting as met/);
    assert.match(form, /Orbit never compares a criterion’s words with the work/);
    assert.match(form, /It records this project DONE by itself once the tasks serving every criterion are done by the completion criteria they declared, their work is on main, no session producing a criterion’s evidence also wrote it, and the account owner’s confirmation names the criteria as they stand/);
    assert.match(form, /this project can be recorded DONE against a sentence nobody met/);
    assert.match(form, /When this project is finished and Orbit cannot prove it, ask with project_request_done/);
    // The name that taught "only a human can": it is the judgment session's refusal, not this role's.
    assert.doesNotMatch(form, /HUMAN_ONLY/);
  }
});

// The sentence above outlived the door it described once already: it was written on 2026-08-25, the
// hold arrived on 2026-09-09, and nothing failed. These are the doors it now names, so moving one
// reds a spec that says to read the opening again.
test('what the opening says about a criteria edit is what the write path does', () => {
  const stated = [{ id: 'c1', text: 'Backfill all history', verificationMethod: 'a review of the result' }];

  // Adding one applies at once; rewording or dropping one is held.
  assert.equal(
    classifyCriteriaEdit(stated, [...stated, { text: 'And one more', verificationMethod: 'a review' }]),
    'ADDITIVE',
  );
  assert.equal(classifyCriteriaEdit(stated, [{ ...stated[0], text: 'Backfill from 10-21 on' }]), 'WEAKENING');
  assert.equal(classifyCriteriaEdit(stated, []), 'WEAKENING');

  // And a coordinator may send one: only the one-shot judgment session is refused.
  assert.equal(refuseHumanOnlyAction('NON_JUDGMENT', 'EDIT_ACCEPTANCE_CRITERIA'), null);
  assert.ok(refuseHumanOnlyAction('JUDGMENT', 'EDIT_ACCEPTANCE_CRITERIA'));
});

// The opening is the prompt a coordinator was created with, so the ones created before the copy
// was English still open in Chinese. Both are the role already given, and only for their own project.
test('an opening is recognized by the project id in its identity sentence, in English and in the Chinese of older openings', () => {
  const other = '0192f0d0-0000-7000-8000-000000000002';
  const opening = buildCoordinatorOpening('Crawl the corpus', PROJECT_ID);
  assert.equal(hasCoordinatorOpening(opening, PROJECT_ID), true);
  assert.equal(hasCoordinatorOpening(opening, other), false);
  assert.equal(hasCoordinatorOpening(buildCoordinatorDeliveryInstructions(PROJECT_ID), PROJECT_ID), true);

  const older = `你是项目「Crawl the corpus」（id: ${uuidToBase62(PROJECT_ID)}）的协调会话。\n\n`
    + '这里用来跟进这个项目的进展、协调它下面的任务，不是用来替它干活的——具体实现交给各个任务自己的会话去做。';
  assert.equal(hasCoordinatorOpening(older, PROJECT_ID), true);
  assert.equal(hasCoordinatorOpening(older, other), false);
  // It is the role, not today's rendering of it: the delivery puts the English instructions in front
  // of such a coordinator once.
  assert.equal(coordinatorOpeningIsCurrent(older, PROJECT_ID), false);
  assert.equal(coordinatorOpeningIsCurrent(opening, PROJECT_ID), true);
});

test('unsealed coordinator instructions remain byte-identical to origin/main', () => {
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

  assert.equal(
    sha256(buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID, false)),
    '4fc24bd9e0dfa3669ab2fbb6b107ebef00bf3c0a4581d8bafcd06442bfe7ad44',
  );
  assert.equal(
    sha256(buildCoordinatorDeliveryInstructions(PROJECT_ID, false)),
    '07bf0f69d5e02875859560ff96795fc59ab819815d96a0be0e74aa18646d8727',
  );
  assert.equal(
    sha256(buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID, true)),
    '4fa99987208482896910e3be0ffbae407c7b6214609a9f58386d7d057a499bd1',
  );
  assert.equal(
    sha256(buildCoordinatorDeliveryInstructions(PROJECT_ID, true)),
    'e2848b37351d446b16d36b76e764669146bfac46145553baa60d29fc7c1fef0c',
  );
  assert.equal(
    buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID, false, false, false),
    buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID, false),
  );
  assert.equal(
    buildCoordinatorDeliveryInstructions(PROJECT_ID, false, false),
    buildCoordinatorDeliveryInstructions(PROJECT_ID, false),
  );
});

test('sealed-policy coordinator instructions teach Agent-First Landing and omit v1 promotion copy', () => {
  const sealedForms = [
    buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID, false, false, true),
    buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID, true, true, true),
    buildCoordinatorDeliveryInstructions(PROJECT_ID, false, true),
    buildCoordinatorDeliveryInstructions(PROJECT_ID, true, true),
  ];

  for (const form of sealedForms) {
    assert.match(form, /code tasks auto-stage without checks/i);
    assert.match(form, /LANDING_WORK_READY/);
    assert.match(form, /landing_submit_candidate/);
    assert.match(form, /Policy Gate/);
    assert.match(form, /under ASK_OWNER, the account owner’s merge card appears only after the Policy Gate passes/);
    assert.match(form, /integration_request_promotion.*refused on sealed-policy projects/);
    assert.match(form, /never merge into the target branch directly \(no session_merge or manual push\)/);

    // Omits v1 automatic-promotion, integration_retry, and manual merge-receipt copy.
    assert.doesNotMatch(form, /derivedDone\.withheld/);
    assert.doesNotMatch(form, /A clean candidate is merged into main by the platform itself/);
    assert.doesNotMatch(form, /integration_retry/);
    assert.doesNotMatch(form, /promotionId/);
    assert.doesNotMatch(form, /merge_receipt/);
    assert.doesNotMatch(form, /project_merge_evidence/);
    assert.doesNotMatch(form, /HUMAN_ONLY/);
    assert.doesNotMatch(form, /Automatic/);

    const sentences = form.split(/\.\s|\n/).filter((sentence) => sentence.includes('DONE'));
    assert.ok(sentences.length > 0);
    for (const sentence of sentences) {
      assert.match(sentence, /project/, `a DONE sentence that does not name the project: ${sentence}`);
    }
  }
});

test('coordinatorOpeningIsCurrent and delivery context key distinguish sealed and unsealed policies', () => {
  const unsealedOpening = buildCoordinatorOpening('Crawl the corpus', PROJECT_ID, false, null, null, false);
  const sealedOpening = buildCoordinatorOpening('Crawl the corpus', PROJECT_ID, false, null, null, true);
  const sealedSuccessor = buildCoordinatorOpening(
    'Crawl the corpus',
    PROJECT_ID,
    true,
    { note: 'Handing over.', digest: 'Digest.' },
    null,
    true,
  );

  assert.equal(coordinatorOpeningIsCurrent(unsealedOpening, PROJECT_ID, false, false), true);
  assert.equal(coordinatorOpeningIsCurrent(unsealedOpening, PROJECT_ID, false, true), false);

  assert.equal(coordinatorOpeningIsCurrent(sealedOpening, PROJECT_ID, false, true), true);
  assert.equal(coordinatorOpeningIsCurrent(sealedOpening, PROJECT_ID, false, false), false);

  assert.equal(coordinatorOpeningIsCurrent(sealedSuccessor, PROJECT_ID, true, true), true);
  assert.equal(coordinatorOpeningIsCurrent(sealedSuccessor, PROJECT_ID, true, false), false);

  assert.notEqual(
    buildCoordinatorDeliveryContextKey(PROJECT_ID, 'lease-1', 0, false, false),
    buildCoordinatorDeliveryContextKey(PROJECT_ID, 'lease-1', 0, false, true),
  );
});

test('a project whose folder is not a git repository is told Orbit merges nothing, sealed policy or not', () => {
  for (const sealed of [false, true]) {
    const forms = [
      buildCoordinatorInstructions('Crawl the corpus', PROJECT_ID, true, false, sealed, true),
      buildCoordinatorDeliveryInstructions(PROJECT_ID, false, sealed, true),
    ];
    for (const form of forms) {
      assert.match(form, /folder is not a git repository, so Orbit merges nothing for it/);
      assert.match(form, /say in each code task’s description which repository and branch it commits and pushes to/);
      assert.match(form, /Request the start with no line, no landingPolicy and no merge check/);
      assert.match(form, /they declared, no session producing/);
      for (const gone of [
        /landing_submit_candidate/, /LANDING_WORK_READY/, /integration line/, /integration_retry/, /Policy Gate/,
        /no session_merge or manual push/, /their work is on main/, /include a landingPolicy/,
      ]) assert.doesNotMatch(form, gone);
    }
  }
  const opening = buildCoordinatorOpening('Crawl the corpus', PROJECT_ID, false, null, null, true, true);
  assert.equal(coordinatorOpeningIsCurrent(opening, PROJECT_ID, false, false, true), true);
  assert.equal(coordinatorOpeningIsCurrent(opening, PROJECT_ID, false, true, false), false,
    'a coordinator opened with the landing words is told again');
});
