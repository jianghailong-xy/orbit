/** One file a Feishu message carries, as its content names it. */
export interface FeishuMessageFile {
  /** The `type` the resource download takes: `image`, or `file` for files, audio and video. */
  type: 'image' | 'file';
  key: string;
  /** The sender's name for it; null when Feishu gives none (an image, a voice message). */
  name: string | null;
}

/** What a person sent: the words, and the files with them. One of the two is never empty. */
export interface FeishuMessageContent {
  text: string;
  files: FeishuMessageFile[];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * The words and files of a message event (im.message.receive_v1): text, rich text (`post`), an image, a file, a voice
 * message or a video. Null for a kind that carries neither as far as a bot can read it — a sticker, a card, forwarded
 * messages — and for an empty message. In a group the @mentions are dropped, the bot's own being one of them. Pure.
 */
export function messageContentOf(payload: unknown): FeishuMessageContent | null {
  const message = obj(obj(obj(payload).event).message);
  let content: Json;
  try {
    content = obj(JSON.parse(str(message.content) ?? ''));
  } catch {
    return null;
  }
  const group = message.chat_type === 'group';
  const files: FeishuMessageFile[] = [];
  const add = (type: FeishuMessageFile['type'], key: unknown, name: string | null) => {
    const k = str(key);
    if (k && !files.some((file) => file.key === k)) files.push({ type, key: k, name });
  };
  let text = '';
  switch (message.message_type) {
    case 'text':
      text = str(content.text) ?? '';
      if (group) text = text.replace(/@_user_\d+/g, ' ');
      break;
    case 'image':
      add('image', content.image_key, null);
      break;
    case 'file':
      add('file', content.file_key, str(content.file_name) ?? null);
      break;
    case 'audio':
      add('file', content.file_key, 'audio.opus');
      break;
    case 'media':
      add('file', content.file_key, str(content.file_name) ?? 'video.mp4');
      break;
    case 'post': {
      const lines = (Array.isArray(content.content) ? content.content : []).map((line) =>
        (Array.isArray(line) ? line : []).map((element) => {
          const e = obj(element);
          switch (e.tag) {
            case 'img':
              add('image', e.image_key, null);
              return '';
            case 'media':
              add('file', e.file_key, 'video.mp4');
              return '';
            case 'at':
              return group ? ' ' : `@${str(e.user_name) ?? str(e.user_id) ?? ''}`;
            case 'a': {
              const [words, href] = [str(e.text) ?? '', str(e.href) ?? ''];
              return href === '' || href === words ? words : `${words} (${href})`;
            }
            case 'code_block':
              return `\`\`\`${(str(e.language) ?? '').toLowerCase()}\n${(str(e.text) ?? '').replace(/\n$/, '')}\n\`\`\``;
            default:
              return str(e.text) ?? '';
          }
        }).join(''));
      text = [str(content.title) ?? '', ...lines].join('\n');
      break;
    }
  }
  text = text.trim();
  return text === '' && files.length === 0 ? null : { text, files };
}
