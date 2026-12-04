import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { publicOrigin } from '../email/email-settings.service';
import { PushService } from '../push/push.service';
import { MODEL_TIER_SIZES, type ModelTierSize } from '../tasks/model-tier-table';

/**
 * What the server's admins are told about the adaptive tiers (docs/model-tier-adaptive-design.md §7.5): one
 * notification for each applied change, and one for each announced standing. The daily job calls `announce` after the
 * transaction that wrote the event has committed, once per event; it writes a Skipped or Shown worse event only when
 * that state begins, which is what keeps those two from repeating daily.
 */

/** The raw counts over the window of the row and of the bar: what a person can check against the task list. */
export interface TierNoticeCounts {
  rowRuns: number;
  rowPasses: number;
  barRuns: number;
  barPasses: number;
}

type Tiers = Partial<Record<ModelTierSize, string>>;

interface Subject {
  rowName: string;
  /** The tier added, removed, benched at, skipped at or shown worse. */
  tier: ModelTierSize;
}

/** One decision as its event records it, reduced to what its text reads. */
export type ModelTierNotice =
  | (Subject & { kind: 'PROMOTE'; evidence: TierNoticeCounts })
  | (Subject & { kind: 'DEMOTE'; tiersBefore: Tiers; tiersAfter: Tiers; evidence: TierNoticeCounts & { readTier?: ModelTierSize } })
  | (Subject & { kind: 'BENCH'; evidence: TierNoticeCounts })
  | (Subject & { kind: 'SKIPPED_ENGINES_DISAGREE'; evidence: { engines: Array<{ engine: string; runs: number; passes: number }> } })
  | (Subject & {
    kind: 'SHOWN_WORSE';
    tiersAfter: Tiers;
    /** `presumedTiers`: the row's higher tiers with too few runs of their own, where it ranks last too (§6.10). */
    evidence: TierNoticeCounts & { presumedTiers: ModelTierSize[] };
  });

const percent = (passes: number, runs: number) => `${Math.round((100 * passes) / runs)} %`;

const list = (items: readonly string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const sizesOf = (tiers: Tiers) => MODEL_TIER_SIZES.filter((size) => tiers[size] !== undefined);

const tiersNamed = (sizes: readonly string[]) => `${sizes.length === 1 ? 'tier' : 'tiers'} ${list(sizes)}`;

/** "6 of 21 first runs passed (29 %), against 83 % for the other tier S models (250 of 300)". */
function againstTier(tier: ModelTierSize, counts: TierNoticeCounts, runs: string): string {
  return `${counts.rowPasses} of ${counts.rowRuns} ${runs} passed (${percent(counts.rowPasses, counts.rowRuns)}), `
    + `against ${percent(counts.barPasses, counts.barRuns)} for the other tier ${tier} models `
    + `(${counts.barPasses} of ${counts.barRuns})`;
}

export function modelTierNoticeText(notice: ModelTierNotice): { title: string; message: string } {
  const { rowName, tier } = notice;
  switch (notice.kind) {
    case 'PROMOTE': {
      const counts = notice.evidence;
      return {
        title: `${rowName} now also serves tier ${tier}`,
        message: `In its tier trial, ${counts.rowPasses} of ${counts.rowRuns} tier ${tier} tasks passed first time `
          + `(${percent(counts.rowPasses, counts.rowRuns)}), against ${percent(counts.barPasses, counts.barRuns)} for the `
          + `other models on the same kind of task (${counts.barPasses} of ${counts.barRuns}). `
          + 'Undo or lock it in Admin → Model tiers.',
      };
    }
    case 'DEMOTE': {
      // A row that served this tier alone was given the one below (§4.6): it serves that now, not still.
      const left = sizesOf(notice.tiersAfter);
      const serves = left.every((size) => notice.tiersBefore[size] !== undefined)
        ? `It still serves ${list(left)}.` : `It now serves tier ${list(left)} instead.`;
      // Too few runs at the tier removed: the row was read at the highest tier with enough, and the presumption is
      // that a model that fails a tier's work is not better at the tier above (§12).
      const read = notice.evidence.readTier;
      const reason = read
        ? `Tier ${tier} has too few runs of its own, so the row was read at tier ${read}: ${againstTier(read, notice.evidence, `first runs at tier ${read}`)}`
        : againstTier(tier, notice.evidence, `first runs at tier ${tier}`);
      return {
        title: `${rowName} no longer serves tier ${tier}`,
        message: `${reason}. ${serves} Undo or lock it in Admin → Model tiers.`,
      };
    }
    case 'BENCH':
      return {
        title: `${rowName} is no longer routed automatically`,
        message: `At tier ${tier}, its only tier, ${againstTier(tier, notice.evidence, 'first runs')}. `
          + 'It can still be chosen by name. Put it back in Admin → Model tiers.',
      };
    case 'SKIPPED_ENGINES_DISAGREE': {
      const engines = notice.evidence.engines.map((split, index) =>
        `${split.passes} of ${split.runs}${index === 0 ? ' first runs passed' : ''} on ${split.engine}`);
      return {
        title: `${rowName} was not moved: its results differ by engine`,
        message: `At tier ${tier}, ${list(engines)}. Lock the row, or change which engines its provider runs on.`,
      };
    }
    case 'SHOWN_WORSE': {
      const held = sizesOf(notice.tiersAfter);
      const presumed = notice.evidence.presumedTiers;
      const top = held[held.length - 1]!;
      const last = [tier, ...presumed];
      const unjudged = presumed.includes(top)
        ? `, and ${tiersNamed(presumed)} ${presumed.length === 1 ? 'has' : 'have'} too few runs to judge it there`
        : '';
      const ranks = last.length === 1 ? `at ${tier}` : last.length === 2 ? 'at both' : `at ${list(last)}`;
      return {
        title: `${rowName} is below the other tier ${tier} models`,
        message: `${againstTier(tier, notice.evidence, `first runs at tier ${tier}`)}. `
          + `It keeps ${tiersNamed(held)}: only a model's top tier is changed automatically${unjudged}. `
          + `It now ranks last ${ranks} and gets no more exploration runs at ${tier}. `
          + 'Change its tiers or lock it in Admin → Model tiers.',
      };
    }
  }
}

@Injectable()
export class ModelTierNotices {
  private readonly log = new Logger(ModelTierNotices.name);

  constructor(private readonly prisma: PrismaService, private readonly push: PushService) {}

  /** Tell every enabled administrator, each on their own devices. Never throws: the decision is already written. */
  async announce(notice: ModelTierNotice): Promise<void> {
    try {
      const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN', disabledAt: null }, select: { id: true } });
      const input = { ...modelTierNoticeText(notice), priority: 'normal' as const, url: `${publicOrigin()}/admin/model-tiers` };
      await Promise.all(admins.map((admin) => this.push.notifyOwner(admin.id, input)
        .catch((error: unknown) => this.warn(notice, error))));
    } catch (error) {
      this.warn(notice, error);
    }
  }

  private warn(notice: ModelTierNotice, error: unknown): void {
    this.log.warn(`${notice.kind} notice for ${notice.rowName} not sent: ${(error as Error)?.message}`);
  }
}
