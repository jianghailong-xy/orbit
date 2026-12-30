import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ENGINE_CLI_NAMES,
  GUIDE_PROBE_CAPABILITY,
  GUIDE_PROBE_LINE_CHARS,
  GUIDE_PROBE_LOG_LINES,
  GUIDE_PROBE_MAX_ITEMS,
  GUIDE_PROBE_REDACTION,
  GUIDE_PROBES,
  isEngine,
  toUuid,
  type GuideCheck,
  type GuideCheckItem,
  type GuideCheckOffer,
  type GuideCheckResult,
  type GuideCheckState,
  type GuideProbeCommand,
  type GuideProbeFacts,
  type GuideProbeItem,
  type GuideProbeName,
  type GuideProbeOutput,
} from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RUNNER_BEATS, runnerIsOnline } from '../runners/runner-presence';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';

/**
 * The guide's machine checks (docs/guide-in-ask-design.md §4.4, board docs/mocks/guide-in-ask 02 ③; migration 2329).
 *
 * A person in the guide's panel asks one of their machines to collect a few named, read-only checks. The machine
 * collects and redacts them (runner-go guide_probe.go), the server stores what came back and shows it to the person,
 * and only their Send puts it in front of the guide's model (help-ask.ts). Discard deletes it.
 *
 * The checks are GUIDE_PROBES and nothing else. `readGuideProbeItems` is the one reading of a request for them: a
 * name outside the list, a field no check has — a path, a file, a command — or an engine or workspace that is not the
 * person's on that machine is refused, and nothing is asked of the machine. The machine refuses the same on its side.
 */

/** A request for something that is not one of the named checks: 400, with nothing asked of the machine. */
export const GUIDE_CHECK_REFUSED = 'GUIDE_CHECK_REFUSED';
/** The machine is not connected, or its runner cannot collect checks yet: 409. */
export const GUIDE_CHECK_OFFLINE = 'GUIDE_CHECK_OFFLINE';
export const GUIDE_CHECK_OUTDATED = 'GUIDE_CHECK_OUTDATED';
/** The collection is not in the state the press needs (already sent, already discarded, not collected yet): 409. */
export const GUIDE_CHECK_NOT_READY = 'GUIDE_CHECK_NOT_READY';

/** The most engines and workspace folders one offer lists. */
const OFFER_ENGINES = 4;
const OFFER_WORKSPACES = 4;
/** The most facts one check answers with, and the longest fact name. */
const MAX_FACTS = 24;

/** The fields each check takes beside its name. Any other field refuses the whole request. */
const PROBE_FIELDS: Readonly<Record<GuideProbeName, readonly string[]>> = {
  'runner-log': [],
  engine: ['engine'],
  workspace: ['workspaceId'],
};

/** What a stored check also holds: the label the offer gave it. */
type StoredProbe = GuideProbeItem & { label: string };

function refused(why: string): BadRequestException {
  return new BadRequestException({
    code: GUIDE_CHECK_REFUSED,
    message: `${why} A machine collects only these checks: ${GUIDE_PROBES.join(', ')}.`,
  });
}

/**
 * The checks a request asks for, read strictly. Each is an object naming one of GUIDE_PROBES with exactly that
 * check's own field: `engine` an engine's id, `workspaceId` a workspace's id. Anything else is refused whole: no
 * check is dropped and the rest kept, because a request that carried a path was not asking for what it would get.
 */
export function readGuideProbeItems(value: unknown): GuideProbeItem[] {
  if (!Array.isArray(value) || value.length === 0) throw refused('Choose at least one check.');
  if (value.length > GUIDE_PROBE_MAX_ITEMS) throw refused(`One collection runs at most ${GUIDE_PROBE_MAX_ITEMS} checks.`);
  const seen = new Set<string>();
  return value.map((raw): GuideProbeItem => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw refused('A check is named, not described.');
    const { name, ...rest } = raw as Record<string, unknown>;
    if (typeof name !== 'string' || !(GUIDE_PROBES as readonly string[]).includes(name)) {
      throw refused('That is not a check a machine collects.');
    }
    const fields = PROBE_FIELDS[name as GuideProbeName];
    const extra = Object.keys(rest).filter((key) => !fields.includes(key));
    if (extra.length > 0) throw refused('A check takes no path, file or command, only its own name and which engine or workspace.');
    const item: GuideProbeItem = { name: name as GuideProbeName };
    if (name === 'engine') {
      if (!isEngine(rest.engine)) throw refused('That is not an engine Orbit runs.');
      item.engine = rest.engine;
    }
    if (name === 'workspace') {
      if (typeof rest.workspaceId !== 'string') throw refused('A workspace check names a workspace by its id.');
      try {
        item.workspaceId = toUuid(rest.workspaceId);
      } catch {
        throw refused('A workspace check names a workspace by its id.');
      }
    }
    const key = `${item.name}:${item.engine ?? ''}:${item.workspaceId ?? ''}`;
    if (seen.has(key)) throw refused('The same check is asked for twice.');
    seen.add(key);
    return item;
  });
}

/** One fact's value: a word, a number or a flag. Text is cut to a line's length; anything else is dropped. */
function readFacts(value: unknown): GuideProbeFacts | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const facts: GuideProbeFacts = {};
  for (const [key, fact] of Object.entries(value).slice(0, MAX_FACTS)) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,39}$/u.test(key)) continue;
    if (typeof fact === 'string') facts[key] = fact.slice(0, GUIDE_PROBE_LINE_CHARS + 1);
    else if (typeof fact === 'boolean' || fact === null || (typeof fact === 'number' && Number.isFinite(fact))) facts[key] = fact;
  }
  return facts;
}

/**
 * A runner's answer (POST /runner/guide-probe-result), re-read rather than trusted: it crosses the runner boundary
 * and a person, then a model, reads it. Null when it names no collection or does not say it was redacted. Only the
 * checks that were asked for are kept, each once and in the order asked; a check the runner did not answer reads as
 * refused. Lines and facts are cut to the contract's sizes.
 */
export function readGuideProbeResult(body: unknown, asked: readonly GuideProbeItem[]): { id: string; outputs: GuideProbeOutput[] } | null {
  const { id, outputs, redaction } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (typeof id !== 'string' || redaction !== GUIDE_PROBE_REDACTION || !Array.isArray(outputs)) return null;
  let uuid: string;
  try {
    uuid = toUuid(id);
  } catch {
    return null;
  }
  const answered = outputs.filter((o): o is Record<string, unknown> => o !== null && typeof o === 'object' && !Array.isArray(o));
  const same = (o: Record<string, unknown>, item: GuideProbeItem) =>
    o.name === item.name
    && (item.engine === undefined || o.engine === item.engine)
    && (item.workspaceId === undefined || (typeof o.workspaceId === 'string' && o.workspaceId.toLowerCase() === item.workspaceId));
  return {
    id: uuid,
    outputs: asked.map((item): GuideProbeOutput => {
      const found = answered.find((o) => same(o, item) && typeof o.refused !== 'string');
      if (!found) {
        const said = answered.find((o) => o.name === item.name && typeof o.refused === 'string')?.refused as string | undefined;
        return { ...item, refused: (said ?? 'The machine did not answer this check.').slice(0, GUIDE_PROBE_LINE_CHARS) };
      }
      const out: GuideProbeOutput = { ...item };
      if (item.name === 'runner-log') {
        out.lines = (Array.isArray(found.lines) ? found.lines : [])
          .filter((line): line is string => typeof line === 'string')
          .slice(-GUIDE_PROBE_LOG_LINES)
          .map((line) => line.slice(0, GUIDE_PROBE_LINE_CHARS + 1));
      } else {
        out.facts = readFacts(found.facts) ?? {};
      }
      return out;
    }),
  };
}

const STATE: Readonly<Record<string, GuideCheckState>> = {
  PENDING: 'collecting', COLLECTING: 'collecting', COLLECTED: 'collected', SENT: 'sent', DISCARDED: 'discarded',
};

const CHECK_SELECT = {
  id: true, runnerId: true, machine: true, probes: true, state: true, result: true, createdAt: true, collectedAt: true,
} satisfies Prisma.HelpAskProbeSelect;
type CheckRow = Prisma.HelpAskProbeGetPayload<{ select: typeof CHECK_SELECT }>;

function storedProbes(value: Prisma.JsonValue): StoredProbe[] {
  return Array.isArray(value) ? (value as unknown as StoredProbe[]) : [];
}

function checkOf(row: CheckRow): GuideCheck {
  const probes = storedProbes(row.probes);
  const outputs = Array.isArray(row.result) ? (row.result as unknown as GuideProbeOutput[]) : [];
  return {
    id: row.id,
    machineId: row.runnerId,
    machine: row.machine,
    state: STATE[row.state] ?? 'discarded',
    askedAt: row.createdAt.toISOString(),
    collectedAt: row.collectedAt?.toISOString() ?? null,
    results: outputs.map((out, i): GuideCheckResult => ({ ...out, label: probes[i]?.label ?? out.name })),
  };
}

@Injectable()
export class HelpAskProbes {
  private readonly logger = new Logger(HelpAskProbes.name);

  constructor(
    private readonly prisma: PrismaService,
    /** Wakes the machine so it collects now rather than at its next heartbeat. Optional for a spec built by hand. */
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  /**
   * The checks the guide may offer on one of the account's machines: its log, each engine it has reported (ticked), and
   * each workspace folder on it (not ticked). Null when the machine is not the account's. An offline machine, or one
   * whose runner does not declare guide-probe/v1, gets its offer with why it cannot collect.
   */
  async offer(ownerId: string, machineId: string): Promise<GuideCheckOffer | null> {
    let id: string;
    try {
      id = toUuid(machineId);
    } catch {
      return null;
    }
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: { id: true, name: true, displayName: true, status: true, ...RUNNER_BEATS, capabilities: true, engines: true },
    });
    if (!runner) return null;
    const machine = runner.displayName || runner.name;
    const items: GuideCheckItem[] = [{
      name: 'runner-log',
      label: 'Runner log',
      note: `The last ${GUIDE_PROBE_LOG_LINES} lines. Paths, names and keys removed on ${machine}.`,
      selected: true,
    }];
    const engines = (Array.isArray(runner.engines) ? (runner.engines as Array<Record<string, unknown>>) : [])
      .map((e) => e?.engine)
      .filter(isEngine)
      .slice(0, OFFER_ENGINES);
    for (const engine of engines) {
      items.push({ name: 'engine', engine, label: ENGINE_CLI_NAMES[engine], note: 'Installed version, and signed in or not.', selected: true });
    }
    const folders = await this.prisma.workspaceMachine.findMany({
      where: { runnerId: runner.id, ownerId, deletedAt: null, workDir: { not: '' }, workspace: VISIBLE_WORKSPACE },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      take: OFFER_WORKSPACES,
      select: { workspaceId: true, workspace: { select: { name: true } } },
    });
    for (const folder of folders) {
      items.push({
        name: 'workspace',
        workspaceId: folder.workspaceId,
        label: `Workspace folder · ${folder.workspace.name}`,
        note: 'Exists, writable, git status. No file contents.',
        selected: false,
      });
    }
    return {
      machineId: runner.id,
      machine,
      items,
      unavailable: !runnerIsOnline(runner) ? 'offline' : runner.capabilities.includes(GUIDE_PROBE_CAPABILITY) ? null : 'outdated',
    };
  }

  /**
   * POST /api/help/ask/:id/checks: the person's Collect. The checks are read strictly and each held to what the offer
   * for that machine lists, so the request cannot name an engine the machine never reported or a workspace that is
   * not on it. Refused while the machine is offline or its runner cannot collect. A collection the machine has not
   * answered, whoever in the account asked for it, and one of this Ask's the person has not sent, are discarded for the
   * new one. `ownerId` is the person, whose the Ask is, and `accountId` the account the request acts in, whose the
   * machine is.
   */
  async collect(ownerId: string, askId: string, body: unknown, accountId: string): Promise<GuideCheck> {
    const { machineId, probes, ...rest } = (body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    if (Object.keys(rest).length > 0) throw refused('A collection names a machine and its checks, nothing else.');
    const asked = readGuideProbeItems(probes);
    const ask = await this.prisma.helpAskConversation.findFirst({ where: { id: askId, ownerId }, select: { id: true } });
    if (!ask) throw new NotFoundException('no such question');
    const offer = typeof machineId === 'string' ? await this.offer(accountId, machineId) : null;
    if (!offer) throw new NotFoundException('machine not found');
    if (offer.unavailable === 'offline') {
      throw new ConflictException({
        code: GUIDE_CHECK_OFFLINE,
        message: `${offer.machine} is offline. It can only be checked while it is connected. Start it, then try again.`,
      });
    }
    if (offer.unavailable === 'outdated') {
      throw new ConflictException({
        code: GUIDE_CHECK_OUTDATED,
        message: `${offer.machine} needs an update first. Its runner can't collect checks yet. It updates itself; try again in a few minutes.`,
      });
    }
    const stored = asked.map((item): StoredProbe => {
      const offered = offer.items.find((o) => o.name === item.name && o.engine === item.engine && o.workspaceId === item.workspaceId);
      if (!offered) throw refused(`That engine or workspace is not on ${offer.machine}.`);
      return { ...item, label: offered.label };
    });
    const row = await withTransactionRetry(this.prisma, async (tx) => {
      const now = new Date();
      await tx.helpAskProbe.updateMany({
        where: { OR: [{ runnerId: offer.machineId, state: { in: ['PENDING', 'COLLECTING'] } }, { ownerId, askId, state: 'COLLECTED' }] },
        data: { state: 'DISCARDED', result: Prisma.DbNull, decidedAt: now },
      });
      return tx.helpAskProbe.create({
        data: { ownerId, askId, runnerId: offer.machineId, machine: offer.machine, probes: stored as unknown as Prisma.InputJsonValue },
        select: CHECK_SELECT,
      });
    }, loggedRetry(this.logger, 'helpAskProbes.collect'));
    this.realtime?.notifyRunnerWake(offer.machineId);
    return checkOf(row);
  }

  /** The collections of one Ask, oldest first, as GET /api/help/ask/:id carries them. */
  async list(askId: string): Promise<GuideCheck[]> {
    const rows = await this.prisma.helpAskProbe.findMany({ where: { askId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: CHECK_SELECT });
    return rows.map(checkOf);
  }

  /**
   * POST /api/help/ask/:id/checks/:checkId/discard: the person drops a collection, collected or not. Its output is
   * deleted; one already sent stays sent, as the guide has read it.
   */
  async discard(ownerId: string, askId: string, checkId: string): Promise<GuideCheck> {
    const dropped = await this.prisma.helpAskProbe.updateMany({
      where: { id: checkId, askId, ownerId, state: { in: ['PENDING', 'COLLECTING', 'COLLECTED'] } },
      data: { state: 'DISCARDED', result: Prisma.DbNull, decidedAt: new Date() },
    });
    const row = await this.prisma.helpAskProbe.findFirst({ where: { id: checkId, askId, ownerId }, select: CHECK_SELECT });
    if (!row) throw new NotFoundException('no such collection');
    if (dropped.count === 0 && row.state !== 'DISCARDED') {
      throw new ConflictException({ code: GUIDE_CHECK_NOT_READY, message: 'These checks were already sent to the assistant.' });
    }
    return checkOf(row);
  }

  /**
   * The person's Send, inside the transaction that writes the question it becomes (HelpAsk.sendCheck): COLLECTED to
   * SENT, once. Answers the machine's name, or throws when there is nothing collected to send.
   */
  async markSent(tx: Prisma.TransactionClient, ownerId: string, askId: string, checkId: string): Promise<string> {
    const sent = await tx.helpAskProbe.updateManyAndReturn({
      where: { id: checkId, askId, ownerId, state: 'COLLECTED' },
      data: { state: 'SENT', decidedAt: new Date() },
      select: { machine: true },
    });
    if (sent.length === 1) return sent[0].machine;
    const row = await tx.helpAskProbe.findFirst({ where: { id: checkId, askId, ownerId }, select: { state: true } });
    if (!row) throw new NotFoundException('no such collection');
    throw new ConflictException({
      code: GUIDE_CHECK_NOT_READY,
      message: row.state === 'SENT' ? 'These checks were already sent to the assistant.' : 'There is nothing collected to send.',
    });
  }

  /** What the guide's model is given of an Ask's machines: the collections the person sent, and no other. */
  async sent(askId: string): Promise<Array<{ machine: string; collectedAt: string | null; checks: GuideProbeOutput[] }>> {
    const rows = await this.prisma.helpAskProbe.findMany({
      where: { askId, state: 'SENT' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { machine: true, collectedAt: true, result: true },
    });
    return rows.map((row) => ({
      machine: row.machine,
      collectedAt: row.collectedAt?.toISOString() ?? null,
      checks: Array.isArray(row.result) ? (row.result as unknown as GuideProbeOutput[]) : [],
    }));
  }

  /**
   * The collection this runner should run, if one is waiting (the heartbeat's drain). Handed over once, by a
   * compare-and-set on PENDING, as the directory probe is: two replicas draining at the same moment give it to one
   * heartbeat, and a collection nobody answers is asked for again by pressing Collect again.
   */
  async drain(runnerId: string): Promise<GuideProbeCommand | undefined> {
    const [claimed] = await this.prisma.helpAskProbe.updateManyAndReturn({
      where: { runnerId, state: 'PENDING' },
      data: { state: 'COLLECTING' },
      select: { id: true, probes: true, createdAt: true },
    });
    if (!claimed) return undefined;
    return {
      id: claimed.id,
      // Only what a check is: the label is the panel's, and the runner reads each check strictly.
      probes: storedProbes(claimed.probes).map(({ name, engine, workspaceId }) => ({
        name, ...(engine ? { engine } : {}), ...(workspaceId ? { workspaceId } : {}),
      })),
      requestedAt: claimed.createdAt.toISOString(),
    };
  }

  /**
   * POST /runner/guide-probe-result: stored only for the collection this runner was handed and has not answered, and
   * only when the answer says it was redacted on the runner. Re-read against what was asked (readGuideProbeResult).
   */
  async store(runnerId: string, body: unknown): Promise<{ ok: true; applied: boolean }> {
    const named = (body && typeof body === 'object' ? (body as { id?: unknown }).id : undefined);
    let id: string;
    try {
      id = toUuid(String(named ?? ''));
    } catch {
      throw new BadRequestException('id and outputs are required');
    }
    const row = await this.prisma.helpAskProbe.findFirst({ where: { id, runnerId, state: 'COLLECTING' }, select: { probes: true } });
    if (!row) return { ok: true, applied: false };
    const asked = storedProbes(row.probes).map(({ label: _label, ...item }) => item);
    const answer = readGuideProbeResult(body, asked);
    if (!answer) throw new BadRequestException(`a result names its collection, its outputs and the redaction ${GUIDE_PROBE_REDACTION}`);
    const stored = await this.prisma.helpAskProbe.updateMany({
      where: { id, runnerId, state: 'COLLECTING' },
      data: { state: 'COLLECTED', result: answer.outputs as unknown as Prisma.InputJsonValue, collectedAt: new Date() },
    });
    return { ok: true, applied: stored.count > 0 };
  }
}
