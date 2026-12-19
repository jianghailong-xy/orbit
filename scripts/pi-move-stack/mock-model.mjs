// A stand-in Anthropic Messages endpoint for the PI move stack: no model, no key. It answers only from what it was sent,
// so an answer naming the code proves the code reached PI's request after the move:
//   - a message stating "the code is <CODE>" is answered "Noted.";
//   - a question for the code is answered with the last "the code is <CODE>" found anywhere in the request (system
//     prompt and every message, so a handoff prepended to the question counts), or "I do not know the code." if none;
//   - anything else is answered "OK.".
// Every request body is appended to <log> as one JSON line with its time and the answer given.
//   usage: node mock-model.mjs <port> <log.jsonl>
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [port, log] = [Number(process.argv[2]), process.argv[3]];
const CODE = /the code is ([A-Z0-9-]+)/g;

function text(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? text(b.content) : '')).join('\n');
}

function answer(req) {
  const msgs = req.messages ?? [];
  const last = [...msgs].reverse().find((m) => m.role === 'user');
  const asked = last ? text(last.content) : '';
  const all = [text(req.system), ...msgs.map((m) => text(m.content))].join('\n');
  const found = [...all.matchAll(CODE)].map((m) => m[1]);
  if (/what is the code/i.test(asked)) return found.length ? `The code is ${found.at(-1)}.` : 'I do not know the code.';
  if ([...asked.matchAll(CODE)].length) return 'Noted.';
  return 'OK.';
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

let n = 0;
createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method !== 'POST' || !new URL(req.url, 'http://mock').pathname.endsWith('/messages')) {
      appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), unanswered: `${req.method} ${req.url}` }) + '\n');
      res.writeHead(404).end();
      return;
    }
    const parsed = JSON.parse(body);
    const reply = answer(parsed);
    appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), n, reply, request: parsed }) + '\n');
    const id = `msg_${n++}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    sse(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: parsed.model,
      content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } });
    sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
    sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } });
    sse(res, 'message_stop', { type: 'message_stop' });
    res.end();
  });
}).listen(port, '127.0.0.1', () => console.log(`mock model on 127.0.0.1:${port}`));
