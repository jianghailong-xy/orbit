import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/**
 * Every door that resolves a decision card (`owner-cards.ts`: EVIDENCE, OWNER_CONFIRMATION,
 * CRITERIA_DECISION, STANDARD_SET, DONE_REQUEST, RECORD_AS_DONE) or an owner open item
 * (`readOwnerItemSessionIds`) must nudge `scheduleBadgeSync(ownerId)` after committing.
 *
 * `PushService.sendDecisionCard` writes `aps.badge = ids.length` and records `badgeState`,
 * so resolving any of those cards without scheduling a badge reconcile left backgrounded iOS
 * devices stuck with a stale badge (`1`) even when nothing needed the owner.
 */

const SRC = path.resolve(__dirname, '../../src');

function sliceMethod(relativePath: string, signature: string, nextBoundary: string): string {
  const source = readFileSync(path.join(SRC, relativePath), 'utf8');
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `${relativePath}: could not find "${signature}"`);
  const end = source.indexOf(nextBoundary, start + signature.length);
  assert.ok(end > start, `${relativePath}: could not find "${nextBoundary}" after "${signature}"`);
  return source.slice(start, end);
}

test('every decision-card resolution door calls scheduleBadgeSync(ownerId)', () => {
  const doors: Array<{ name: string; file: string; start: string; end: string }> = [
    {
      name: 'OWNER_CONFIRMATION (TaskOwnerConfirmationService.decide)',
      file: 'tasks/task-owner-confirmation.service.ts',
      start: '  async decide(',
      end: '  private confirm(',
    },
    {
      name: 'EVIDENCE (TaskCompletionEvidenceService.decide)',
      file: 'tasks/task-completion-evidence.service.ts',
      start: '  async decide(',
      end: '  async list(',
    },
    {
      name: 'CRITERIA_DECISION (ProjectsService.decideCriteriaChange)',
      file: 'projects/projects.service.ts',
      start: '  async decideCriteriaChange(',
      end: '  private async tellUndecidableEvidenceOfProject(',
    },
    {
      name: 'STANDARD_SET (ProjectAcceptanceService.confirmStandardSet)',
      file: 'projects/project-acceptance.service.ts',
      start: '  async confirmStandardSet(',
      end: '  async readProjectDoneCheck(',
    },
    {
      name: 'DONE_REQUEST / RECORD_AS_DONE (ProjectAcceptanceService.recordProjectDone)',
      file: 'projects/project-acceptance.service.ts',
      start: '  async recordProjectDone(',
      end: '  async startProject(',
    },
  ];

  for (const door of doors) {
    const body = sliceMethod(door.file, door.start, door.end);
    assert.match(
      body,
      /\bscheduleBadgeSync\(ownerId\)/,
      `${door.name} must call scheduleBadgeSync(ownerId) after commit so backgrounded devices clear the badge`,
    );
  }
});

test('every owner open-item resolution door calls scheduleBadgeSync(ownerId)', () => {
  const doors: Array<{ name: string; start: string; end: string }> = [
    {
      name: 'answerOpenItem',
      start: '  async answerOpenItem(',
      end: '  recordRuling(',
    },
    {
      name: 'declineDoneRequest',
      start: '  async declineDoneRequest(',
      end: '  async returnToCoordinator(',
    },
    {
      name: 'returnToCoordinator',
      start: '  async returnToCoordinator(',
      end: '  async handOver(',
    },
    {
      name: 'resolveOpenItem',
      start: '  async resolveOpenItem(',
      end: '  async acceptOpenItem(',
    },
    {
      name: 'acceptOpenItem',
      start: '  async acceptOpenItem(',
      end: '  async observeIntegration(',
    },
  ];

  for (const door of doors) {
    const body = sliceMethod('projects/project-open-item.service.ts', door.start, door.end);
    assert.match(
      body,
      /\bscheduleBadgeSync\(ownerId\)/,
      `ProjectOpenItemService.${door.name} must call scheduleBadgeSync(ownerId) after commit`,
    );
  }
});
