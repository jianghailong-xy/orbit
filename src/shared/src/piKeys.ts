/**
 * Which configured keys PI (`@earendil-works/pi-coding-agent`) can run on, and how Orbit synthesizes
 * each key's dialect-normalized provider entry for PI's `models.json` (docs/pi-runtime-contract.md §7.1).
 *
 * PI speaks all four model-API dialects (`anthropic-messages`, `openai-responses`, `openai-completions`,
 * `google-generative-ai`) in one resident RPC process. A Cursor User API Key speaks Cursor's own
 * non-model API and is excluded, as are Claude subscription tokens (`sk-ant-oat…`).
 */
import { keyDialect, type KeyDialect } from './openCodeKeys';

/** The four model-API dialects PI speaks: every configured key dialect except Cursor's. */
export type PiDialect = Exclude<KeyDialect, 'cursor'>;

/** PI `models.json` provider `api` field values verified in P0 §7.1. */
export type PiApiProtocol =
  | 'anthropic-messages'
  | 'openai-responses'
  | 'openai-completions'
  | 'google-generative-ai';

/** The dialect of a key PI can spend, or null for an unknown runtime or a Cursor key. */
export function piDialect(runtime?: string | null): PiDialect | null {
  const dialect = keyDialect(runtime);
  return dialect === 'cursor' ? null : dialect;
}

/** The `api` protocol PI's `models.json` uses for each Orbit key dialect (docs/pi-runtime-contract.md §7.1). */
export const PI_DIALECT_API: Readonly<Record<PiDialect, PiApiProtocol>> = {
  anthropic: 'anthropic-messages',
  openai: 'openai-responses',
  'openai-compatible': 'openai-completions',
  gemini: 'google-generative-ai',
};

/**
 * Normalize a key row's `baseUrl` for PI's `models.json` (docs/pi-runtime-contract.md §7.1):
 *  - `anthropic-messages` appends `/v1/messages` to `baseUrl`, so a trailing `/v1` is stripped to
 *    avoid `/v1/v1/messages` (preset URLs like `https://api.anthropic.com` and
 *    `https://api.deepseek.com/anthropic` keep their path intact).
 *  - `openai-responses` and `openai-completions` expect `/v1` in `baseUrl` and append `/responses`
 *    or `/chat/completions`, matching Orbit's stored OpenAI and Moonshot base URLs.
 *  - `google-generative-ai` appends `/models/<id>:streamGenerateContent` and expects `/v1beta` in
 *    `baseUrl`, whereas Orbit's Gemini preset stores the bare host.
 */
export function piBaseUrl(dialect: PiDialect, baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (dialect === 'anthropic') return trimmed.replace(/\/v1$/i, '');
  if (dialect === 'gemini') return /\/v1(beta)?$/i.test(trimmed) ? trimmed : `${trimmed}/v1beta`;
  return trimmed;
}

const KEY_PREFIX = 'orbit-';

/** PI `models.json` provider id synthesized for the configured key `slug`. */
export const piKeyProvider = (slug: string): string => `${KEY_PREFIX}${slug}`;

/** The runner model selector `<provider>/<model>` handed to the PI driver for a configured key. */
export const piKeyModel = (slug: string, model: string): string => `${piKeyProvider(slug)}/${model}`;

/** The configured key a PI runner model selector names, and the bare model id, or null otherwise. */
export function piKeyOf(model?: string | null): { slug: string; model: string } | null {
  if (!model?.startsWith(KEY_PREFIX)) return null;
  const slash = model.indexOf('/');
  if (slash <= KEY_PREFIX.length || slash === model.length - 1) return null;
  return { slug: model.slice(KEY_PREFIX.length, slash), model: model.slice(slash + 1) };
}
