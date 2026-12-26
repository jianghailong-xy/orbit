import type { TurnSenderClient } from '../sessions/turn-sender-client';
import { randomUUID } from 'node:crypto';

import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, SessionRunSource, type Schedule } from '@prisma/client';
import {
  SCHEDULE_COPY,
  SCHEDULE_SEPARATOR,
  scheduleCostsText,
  scheduleRuleText as sharedRuleText,
  scheduleRunsInText,
  uuidToBase62,
  type ScheduleChangeConversationResponse,
  type ScheduleChangeOpening,
  type ScheduleRule as SharedRule,
  t as englishT,
} from '@orbit/shared';

import type { AuthUser } from '../common/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateSessionDto } from '../sessions/dto';
import { SessionsService } from '../sessions/sessions.service';
import type { ScheduleRule } from './schedule-time';
import { scheduleMayText, scheduleReadBack, scheduleViewNames, workspaceNames } from './schedule-views';

type Tx = Prisma.TransactionClient;

/** What the change conversation's composer picked beside the words (ScheduleChangeDto). */
export interface ScheduleChangePicks {
  model?: string;
  permissionMode?: string;
  effort?: string;
  fastMode?: boolean;
  attachmentIds?: string[];
}

/**
 * A schedule's change conversation (docs/scheduled-tasks-design.md §8.2, owner 2026-11-19, board 03-change): Change…
 * opens a session bound to the schedule, whose opening is Orbit's — the schedule as it is, and what can change at
 * once or needs the owner's Allow — and whose engine starts only with the person's first words. Until then nothing is
 * written: the client draws the opening from `GET`, and `POST` opens the session with the words.
 */
@Injectable()
export class ScheduleChangeConversations {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
  ) {}

  /** The schedule's open change conversation, if any, and the opening a new one would start with. */
  async read(ownerId: string, scheduleId: string): Promise<ScheduleChangeConversationResponse> {
    const schedule = await this.schedule(ownerId, scheduleId);
    const [open, opening] = await Promise.all([
      openChangeConversation(this.prisma, ownerId, scheduleId),
      scheduleChangeOpening(this.prisma, schedule),
    ]);
    return { sessionId: open, opening };
  }

  /**
   * Opens the schedule's change conversation with the person's first words, or, when one is still open (another
   * device opened it meanwhile), says the words there and answers it with `created: false`.
   */
  async open(
    user: AuthUser,
    scheduleId: string,
    text: string,
    picks: ScheduleChangePicks = {},
    /** The app the person wrote from: first in the runner's queue (personWaitingSql). */
    senderClient?: TurnSenderClient,
  ): Promise<{ sessionId: string; created: boolean }> {
    const schedule = await this.schedule(user.ownerId, scheduleId);
    const open = await openChangeConversation(this.prisma, user.ownerId, scheduleId);
    const attachmentIds = picks.attachmentIds?.length ? { attachmentIds: picks.attachmentIds } : {};
    if (open) {
      await this.sessions.createTurn(
        user.ownerId,
        open,
        { clientTurnId: randomUUID(), content: text.trim(), ...attachmentIds },
        { translate: true, senderClient, sentById: user.actorId },
      );
      return { sessionId: open, created: false };
    }
    const opening = await scheduleChangeOpening(this.prisma, schedule);
    const session = await this.sessions.create(
      user.ownerId,
      {
        workspaceId: schedule.workspaceId,
        title: englishT(SCHEDULE_COPY.changeConversation.title, { title: schedule.title }),
        prompt: text.trim(),
        // The composer's picks, as a new session's (02-not-started ①): what is not named starts as its workspace's.
        ...(picks.model !== undefined ? { model: picks.model } : {}),
        ...(picks.permissionMode !== undefined ? { permissionMode: picks.permissionMode } : {}),
        ...(picks.effort !== undefined ? { effort: picks.effort } : {}),
        ...(picks.fastMode !== undefined ? { fastMode: picks.fastMode } : {}),
        ...attachmentIds,
      } as CreateSessionDto,
      {
        credential: user.credential,
        requestedById: user.actorId,
        runSource: SessionRunSource.SCHEDULE_CHANGE,
        openingSenderClient: senderClient,
        translate: true,
        changeSchedule: { scheduleId: schedule.id, opening },
      },
    );
    return { sessionId: (session as { id: string }).id, created: true };
  }

  private async schedule(ownerId: string, scheduleId: string): Promise<Schedule> {
    const schedule = await this.prisma.schedule.findFirst({ where: { id: scheduleId, ownerId } });
    if (!schedule) throw new NotFoundException({ code: 'SCHEDULE_NOT_FOUND', message: 'No such schedule.' });
    return schedule;
  }
}

/** The newest change conversation of the schedule that is still open (not completed, archived or deleted). */
export async function openChangeConversation(tx: Tx, ownerId: string, scheduleId: string): Promise<string | null> {
  const row = await tx.session.findFirst({
    where: { ownerId, changeScheduleId: scheduleId, completedAt: null, archivedAt: null, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  return row?.id ?? null;
}

/** "Every day at 09:00 · Asia/Shanghai"; a WHEN rule has no time, so its zone says nothing. */
function whenText(schedule: Pick<Schedule, 'rule' | 'timezone'>): string {
  const rule = schedule.rule as unknown as ScheduleRule;
  if (rule.kind === 'WHEN') return sharedRuleText(rule as SharedRule, 'long');
  const when = rule.kind === 'ONCE' ? rule.at.replace('T', ' ') : sharedRuleText(rule as SharedRule, 'long');
  return [when, schedule.timezone].join(SCHEDULE_SEPARATOR);
}

/** Orbit's opening, from the schedule as it is now. */
export async function scheduleChangeOpening(tx: Tx, schedule: Schedule): Promise<ScheduleChangeOpening> {
  const [names, viewNames] = await Promise.all([
    workspaceNames(tx, schedule.ownerId, [schedule.workspaceId]),
    scheduleViewNames(tx, schedule.ownerId, [schedule]),
  ]);
  const engine = (schedule.createdFromSessionId && viewNames.engines.get(schedule.createdFromSessionId)) || null;
  return {
    scheduleId: schedule.id,
    title: schedule.title,
    revision: schedule.revision,
    does: scheduleReadBack(schedule),
    when: whenText(schedule),
    runsIn: scheduleRunsInText(names.get(schedule.workspaceId) ?? 'a deleted workspace', engine),
    may: scheduleMayText(schedule.accessLevel),
    costs: scheduleCostsText(schedule.envelopeRunsPerWeek),
  };
}

/**
 * What delivery appends to every message of a change conversation, after the person's words (recorded as the
 * control plane's note, runner-api/control-plane-note.ts): which schedule this conversation changes, as it is at
 * this delivery, and how to change it. Read now, so a message after a change sees the schedule it left.
 */
export async function appendScheduleChangeNote(
  tx: Tx,
  input: { ownerId: string; scheduleId: string },
  content: string | undefined,
): Promise<string | undefined> {
  const schedule = await tx.schedule.findFirst({ where: { id: input.scheduleId, ownerId: input.ownerId } });
  if (!schedule) return content;
  const now = await scheduleChangeOpening(tx, schedule);
  const last = await tx.scheduleRun.findFirst({
    where: { scheduleId: schedule.id, plannedAt: { lte: new Date() } },
    orderBy: { plannedAt: 'desc' },
    select: { plannedAt: true, startedAt: true, state: true, summary: true },
  });
  const id = uuidToBase62(schedule.id);
  const block = [
    `<orbit_schedule_change schedule_id="${id}" revision="${schedule.revision}" state="${schedule.state}">`,
    `This conversation changes the scheduled task "${schedule.title}". The person's words above say what to change.`,
    `Now: ${now.when}. Runs in ${now.runsIn}. May: ${now.may}. Costs: ${now.costs}.`,
    `What it does: ${now.does}`,
    `What was asked when it was created: ${schedule.intent}`,
    // The rest of the card the person sees above this conversation (docs/mocks/schedule-run-session/02-not-started).
    nextRunLine(schedule),
    ...(schedule.note ? [`${englishT(SCHEDULE_COPY.inspector.notesForNextRun)}: ${schedule.note}`] : []),
    ...(last ? [lastRunLine(last, schedule.timezone)] : []),
    `Change it with mcp__orbit__schedule_update (scheduleId "${id}"), or pause, resume or end it with the schedule tools. `
      + 'A change inside what the person allowed applies at once and can be undone; one that needs more runs, '
      + 'more access or another workspace becomes a card the person allows. Change only this schedule, and ask '
      + 'back only for what only the person can decide.',
    '</orbit_schedule_change>',
  ].join('\n');
  return [content ?? '', block].join('\n\n');
}

/** "2026-12-05 06:00", in the schedule's zone. */
function localTime(at: Date, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(at).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** The card's first line, for the agent: when the next run is, or why there is none. */
function nextRunLine(schedule: Pick<Schedule, 'state' | 'nextDueAt' | 'timezone' | 'rule'>): string {
  if (schedule.state === 'PAUSED') return 'Next run: none while it is paused.';
  if (schedule.state === 'HELD') return 'Next run: none while it is held.';
  if (schedule.state === 'ENDED') return 'Next run: none; it has ended.';
  if ((schedule.rule as unknown as ScheduleRule).kind === 'WHEN') return 'Next run: when its condition holds.';
  if (!schedule.nextDueAt) return 'Next run: none planned.';
  return `Next run: ${localTime(schedule.nextDueAt, schedule.timezone)} (${schedule.timezone}).`;
}

/** The card's Last line, for the agent: when, how it ended, and what it reported. */
function lastRunLine(
  run: { plannedAt: Date; startedAt: Date | null; state: string; summary: string | null },
  timezone: string,
): string {
  const when = localTime(run.startedAt ?? run.plannedAt, timezone);
  return `Last run: ${when} · ${run.state}${run.summary ? ` · ${run.summary}` : ''}`;
}
