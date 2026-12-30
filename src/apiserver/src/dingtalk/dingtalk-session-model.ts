import { BadRequestException } from '@nestjs/common';
import type { DingTalkApp, Prisma } from '@prisma/client';
import { AgentProvider, ENGINE_CLI_NAMES, isEngine, type DingTalkSessionModel } from '@orbit/shared';
import { keyRowForSlug } from '../providers/engine-provider';
import { ownsModel } from '../providers/preset-overlay';
import { sharedPoolScope } from '../providers/usable-pools';
import type { SessionsService } from '../sessions/sessions.service';

/**
 * What the sessions a DingTalk bot starts run on (docs/design/dingtalk-images-model-streaming.md §3). Two doors change it, and both check it
 * here: the owner's Settings (`DingTalkAppService.change`) and a settings card an agent proposed (owner-requests).
 */

type Saved = Pick<DingTalkApp, 'defaultEngine' | 'defaultProvider' | 'defaultModel'>;

/** The columns it is kept in. */
export const SESSION_MODEL_COLUMNS = { defaultEngine: true, defaultProvider: true, defaultModel: true } as const;

/** The choice as an app holds it; null follows the workspace. */
export function newSessionModelOf(row: Saved): DingTalkSessionModel | null {
  return row.defaultEngine && row.defaultProvider
    ? { engine: row.defaultEngine, provider: row.defaultProvider, model: row.defaultModel }
    : null;
}

export function sessionModelColumns(choice: DingTalkSessionModel | null): Saved {
  return { defaultEngine: choice?.engine ?? null, defaultProvider: choice?.provider ?? null, defaultModel: choice?.model ?? null };
}

/**
 * The choice as sessions store it, once a session could start on it now; refused 400 otherwise. An engine's own sign-in is refused,
 * since a group may run on another machine than the direct chat. A key's model has to be one it offers; a pool's was checked with the
 * start. DeepSeek Harness's models are the machine's own, so one of those is taken as chosen. No engine is the provider's first.
 */
export async function checkedSessionModel(
  sessions: SessionsService, ownerId: string, choice: { engine: string | null; provider: string; model: string | null },
): Promise<DingTalkSessionModel> {
  const { engine, provider, credential } = await sessions.assertStartResolves(ownerId, choice);
  if (credential.kind !== 'key' && credential.kind !== 'pool') throw new BadRequestException('Choose an API key or an account pool.');
  const { model } = choice;
  if (model !== null && credential.kind === 'key' && engine !== AgentProvider.DSH
    && credential.row.defaultModel !== model && !ownsModel(credential.row, model)) {
    throw new BadRequestException(`${credential.row.label} does not offer the model ${model}.`);
  }
  return { engine, provider, model };
}

/** The name of the key or pool an account knows by `slug`; null for one it cannot use, or an engine's own sign-in. */
export async function keyOrPoolLabel(db: Prisma.TransactionClient, ownerId: string, slug: string): Promise<string | null> {
  const named = await keyRowForSlug(db, ownerId, slug)
    ?? await db.providerPool.findFirst({ where: { slug, OR: [{ ownerId }, sharedPoolScope(ownerId)] }, select: { label: true } });
  return named?.label ?? null;
}

const engineName = (engine: string): string => (isEngine(engine) ? ENGINE_CLI_NAMES[engine] : engine);

/** What a card calls a choice: the key's or pool's name and the engine, `Company gateway · Claude Code`. A removed one goes by its slug. */
export async function sessionModelLabel(db: Prisma.TransactionClient, ownerId: string, choice: DingTalkSessionModel): Promise<string> {
  const { engine, provider: slug } = choice;
  return `${(await keyOrPoolLabel(db, ownerId, slug)) ?? slug} · ${engineName(engine)}`;
}

/** What a started session runs on, as its owner's chat is told: `Company gateway · glm-5.3`. */
export async function runsOnLabel(
  db: Prisma.TransactionClient, session: { ownerId: string; engine: string | null; provider: string; model: string | null },
): Promise<string> {
  const { ownerId, engine, provider, model } = session;
  const name = isEngine(provider) ? engineName(engine ?? provider) : (await keyOrPoolLabel(db, ownerId, provider)) ?? provider;
  return model ? `${name} · ${model}` : name;
}
