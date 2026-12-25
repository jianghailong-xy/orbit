import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTranslator } from './i18n/generated/keys';
import { messages } from './i18n/generated/zh-Hans';
import { parseTaskProgress } from './taskProgress';
import {
  agentDetail,
  agentLane,
  agentNow,
  progressBadge,
  progressDuration,
  progressFooter,
  progressPhaseGroups,
  progressTrayLine,
  workflowTitle,
} from './taskProgressCopy';

// The same table OrbitKit's TaskProgressCopyParityTests reads: a word changed here without the
// Swift port (or the other way round) turns one of the two suites red.
const golden = JSON.parse(readFileSync(path.resolve(__dirname, 'taskProgressCopy.golden.json'), 'utf8'));

describe('taskProgressCopy — golden table', () => {
  it('retains optional workflow transcript linkage without requiring it from older runners', () => {
    const progress = parseTaskProgress({
      toolUseId: 'workflow',
      agents: [
        { index: 1, label: 'reader', transcriptKey: 'workflow:workflow-agent:a' },
        { index: 2, label: 'legacy' },
        { index: 3, label: 'invalid', transcriptKey: 12 },
      ],
    })!;
    expect(progress.agents.map((agent) => agent.transcriptKey)).toEqual(['workflow:workflow-agent:a', undefined, undefined]);
  });

  for (const c of golden.cases) {
    it(c.name, () => {
      const p = parseTaskProgress(c.progress)!;
      expect(progressBadge(p)).toBe(c.badge);
      expect(progressTrayLine(p)).toBe(c.trayLine);
      expect(progressFooter(p)).toBe(c.footer);
      expect(
        progressPhaseGroups(p).map((g) => ({
          title: g.title,
          done: g.done,
          total: g.total,
          agents: g.agents.map((a) => ({ label: a.label, lane: agentLane(a), detail: agentDetail(a), now: agentNow(a) })),
        })),
      ).toEqual(c.groups);
    });
  }

  it('durations', () => {
    for (const [ms, text] of golden.durations) expect(progressDuration(ms)).toBe(text);
  });

  for (const t of golden.titles) {
    it(`workflow title: ${t.name}`, () => {
      const progress = t.progressDescription ? parseTaskProgress({ toolUseId: 'x', description: t.progressDescription }) : null;
      expect(workflowTitle(t.input, t.result, progress) ?? null).toBe(t.title);
    });
  }
});

describe('taskProgressCopy — in Chinese', () => {
  const zh = createTranslator('zh-Hans', messages).t;
  const progress = (agents: unknown[], usage?: unknown) => parseTaskProgress({ toolUseId: 'w', agents, usage })!;

  it('words an agent’s row', () => {
    const [failed, cached, queued, running] = progress([
      { index: 1, label: 'a', error: 'boom' },
      { index: 2, label: 'b', state: 'done', cached: true },
      { index: 3, label: 'c', state: 'queued' },
      { index: 4, label: 'd', state: 'running', toolCalls: 3 },
    ]).agents.map((agent) => agentDetail(agent, zh));
    expect([failed, cached, queued, running]).toEqual(['失败', '已缓存', '排队中', '3 次工具']);
  });

  it('words the footer, the tray line and the durations', () => {
    const p = progress(
      [{ index: 1, label: 'design:graph', state: 'running' }, { index: 2, label: 'x', state: 'done' }],
      { toolUses: 113, durationMs: 17 * 60_000 },
    );
    expect(progressFooter(p, zh)).toBe('113 次工具调用 · 17 分钟');
    expect(progressTrayLine(p, zh)).toBe('1/2 · design:graph 运行中 · 113 次工具调用');
    expect([45_000, 3_600_000, 3_900_000].map((ms) => progressDuration(ms, zh))).toEqual(['45 秒', '1 小时', '1 小时 5 分钟']);
  });
});
