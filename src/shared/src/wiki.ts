/**
 * Orbit Wiki's wire vocabulary, and the schema of every kind of entry. Transcribed from
 * `contracts/wiki.contract.json`, which stays the authority — see `docs/wiki-contract.md`.
 * `wikiContract.spec.ts` holds every constant below to that file and runs the contract's vectors
 * through the validators here, so a change the contract did not make first goes red.
 *
 * The canonical store is the entry (`wiki_entry`, migration 0307). Pages, the decision log and the
 * agent's slice are views of entries; nothing here describes a page.
 */

import { toUuid } from './codec';

export const WIKI_CONTRACT_VERSION = 1;

// ── Closed sets. Each is a CHECK constraint in 0307, admitting exactly these values. ─────────────

/** The kinds a phase-1 door writes. */
export const WIKI_KINDS = ['principle', 'convention', 'decision', 'pitfall', 'recipe', 'concept'] as const;
export type WikiKind = (typeof WIKI_KINDS)[number];

/** Kinds storage admits ahead of the phase that writes them. Every phase-1 door refuses them
 *  (`WIKI_SCHEMA` on `kind`), and none has a {@link KIND_SPECS} entry yet. */
export const WIKI_RESERVED_KINDS = ['assumption'] as const;
export type WikiReservedKind = (typeof WIKI_RESERVED_KINDS)[number];

/** Every kind a stored entry can carry. A client meeting one it has no view for shows it generically. */
export type WikiEntryKind = WikiKind | WikiReservedKind;
export const WIKI_ENTRY_KINDS: readonly WikiEntryKind[] = [...WIKI_KINDS, ...WIKI_RESERVED_KINDS];

/** proposed → active → superseded | retired; proposed → rejected; and an entry the review mode
 *  applied at once, active → rejected when the owner rejects it. The last three are terminal. */
export const WIKI_ENTRY_STATUSES = ['proposed', 'active', 'superseded', 'retired', 'rejected'] as const;
export type WikiEntryStatus = (typeof WIKI_ENTRY_STATUSES)[number];

/** `auto` and `unreviewed` are what a space's review mode leaves an entry it applied at once:
 *  `auto` is pushed, `unreviewed` is shown and never pushed (contract `reviewModes`). */
export const WIKI_TRUST_LEVELS = ['owner', 'confirmed', 'auto', 'unreviewed', 'proposed', 'external'] as const;
export type WikiTrust = (typeof WIKI_TRUST_LEVELS)[number];
/** Only these reach a session's `<orbit_wiki_context>`. */
export const WIKI_PUSHABLE_TRUST: readonly WikiTrust[] = ['owner', 'confirmed', 'auto'];
/** The trust an entry carries while the review mode's write of it is still nobody's but the machine's:
 *  what the owner can Reject from the entry itself, and what a lineage-ending op never applies to at once. */
export const WIKI_MACHINE_TRUST: readonly WikiTrust[] = ['auto', 'unreviewed'];
/** The trust a person gave: the owner wrote it, or confirmed it. An entry that rests on a web-derived
 *  record (`tainted`) reaches an agent — the push, `wiki_search`, `wiki_get` — only with one of these
 *  (contract `reviewModes.floors.taintedWaits`). */
export const WIKI_VOUCHED_TRUST: readonly WikiTrust[] = ['owner', 'confirmed'];

/** First-hand records only. A wiki entry or any view of entries is never a source. */
export const WIKI_SOURCE_KINDS = [
  'turn',
  'event',
  'tool_call',
  'task',
  'task_comment',
  'approval',
  'evidence',
  'owner_decision',
  'merge_receipt',
  'criterion',
  'commit',
  'note',
  'url',
] as const;
export type WikiSourceKind = (typeof WIKI_SOURCE_KINDS)[number];

/**
 * What each kind's `ref` is (contract `sourceInput.refs`): what a proposer fills in, and what the refusal of a
 * ref that names nothing tells it to fill in instead. An id is either spelling of one: the UUID, or the short
 * public id Orbit shows for it.
 */
export const WIKI_SOURCE_REFS: Readonly<Record<WikiSourceKind, string>> = {
  turn: "the turn's id; a turn of the calling session takes no ref, and is { kind: 'turn', session: 'self' }",
  event: "the run event's id",
  tool_call:
    "the tool_use_id its engine gave the call (toolu_…, call_…), which is the id a session reads in its own "
    + "transcript and the one task_evidence_submit takes: the calling session's own call, or else the call of the one "
    + "session of this owner's that made it",
  task: "the task's id",
  task_comment: "the task comment's id",
  approval: "the approval's id",
  evidence: 'nothing yet: no door resolves an evidence source',
  owner_decision: 'the id of the project blocker the owner resolved with a note',
  merge_receipt: "the merge receipt's id",
  criterion: 'nothing yet: no door resolves a criterion source',
  commit: "the commit's full sha, as a merge receipt of this owner's carries it",
  note: "the note's id, as orbit wiki import registered it",
  url: 'nothing yet: only an assumption cites a url, and assumptions are phase 3',
};

/**
 * The kinds whose ref can only be a row's id (contract `sourceInput.rowIdKinds`). Such a ref that is neither
 * spelling of an id is refused WIKI_SCHEMA at its path before anything is looked up: it would be compared with a
 * uuid column, and the database answers a value that is not a uuid with an error, not with "no such row". A
 * `tool_call` is not one — it takes a tool_use_id, which only the lookup can tell from a ref that names
 * nothing — and neither is a `commit`, which is a sha.
 */
export const WIKI_SOURCE_ROW_ID_KINDS: readonly WikiSourceKind[] = [
  'turn',
  'event',
  'task',
  'task_comment',
  'approval',
  'owner_decision',
  'merge_receipt',
  'note',
];

/** live → trashed → live | deleted; live → deleted. A deleted source has lost its quote. */
export const WIKI_SOURCE_STATES = ['live', 'trashed', 'deleted'] as const;
export type WikiSourceState = (typeof WIKI_SOURCE_STATES)[number];

export const WIKI_ANCHOR_TYPES = ['path', 'symbol', 'commit', 'criterion', 'merge_evidence', 'command', 'record'] as const;
export type WikiAnchorType = (typeof WIKI_ANCHOR_TYPES)[number];

export const WIKI_ANCHOR_STATES = ['unchecked', 'verified', 'changed', 'missing'] as const;
export type WikiAnchorState = (typeof WIKI_ANCHOR_STATES)[number];

export const WIKI_OPS = ['add', 'reinforce', 'amend', 'supersede', 'retire', 'challenge'] as const;
export type WikiOp = (typeof WIKI_OPS)[number];

/** An op is recorded `pending`, `auto_applied` or — in an Automatic space — `verifying`, which waits
 *  for its verdict (contract `reviewModes.verification`); every decision but those three is final. */
export const WIKI_OP_DECISIONS = [
  'pending',
  'accepted',
  'edited',
  'rejected',
  'auto_applied',
  'conflict',
  'expired',
  'withdrawn',
  'verifying',
] as const;
export type WikiOpDecision = (typeof WIKI_OP_DECISIONS)[number];

/**
 * What the owner does with one pending op in Review. Re-confirm, Amend and Retire answer a challenge and
 * nothing else (contract `anchorRules.verify.answers`); `answer` answers the question maintenance asked
 * about a challenge (contract `reviewModes.challenge.question`).
 */
export const WIKI_DECIDE_ACTIONS = ['accept', 'edit', 'reject', 'reconfirm', 'amend', 'retire', 'answer'] as const;
export type WikiDecideAction = (typeof WIKI_DECIDE_ACTIONS)[number];

/**
 * How maintenance investigates a challenge (contract `reviewModes.challenge.triage`): the agent chooses what to read,
 * round after round within these limits, may stop to ask the owner one question, and concludes in a verdict.
 */
export const WIKI_CHALLENGE_TRIAGE = {
  max: 50,
  /** What an investigation ends in: keep, amend with the exact new text, or retire. A question is a pause, not an end. */
  verdicts: ['keep', 'amend', 'retire'],
  /** How research asks and what it holds an answer to; research of another method is asked once more. Raise it when either changes. */
  method: 8,
  /** The agent's rounds of reading before it must conclude from what it has. */
  roundsMax: 6,
  /** What one round may ask to look at. */
  looksPerRound: 4,
  /** One look's text at most, and all looks' together for one challenge. */
  lookMaxChars: 12_000,
  textMaxChars: 40_000,
  /** The rounds the agent has at least after the owner's answer or its second reader's objection. */
  roundsAfterReply: 2,
  /** The questions one investigation may ask the owner. */
  questionsMax: 2,
  /** A question's answers, the suggested one first. */
  answersMin: 2,
  answersMax: 4,
  /** The runs in a row that ask again about a challenge whose answer could not be read. */
  failuresMax: 3,
  /**
   * The agent's answer at most, in output tokens. Production, 2026-12-16 (qwen3.8-27b, 1,310 answers at 1,500): the answers
   * with a verdict ran to 528 at p90 and 1,260 at p99, and 35 stopped at the cap, mid-reasoning, before their JSON. Room for
   * a reasoned answer to end; one that still runs out is asked again for its JSON (reviewModes.challenge.triage.answers).
   */
  answerMaxTokens: 4_000,
  /** The evidence an investigation starts from. */
  evidenceMaxChars: 24_000,
} as const;
export type WikiChallengeVerdict = (typeof WIKI_CHALLENGE_TRIAGE.verdicts)[number];

/** One answer the agent offers with its question: a few words, and what it means. */
export interface WikiChallengeAnswerOption {
  label: string;
  description: string;
}

/**
 * The question an investigation stopped at to ask the owner (contract `reviewModes.challenge.question`), kept on the
 * challenge op's payload (`payload.question`). Never bare: `found` is what the agent found, `why` why it suggests the
 * first answer. `revision` is the entry's when it was asked. `reply` is the owner's answer, picked (`picked`, its index)
 * or typed: information that goes back to the agent, which continues from where it stopped.
 */
export interface WikiChallengeQuestion {
  id: string;
  text: string;
  found: string;
  why: string;
  answers: WikiChallengeAnswerOption[];
  revision: number;
  askedAt: string;
  reply?: { text: string; picked: number | null; at: string };
}

/** Bounded proactive staleness sweep for path-modified Machine-Tier entries (contract `maintenance.job.stalenessSweep`). */
export const WIKI_STALENESS_SWEEP = { maxEntriesPerRun: 25 } as const;

export const WIKI_CHALLENGE_ANSWERS = ['reconfirm', 'amend', 'retire'] as const;
export type WikiChallengeAnswer = (typeof WIKI_CHALLENGE_ANSWERS)[number];

/**
 * Who answered a challenge (contract `reviewModes.challenge`): the owner in Review, an agent's amend that
 * named it in `answersChallenge`, or the server's research (phase 2). A row recorded before 0488 carries
 * none, and reads as the owner's.
 */
export const WIKI_ANSWERED_BY = ['owner', 'agent', 'research'] as const;
export type WikiAnsweredBy = (typeof WIKI_ANSWERED_BY)[number];

/** A rejection names one of these; the labels are the words Review shows. */
export const WIKI_REJECT_REASONS = ['not_true', 'not_useful', 'duplicate', 'too_specific'] as const;
export type WikiRejectReason = (typeof WIKI_REJECT_REASONS)[number];
export const WIKI_REJECT_REASON_LABELS: Readonly<Record<WikiRejectReason, string>> = {
  not_true: 'Not true',
  not_useful: 'Not useful',
  duplicate: 'Duplicate',
  too_specific: 'Too specific',
};

/** Who submitted a changeset. `maintenance` and `import` arrive in phase 2, `watch` in phase 3. */
export const WIKI_CHANGESET_ORIGINS = ['owner', 'agent', 'maintenance', 'import', 'watch'] as const;
export type WikiChangesetOrigin = (typeof WIKI_CHANGESET_ORIGINS)[number];

/** pending while any of its ops waits for the owner, settled once none does. */
export const WIKI_CHANGESET_STATUSES = ['pending', 'settled'] as const;
export type WikiChangesetStatus = (typeof WIKI_CHANGESET_STATUSES)[number];

export const WIKI_AUTHOR_KINDS = ['owner', 'agent', 'maintenance', 'system'] as const;
export type WikiAuthorKind = (typeof WIKI_AUTHOR_KINDS)[number];

export const WIKI_EXPOSURE_CHANNELS = ['push', 'search', 'get'] as const;
export type WikiExposureChannel = (typeof WIKI_EXPOSURE_CHANNELS)[number];

/** Why a search returned an entry. `semantic` stays empty until phase 2 turns that leg on. */
export const WIKI_SEARCH_MATCHES = ['keyword', 'semantic', 'path'] as const;
export type WikiSearchMatch = (typeof WIKI_SEARCH_MATCHES)[number];

/**
 * Why a session's search could not look anything up (contract `searchUnavailable`, docs/wiki-explicit-creation-design.md
 * §3.3): its workspace has no wiki, or the wiki for its repository is in Trash. Absent on an answer that searched a wiki.
 */
export const WIKI_SEARCH_UNAVAILABLE = ['no_wiki', 'wiki_in_trash'] as const;
export type WikiSearchUnavailable = (typeof WIKI_SEARCH_UNAVAILABLE)[number];

export const WIKI_REFUSAL_CODES = [
  'WIKI_DISABLED',
  'WIKI_SPACE_UNBOUND',
  'WIKI_SPACE_MISMATCH',
  'WIKI_SCHEMA',
  'WIKI_KIND_OWNER_ONLY',
  'WIKI_SOURCE_UNRESOLVED',
  'WIKI_QUOTE_NOT_FOUND',
  'WIKI_REVISION_CONFLICT',
  'WIKI_QUOTA',
  'WIKI_REVIEW_QUEUE_FULL',
  'WIKI_PROBE_REFUSED',
  'WIKI_OWNER_CHANNEL_ONLY',
  'WIKI_SESSION_EXCLUDED',
  'WIKI_IDEMPOTENCY_KEY_REUSED',
  'WIKI_CURSOR_BEHIND',
  'WIKI_CURSOR_INVALID',
  'WIKI_ARTICLE_STALE',
  'WIKI_SERVER_EXECUTES',
  'WIKI_PLAN_GATE',
  'WIKI_PLAN_STALE',
  'WIKI_PLAN_UNCONFIRMED',
  'WIKI_DOC_INVALID',
  'WIKI_MAINTENANCE_RUNNING',
  'WIKI_MAINTENANCE_DAILY_LIMIT',
  'WIKI_MAINTENANCE_WRONG_REPOSITORY',
  'WIKI_SPACE_EXISTS',
] as const;
export type WikiRefusalCode = (typeof WIKI_REFUSAL_CODES)[number];

export const WIKI_LIMITS = {
  titleMaxChars: 120,
  summaryMaxChars: 280,
  topicsMax: 3,
  aliasesMax: 8,
  aliasMaxChars: 80,
  /** A quote is at most this many characters, redacted before it is stored. */
  quoteMaxChars: 300,
  slugMaxChars: 64,
  /** Every text inside `fields`, an anchor or a source. */
  fieldTextMaxChars: 4_000,
  /** Every list inside `fields`, and an entry's anchors and an op's sources. */
  listMaxItems: 20,
  /** Ops that WAIT FOR THE OWNER one request may record, and one session in its whole life. An op
   *  that applies at once counts toward neither: `opsPerChangeset` and the circuit breaker bound it. */
  opsPerTurn: 5,
  opsPerSession: 15,
  /** Ops one changeset may hold, whatever becomes of them. */
  opsPerChangeset: 30,
  /** Pending ops a space may hold; an op that applies at once never counts. */
  pendingOpsPerSpace: 30,
  /** A pending op expires after this many days. */
  pendingExpiryDays: 14,
  searchLimitMax: 10,
  docSearchMax: 20,
  getIdsMax: 10,
} as const;

/**
 * `orbit wiki import` (contract `import`, criterion 1): each file it reads is one `note` source, and a
 * local model's entries from it are proposed with origin `import`, taking effect as the space's review
 * mode says. The note's CHECKs in migration 0316 are the first two numbers.
 */
export const WIKI_IMPORT_RULES = {
  /** A note's text, redacted, is at most this many characters: a longer file is not imported. */
  noteMaxChars: 100_000,
  /** The path a note was read from, at most this many characters. */
  notePathMaxChars: 500,
  /** The entries the model is asked for, at most, from one file. */
  entriesPerNote: 6,
  /** The ops one run of the import proposes at most. */
  opsPerRun: 30,
} as const;

/**
 * `wiki_note` (contract `agentSurface.note`, docs/wiki-memory-claims-design.md section 4): what a session tells the wiki,
 * kept as a `note` and read back as a claim of that session. It is no op, so it takes no place in the review queue.
 */
export const WIKI_NOTE_RULES = {
  /** One claim, in one or two sentences. */
  textMaxChars: 2_000,
  /** The repo-relative paths it may name, and the length of one: they are appended to its text. */
  pathsMax: 10,
  pathMaxChars: 200,
  /** The notes one session may write: a text the space already holds is no new note, and is not counted. */
  perSession: 15,
} as const;

/** Who reads a note, as its answer says (`agentSurface.note.answer`): the server's words, so that they cannot overstate it. */
export const WIKI_NOTE_READ_BY = {
  nextRun: 'the next maintenance run',
  /** A space with maintenance off: nothing reads the session until the owner turns it on. */
  noRun: 'no maintenance run yet: maintenance is off in this space',
  /** A text the space already held from another session or an import: it stays theirs, and this session's run does not read it. */
  elsewhere: "not this session's maintenance run: the space already holds this text from elsewhere",
} as const;

/** A space's and a topic's slug. */
export const WIKI_SLUG_PATTERN = '^[a-z0-9]+(?:-[a-z0-9]+)*$';

// ── The effect policy (design §4.2): what a submitted op does before anyone reviews it. ─────────

/** `appliedUnlessOff`: applied unless the space turned `autoAcceptReinforce` off, then pending. */
export type WikiOpEffect = 'applied' | 'pending' | 'appliedUnlessOff';

const AGENT_ROW: Readonly<Record<WikiOp, WikiOpEffect>> = {
  add: 'pending',
  reinforce: 'appliedUnlessOff',
  amend: 'pending',
  supersede: 'pending',
  retire: 'pending',
  challenge: 'applied',
};

export const WIKI_EFFECT_POLICY: {
  readonly origins: Readonly<Record<WikiChangesetOrigin, Readonly<Record<WikiOp, WikiOpEffect>>>>;
  /** Replaces the origin's row for a tainted op of any origin but owner. */
  readonly tainted: Readonly<Record<WikiOp, WikiOpEffect>>;
} = {
  origins: {
    owner: {
      add: 'applied',
      reinforce: 'applied',
      amend: 'applied',
      supersede: 'applied',
      retire: 'applied',
      challenge: 'applied',
    },
    agent: AGENT_ROW,
    maintenance: AGENT_ROW,
    import: AGENT_ROW,
    watch: AGENT_ROW,
  },
  tainted: {
    add: 'pending',
    reinforce: 'pending',
    amend: 'pending',
    supersede: 'pending',
    retire: 'pending',
    challenge: 'applied',
  },
};

/** Whether an op that passed every check applies at once or waits for the owner. */
export function wikiOpEffect(input: {
  origin: WikiChangesetOrigin;
  op: WikiOp;
  tainted: boolean;
  autoAcceptReinforce: boolean;
}): 'applied' | 'pending' {
  const row =
    input.tainted && input.origin !== 'owner' ? WIKI_EFFECT_POLICY.tainted : WIKI_EFFECT_POLICY.origins[input.origin];
  const effect = row[input.op];
  if (effect === 'appliedUnlessOff') return input.autoAcceptReinforce ? 'applied' : 'pending';
  return effect;
}

// ── Review modes (contract `reviewModes`): which of what waits above the space lets apply at once. ──

/**
 * Manual is the effect policy above and nothing more. Tiered applies an add or an amend at once —
 * `auto` when it is the owner's own words or machine-verified, `unreviewed` otherwise — and
 * Automatic sends every one that passed the checks to its verification, whose verdict decides it
 * ({@link wikiVerdictTrust}). The floors hold in every mode.
 */
export const WIKI_REVIEW_MODES = ['manual', 'tiered', 'automatic'] as const;
export type WikiReviewMode = (typeof WIKI_REVIEW_MODES)[number];

/**
 * What a space whose settings name no review mode is: every space made before review modes existed.
 * A space made since is written with `WIKI_DEFAULT_SPACE_SETTINGS.reviewMode`, so none of the old
 * ones changes behaviour until its owner can see the setting and chooses another.
 */
export const WIKI_UNSET_REVIEW_MODE: WikiReviewMode = 'manual';

/** The numbers the review modes are held to. Decided (criterion 7), not tuned. */
export const WIKI_REVIEW_RULES = {
  /** Tiered: a pitfall is machine-verified when its anchors verified and its sources span this many sessions. */
  pitfallMinSessions: 2,
  /** One in this many ops the review mode applies at once is drawn into Review as a spot check. */
  spotCheckEvery: 10,
  /** The reject rate is read over this many of the latest answered spot checks. */
  spotCheckWindow: 10,
  /** More than this percent of that window rejected sends the space back to Manual. */
  spotCheckMaxRejectPercent: 30,
  /** The circuit breaker: one changeset may change at most this percent of the active entries … */
  breakerMaxChangedPercent: 10,
  /** … once the space holds at least this many. Below it there is no breaker, so an empty space fills. */
  breakerMinActiveEntries: 100,
  /** Automatic: one in this many ops a verdict applies is drawn as a background spot check for maintenance to settle. */
  automaticSpotCheckEvery: 200,
  /** Automatic's fallback: the unsupported rate is read over this many of the latest maintenance add/amend verdicts … */
  verificationWindow: 50,
  /** … and more than this percent of that window unsupported enters a timed extraction cooldown while staying Automatic. */
  verificationMaxUnsupportedPercent: 40,
  /** How long a timed extraction cooldown lasts before auto-probing recovery on the next clean maintenance batch. */
  extractionCooldownHours: 24,
  /** A verdict's reason, redacted, and the id of the model that gave it, at most these many characters. */
  verificationReasonMaxChars: 500,
  verificationModelMaxChars: 200,
  /** How many ops one read of the verification list answers with at most. */
  verificationListMax: 50,
  /** How much of one source's record the verification list hands a verifier. */
  verificationSourceMaxChars: 8_000,
} as const;

/** What a verification can say of an op (contract `reviewModes.verification.verdicts`). */
export const WIKI_VERIFICATION_VERDICTS = ['supported', 'partial', 'unsupported', 'duplicate'] as const;
export type WikiVerificationVerdict = (typeof WIKI_VERIFICATION_VERDICTS)[number];

/**
 * The trust a verdict applies its op with, or null when it applies none: supported is Auto and
 * pushed, partial is Unreviewed — shown, never pushed — and an unsupported or duplicate op is
 * rejected rather than applied (contract `reviewModes.verification.verdicts`).
 */
export function wikiVerdictTrust(verdict: WikiVerificationVerdict): 'auto' | 'unreviewed' | null {
  if (verdict === 'supported') return 'auto';
  if (verdict === 'partial') return 'unreviewed';
  return null;
}

/** What the verifier could read of an op's sources when its verdict was recorded (contract
 *  `reviewModes.verification.evidence`): text that bears on the claim, only what a note says, or none. */
export const WIKI_VERIFICATION_EVIDENCE = ['readable', 'second_hand', 'unreadable'] as const;
export type WikiVerificationEvidence = (typeof WIKI_VERIFICATION_EVIDENCE)[number];

/**
 * Where a source's words came from, strongest first (contract `reviewModes.verification.evidence.classes`,
 * the table docs/wiki-memory-claims-design.md section 6.1 counted with). An op's class is its strongest
 * source's ({@link wikiStrongestEvidenceClass}).
 */
export const WIKI_EVIDENCE_CLASSES = [
  'observed',
  'owner_words',
  'agent_words',
  'no_intent_words',
  'task_text',
  'orbit_or_shell',
  'memory',
] as const;
export type WikiEvidenceClass = (typeof WIKI_EVIDENCE_CLASSES)[number];
/** What happened, or what the owner said: the classes an op is first-hand by. */
export const WIKI_FIRST_HAND_EVIDENCE: readonly WikiEvidenceClass[] = ['observed', 'owner_words'];

/** What a source's record is, as far as its class reads it. */
export type WikiEvidenceRecord =
  | { kind: 'commit' | 'merge_receipt' | 'owner_decision' | 'task' | 'task_comment' | 'note' }
  | { kind: 'event'; eventType: string; toolName: string | null; command: string | null }
  | { kind: 'tool_call'; toolName: string | null; command: string | null }
  | {
      kind: 'turn';
      /** `isOwnerTurn`: a message or a steer the user door filed with a routing intent. */
      ownerWords: boolean;
      turnKind: string;
      clientTurnId: string;
      /** `isOrbitAuthoredTurn`: the control plane wrote it. */
      orbitAuthored: boolean;
      senderSessionId: string | null;
      /** The session the turn belongs to: what its opening prompt is. */
      sessionTaskId: string | null;
      sessionParentId: string | null;
    }
  | { kind: 'approval'; /** `isOwnerAnswer`: an AskUserQuestion a person answered. */ ownerWords: boolean };

/** The tools that write a file: what they hold is what the agent wrote, not what happened. */
const WIKI_FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'ApplyPatch']);
/** `wiki_search` and `wiki_get` as each engine files them: `mcp__orbit__wiki_get`, Codex's `orbit__wiki_get`, a bare `wiki_get`. */
const WIKI_READ_TOOL = /(?:^|_)wiki_(?:search|get|read)$/u;
/** The same reads through the CLI, wherever a shell command runs them: `orbit wiki get`, `'/usr/local/bin/orbit' wiki search`. */
const WIKI_READ_COMMAND = /(?:^|[\s;&|(`'"/])orbit['"]?\s+wiki\s+(?:search|get|read)(?![\w-])/u;

/**
 * Is this call a read of the wiki itself? What the wiki said is no evidence of what it says: it stays
 * out of a dossier (contract `maintenance.dossier.wikiReads`) and is not observed.
 */
export function wikiCallReadsWiki(toolName: string | null | undefined, command: string | null | undefined): boolean {
  return WIKI_READ_TOOL.test(toolName ?? '') || WIKI_READ_COMMAND.test(command ?? '');
}

/** `wiki_note` as each engine files it, and the same call through the CLI, wherever a shell command runs it. */
const WIKI_NOTE_TOOL = /(?:^|_)wiki_note$/u;
const WIKI_NOTE_COMMAND = /(?:^|[\s;&|(`'"/])orbit['"]?\s+wiki\s+note(?![\w-])/u;

/**
 * Is this call a session filing a note for the wiki? The note is a claim, and a record of filing it says the same words:
 * it stays out of a dossier (contract `maintenance.dossier.noteCalls`) and is not observed, so that a note cannot come
 * back as a source of itself.
 */
export function wikiCallWritesNote(toolName: string | null | undefined, command: string | null | undefined): boolean {
  return WIKI_NOTE_TOOL.test(toolName ?? '') || WIKI_NOTE_COMMAND.test(command ?? '');
}

/** `wiki_propose` and `wiki_draft` as each engine files them, and the same calls through the CLI. */
const WIKI_DRAFT_TOOL = /(?:^|_)wiki_(?:propose|draft)$/u;
const WIKI_DRAFT_COMMAND = /(?:^|[\s;&|(`'"/])orbit['"]?\s+wiki\s+(?:propose|draft)(?![\w-])/u;

/**
 * Is this call, made in a wiki chat, one that drafts (contract `chat.dossier`)? In a chat every `wiki_propose` op and
 * every `wiki_draft` is a draft the owner may discard, so a dossier leaves the call out: a discarded card must not come
 * back through the next maintenance run. A `wiki_note` — with `corrects` or without — is out of every dossier already
 * (`wikiCallWritesNote`). Asked only of a chat's calls: anywhere else a proposal is what it always was.
 */
export function wikiCallDraftsInChat(toolName: string | null | undefined, command: string | null | undefined): boolean {
  return WIKI_DRAFT_TOOL.test(toolName ?? '') || WIKI_DRAFT_COMMAND.test(command ?? '');
}

/**
 * The tools whose input is what the agent typed: a record of calling one shows what it said, not what happened. The list
 * fixed before the second claims replay read anything (docs/wiki-memory-claims-design.md section 6.2), by the name a
 * tool has without what its engine files it under ({@link WIKI_TOOL_FILED_UNDER}).
 */
const WIKI_AGENT_INPUT_TOOLS: ReadonlySet<string> = new Set([
  'project_send', 'task_comment', 'session_send', 'session_reply', 'session_create', 'task_create', 'task_create_batch',
  'task_update', 'task_evidence_submit', 'wiki_propose', 'notify', 'SendMessage', 'Agent', 'Task',
]);
/** What an engine files a tool under: `mcp__orbit__task_comment`, Codex's `orbit__task_comment`. */
const WIKI_TOOL_FILED_UNDER = /^(?:mcp__.+?__|orbit__)/u;

/** A tool call that shows what happened: not the agent's own writing or input, and not the wiki reading itself back. */
function wikiCallObserves(toolName: string, command: string | null): boolean {
  return !WIKI_FILE_WRITE_TOOLS.has(toolName)
    && !WIKI_AGENT_INPUT_TOOLS.has(toolName.replace(WIKI_TOOL_FILED_UNDER, ''))
    && !wikiCallReadsWiki(toolName, command)
    && !wikiCallWritesNote(toolName, command);
}

/** The class of one source's record (contract `reviewModes.verification.evidence.classes`). */
export function wikiEvidenceClass(record: WikiEvidenceRecord): WikiEvidenceClass {
  switch (record.kind) {
    case 'commit':
    case 'merge_receipt':
      return 'observed';
    case 'owner_decision':
      return 'owner_words';
    case 'task':
    case 'task_comment':
      return 'task_text';
    case 'note':
      return 'memory';
    case 'tool_call':
      return record.toolName !== null && wikiCallObserves(record.toolName, record.command) ? 'observed' : 'agent_words';
    case 'approval':
      return record.ownerWords ? 'owner_words' : 'no_intent_words';
    case 'event':
      switch (record.eventType) {
        case 'background_task':
        case 'error':
          return 'observed';
        case 'tool_use':
          return record.toolName !== null && wikiCallObserves(record.toolName, record.command) ? 'observed' : 'agent_words';
        case 'tool_result':
          // A result with no call beside it names no tool to hold against it.
          return record.toolName === null || wikiCallObserves(record.toolName, record.command) ? 'observed' : 'agent_words';
        case 'assistant':
        case 'thinking':
          return 'agent_words';
        case 'user':
          return 'no_intent_words';
        default:
          return 'orbit_or_shell';
      }
    case 'turn': {
      if (record.ownerWords) return 'owner_words';
      if (record.senderSessionId !== null) return 'agent_words';
      if (record.clientTurnId.startsWith('initial-')) {
        if (record.sessionTaskId !== null) return 'task_text';
        if (record.sessionParentId !== null) return 'agent_words';
      }
      const spoken = record.turnKind === 'message' || record.turnKind === 'steer';
      return spoken && !record.orbitAuthored ? 'no_intent_words' : 'orbit_or_shell';
    }
  }
}

/** The strongest class among these, or null for none. */
export function wikiStrongestEvidenceClass(classes: readonly WikiEvidenceClass[]): WikiEvidenceClass | null {
  return WIKI_EVIDENCE_CLASSES.find((known) => classes.includes(known)) ?? null;
}

/**
 * The evidence mark of an op, from the classes of the sources its verifier could read (contract
 * `reviewModes.verification.evidence.mark`). A note is what an agent believed, and an entry drawn from it
 * says the same words, so a verdict that read nothing else shows only that the entry copied its note. A
 * source with no text lifts nothing, however strong its class: its words are not what the verdict read.
 */
export function wikiVerificationEvidence(readable: readonly WikiEvidenceClass[]): WikiVerificationEvidence {
  if (readable.length === 0) return 'unreadable';
  return wikiStrongestEvidenceClass(readable) === 'memory' ? 'second_hand' : 'readable';
}

/** How many consecutive characters a record shares with a note before it is repeating the note, not showing it. */
export const WIKI_NOTE_REPEAT_MIN_CHARS = 60;

/** Text as a repeat is compared: markdown marks aside, curly quotes straight, a run of whitespace one space. */
function wikiRepeatPlain(text: string): string {
  return text.replace(/[`*]/gu, '').replace(/[“”„]/gu, '"').replace(/[‘’]/gu, "'").replace(/\s+/gu, ' ');
}

/**
 * Does `text` repeat at least {@link WIKI_NOTE_REPEAT_MIN_CHARS} consecutive characters of the note? A stored tool result
 * can hold a memory file's words with no memory path anywhere near them, and a verifier that reads them there has read
 * the note again (contract `reviewModes.verification.evidence.promptedBy`).
 */
export function wikiRepeatsNote(text: string, note: string): boolean {
  const size = WIKI_NOTE_REPEAT_MIN_CHARS;
  const said = wikiRepeatPlain(note);
  const windows = new Set<string>();
  for (let at = 0; at + size <= said.length; at += 1) windows.add(said.slice(at, at + size));
  if (windows.size === 0) return false;
  const read = wikiRepeatPlain(text);
  for (let at = 0; at + size <= read.length; at += 1) {
    if (windows.has(read.slice(at, at + size))) return true;
  }
  return false;
}

/**
 * Does a source the verifier could read count as first-hand for the note an op came from? Its class says, and what
 * happened only counts if it does not repeat the note. The owner's words do: a note that copies them copies what is
 * first-hand. `note` is null when the write can no longer be read, and nothing can then be held against a source.
 */
export function wikiFirstHandForNote(evidenceClass: WikiEvidenceClass, text: string, note: string | null): boolean {
  if (!WIKI_FIRST_HAND_EVIDENCE.includes(evidenceClass)) return false;
  return evidenceClass !== 'observed' || note === null || !wikiRepeatsNote(text, note);
}

/**
 * What a verdict does to its op once the server has held it to what the verifier could read and to
 * the tainted floor (contract `reviewModes.verification.evidence` and `floors.taintedWaits`): the
 * trust it applies with, or null for a rejection; whether a duplicate's sources are added to the
 * entry it names (the space's autoAcceptReinforce still decides that); and whether the verdict counts
 * toward the fallback's window.
 *
 * A verdict given when no source could be read is no verdict about the claim: supported, partial and
 * unsupported all apply it as unreviewed, a duplicate still adds its sources, and none of them is
 * counted. A verdict that read only a note is a verdict about the note: it is counted, because the model
 * did read text, and its supported is no more than unreviewed. A tainted op is never more than
 * unreviewed, and its duplicate adds nothing — what a session that read the web cites must not change
 * whether an entry already in the space is pushed.
 */
export function wikiVerdictEffect(input: {
  verdict: WikiVerificationVerdict;
  tainted: boolean;
  evidence: WikiVerificationEvidence;
}): { trust: 'auto' | 'unreviewed' | null; reinforce: boolean; counted: boolean } {
  const counted = input.evidence !== 'unreadable';
  if (input.verdict === 'duplicate') return { trust: null, reinforce: !input.tainted, counted };
  if (!counted) return { trust: 'unreviewed', reinforce: false, counted };
  const trust = wikiVerdictTrust(input.verdict);
  const capped = input.tainted || input.evidence === 'second_hand';
  return { trust: capped && trust === 'auto' ? 'unreviewed' : trust, reinforce: false, counted };
}

/** How many days a retired entry remains in `nearNeighbours` as an anti-reingestion counter-example. */
export const WIKI_RETIRED_COUNTER_EXAMPLE_DAYS = 90;

/**
 * POSIX regular expression matching tool names that read the external web or drive a browser
 * (contract `effectPolicy.taintedRule`): built-in web search/fetch tools across engines plus
 * MCP web-search, web-fetch, and browser automation tools (excluding Orbit's internal `file_fetch`,
 * `wiki_search`, `session_search`, and `ToolSearch`).
 */
export const WIKI_WEB_TAINT_TOOL_REGEX =
  '^(?:WebFetch|WebSearch|webSearch|web_search|web_fetch|search_web|fetch_url|read_url_content'
  + '|(?:mcp__[^_][^ ]*__|orbit__)?(?:browser_open|web_search|web_fetch|search_web|fetch_url|read_url_content)'
  + '|mcp__(?:playwright|puppeteer|browser|chrome|chromium|firefox|fetch|firecrawl|tavily|exa|brave|perplexity|duckduckgo|kagi|jina|apify|browserbase|browserless|stagehand|context7)[^ ]*__.*'
  + '|mcp__(?!orbit__)[^ ]*__(?:browser_|web_|fetch$|fetch_|scrape|crawl|navigate|open_url|read_url|search_web).*)$';

const WIKI_WEB_TAINT_TOOL_PATTERN = new RegExp(WIKI_WEB_TAINT_TOOL_REGEX, 'u');

/** Whether calling `toolName` marks a session as web-tainted (`effectPolicy.taintedRule`). */
export function wikiToolTaintsSession(toolName: string): boolean {
  return WIKI_WEB_TAINT_TOOL_PATTERN.test(toolName);
}

/**
 * Admissible grounding for applying a negative op (`retire` or `supersede`) in Automatic mode:
 * readable `origin/main` repository evidence, a landed `merge_receipt`, or verified `owner_words`.
 */
export type WikiNegativeGrounding = 'origin_main' | 'merge_receipt' | 'owner_words';

/**
 * Dedicated verdict gate for negative ops (`retire` and `supersede`; contract
 * `reviewModes.verification.negative`). NEVER reuses {@link wikiVerdictEffect}, which auto-applies
 * `partial` and `unreadable`/`unsupported` add/amend ops as `unreviewed`.
 *
 * Applies ONLY when `verdict === 'supported'`, not `tainted`, `evidence === 'readable'`, and
 * `grounding` is one of `'origin_main' | 'merge_receipt' | 'owner_words'`. Rejects `partial`,
 * `duplicate`, `unsupported`, `unreadable`, `second_hand`, and ungrounded/unmerged worktree claims.
 */
export function wikiNegativeVerdictApplies(input: {
  verdict: WikiVerificationVerdict;
  tainted: boolean;
  evidence: WikiVerificationEvidence;
  grounding: WikiNegativeGrounding | null;
}): { apply: boolean; trust: 'auto' | null; counted: boolean } {
  const counted = input.evidence !== 'unreadable';
  const apply =
    input.verdict === 'supported'
    && !input.tainted
    && input.evidence === 'readable'
    && input.grounding !== null;
  return { apply, trust: apply ? 'auto' : null, counted };
}

/** Why tiered applies an op as `auto`. Anything else it applies is `unreviewed`. */
export type WikiTieredBasis = 'owner_words' | 'machine_verified';

/**
 * Tiered's classification (contract `reviewModes.tiered`).
 *
 * - The owner's own words: a decision or a convention one of whose sources is the owner's message,
 *   steer or AskUserQuestion answer, with its quote verified against that record.
 * - Machine-verified: a recipe whose verify command a maintenance run re-ran green, or a pitfall
 *   whose anchors re-verified and whose sources span `pitfallMinSessions` independent sessions.
 */
export function wikiTieredBasis(input: {
  kind: WikiEntryKind;
  ownerWords: boolean;
  anchorState: WikiAnchorState;
  sessions: number;
  recipeVerified: boolean;
}): WikiTieredBasis | null {
  if ((input.kind === 'decision' || input.kind === 'convention') && input.ownerWords) return 'owner_words';
  if (input.kind === 'recipe' && input.recipeVerified) return 'machine_verified';
  if (input.kind === 'pitfall' && input.anchorState === 'verified' && input.sessions >= WIKI_REVIEW_RULES.pitfallMinSessions) {
    return 'machine_verified';
  }
  return null;
}

/**
 * What the review mode made of an op: the effect, and — when the MODE took it — which mode. Tiered
 * applies what it takes at once, with the trust it names; Automatic sends it to its verification
 * (`verifying`), and the verdict names the trust later ({@link wikiVerdictTrust}).
 */
export interface WikiReviewEffect {
  effect: 'applied' | 'pending' | 'verifying';
  byMode: { mode: 'tiered'; trust: 'auto' | 'unreviewed' } | { mode: 'automatic'; trust: null } | null;
}

/**
 * The effect of an op that passed every check, under the space's review mode.
 *
 * The effect policy decides first, and whatever it applies (the owner's own write, a reinforce, a
 * challenge) is untouched by the mode. What it holds back:
 * - Tiered takes an add, or an amend of a Machine-Tier entry (never instant-applies retire or supersede).
 * - Automatic sends an add, an amend of a Machine-Tier entry, or a non-tainted retire/supersede of a
 *   Machine-Tier entry to its verification (`verifying`), and nothing of it is live until a verdict
 *   decides it ({@link wikiVerdictEffect} for add/amend; {@link wikiNegativeVerdictApplies} for
 *   retire/supersede). A non-tainted amend, retire or supersede of a live Vouched-Tier entry goes there
 *   too (owner, 2026-12-21: in Automatic the agent decides, the owner is not asked).
 *
 * The floors hold in every mode: a tainted op waits for the owner in Manual and Tiered, and in Automatic
 * waits for the owner for retire/supersede and for a verification capped at unreviewed for add/amend; in
 * Manual and Tiered any mutation to a Vouched-Tier entry (`ownerVouched || !machineWritten`) waits for
 * the owner, and in Automatic a tainted one does.
 */
export function wikiReviewEffect(input: {
  mode: WikiReviewMode;
  origin: WikiChangesetOrigin;
  op: WikiOp;
  tainted: boolean;
  autoAcceptReinforce: boolean;
  /** An amend's, retire's, or supersede's target entry: whether the owner vouched for it, whether it is live with machine
   *  trust, and whether it is live at all (an active entry that is not a principle; absent, it is not). */
  target: { ownerVouched: boolean; machineWritten: boolean; live?: boolean } | null;
  /** Tiered's classification of what the op leaves ({@link wikiTieredBasis}). */
  basis: WikiTieredBasis | null;
}): WikiReviewEffect {
  const effect = wikiOpEffect(input);
  if (effect === 'applied' || input.mode === 'manual') return { effect, byMode: null };
  const held: WikiReviewEffect = { effect: 'pending', byMode: null };
  if (input.tainted && input.mode !== 'automatic') return held;
  const machineTarget = input.target !== null && !input.target.ownerVouched && input.target.machineWritten;
  // What Automatic may change: a Machine-Tier entry, or — not on a tainted op's word — any live one.
  const automaticTarget = machineTarget || (!input.tainted && input.target?.live === true);
  if (input.op === 'retire' || input.op === 'supersede') {
    if (input.mode !== 'automatic' || input.tainted || !automaticTarget) return held;
    return { effect: 'verifying', byMode: { mode: 'automatic', trust: null } };
  }
  if (input.op !== 'add' && input.op !== 'amend') return held;
  if (input.op === 'amend' && !(input.mode === 'automatic' ? automaticTarget : machineTarget)) return held;
  if (input.mode === 'automatic') return { effect: 'verifying', byMode: { mode: 'automatic', trust: null } };
  return { effect: 'applied', byMode: { mode: 'tiered', trust: input.basis !== null ? 'auto' : 'unreviewed' } };
}

// ── Field schemas: the language `KIND_SPECS` and the contract's `kinds` are both written in. ─────

/**
 * One field. `text` is a non-blank string of at most `fieldTextMaxChars` characters (matching
 * `pattern` when there is one); a list holds at most `listMaxItems`; `atLeastOneOf` asks that one
 * of the named fields hold a non-empty list or a text.
 */
export type WikiFieldSchema =
  | { readonly type: 'text'; readonly required: boolean; readonly pattern?: string }
  | { readonly type: 'textList'; readonly required: boolean; readonly minItems?: number }
  | { readonly type: 'date'; readonly required: boolean }
  | { readonly type: 'integer'; readonly required: boolean; readonly min?: number; readonly max?: number }
  | {
      readonly type: 'object';
      readonly required: boolean;
      readonly fields: WikiFieldSchemas;
      readonly atLeastOneOf?: readonly string[];
    }
  | { readonly type: 'objectList'; readonly required: boolean; readonly minItems?: number; readonly fields: WikiFieldSchemas };

export interface WikiFieldSchemas {
  readonly [name: string]: WikiFieldSchema;
}

/** One failed field, named by its path: `fields.alternatives[0].whyRejected`, `anchors[2].sha`. */
export interface WikiFieldError {
  path: string;
  message: string;
}

/** Whether an entry of the kind reaches the push: every one that is eligible, by relevance, or never. */
export type WikiPushRule = 'always' | 'relevance' | 'never';

export interface WikiKindSpec<K extends WikiKind = WikiKind> {
  readonly kind: K;
  readonly fields: WikiFieldSchemas;
  /** Ops only the owner may submit for this kind; anyone else is refused `WIKI_KIND_OWNER_ONLY`. */
  readonly ownerOnlyOps: readonly WikiOp[];
  /** false: an entry of this kind is only ever superseded (an amend is refused `WIKI_SCHEMA`). */
  readonly amendable: boolean;
  readonly push: WikiPushRule;
  /** The entry's `fields` checked against this kind's schema. Paths start at `path`. */
  validate(fields: unknown, path?: string): WikiFieldError[];
}

export interface WikiPrincipleFields {
  statement: string;
  rationale: string;
}
export interface WikiConventionFields {
  rule: string;
  /** Path globs the rule holds for. */
  scope: string[];
  exceptions?: string;
}
export interface WikiDecisionFields {
  context: string;
  decision: string;
  alternatives: { option: string; whyRejected: string }[];
  consequences: string;
  /** ISO 8601 date. */
  decidedAt: string;
}
export interface WikiPitfallFields {
  trigger: { paths: string[]; commands: string[]; errorSignature?: string };
  symptom: string;
  cause: string;
  fix: string;
  detector?: string;
}
export interface WikiRecipeFields {
  steps: string[];
  verify: { command: string; expectedExit: number };
}
export interface WikiConceptFields {
  definition: string;
  boundaries: string;
  notToConfuseWith?: string;
}
export interface WikiKindFields {
  principle: WikiPrincipleFields;
  convention: WikiConventionFields;
  decision: WikiDecisionFields;
  pitfall: WikiPitfallFields;
  recipe: WikiRecipeFields;
  concept: WikiConceptFields;
}

function kindSpec<K extends WikiKind>(
  kind: K,
  fields: WikiFieldSchemas,
  rules: { ownerOnlyOps: readonly WikiOp[]; amendable: boolean; push: WikiPushRule },
): WikiKindSpec<K> {
  return {
    kind,
    fields,
    ...rules,
    validate(value: unknown, path = 'fields') {
      const errors: WikiFieldError[] = [];
      checkObject(fields, undefined, value, path, errors);
      return errors;
    },
  };
}

/** Every phase-1 kind: its fields, who may write it, and how it reaches the push. */
export const KIND_SPECS: { readonly [K in WikiKind]: WikiKindSpec<K> } = {
  principle: kindSpec(
    'principle',
    {
      statement: { type: 'text', required: true },
      rationale: { type: 'text', required: true },
    },
    { ownerOnlyOps: ['add', 'amend', 'supersede'], amendable: true, push: 'always' },
  ),
  convention: kindSpec(
    'convention',
    {
      rule: { type: 'text', required: true },
      scope: { type: 'textList', required: true, minItems: 1 },
      exceptions: { type: 'text', required: false },
    },
    { ownerOnlyOps: [], amendable: true, push: 'always' },
  ),
  decision: kindSpec(
    'decision',
    {
      context: { type: 'text', required: true },
      decision: { type: 'text', required: true },
      alternatives: {
        type: 'objectList',
        required: true,
        minItems: 1,
        fields: {
          option: { type: 'text', required: true },
          whyRejected: { type: 'text', required: true },
        },
      },
      consequences: { type: 'text', required: true },
      decidedAt: { type: 'date', required: true },
    },
    { ownerOnlyOps: [], amendable: false, push: 'relevance' },
  ),
  pitfall: kindSpec(
    'pitfall',
    {
      trigger: {
        type: 'object',
        required: true,
        atLeastOneOf: ['paths', 'commands', 'errorSignature'],
        fields: {
          paths: { type: 'textList', required: true },
          commands: { type: 'textList', required: true },
          errorSignature: { type: 'text', required: false },
        },
      },
      symptom: { type: 'text', required: true },
      cause: { type: 'text', required: true },
      fix: { type: 'text', required: true },
      detector: { type: 'text', required: false },
    },
    { ownerOnlyOps: [], amendable: true, push: 'relevance' },
  ),
  recipe: kindSpec(
    'recipe',
    {
      steps: { type: 'textList', required: true, minItems: 1 },
      verify: {
        type: 'object',
        required: true,
        fields: {
          command: { type: 'text', required: true },
          expectedExit: { type: 'integer', required: true, min: 0, max: 255 },
        },
      },
    },
    { ownerOnlyOps: [], amendable: true, push: 'relevance' },
  ),
  concept: kindSpec(
    'concept',
    {
      definition: { type: 'text', required: true },
      boundaries: { type: 'text', required: true },
      notToConfuseWith: { type: 'text', required: false },
    },
    { ownerOnlyOps: [], amendable: true, push: 'never' },
  ),
};

/** Each anchor type's own keys (beside `type`), and the states a check of it can report. */
export const WIKI_ANCHOR_SPECS: {
  readonly [T in WikiAnchorType]: { readonly fields: WikiFieldSchemas; readonly states: readonly WikiAnchorState[] };
} = {
  path: {
    fields: { path: { type: 'text', required: true } },
    states: ['verified', 'missing'],
  },
  symbol: {
    fields: {
      path: { type: 'text', required: true },
      symbol: { type: 'text', required: true },
      regionSha256: { type: 'text', required: false, pattern: '^[0-9a-f]{64}$' },
    },
    states: ['verified', 'changed', 'missing'],
  },
  commit: {
    fields: { sha: { type: 'text', required: true, pattern: '^[0-9a-f]{40}$' } },
    states: ['verified', 'missing'],
  },
  criterion: {
    fields: {
      criterionId: { type: 'text', required: true },
      semanticHash: { type: 'text', required: false, pattern: '^[0-9a-f]{64}$' },
    },
    states: ['verified', 'changed'],
  },
  merge_evidence: {
    fields: { contentHash: { type: 'text', required: true, pattern: '^[0-9a-f]{64}$' } },
    states: ['verified', 'missing'],
  },
  command: {
    fields: {
      command: { type: 'text', required: true },
      expectedExit: { type: 'integer', required: true, min: 0, max: 255 },
    },
    states: ['verified', 'changed'],
  },
  record: {
    fields: { ref: { type: 'text', required: true, pattern: '^orbit-(task|session|project|list):[0-9A-Za-z-]+$' } },
    states: ['verified', 'missing'],
  },
};

// ── Wire types ─────────────────────────────────────────────────────────────────────────────────

/**
 * An anchor as a proposer writes it. A code anchor (path, symbol, commit) may carry `deferred: true`: it was learned
 * when no code could be read and has been held to no tree yet (contract `anchorRules.deferred`); its first check drops it.
 */
export type WikiAnchorInput =
  | { type: 'path'; path: string; deferred?: true }
  | { type: 'symbol'; path: string; symbol: string; regionSha256?: string; deferred?: true }
  | { type: 'commit'; sha: string; deferred?: true }
  | { type: 'criterion'; criterionId: string; semanticHash?: string }
  | { type: 'merge_evidence'; contentHash: string }
  | { type: 'command'; command: string; expectedExit: number }
  | { type: 'record'; ref: string };

/** An anchor as the server keeps it: what was proposed, and its last check. A proposer never sends `check`. */
export type WikiAnchor = WikiAnchorInput & {
  check?: WikiAnchorCheck;
};

/**
 * An anchor's last check, as the server keeps it beside the anchor (contract `anchorRules.verify.check`).
 * A symbol the check found carries the hash of its region then, and the hash it is held to: its own
 * `regionSha256`, or — for a symbol anchor that names none — the region its first check found.
 */
export interface WikiAnchorCheck {
  state: WikiAnchorState;
  /** The commit it was checked on — or, with `source: 'folder'`, the folder's tree hash. */
  ref: string | null;
  at: string | null;
  regionSha256?: string;
  baselineSha256?: string;
  /** Checked on a folder that is not a git checkout (docs/wiki-repo-tiers-design.md §5.1); absent on git. */
  source?: 'folder';
}

/** A source as a proposer cites it. `{ kind: 'turn', session: 'self' }` is the calling session. */
export interface WikiSourceInput {
  kind: WikiSourceKind;
  ref?: string;
  session?: 'self';
  seq?: number;
  locator?: Record<string, unknown>;
  quote?: string;
}

/** A source as stored, on the revision it supports. `quote` is NULL once the record it cites is deleted. */
export interface WikiSource {
  id: string;
  kind: WikiSourceKind;
  ref: string;
  locator: Record<string, unknown>;
  quote: string | null;
  quoteVerified: boolean;
  state: WikiSourceState;
  tainted: boolean;
  createdAt: string;
}

/** What an add or a supersede proposes: a whole entry of one kind. */
export type WikiEntryDraft = {
  [K in WikiKind]: {
    kind: K;
    title: string;
    summary: string;
    fields: WikiKindFields[K];
    topics?: string[];
    aliases?: string[];
    anchors?: WikiAnchorInput[];
  };
}[WikiKind];

/** What an amend (or the owner's edit in Review) changes: each key given replaces that key whole,
 *  each key omitted carries over. The kind never changes. */
export interface WikiEntryChanges {
  title?: string;
  summary?: string;
  fields?: WikiKindFields[WikiKind];
  topics?: string[];
  aliases?: string[];
  anchors?: WikiAnchorInput[];
}

export type WikiOpInput =
  | { op: 'add'; entry: WikiEntryDraft; sources?: WikiSourceInput[] }
  | { op: 'reinforce'; entryId: string; sources: WikiSourceInput[] }
  | {
      op: 'amend';
      entryId: string;
      baseRevision: number;
      changes: WikiEntryChanges;
      sources?: WikiSourceInput[];
      /** The pending challenge of this entry this amend answers (contract `reviewModes.challenge`): when the
       *  amend takes effect, that challenge is closed `edited` and its `challenged` flag recomputed. */
      answersChallenge?: string;
    }
  | { op: 'supersede'; entryId: string; baseRevision: number; entry: WikiEntryDraft; sources?: WikiSourceInput[] }
  | { op: 'retire'; entryId: string; baseRevision: number; reason: string; sources?: WikiSourceInput[] }
  | { op: 'challenge'; entryId: string; reason: string; sources?: WikiSourceInput[] };

/** `wiki_propose`'s arguments, and the body of `POST /api/runner/wiki/changesets`. */
export interface WikiProposeRequest {
  ops: WikiOpInput[];
  rationale: string;
  /** The owner's: the same key with the same request replays the recorded answer; with another
   *  request it is refused `WIKI_IDEMPOTENCY_KEY_REUSED`. */
  idempotencyKey: string;
  /** Check every op and answer as the request would, recording nothing. */
  dryRun?: boolean;
}

export interface WikiRefusal {
  code: WikiRefusalCode;
  message: string;
  /** `WIKI_SCHEMA`: every field that failed; `WIKI_SOURCE_UNRESOLVED`: the source that resolved to nothing;
   *  `WIKI_PLAN_GATE`: everything the plan's gate found, each also naming its check (`WikiPlanGateError`);
   *  `WIKI_DOC_INVALID`: everything wrong with a document write. */
  errors?: WikiFieldError[];
}

/** A near neighbour of a proposed entry. A rejected or recently retired one says why. */
export interface WikiSimilar {
  id: string;
  kind: WikiEntryKind;
  title: string;
  status: WikiEntryStatus;
  trust: WikiTrust;
  score: number;
  rejectedReason?: WikiRejectReason;
  /** A verification rejected it: the verifier's own reason, beside the closed-set one above. */
  rejectedBecause?: string;
  /** A retired neighbour from the last 90 days: its retirement rationale, as an anti-reingestion counter-example. */
  retiredReason?: string;
}

/** One op's answer, by its 0-based position in `ops`. A dry run records nothing, so its ids are null. */
export type WikiOpOutcome =
  | {
      seq: number;
      status: 'pending';
      opId: string | null;
      entryId: string | null;
      similar?: WikiSimilar[];
      /** Set when an Automatic space's verification, not the owner, decides it (contract
       *  `reviewModes.verification.waits`). Absent, the op waits for the owner. */
      waitsFor?: 'verification';
    }
  | {
      seq: number;
      status: 'applied';
      opId: string | null;
      entryId: string | null;
      revision: number | null;
      similar?: WikiSimilar[];
    }
  | {
      seq: number;
      status: 'conflict';
      entryId: string;
      baseRevision: number;
      currentRevision: number;
      current: WikiEntryChanges;
      diff: string;
    }
  | { seq: number; status: 'refused'; reasons: WikiRefusal[] };

/**
 * The circuit breaker's reading as a request begins (contract `refusalRules.dryRun`): the active entries it is
 * counted against — a changeset's, or for a maintenance run's changeset the run's (`maintenance.job.breaker`) —
 * the entries already changed through the review mode, and how many more distinct entries the mode may change
 * before an op is refused. `remaining` is null where no op is held to the breaker: in a Manual space, for the
 * owner's own write, and in a space holding fewer than `breakerMinActiveEntries` active entries.
 */
export interface WikiBreakerReading {
  scope: 'changeset' | 'run';
  activeAtStart: number;
  changed: number;
  remaining: number | null;
}

export const WIKI_PRIVATE_SOURCE_NOTICE =
  'This comes from a private session. Once accepted, it is visible to everyone in the team.';

export interface WikiProposeResult {
  /** Null when nothing was recorded: a dry run, or every op refused. */
  changesetId: string | null;
  /** The recorded answer to an earlier request under the same idempotency key. */
  replayed: boolean;
  ops: WikiOpOutcome[];
  /** A dry run's: the breaker as the request found it, before any of its ops. */
  breaker?: WikiBreakerReading;
  /** WIKI_PRIVATE_SOURCE_NOTICE, when the proposing session is private in a team. */
  notice?: string;
}

/** `wiki_search` returns entries, and nothing else (contract `agentSurface.toolSpecs.wiki_search`
 *  `hit`: id, kind, title, summary, trust, anchorState, match, score, and how old the entry is). A
 *  session is bound to one space, so a hit there needs nothing about where it lives — and a search
 *  that quietly grew the whole entry back onto every hit is the RAG collapse `wiki-retrieval.ts`
 *  refuses on purpose. */
export interface WikiSearchHit {
  id: string;
  kind: WikiEntryKind;
  title: string;
  summary: string;
  trust: WikiTrust;
  anchorState: WikiAnchorState;
  match: WikiSearchMatch[];
  score: number;
  // How old what the entry says is, so the reader can judge it (contract `age`): a verified anchor
  // was found as recorded, which says nothing about whether the entry still holds.
  /** When the lineage was recorded, which no amend moves (`WikiEntry.recordedAt`). */
  recordedAt: string;
  /** When its current revision was written. Null only for an entry deleted while the search read it. */
  changedAt: string | null;
  /** The commit its anchors were last checked at, and when; both null until a check. */
  anchorCheckedRef: string | null;
  anchorCheckedAt: string | null;
  /** True when an open challenge exists against this entry. */
  challenged?: boolean;
  /** Reason from the open challenge op when challenged is true. */
  challengeReason?: string;
}

/**
 * The extra fields a caller can ASK a hit for (`GET /wiki/search?include=…`, the API's own
 * `?include=` convention — `getSpaceView`'s `usage`, `getEntry`'s `sources,history,exposure`).
 *
 * For the one caller that OPENS what it finds: the owner's ⌘K. An entry's page is
 * `/wiki/<space>/e/<id>` — a space AND an id, while the id alone names no page — and the row under
 * the title says which topic it is filed under. Neither is part of a hit's answer, which is why they
 * arrive only when named. (The last anchor check, `anchorCheckedRef`, was a third until every hit
 * carried it.)
 */
export interface WikiSearchRowAdditions {
  /** The space the entry is filed in, whose slug its page is reached under. */
  spaceSlug?: string;
  /** The entry's topic slugs, as the Wiki's own pages spell them. */
  topics?: string[];
}

export type WikiSearchRow = WikiSearchHit & WikiSearchRowAdditions;

/** A written section of a document that answers a search (contract `docs.reads.search`). Its page is
 *  `/wiki/<spaceSlug>/d/<docSlug>#sec-<sectionKey>`. */
export interface WikiDocSearchHit {
  spaceSlug: string;
  docSlug: string;
  docTitle: string;
  sectionKey: string;
  sectionTitle: string;
  /** The sentence that says the most of the query, cut around the match; null when only titles matched. */
  snippet: string | null;
}

/** What `GET /wiki/search?include=docs` adds beside `hits`. */
export interface WikiDocSearch {
  /** False when the documents were not looked at: a path, or a query too short for them. */
  searched: boolean;
  /** Every section that matched, of which `hits` carries the first `limits.docSearchMax`. */
  total: number;
  /** The words matched on, in lower case: a client that cannot split a Chinese query itself marks these. */
  words: string[];
  hits: WikiDocSearchHit[];
}

/** One row of Wiki settings' Workspaces card, or of what `Add workspace…` offers (contract `space.workspaces`). */
export interface WikiSpaceWorkspaceRow {
  id: string;
  name: string;
  /** The machine it is on, as the app names it; null for a workspace no runner holds. */
  runner: string | null;
  inWiki: boolean;
}

/** `GET /api/wiki/spaces/:id/workspaces`: who is on the card, and who can be added to it. */
export interface WikiSpaceWorkspaces {
  workspaces: WikiSpaceWorkspaceRow[];
  addable: WikiSpaceWorkspaceRow[];
}

/** How long a wiki stays in Trash before it is deleted for good (contract `space.trash`, owner 2026-11-07). */
export const WIKI_TRASH_RETENTION_DAYS = 365;

/** One wiki in Trash, as `GET /api/wiki/trash` lists it (contract `space.trash.list`). */
export interface WikiTrashRow {
  id: string;
  /** The slug and the repository it had, which a restore gives back. */
  slug: string;
  title: string;
  repoUrlNorm: string | null;
  /** When it was moved to Trash, and when it is deleted for good. */
  deletedAt: string;
  purgeAt: string;
  /** Its active entries. */
  entries: number;
}

/** `GET /api/wiki/trash`: the owner's wikis in Trash, the newest move first. */
export interface WikiTrash {
  spaces: WikiTrashRow[];
}

export interface WikiSpaceSettings {
  push: boolean;
  autoAcceptReinforce: boolean;
  /** The owner's, on the owner channel only. A space the spot checks sent back is `manual` again,
   *  and an Automatic one its verification sent back is `tiered`. */
  reviewMode: WikiReviewMode;
  /** Server-written: when the mode last changed, and who changed it. Absent until it first does. */
  reviewModeChangedAt?: string;
  reviewModeChangedBy?: 'owner' | 'spot_checks' | 'verification';
  /** Server-written: timed maintenance extraction cooldown while staying in Automatic (`reviewModes.verification.fallback`). */
  extractionCooldownUntil?: string | null;
  extractionCooldownStartedAt?: string | null;
  extractionCooldownClearedAt?: string | null;
  /** The space's Wiki maintenance run (contract `space.settings.maintenance`): off by default. */
  maintenance: WikiMaintenanceSettings;
  /**
   * Where the space's wiki chats run (contract `space.settings.chat`): the workspace the owner chose at the first
   * chat, remembered, or null until they choose. Only an eligible one is stored; one that stops being eligible is
   * kept and not used, and the panel asks again.
   */
  chat: { workspaceId: string | null };
}

/**
 * The Wiki maintenance run of a space (design §8.2, contract `space.settings.maintenance`). The
 * owner's alone, on the owner channel only, like the review mode.
 */
export type WikiMaintenanceSettings = {
  /** Off until the owner turns it on: in a space that is off, no fact starts a maintenance task. */
  enabled: boolean;
  /** The workspace the maintenance task runs in, which decides the runner. Required to turn it on. */
  workspaceId: string | null;
  /** The provider the run is pinned to, with no fallback. */
  provider: string;
  /** How many maintenance tasks the space may make in one UTC day, within {@link WIKI_MAINTENANCE_DAILY_RUN_LIMIT}. */
  dailyRunLimit: number;
  /** How many days back the cursor starts when maintenance is turned on and the cursor has no position
   *  yet, within {@link WIKI_MAINTENANCE_LOOKBACK_DAYS}: 0 reads only what settles from then on, and
   *  null reads from the earliest fact. Written once, as the start; it never moves a cursor that has a
   *  position (contract `maintenance.cursor.start`). */
  lookbackDays: number | null;
  /** Server-written, never taken from a request: the space's hidden «Wiki maintenance» task list,
   *  made the first time maintenance is turned on and kept when it is turned off. A maintenance
   *  session is a session whose task is in it. */
  listId: string | null;
  /**
   * Whether extraction keeps a rule of the Orbit platform itself (its tools, hooks, landing, evidence). Present only as
   * `'off_topic'`, which a space that is not Orbit's carries: extraction drops such an item and counts it. Unset
   * keeps it, so a space made before this key behaves as it did. Written at creation and by the operator's
   * `ops:wiki-platform-knowledge`; no client shows or sets it.
   */
  platformKnowledge?: 'off_topic';
};

/** The bounds of `dailyRunLimit` (contract `space.settings.maintenance.bounds.dailyRunLimit`). */
export const WIKI_MAINTENANCE_DAILY_RUN_LIMIT = { min: 1, max: 48 } as const;

/** The bounds of `lookbackDays` (contract `space.settings.maintenance.bounds.lookbackDays`). */
export const WIKI_MAINTENANCE_LOOKBACK_DAYS = { min: 0, max: 365 } as const;

export const WIKI_DEFAULT_MAINTENANCE_SETTINGS: Readonly<WikiMaintenanceSettings> = {
  enabled: false,
  workspaceId: null,
  provider: 'local-vllm',
  dailyRunLimit: 8,
  lookbackDays: 14,
  listId: null,
};

/** Stored maintenance settings as they read: every absent or malformed key its default. */
export function wikiMaintenanceSettings(stored: unknown): WikiMaintenanceSettings {
  const raw = (stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) as Record<string, unknown>;
  const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
  const limit = raw.dailyRunLimit;
  const lookback = raw.lookbackDays;
  return {
    ...(raw.platformKnowledge === 'off_topic' ? { platformKnowledge: 'off_topic' as const } : {}),
    enabled: raw.enabled === true,
    workspaceId: text(raw.workspaceId),
    provider: text(raw.provider) ?? WIKI_DEFAULT_MAINTENANCE_SETTINGS.provider,
    dailyRunLimit: typeof limit === 'number' && Number.isInteger(limit)
      && limit >= WIKI_MAINTENANCE_DAILY_RUN_LIMIT.min && limit <= WIKI_MAINTENANCE_DAILY_RUN_LIMIT.max
      ? limit
      : WIKI_DEFAULT_MAINTENANCE_SETTINGS.dailyRunLimit,
    // Null is a choice — all of history — and is kept; an absent key is not one, and reads as the default.
    lookbackDays: lookback === null
      ? null
      : typeof lookback === 'number' && Number.isInteger(lookback)
        && lookback >= WIKI_MAINTENANCE_LOOKBACK_DAYS.min && lookback <= WIKI_MAINTENANCE_LOOKBACK_DAYS.max
        ? lookback
        : WIKI_DEFAULT_MAINTENANCE_SETTINGS.lookbackDays,
    listId: text(raw.listId),
  };
}

/** What a space is created with. A stored space whose settings lack `reviewMode` reads as
 *  {@link WIKI_UNSET_REVIEW_MODE} instead — see {@link wikiSpaceSettings}. */
export const WIKI_DEFAULT_SPACE_SETTINGS: Readonly<WikiSpaceSettings> = {
  push: true,
  autoAcceptReinforce: true,
  reviewMode: 'automatic',
  maintenance: WIKI_DEFAULT_MAINTENANCE_SETTINGS,
  chat: { workspaceId: null },
};

/** A stored space's settings as they read: every absent key its default, and an absent or unknown
 *  review mode the one a space had before review modes existed. */
export function wikiSpaceSettings(stored: unknown): WikiSpaceSettings {
  const { automaticSpotChecks: _legacySpotChecks, ...raw } = (
    stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  ) as Partial<WikiSpaceSettings> & { automaticSpotChecks?: unknown };
  const reviewMode = (WIKI_REVIEW_MODES as readonly unknown[]).includes(raw.reviewMode) ? raw.reviewMode! : WIKI_UNSET_REVIEW_MODE;
  const chatWorkspace = (raw.chat as { workspaceId?: unknown } | undefined)?.workspaceId;
  return {
    ...WIKI_DEFAULT_SPACE_SETTINGS,
    ...raw,
    reviewMode,
    maintenance: wikiMaintenanceSettings(raw.maintenance),
    chat: { workspaceId: typeof chatWorkspace === 'string' && chatWorkspace !== '' ? chatWorkspace : null },
  };
}

// ── Wiki maintenance: the dossier and the cursor (contract `maintenance`, criterion 2) ──────────

/**
 * The numbers the dossier and the cursor run by (contract `maintenance.rules`). The token budget is
 * the demo's: 8k a session recalled more than 16k did.
 */
export const WIKI_MAINTENANCE_RULES = {
  /** A session's dossier, estimated with {@link wikiEstimateTokens}, never passes this. */
  dossierMaxTokens: 8_000,
  /** Sessions a dossier page carries when the caller names no limit, and the most it may name. */
  pageSessionsDefault: 20,
  pageSessionsMax: 50,
  /** How long a fact is left to commit before a page may hand it out. */
  settleGraceSeconds: 120,
  /** A tool error signature is a cluster once this many sessions of the space share it… */
  errorClusterMinSessions: 3,
  /** …counting the sessions that came to rest in this many days. */
  errorClusterLookbackDays: 14,
  /** Tasks of one project (or list) that share a title template make it a batch project. */
  batchTemplateMinTasks: 20,
  /** A settled task's agent comments, the newest this many, are what its dossier carries. */
  commentTail: 3,
  /** The two conditions a maintenance task is due on (criterion 3 reads them): this many sessions
   *  with a fact after the watermark… */
  backlogThreshold: 20,
  /** …or a fact after it older than this, when a new fact arrives. */
  maxPendingAgeHours: 24,
} as const;

/** The committed facts each of which adds one to a space's backlog (contract `maintenance.cursor.factKinds`). */
export const WIKI_CURSOR_FACT_KINDS = [
  'session_settled',
  'task_terminal',
  'approval_answered',
  'merge_receipt',
  'criterion_revised',
] as const;
export type WikiCursorFactKind = (typeof WIKI_CURSOR_FACT_KINDS)[number];

/** How a maintenance run ended, as `orbit wiki cursor advance` reports it. Only `succeeded` moves the cursor. */
export const WIKI_CURSOR_OUTCOMES = ['succeeded', 'failed', 'truncated'] as const;
export type WikiCursorOutcome = (typeof WIKI_CURSOR_OUTCOMES)[number];

/**
 * Tokens a text is counted as: ASCII characters at 3.4 a token, every other character at 1.25, plus
 * one. The demo's estimate (`pack.py`), kept because the 8k budget was measured with it.
 */
export function wikiEstimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    if (ch.codePointAt(0)! < 128) ascii += 1;
    else other += 1;
  }
  return Math.floor(ascii / 3.4 + other / 1.25) + 1;
}

/**
 * Where one line's words are in its record (criterion 2, revision 2; contract `maintenance.dossier.spans`):
 * `[start, end)` in code points of the record's text — the text a quote of it is checked against, redacted —
 * and the words found there.
 */
export interface WikiDossierSpan {
  start: number;
  end: number;
  /** The record's redacted text from `start` to `end`, verbatim. Handed out, never stored. */
  text: string;
}

/** One line's first-hand record: what a proposal made from the dossier cites (contract `sourceKinds`). */
export interface WikiDossierSource {
  /** The line's short name in the dossier text, `L1`, `L2`, … */
  ref: string;
  kind: WikiSourceKind;
  id: string;
  /**
   * The pieces of the record the line was made from, in order. A line copied whole is one span; a line the
   * dossier compressed — a tool call to its command and its result's first and last line, a message cut short, a
   * thought to its signal sentences — has a span for each piece of its record it kept.
   */
  spans: WikiDossierSpan[];
}

/**
 * One session's dossier. Its text is never stored: only `sources` — each span's position, never its words — and
 * `hash` are (wiki_dossier).
 */
export interface WikiDossier {
  sessionId: string;
  taskId: string | null;
  title: string;
  text: string;
  tokens: number;
  /** The session's whole timeline did not fit in the budget, and lines were left out or cut. */
  truncated: boolean;
  /** A session that read the web: what it says is external until the owner confirms it. */
  tainted: boolean;
  sources: WikiDossierSource[];
  /** sha256 of the text and the sources: the same records give the same hash. */
  hash: string;
  /** The same hash was handed out on a page the cursor has since advanced past. */
  unchanged: boolean;
  /** What the session's memory writes came to: only on a page asked for it. */
  notes?: WikiDossierNotes;
}

/** A batch project's sessions, which get these counts and no dossier each (contract `maintenance.dossier.batchProjects`). */
export interface WikiDossierBatch {
  projectId: string | null;
  listId: string | null;
  template: string;
  /** Every task of the project (or list) under this template, and how many are in each status. */
  tasks: number;
  byStatus: Record<string, number>;
  /** The sessions of this page the batch stands for. */
  sessions: number;
  errors: Array<{ tool: string; signature: string; count: number }>;
}

/** One tool error signature that sessions of the space share (contract `maintenance.dossier.errorClusters`). */
export interface WikiErrorCluster {
  tool: string;
  signature: string;
  sessions: number;
  occurrences: number;
  /** `toolCallId` is the call's tool_use_id: the ref a `tool_call` source cites it by. */
  examples: Array<{ toolCallId: string; sessionId: string; firstLine: string }>;
}

/** Where a space's maintenance stands (the `wiki_cursor` row and what is after it). */
export interface WikiCursorState {
  spaceId: string;
  /** The watermark as a token, or null before the first advance. */
  position: string | null;
  backlog: number;
  byKind: Record<WikiCursorFactKind, number>;
  pendingSessions: number;
  oldestPendingAt: string | null;
  lagSeconds: number | null;
  lastOkAt: string | null;
  lastRunAt: string | null;
  lastOutcome: WikiCursorOutcome | null;
  consecutiveFailures: number;
  lastError: string | null;
  /** The two due conditions: rules.backlogThreshold sessions pending, or the oldest fact past rules.maxPendingAgeHours. */
  due: { backlog: boolean; age: boolean };
  /**
   * Why the last fact that found the space due made no task, and when (contract `maintenance.job.held`):
   * null once a task is made.
   */
  held: { reason: 'daily_limit_reached' | 'review_queue_full'; at: string } | null;
}

/** `GET /api/runner/wiki/spaces/:id/dossiers`. */
/**
 * The note an op came from (contract `opRules.promptedBy`): the tool_use event that wrote it, or the imported note a
 * backfill named (`maintenance.job.server.backfill`), and the memory file's name; or a session's `wiki_note`, by its row
 * since one filed through the CLI has no event of its own, with `wiki_note` for a file. The server's own field: no op an
 * agent sends can carry it.
 */
export type WikiPromptedBy = { eventId: string; file: string } | { noteId: string; file: string };

/**
 * A session's writes to its memory files, on a page a maintenance run asks with `claims` (contract
 * `maintenance.dossier.memory`): what they came to, and, when any note is carried, the file of the pass that checks them.
 */
export interface WikiDossierNotes {
  /** The session ran on Claude, whose memory writes are what the run watches for (`maintenance.health.notifyNoNotes`). */
  claude: boolean;
  /** Its writes to memory files. Its `wiki_note`s are `notes`, so that they cannot hide those going quiet. */
  seen: number;
  notes: number;
  skipped: number;
  overCap: number;
  heldOut: number;
  lines: Array<{ ref: string } & WikiPromptedBy>;
  /** Null when it carries no note: none was written that counts, or the session is held out. */
  file: Pick<WikiDossier, 'text' | 'sources'> | null;
}

export interface WikiDossierPage {
  spaceId: string;
  /** Where the page starts: advancing to this keeps none of the page, and it is read again. */
  from: string;
  /** Advance to this once every dossier of the page was processed. */
  cursor: string;
  /** Facts past this page remain. */
  more: boolean;
  facts: number;
  dossiers: WikiDossier[];
  batches: WikiDossierBatch[];
  errorClusters: WikiErrorCluster[];
  state: WikiCursorState;
}

// ── Anchor re-verification (criterion 4, contract `anchorRules.verify`) ────────────────────────

/** The anchor types a maintenance run re-verifies with git, on origin/main (design §4.4). */
export const WIKI_GIT_ANCHOR_TYPES = ['path', 'symbol', 'commit'] as const;
export type WikiGitAnchorType = (typeof WIKI_GIT_ANCHOR_TYPES)[number];

/** The numbers the anchor re-verification runs by (contract `anchorRules.verify.rules`). */
export const WIKI_ANCHOR_RULES = {
  /** A symbol's region: the line the symbol is found on and the lines after it, this many in all. */
  symbolRegionLines: 20,
  /** Entries one read of the anchors list carries when the caller names no limit, and the most it may name. */
  listEntriesDefault: 50,
  listEntriesMax: 200,
  /** Entries one report carries at most. */
  reportEntriesMax: 50,
} as const;

/** One git anchor of an entry, as the anchors list hands it to the runner that re-verifies it. */
export interface WikiDueAnchor {
  /** Its place in the entry's `anchors`: what the report names it by. */
  index: number;
  type: WikiGitAnchorType;
  path?: string;
  symbol?: string;
  sha?: string;
  /** A symbol's baseline: the hash its region is held to, or null before its first check found one. */
  regionSha256?: string | null;
}

/** An active entry with git anchors, at the revision its report must name. */
export interface WikiAnchorDueEntry {
  entryId: string;
  revision: number;
  anchors: WikiDueAnchor[];
}

/** One page of the anchors a maintenance run re-verifies (contract `anchorRules.verify.list`). */
export interface WikiAnchorList {
  spaceId: string;
  entries: WikiAnchorDueEntry[];
  /** The last entryId of this page, to read the next; null on the last page. */
  next: string | null;
}

/**
 * One anchor's check, as the runner reports it. `path` / `symbol` / `sha` are the identity of the
 * anchor the reporter says it checked — the fields its type names. A report may leave them out (the
 * runner's own CLI does), and then the server checks the type at the index alone; when they are
 * there, the server applies the check only to the anchor they name (`anchorRules.verify.identity`).
 */
export interface WikiAnchorCheckInput {
  index: number;
  type: WikiGitAnchorType;
  state: 'verified' | 'changed' | 'missing';
  /** A symbol found: the sha256 of its region on the checked ref. */
  regionSha256?: string;
  /** The identity a check may carry, per its type: a path anchor's path; a symbol's path and symbol; a commit's sha. */
  path?: string;
  symbol?: string;
  sha?: string;
}

/** `POST /api/runner/wiki/spaces/:id/anchor-checks`. */
export interface WikiAnchorReport {
  /** The commit origin/main named after the fetch: the 40-character sha every check was made on. */
  ref: string;
  entries: Array<{ entryId: string; revision: number; checks: WikiAnchorCheckInput[] }>;
}

/** What one entry's report became. */
export type WikiAnchorOutcome =
  | {
      entryId: string;
      status: 'recorded';
      anchorState: WikiAnchorState;
      trust: WikiTrust;
      challenged: boolean;
      /** The system challenge this report filed, or null when it filed none. */
      challengeOpId: string | null;
    }
  | { entryId: string; status: 'stale'; message: string }
  | { entryId: string; status: 'refused'; httpStatus: number; code?: WikiRefusalCode; message: string };

export interface WikiAnchorReportResult {
  spaceId: string;
  ref: string;
  outcomes: WikiAnchorOutcome[];
}

export interface WikiSpace {
  id: string;
  slug: string;
  title: string;
  repoUrlNorm: string | null;
  rootCommitSha: string | null;
  settings: WikiSpaceSettings;
  createdAt: string;
  updatedAt: string;
  // The list read's (`GET /wiki/spaces`, contract `space.list`), absent from the one-space read and from a
  // server older than them.
  /** The things of its plan that wait on the owner, counted as the plan's own amber count beside Plan counts them. */
  planWaiting?: number;
  /**
   * Its applied chat cards whose rewrite waits on the owner, one each (contract `space.list.chatWaiting`,
   * `wikiChatWaiting`): with pendingOps and planWaiting it is the Wiki's waiting count on web and iOS.
   */
  chatWaiting?: number;
  /** The workspaces bound to it, in the order they were bound. */
  workspaceIds?: string[];
  /** Its confirmed plan's documents, written of how many: null while it has no confirmed plan. */
  docs?: { written: number; total: number } | null;
}

export interface WikiTopic {
  id: string;
  spaceId: string;
  slug: string;
  title: string;
  description: string | null;
  /** An entry anchored under one of these belongs to the topic. */
  pathPrefixes: string[];
}

export interface WikiOpenChallenge {
  opId: string;
  reason: string;
  createdAt: string;
}

/** One lineage, as its current revision says. Its id never changes across revisions: it is what
 *  `orbit-wiki:<id>` names. */
export interface WikiEntry {
  id: string;
  spaceId: string;
  kind: WikiEntryKind;
  status: WikiEntryStatus;
  trust: WikiTrust;
  currentRevision: number;
  title: string;
  summary: string;
  /** Shaped by the kind's schema ({@link WikiKindFields}). */
  fields: Record<string, unknown>;
  topics: string[];
  aliases: string[];
  anchors: WikiAnchor[];
  anchorState: WikiAnchorState;
  anchorCheckedRef: string | null;
  anchorCheckedAt: string | null;
  /** Web-derived content is among its sources. */
  tainted: boolean;
  /** A challenge is open against it. */
  challenged: boolean;
  /** Every first-hand source it had was deleted. */
  unsupported: boolean;
  pinned: boolean;
  supersedesId: string | null;
  supersededById: string | null;
  /** World time: when what it says became, and stopped being, true. */
  validFrom: string;
  validTo: string | null;
  /** System time: when it was recorded, and when it left the live set. */
  recordedAt: string;
  retiredAt: string | null;
  /** Open pending challenges against this entry, ordered oldest first. */
  openChallenges?: WikiOpenChallenge[];
}

export interface WikiEntryRevision {
  id: string;
  entryId: string;
  revision: number;
  title: string;
  summary: string;
  fields: Record<string, unknown>;
  topics: string[];
  aliases: string[];
  anchors: WikiAnchor[];
  contentSha256: string;
  authorKind: WikiAuthorKind;
  authorUserId: string | null;
  authorSessionId: string | null;
  authorToolCallId: string | null;
  changesetOpId: string | null;
  createdAt: string;
  sources?: WikiSource[];
}

export interface WikiChangesetOp {
  id: string;
  changesetId: string;
  seq: number;
  op: WikiOp;
  /** The entry the op is about; null for an add. */
  entryId: string | null;
  baseRevision: number | null;
  payload: Record<string, unknown>;
  similar: WikiSimilar[];
  tainted: boolean;
  decision: WikiOpDecision;
  decisionReason: WikiRejectReason | null;
  decisionNote: string | null;
  resultEntryId: string | null;
  resultRevision: number | null;
  decidedAt: string | null;
  /** The review mode that applied this op, or null when the effect policy decided it — and, in an
   *  Automatic space, null until a verdict applies it. */
  appliedByMode: Exclude<WikiReviewMode, 'manual'> | null;
  /** An op the review mode applied, drawn into Review for the owner to check after the fact. */
  spotCheck: boolean;
  /** The verdict an Automatic space's verification gave it, and who gave it when; null until one
   *  arrives, and for every op no verification decides (contract `reviewModes.verification.trail`). */
  verification?: WikiOpVerification | null;
  /** The trail of every earlier verdict of an op that was reopened, oldest first; empty for every
   *  other op (contract `reviewModes.verification.reopen`). */
  verificationHistory?: WikiOpVerificationHistory[];
  /** The current title of the entry `entryId` names, null when it names none — added by Review's
   *  read (`GET /api/wiki/review`) so a card can name an entry no other read of the page holds. */
  entryTitle?: string | null;
}

/** One op's verification trail, as the op reads it back. */
export interface WikiOpVerification {
  verdict: WikiVerificationVerdict;
  /** The verifier's reason, in one sentence, redacted. */
  reason: string;
  /** The model that gave the verdict. */
  model: string;
  /** When the server recorded it. */
  at: string;
  /** The entry a duplicate named; null for every other verdict. */
  duplicateOf: string | null;
  /** What the verifier could read when the verdict was recorded; `unreadable` and `second_hand` capped it
   *  at Unreviewed. Null for a verdict recorded before the server kept the mark (migration 0314). */
  evidence?: WikiVerificationEvidence | null;
}

/** An earlier verdict of a reopened op: its trail, what it decided, and when it was reopened. */
export interface WikiOpVerificationHistory extends WikiOpVerification {
  decision: WikiOpDecision;
  decisionReason: WikiRejectReason | null;
  decidedAt: string | null;
  reopenedAt: string;
}

/** The existing entry targeted by a verifying `retire` or `supersede` op, loaded for the verifier. */
export interface WikiVerificationTarget {
  id: string;
  kind: WikiEntryKind;
  title: string;
  summary: string;
  fields: Record<string, unknown>;
  anchors: WikiAnchor[];
  anchorCheckedRef: string | null;
}

/**
 * One op that waits for its verification, as `GET /api/runner/wiki/spaces/:id/verifications`
 * lists it: everything a verifier needs and nothing it does not (contract
 * `reviewModes.verification.list`).
 */
export interface WikiVerificationItem {
  opId: string;
  changesetId: string;
  op: 'add' | 'amend' | 'retire' | 'supersede';
  /** Target entry for amend, retire, or supersede; null for an add, whose lineage waits proposed. */
  entryId: string | null;
  /** The entry as it would read once applied: an add's or supersede's draft, an amend's changes laid over its entry, or a retire's target entry. */
  entry: { kind: WikiEntryKind; title: string; summary: string; fields: Record<string, unknown>; topics: string[]; aliases: string[] };
  /** For retire and supersede: the existing target entry being retired or superseded. */
  target?: WikiVerificationTarget | null;
  /** For retire: the proposer's stated retirement reason. */
  reason?: string | null;
  /** For retire and supersede: admissible DB grounding present in the op's sources (null when origin/main snapshot verification is required). */
  negativeGrounding?: Exclude<WikiNegativeGrounding, 'origin_main'> | null;
  /** Each source the op cites, with its record's text read now and redacted. */
  sources: Array<{
    kind: WikiSourceKind;
    ref: string;
    quote: string | null;
    /** Null when this database holds no text for the record (a commit), or it is gone. */
    text: string | null;
    /** The text was cut at `WIKI_REVIEW_RULES.verificationSourceMaxChars`. */
    truncated: boolean;
  }>;
  /** What the sources above come to (contract `reviewModes.verification.evidence`). With no text, a
   *  verdict would be about the claim alone: the server records whatever it says as no more than
   *  Unreviewed and keeps it out of the fallback's count. With only a note's, supported is no more than
   *  Unreviewed, and the verdict counts. */
  evidence: WikiVerificationEvidence;
  /** The neighbours recorded with the op, each as it reads now: what a duplicate may name. An op a
   *  maintenance run adopted adds the neighbours its draft has now (`verification.adoption`). */
  similar: WikiSimilar[];
}

/** What `reviewModes.verification.reopen` did in one space. */
export interface WikiReopenResult {
  spaceId: string;
  mode: WikiReviewMode;
  /** Ops an unsupported verdict rejected while none of their sources could be read, waiting for
   *  their verification again; each earlier verdict kept in the op's `verificationHistory`. */
  reopened: string[];
  /** Tainted ops that waited for the owner in an automatic space, now waiting for their verification. */
  toVerification: string[];
  /** Ops that qualified and were left as they are, with why. */
  skipped: Array<{ opId: string; reason: string }>;
}

export interface WikiVerificationList {
  spaceId: string;
  /** A verdict is recorded only while this is `automatic` (contract `reviewModes.verification.notAutomatic`). */
  mode: WikiReviewMode;
  items: WikiVerificationItem[];
  /** Pass as `after` for the next page; null when this page is the last. */
  next: string | null;
  /**
   * Who verifies the ops this list would carry (contract `reviewModes.verification.servedBy`): `server`
   * where the executor switch says the server runs for this account, in which case `items` is empty
   * because the server's own job (`jobs.kindRuns.verify`) is the verifier and a session must not ask a
   * model of its provider about them. Absent under the default `runner` mode, where the caller verifies.
   */
  servedBy?: 'server';
  /** With `servedBy`: how many of the caller's ops are waiting, so a caller can wait for it to reach zero. */
  waiting?: number;
}

/** One verdict, as `POST /api/runner/wiki/spaces/:id/verifications` takes it. */
export interface WikiVerdictInput {
  opId: string;
  verdict: WikiVerificationVerdict;
  reason: string;
  model: string;
  /** Required for a duplicate: one of the op's own similar[], or an amend's own entry. */
  duplicateOf?: string;
}

/** What one verdict did. */
export type WikiVerificationOutcome =
  | {
      opId: string;
      status: 'applied' | 'rejected' | 'reinforced' | 'conflict';
      verdict: WikiVerificationVerdict;
      entryId: string | null;
      /** applied: the trust it applied with. */
      trust?: 'auto' | 'unreviewed';
      /** applied: drawn as a background spot check in Automatic. */
      spotCheck?: boolean;
      /** reinforced: false when the space's autoAcceptReinforce held the sources back. */
      reinforced?: boolean;
      /** An op already verified the same way: its recorded answer, and nothing written. */
      replayed?: boolean;
    }
  | {
      opId: string;
      status: 'refused';
      /** What the door would have answered for this verdict alone: 400, 404 or 409. */
      httpStatus: number;
      /** The contract's code, when the refusal has one (WIKI_SCHEMA). */
      code?: WikiRefusalCode;
      message: string;
    };

export interface WikiVerificationReport {
  outcomes: WikiVerificationOutcome[];
  /** The space's mode after these verdicts: `tiered` when the fallback tripped on one of them. */
  mode: WikiReviewMode;
}

export interface WikiChangeset {
  id: string;
  spaceId: string;
  origin: WikiChangesetOrigin;
  sessionId: string | null;
  toolCallId: string | null;
  rationale: string | null;
  status: WikiChangesetStatus;
  createdAt: string;
  decidedAt: string | null;
  expiresAt: string | null;
  /** In Review: WIKI_PRIVATE_SOURCE_NOTICE, when the session that proposed it is private in a team. */
  notice?: string;
  ops: WikiChangesetOp[];
}

/** What one changeset did, counted the way its page says it (contract `reviewModes.run.counts`). */
export interface WikiChangesetCounts {
  /** Ops whose effect stands from the changeset itself: what its mode applied, and what needed nobody. */
  applied: number;
  /** Of the applied adds and amends, those whose entry is now active with trust `auto`… */
  auto: number;
  /** …and with trust `unreviewed`. */
  unreviewed: number;
  /** Ops an `unsupported` or `duplicate` verdict rejected. */
  rejectedByCheck: number;
  /** Ops waiting for the owner in Review: its spot checks, and what the floors kept for the owner — not a
   *  challenge that is maintenance's (contract `reviewModes.challenge.ownerQueue`). */
  toReview: number;
}

/** What `POST /api/wiki/changesets/:id/revert` would undo if it were called now (contract `reviewModes.revert`). */
export interface WikiRevertPlan {
  /** Adds whose entry is still active: each is withdrawn. */
  adds: number;
  /** Entries an amend changed and nobody has changed since: each goes back to its previous revision. */
  amends: number;
  /** Retired entries this run retired that are still retired: each is atomically restored as unreviewed. Omitted when 0. */
  retires?: number;
  /** Superseded entries this run superseded that are still superseded: each is restored and its active successor retired. Omitted when 0. */
  supersedes?: number;
}

/**
 * `GET /api/wiki/changesets/:id` — one changeset as a run's page reads it, whether or not anything of
 * it still waits in Review (contract `reviewModes.run`).
 */
export interface WikiChangesetView extends WikiChangeset {
  /** The review mode that applied any of its ops — `automatic` over `tiered` — or null when no mode
   *  applied any: a changeset that is no run. */
  appliedByMode: Exclude<WikiReviewMode, 'manual'> | null;
  /** Every entry its ops name, as it stands now. */
  entries: WikiEntry[];
  counts: WikiChangesetCounts;
  /** Whether Revert run… would take anything back now. */
  revertible: boolean;
  /** What it would take back; null when it would take back nothing. */
  revert: WikiRevertPlan | null;
  /** The ops that settled a challenge which can be undone alone now (contract `reviewModes.revert.one`); absent from older servers. */
  undoableOpIds?: string[];
  /** The ops that settled a challenge and have been undone alone (`revert:<changeset id>:<op id>`); absent from older servers. */
  undoneOpIds?: string[];
}

/**
 * Where an entry's current revision came from, as `GET /api/wiki/entries/:id` adds it (contract
 * `reviewModes.run.entry`): the changeset whose op wrote it, the review mode that applied that op, and
 * that op's verdict. Each is null when there is none — a revision no op wrote, an op no mode applied,
 * an op no verification decided.
 */
export interface WikiEntryAppliedBy {
  changesetId: string | null;
  appliedByMode: Exclude<WikiReviewMode, 'manual'> | null;
  verification: WikiOpVerification | null;
}

/** The owner's answer to one pending op. `reject` names a reason; `edit` carries the owner's version. */
export interface WikiOpDecisionInput {
  opId: string;
  action: WikiDecideAction;
  edited?: WikiEntryChanges;
  reason?: WikiRejectReason;
  note?: string;
}

/** `POST /api/wiki/changesets/:id/decide` — the owner channel only. */
export interface WikiDecideRequest {
  decisions: WikiOpDecisionInput[];
}

/** Which session received which revision of which entry, and how. */
export interface WikiExposure {
  sessionId: string | null;
  entryId: string;
  revision: number;
  channel: WikiExposureChannel;
  at: string;
}

// ── Validation. Every check below reports every failing field, by path, and throws nothing. ──────

const ENTRY_KEYS = ['kind', 'title', 'summary', 'fields', 'topics', 'aliases', 'anchors'] as const;
const CHANGE_KEYS = ['title', 'summary', 'fields', 'topics', 'aliases', 'anchors'] as const;
const SOURCE_KEYS = ['kind', 'ref', 'session', 'seq', 'locator', 'quote'] as const;

/**
 * An add's or a supersede's entry: its kind, the common fields, its anchors, and its kind's fields.
 * Fields are not checked against a kind that does not exist or is reserved; only `kind` is reported.
 */
export function validateWikiEntryDraft(draft: unknown, path = ''): WikiFieldError[] {
  const errors: WikiFieldError[] = [];
  if (!isObject(draft)) {
    errors.push({ path, message: 'must be an object' });
    return errors;
  }
  unknownKeys(draft, ENTRY_KEYS, path, errors);
  const kind = checkKind(draft.kind, join(path, 'kind'), errors);
  checkCommon(draft, path, errors, true);
  if (absent(draft.fields)) errors.push({ path: join(path, 'fields'), message: 'is required' });
  else if (kind) errors.push(...KIND_SPECS[kind].validate(draft.fields, join(path, 'fields')));
  return errors;
}

/** An amend's changes, or the owner's edit in Review, for an entry of `kind`. */
export function validateWikiEntryChanges(changes: unknown, kind: WikiKind, path = 'changes'): WikiFieldError[] {
  const errors: WikiFieldError[] = [];
  if (!isObject(changes)) {
    errors.push({ path, message: 'must be an object' });
    return errors;
  }
  unknownKeys(changes, CHANGE_KEYS, path, errors);
  if (!CHANGE_KEYS.some((key) => !absent(changes[key]))) {
    errors.push({ path, message: `must change at least one of ${CHANGE_KEYS.join(', ')}` });
  }
  checkCommon(changes, path, errors, false);
  if (!absent(changes.fields)) errors.push(...KIND_SPECS[kind].validate(changes.fields, join(path, 'fields')));
  return errors;
}

/** An op's sources, as a proposer cites them. Whether each one resolves is the server's to check. */
export function validateWikiSources(sources: unknown, path = 'sources'): WikiFieldError[] {
  const errors: WikiFieldError[] = [];
  if (!Array.isArray(sources)) {
    errors.push({ path, message: 'must be a list' });
    return errors;
  }
  if (sources.length > WIKI_LIMITS.listMaxItems) {
    errors.push({ path, message: `must hold at most ${WIKI_LIMITS.listMaxItems} items` });
  }
  sources.forEach((source, i) => checkSource(source, `${path}[${i}]`, errors));
  return errors;
}

function checkKind(value: unknown, path: string, errors: WikiFieldError[]): WikiKind | null {
  if (typeof value === 'string' && (WIKI_KINDS as readonly string[]).includes(value)) return value as WikiKind;
  if (typeof value === 'string' && (WIKI_RESERVED_KINDS as readonly string[]).includes(value)) {
    errors.push({ path, message: `${value} is reserved for a later phase and is not written yet` });
  } else if (absent(value)) {
    errors.push({ path, message: 'is required' });
  } else {
    errors.push({ path, message: `must be one of ${WIKI_KINDS.join(', ')}` });
  }
  return null;
}

function checkCommon(value: Record<string, unknown>, path: string, errors: WikiFieldError[], required: boolean): void {
  checkText(value.title, join(path, 'title'), errors, { required, maxChars: WIKI_LIMITS.titleMaxChars });
  checkText(value.summary, join(path, 'summary'), errors, { required, maxChars: WIKI_LIMITS.summaryMaxChars });
  if (!absent(value.topics)) {
    const topics = join(path, 'topics');
    checkList(value.topics, topics, errors, WIKI_LIMITS.topicsMax, 0, (topic, at) =>
      checkText(topic, at, errors, { required: true, maxChars: WIKI_LIMITS.slugMaxChars, pattern: WIKI_SLUG_PATTERN }),
    );
  }
  if (!absent(value.aliases)) {
    checkList(value.aliases, join(path, 'aliases'), errors, WIKI_LIMITS.aliasesMax, 0, (alias, at) =>
      checkText(alias, at, errors, { required: true, maxChars: WIKI_LIMITS.aliasMaxChars }),
    );
  }
  if (!absent(value.anchors)) {
    checkList(value.anchors, join(path, 'anchors'), errors, WIKI_LIMITS.listMaxItems, 0, (anchor, at) =>
      checkAnchor(anchor, at, errors),
    );
  }
}

function checkAnchor(anchor: unknown, path: string, errors: WikiFieldError[]): void {
  if (!isObject(anchor)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  const type = anchor.type;
  if (typeof type !== 'string' || !(WIKI_ANCHOR_TYPES as readonly string[]).includes(type)) {
    errors.push({ path: join(path, 'type'), message: `must be one of ${WIKI_ANCHOR_TYPES.join(', ')}` });
    return;
  }
  const fields = WIKI_ANCHOR_SPECS[type as WikiAnchorType].fields;
  // A code anchor may say it was never held to a tree (`anchorRules.deferred`), and only ever say so as true.
  const code = (WIKI_GIT_ANCHOR_TYPES as readonly string[]).includes(type);
  unknownKeys(anchor, ['type', ...Object.keys(fields), ...(code ? ['deferred'] : [])], path, errors);
  for (const [key, schema] of Object.entries(fields)) checkField(schema, anchor[key], join(path, key), errors);
  if (code && !absent(anchor.deferred) && anchor.deferred !== true) errors.push({ path: join(path, 'deferred'), message: 'is true when given' });
}

function checkSource(source: unknown, path: string, errors: WikiFieldError[]): void {
  if (!isObject(source)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  unknownKeys(source, SOURCE_KEYS, path, errors);
  const kind = source.kind;
  if (typeof kind !== 'string' || !(WIKI_SOURCE_KINDS as readonly string[]).includes(kind)) {
    errors.push({
      path: join(path, 'kind'),
      message: `must be one of ${WIKI_SOURCE_KINDS.join(', ')}; a wiki entry is never a source`,
    });
  }
  const self = source.session === 'self';
  if (!absent(source.session) && (!self || kind !== 'turn')) {
    errors.push({ path: join(path, 'session'), message: "only a turn cites a session, and only as 'self'" });
  }
  if (self && kind === 'turn') {
    if (!absent(source.ref)) {
      errors.push({ path: join(path, 'ref'), message: "a turn of the calling session is named by session 'self', not by ref" });
    }
  } else {
    const before = errors.length;
    checkText(source.ref, join(path, 'ref'), errors, { required: true, maxChars: WIKI_LIMITS.fieldTextMaxChars });
    if (errors.length === before && (WIKI_SOURCE_ROW_ID_KINDS as readonly unknown[]).includes(kind) && !isRowId(source.ref as string)) {
      errors.push({
        path: join(path, 'ref'),
        message: `names no ${String(kind)}: a ${String(kind)} source's ref is ${WIKI_SOURCE_REFS[kind as WikiSourceKind]} `
          + '(an id is the UUID, or the short public id Orbit shows)',
      });
    }
  }
  if (!absent(source.seq)) {
    if (!self) errors.push({ path: join(path, 'seq'), message: "only sits beside session 'self'" });
    else checkInteger(source.seq, join(path, 'seq'), errors, 0, undefined);
  }
  if (!absent(source.locator) && !isObject(source.locator)) {
    errors.push({ path: join(path, 'locator'), message: 'must be an object' });
  }
  checkText(source.quote, join(path, 'quote'), errors, { required: false, maxChars: WIKI_LIMITS.quoteMaxChars });
}

function checkObject(
  schemas: WikiFieldSchemas,
  atLeastOneOf: readonly string[] | undefined,
  value: unknown,
  path: string,
  errors: WikiFieldError[],
): void {
  if (!isObject(value)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  unknownKeys(value, Object.keys(schemas), path, errors);
  for (const [key, schema] of Object.entries(schemas)) checkField(schema, value[key], join(path, key), errors);
  if (atLeastOneOf && !atLeastOneOf.some((key) => holdsSomething(value[key]))) {
    errors.push({ path, message: `needs at least one of ${atLeastOneOf.join(', ')}` });
  }
}

function checkField(schema: WikiFieldSchema, value: unknown, path: string, errors: WikiFieldError[]): void {
  if (absent(value)) {
    if (schema.required) errors.push({ path, message: 'is required' });
    return;
  }
  switch (schema.type) {
    case 'text':
      checkText(value, path, errors, { required: true, maxChars: WIKI_LIMITS.fieldTextMaxChars, pattern: schema.pattern });
      return;
    case 'textList':
      checkList(value, path, errors, WIKI_LIMITS.listMaxItems, schema.minItems ?? 0, (item, at) =>
        checkText(item, at, errors, { required: true, maxChars: WIKI_LIMITS.fieldTextMaxChars }),
      );
      return;
    case 'date':
      if (typeof value !== 'string' || !isIsoDate(value)) {
        errors.push({ path, message: 'must be an ISO 8601 date (YYYY-MM-DD) that exists' });
      }
      return;
    case 'integer':
      checkInteger(value, path, errors, schema.min, schema.max);
      return;
    case 'object':
      checkObject(schema.fields, schema.atLeastOneOf, value, path, errors);
      return;
    case 'objectList':
      checkList(value, path, errors, WIKI_LIMITS.listMaxItems, schema.minItems ?? 0, (item, at) =>
        checkObject(schema.fields, undefined, item, at, errors),
      );
      return;
  }
}

function checkText(
  value: unknown,
  path: string,
  errors: WikiFieldError[],
  rule: { required: boolean; maxChars: number; pattern?: string },
): void {
  if (absent(value)) {
    if (rule.required) errors.push({ path, message: 'is required' });
    return;
  }
  if (typeof value !== 'string') {
    errors.push({ path, message: 'must be text' });
  } else if (value.trim() === '') {
    errors.push({ path, message: 'must not be blank' });
  } else if ([...value].length > rule.maxChars) {
    errors.push({ path, message: `must be at most ${rule.maxChars} characters` });
  } else if (rule.pattern !== undefined && !new RegExp(rule.pattern, 'u').test(value)) {
    errors.push({ path, message: `must match ${rule.pattern}` });
  }
}

function checkList(
  value: unknown,
  path: string,
  errors: WikiFieldError[],
  maxItems: number,
  minItems: number,
  each: (item: unknown, path: string) => void,
): void {
  if (!Array.isArray(value)) {
    errors.push({ path, message: 'must be a list' });
    return;
  }
  if (value.length > maxItems) errors.push({ path, message: `must hold at most ${maxItems} items` });
  if (value.length < minItems) errors.push({ path, message: `must hold at least ${minItems} item${minItems === 1 ? '' : 's'}` });
  value.forEach((item, i) => each(item, `${path}[${i}]`));
}

function checkInteger(value: unknown, path: string, errors: WikiFieldError[], min?: number, max?: number): void {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    errors.push({ path, message: 'must be a whole number' });
  } else if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    errors.push({ path, message: `must be between ${min ?? '-∞'} and ${max ?? '∞'}` });
  }
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/u;

function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return false;
  if (m[4] === undefined) return true;
  return Number(m[4]) <= 23 && Number(m[5]) <= 59 && (m[6] === undefined || Number(m[6]) <= 59);
}

function holdsSomething(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : typeof value === 'string' && value.trim() !== '';
}

function unknownKeys(value: Record<string, unknown>, known: readonly string[], path: string, errors: WikiFieldError[]): void {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) errors.push({ path: join(path, key), message: 'is not a field here' });
  }
}

/** null reads as absent, so a client that spells "no value" as null is not refused for it. */
function absent(value: unknown): boolean {
  return value === undefined || value === null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Either spelling of a row's id, and nothing else. */
function isRowId(value: string): boolean {
  try {
    toUuid(value);
    return true;
  } catch {
    return false;
  }
}

function join(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}
