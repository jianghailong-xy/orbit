/**
 * What the Orbit models gateway sends DeepSeek for a request an engine made (docs/orbit-models-design.md §5.2), and
 * its own count of the input (§5.3). Pure: no I/O, no database.
 */
type Json = Record<string, unknown>;

/** The most output one request may ask for, which is what OpenCode asks for. */
export const ORBIT_MODELS_MAX_TOKENS = 32_000;

/** Stands where a block Orbit models do not take was, so that a message is never left empty and the model can say so. */
export const LEFT_OUT = '[Orbit left out an attachment of a kind this model does not take.]';

/**
 * The request as it goes upstream: only the fields OpenCode was recorded sending (§11.5), rebuilt rather than copied,
 * so nothing else an engine or a person adds reaches DeepSeek. That leaves out every server-side tool (a web search is
 * a tool with a `type` of its own) and the Files API, whose cost no hold covers, and the engine's own `metadata`.
 */
export function orbitModelsRequest(body: Json, model: string, userId: string): Json {
  const thinking = pick(body.thinking, ['type', 'budget_tokens']);
  return {
    model,
    max_tokens: maxTokens(body.max_tokens),
    stream: true,
    metadata: { user_id: userId },
    ...(body.system === undefined ? {} : { system: blocks(body.system, ['text']) }),
    messages: list(body.messages).map((message) => ({ role: message.role, content: blocks(message.content, MESSAGE_BLOCKS) })),
    ...(Array.isArray(body.tools) ? { tools: list(body.tools).filter(isClientTool).map((tool) => pick(tool, TOOL_FIELDS)) } : {}),
    ...(thinking ? { thinking } : {}),
  };
}

/** Lowered to the cap, and the cap itself for a request that names no usable number. */
function maxTokens(asked: unknown): number {
  return typeof asked === 'number' && asked >= 1 ? Math.min(Math.floor(asked), ORBIT_MODELS_MAX_TOKENS) : ORBIT_MODELS_MAX_TOKENS;
}

const TOOL_FIELDS = ['name', 'description', 'input_schema', 'cache_control'];

/** A tool the engine runs itself. Anthropic's server tools are the ones with a `type` other than `custom`. */
function isClientTool(tool: Json): boolean {
  return tool.type === undefined || tool.type === null || tool.type === 'custom';
}

const MESSAGE_BLOCKS = ['text', 'thinking', 'tool_use', 'tool_result', 'image'];
const BLOCK_FIELDS: Readonly<Record<string, readonly string[]>> = {
  text: ['type', 'text', 'cache_control'],
  thinking: ['type', 'thinking', 'signature'],
  tool_use: ['type', 'id', 'name', 'input', 'cache_control'],
  tool_result: ['type', 'tool_use_id', 'content', 'cache_control'],
  image: ['type', 'source', 'cache_control'],
};

/** A `content` or `system`: a string as it is, or its blocks, each of a kind in `kinds` with its own fields alone. */
function blocks(content: unknown, kinds: readonly string[]): unknown {
  if (!Array.isArray(content)) return content;
  return list(content).map((block) => {
    const type = String(block.type);
    if (!kinds.includes(type) || (type === 'image' && !isInlineImage(block))) return { type: 'text', text: LEFT_OUT };
    const kept = pick(block, BLOCK_FIELDS[type])!;
    if (type === 'image') kept.source = pick(block.source, ['type', 'media_type', 'data']);
    if (type === 'tool_result' && block.content !== undefined) kept.content = blocks(block.content, ['text', 'image']);
    return kept;
  });
}

/** An image whose bytes are in the request; the others name a URL or a stored file. */
function isInlineImage(block: Json): boolean {
  return (block.source as Json | undefined)?.type === 'base64';
}

/** The objects of a list; what is not one, a request of this shape has no use for. */
function list(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((item): item is Json => !!item && typeof item === 'object') : [];
}

function pick(value: unknown, fields: readonly string[]): Json | null {
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(fields.filter((field) => (value as Json)[field] !== undefined).map((field) => [field, (value as Json)[field]]));
}

/** What DeepSeek counts for an image at most, whatever its size (§11.3). */
const IMAGE_TOKENS = 1_024;

/**
 * Orbit's own estimate of the input tokens of a request orbitModelsRequest built: the UTF-8 bytes of its messages,
 * system and tools without image data, divided by 3, plus IMAGE_TOKENS an image. It covered 105 of the probe's 106
 * requests (§11.3). Only a block that is an image is one: the same shape inside a tool's input counts as the text it is.
 */
export function estimateOrbitModelsInput(request: Json): number {
  let images = 0;
  const withoutImageData = (content: unknown): unknown => {
    if (!Array.isArray(content)) return content;
    return (content as Json[]).map((block) => {
      if (block.type === 'image') {
        images += 1;
        return { type: 'image' };
      }
      return block.type === 'tool_result' ? { ...block, content: withoutImageData(block.content) } : block;
    });
  };
  const messages = (request.messages as Json[]).map((message) => ({ ...message, content: withoutImageData(message.content) }));
  const text = JSON.stringify({ messages, system: request.system, tools: request.tools });
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3) + images * IMAGE_TOKENS;
}
