import type { Prisma } from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { accountName } from './codex-login-gateway';
import { usablePoolScope } from './usable-pools';

/**
 * Which models a Codex pool of ChatGPT accounts can run (incident 2026-12-13): the backend answers
 * `GET /codex/models` per account and plan, the pool gateway keeps each account's answer with the plan it
 * was read under (migration 2297, PoolLoginGatewayService.readModels), and what the pool offers is every
 * model at least one of its ACTIVE accounts' answers lists. Before any account's list is read — and while
 * one of them has none for its current plan — nothing is known to be missing, so the pool offers the
 * runner's Codex catalogue as it always did (null here). So does a pool holding an API key that can run:
 * a key runs OpenAI's API, whose models are that catalogue.
 */

/** An account as these read it: its state, its plan now, and the list read under `modelsPlan`. */
export interface AccountModelsRow {
  state: string;
  plan: string | null;
  models: unknown;
  modelsPlan: string | null;
}

/** The columns the reads below need, as a Prisma select. */
export const ACCOUNT_MODELS_SELECT = { state: true, plan: true, models: true, modelsPlan: true } as const;

/**
 * The model slugs a `GET /codex/models` answer lists — `{ models: [{ slug, … }] }`, the shape `codex debug
 * models` prints (runner-go codex_models.go) — or null for an answer that lists none: an empty or
 * unreadable list is no reason to offer nothing.
 */
export function parseCodexModels(body: unknown): string[] | null {
  const models = (body as { models?: unknown } | null | undefined)?.models;
  if (!Array.isArray(models)) return null;
  const slugs = models
    .map((entry) => (entry as { slug?: unknown } | null)?.slug)
    .filter((slug): slug is string => typeof slug === 'string' && slug.trim() !== '')
    .map((slug) => slug.trim());
  return slugs.length > 0 ? [...new Set(slugs)] : null;
}

/** The account's list when it was read under the plan it is on now; null when unread or read under another. */
export function accountModels(row: AccountModelsRow): string[] | null {
  if ((row.modelsPlan ?? null) !== (row.plan ?? null)) return null;
  return Array.isArray(row.models) && row.models.every((slug) => typeof slug === 'string') && row.models.length > 0
    ? (row.models as string[])
    : null;
}

/**
 * What the pool offers: every model one of its ACTIVE accounts can run, in the order first listed — or
 * null for "the runner catalogue, unfiltered": no ACTIVE account, one whose list for its plan is unread, or
 * an API key of the pool that can run.
 */
export function poolOfferedModels(accounts: readonly AccountModelsRow[], keyCanRun: boolean): string[] | null {
  if (keyCanRun) return null;
  const active = accounts.filter((account) => account.state === 'ACTIVE');
  if (active.length === 0) return null;
  const offered: string[] = [];
  for (const account of active) {
    const models = accountModels(account);
    if (!models) return null;
    for (const model of models) if (!offered.includes(model)) offered.push(model);
  }
  return offered;
}

/** Whether one of a pool's API keys can run: switched on and not refused (codexPoolUnavailableReason's test). */
export const keyCanRun = (keys: ReadonlyArray<{ enabled: boolean; state: string }>): boolean =>
  keys.some((key) => key.enabled && key.state === 'ACTIVE');

/** poolOfferedModels for the pool `poolId`, read from the database. */
export async function readPoolOfferedModels(db: Prisma.TransactionClient, poolId: string): Promise<string[] | null> {
  const [accounts, keys] = await Promise.all([
    db.poolCodexLogin.findMany({ where: { poolId }, orderBy: [{ createdAt: 'asc' }, { accountId: 'asc' }], select: ACCOUNT_MODELS_SELECT }),
    db.poolApiKey.findMany({ where: { poolId }, select: { enabled: true, state: true } }),
  ]);
  return poolOfferedModels(accounts, keyCanRun(keys));
}

/** What the backend's refusal said: its text, from whichever of the shapes it answers in. */
function refusalText(body: unknown): { message: string; code: string | null } {
  const record = (body ?? {}) as { detail?: unknown; message?: unknown; code?: unknown; error?: unknown };
  const error = record.error && typeof record.error === 'object' ? (record.error as { message?: unknown; code?: unknown }) : null;
  const message = [error?.message, record.detail, record.message, typeof record.error === 'string' ? record.error : undefined]
    .find((value): value is string => typeof value === 'string' && value !== '') ?? '';
  const code = [error?.code, record.code].find((value): value is string => typeof value === 'string' && value !== '') ?? null;
  return { message, code };
}

/** The backend's words when an account's plan does not include the model a turn asked for. */
const NOT_IN_PLAN = /model is not supported when using codex with a chatgpt account/i;
/** The codes such a refusal may carry instead of (or beside) those words. None has been recorded yet. */
const NOT_IN_PLAN_CODES = new Set(['model_not_supported', 'unsupported_model', 'model_not_supported_for_plan']);

/**
 * Whether a whole answer is the backend refusing the turn's model for this account's plan ("The
 * 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.", a 400), and the model
 * it names when it names one.
 */
export function planModelRefusal(status: number, body: unknown): { model: string | null } | null {
  if (status !== 400 && status !== 403 && status !== 404) return null;
  const { message, code } = refusalText(body);
  if (!NOT_IN_PLAN.test(message) && !(code && NOT_IN_PLAN_CODES.has(code.toLowerCase()))) return null;
  return { model: /'([^']+)'/.exec(message)?.[1] ?? null };
}

/** `models`, named for a sentence: at most eight of them, then how many more. */
function modelList(models: readonly string[]): string {
  const shown = models.slice(0, 8).join(', ');
  return models.length > 8 ? `${shown} and ${models.length - 8} more` : shown;
}

/** "the free plan", or "a plan" when the account's plan is unknown. */
export const planName = (plan: string | null) => (plan ? `the ${plan} plan` : 'a plan');

/**
 * Why a turn on a Codex pool's ChatGPT account failed when the backend refused its model for the account's
 * plan: the account (its email, else `…AB12`, as every pool line names one), its plan, the model, what the
 * pool can run instead, and what to do — the failed turn's error and the transcript's line alike.
 */
export function planModelRefusalMessage(
  login: { email: string | null; accountId: string },
  poolLabel: string,
  plan: string | null,
  model: string,
  offered: readonly string[] | null,
): string {
  const instead = offered && offered.length > 0 ? ` Models "${poolLabel}" can run: ${modelList(offered)}.` : '';
  return `The ChatGPT account ${accountName(login)} on "${poolLabel}" is on ${planName(plan)}, which does not include ${model}.` +
    `${instead} Upgrade that account's plan, or sign in a paid ChatGPT account on the pool's page.`;
}

/**
 * Why a door refuses to start `model` on a Codex pool that does not offer it (poolOfferedModels), or null
 * when it does, or when what it offers is not known. Names the plans of the pool's accounts, what it can
 * run, and what to do.
 */
export async function codexPoolModelRefusal(
  db: Prisma.TransactionClient,
  ownerId: string,
  slug: string,
  model: string | null | undefined,
): Promise<string | null> {
  const asked = model?.trim();
  if (!asked) return null;
  const pool = await db.providerPool.findFirst({
    where: {
      slug,
      engine: AgentProvider.CODEX,
      ...usablePoolScope(ownerId),
    },
    select: { id: true, label: true },
  });
  if (!pool) return null;
  const offered = await readPoolOfferedModels(db, pool.id);
  if (!offered || offered.includes(asked)) return null;
  const accounts = await db.poolCodexLogin.findMany({
    where: { poolId: pool.id, state: 'ACTIVE' },
    orderBy: [{ createdAt: 'asc' }, { accountId: 'asc' }],
    select: { email: true, accountId: true, plan: true },
  });
  const plans = accounts.map((account) => `${accountName(account)} is on ${planName(account.plan)}`).join('; ');
  return `${asked} is not included in the plans of the ChatGPT accounts on "${pool.label}" (${plans}).` +
    ` Models it can run: ${modelList(offered)}.` +
    ` Pick one of those, upgrade an account's plan, or sign in a paid ChatGPT account on the pool's page.`;
}

/**
 * The pool view's field for what poolOfferedModels said (GET /providers/pools, provider_list): `offeredModels`
 * when it is known, nothing when it is not — so a client that reads it filters the runner's Codex catalogue
 * by it, and one that does not offers that catalogue, as before. Not `models`: a client copies a pool's
 * fields into a provider row (Android ProviderEngines.poolRow), where `models` is the row's own model table.
 */
export const offeredModelsField = (offered: string[] | null): { offeredModels?: string[] } =>
  offered ? { offeredModels: offered } : {};

/**
 * Unwrap Orbit's own pool-gateway `orbit_pool_model_not_in_plan` JSON refusal when an older runner stored
 * the raw HTTP 400 body as `session.error`, returning its human-readable message or null for anything else.
 */
export function unwrapPoolPlanRefusalError(error: string | null | undefined): string | null {
  const trimmed = error?.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as { error?: { type?: unknown; code?: unknown; message?: unknown } } | null;
    if (
      parsed?.error?.type === 'orbit_gateway' &&
      parsed.error.code === 'orbit_pool_model_not_in_plan' &&
      typeof parsed.error.message === 'string' &&
      parsed.error.message.trim()
    ) {
      return parsed.error.message.trim();
    }
  } catch {
    return null;
  }
  return null;
}
