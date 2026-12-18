// node mock-gemini.mjs <port> <log> — the fixture model for the hooks-trust walkthrough: a Gemini API that answers
// from a script, on 127.0.0.1 only. No request leaves the machine and no real model is asked anything.
//   a request without tools (agy's title call)         → "Hooks trust walkthrough"
//   a prompt containing RUN-COMMAND, first time round  → one run_command call: `echo fixture-ran`
//   a prompt containing CALL-ORBIT <tool> <json args>  → one call of that Orbit tool, first time round
//   anything else, and every tool result               → a short sentence naming the prompt it answers
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [port, log] = process.argv.slice(2);

function answer(body) {
  const contents = Array.isArray(body.contents) ? body.contents : [];
  if (!Array.isArray(body.tools) || body.tools.length === 0 || contents.length === 0) return { text: 'Hooks trust walkthrough' };
  const last = contents[contents.length - 1];
  if (last?.parts?.some((p) => p.functionResponse)) {
    return { text: JSON.stringify(contents).includes('CALL-ORBIT') ? 'The Orbit call returned.' : 'Done: the command ran after the trusted hook let it through.' };
  }
  const prompts = contents.filter((c) => c.role === 'user').flatMap((c) => c.parts ?? []).map((p) => p.text).filter((t) => typeof t === 'string');
  const prompt = prompts[prompts.length - 1] ?? '';
  const orbit = /CALL-ORBIT (\w+) (\{.*\})/.exec(prompt);
  if (orbit) {
    const [, tool, args] = orbit;
    const named = body.tools.flatMap((t) => t.functionDeclarations ?? []).find((f) => f.name === `mcp_orbit_${tool}`);
    return { functionCall: named
      ? { name: named.name, args: JSON.parse(args) }
      : { name: 'call_mcp_tool', args: { ServerName: 'orbit', ToolName: tool, Arguments: JSON.parse(args) } } };
  }
  if (prompt.includes('RUN-COMMAND')) {
    return { functionCall: { name: 'run_command', args: { CommandLine: 'echo fixture-ran', WaitMsBeforeAsync: 5000, toolSummary: 'Echo a word' } } };
  }
  return { text: 'Hello from the fixture model. Your message was delivered.' };
}

createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* a models list or a probe: answered as a title */ }
    const part = answer(body);
    appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), method: req.method, path: req.url.split('?')[0], reply: part }) + '\n');
    const payload = JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10, totalTokenCount: 60 },
    });
    if (req.url.includes('alt=sse')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${payload}\n\n`);
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(payload);
    }
  });
}).listen(Number(port), '127.0.0.1', () => console.log(`mock gemini on 127.0.0.1:${port}`));
