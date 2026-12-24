// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DoneRequest } from '@orbit/shared';
import { ProjectDoneCard, ProjectWhyNotDoneCard } from './ProjectSettlementCard';
import {
  PROJECT_DONE_COPY,
  WHY_NOT_DONE_NEEDS_CALL_DETAIL,
  WHY_NOT_DONE_ON_MAIN,
  WHY_NOT_DONE_WAITING_DETAIL,
  landedOn,
  landingReasonLabel,
  projectDoneCardTally,
  projectDoneReceiptTally,
  projectDoneTally,
  projectWhyNotDoneTally,
  whyNotDoneNeedsCallDetail,
  whyNotDoneOn,
  whyNotDoneWaitingDetail,
} from '../lib/projectDone';

const project = {
  id: 'p1',
  title: 'Project closeout',
  status: 'OPEN' as const,
  acceptanceCriteriaItems: [
    { id: 'c1', ordinal: 1, text: 'The release is on main' },
    { id: 'c2', ordinal: 2, text: 'The live check was completed' },
  ],
  derivedDone: {
    status: 'OPEN' as const,
    done: false,
    withheld: ['CRITERION_UNLANDED'],
    confirmation: 'CONFIRMED' as const,
    criteria: [
      { definitionId: 'c1', satisfied: true, landing: 'LANDED' as const, landingReason: null },
      { definitionId: 'c2', satisfied: true, landing: 'LANDED' as const, landingReason: 'NOTHING_TO_LAND' as const },
    ],
    counts: {
      criteria: 2,
      met: 2,
      landed: 2,
      onMain: 1,
      byReason: { IN_FLIGHT: 0, ON_PROJECT_BRANCH: 0, NOTHING_TO_LAND: 1, NO_RECEIPT: 0, CODELESS: 0 },
    },
  },
};

const request: DoneRequest = {
  criteriaDigest: 'digest-1',
  judgment: 'The goal is met. I checked the release evidence below.',
  gaps: [{
    criterionKey: 'c2',
    title: 'The live check was completed',
    whyNotProven: 'The task made no commits.',
    coordinatorChecked: 'main contains the release files',
    evidenceRefs: ['run-42'],
  }],
};

describe('owner project settlement card', () => {
  it('renders the coordinator call, server counts, gaps, checked line, and both answers', () => {
    const html = renderToStaticMarkup(
      <ProjectDoneCard
        project={project}
        doneRequest={request}
        standing={{
          state: 'CONFIRMED',
          confirmed: true,
          currentVersion: { digest: 'digest-1', material: [] },
          confirmation: { criteriaDigest: 'digest-1', criteriaMaterial: [], confirmedAt: '2026-09-29T00:00:00Z', confirmedById: 'u1' },
        }}
        onRecordDone={() => {}}
        onNotYet={() => {}}
      />,
    );
    expect(html).toContain(PROJECT_DONE_COPY.heading);
    expect(html).toContain(PROJECT_DONE_COPY.coordinatorCall);
    expect(html).toContain('2 met · 1 landed on main · 1 nothing to land');
    expect(html).toContain(PROJECT_DONE_COPY.whatOrbitCantProve);
    expect(html).toContain('Coordinator checked');
    expect(html).toContain('Orbit checked');
    expect(html).toContain(PROJECT_DONE_COPY.recordAsDone);
    expect(html).toContain(PROJECT_DONE_COPY.notYet);
  });

  it('uses only the unified counts for the tally', () => {
    expect(projectDoneTally(project.derivedDone.counts)).toBe(
      '2 criteria · 2 met · 1 landed on main · 1 nothing to land',
    );
  });

  it('keeps the card and receipt count copy to the three effect counts', () => {
    expect(projectDoneCardTally(project.derivedDone.counts)).toBe(
      '2 met · 1 landed on main · 1 nothing to land',
    );
    expect(projectDoneReceiptTally(project.derivedDone.counts, 1)).toBe(
      '2 criteria met · 1 landed on main · 1 nothing to land · 1 gaps accepted',
    );
    // Its parts add up to the criteria: no "2 met" counted a second time beside where they are.
    expect(projectWhyNotDoneTally(project.derivedDone)).toBe(
      '2 criteria · 1 on main · 1 nothing to land',
    );
  });

  it('does not offer Ask the coordinator when the only gaps are already being handled', () => {
    const html = renderToStaticMarkup(
      <ProjectWhyNotDoneCard
        project={{
          ...project,
          derivedDone: {
            ...project.derivedDone,
            criteria: [{ definitionId: 'c1', satisfied: true, landing: 'ON_INTEGRATION_LINE', landingReason: 'IN_FLIGHT' as const }],
            counts: {
              criteria: 1,
              met: 1,
              landed: 0,
              onMain: 0,
              byReason: { IN_FLIGHT: 1, ON_PROJECT_BRANCH: 0, NOTHING_TO_LAND: 0, NO_RECEIPT: 0, CODELESS: 0 },
            },
          },
        }}
        openItems={{ withCoordinator: [{ itemId: 'i1' } as never] }}
        onAskCoordinator={vi.fn()}
      />,
    );
    expect(html).toContain(PROJECT_DONE_COPY.waitingOnWork);
    expect(html).toContain(PROJECT_DONE_COPY.coordinatorIsOnIt);
    expect(html).not.toContain('Ask the coordinator to handle it');
  });

  it('keeps unmet codeless work in Waiting on work instead of treating it as settled', () => {
    const html = renderToStaticMarkup(
      <ProjectWhyNotDoneCard
        project={{
          ...project,
          derivedDone: {
            ...project.derivedDone,
            done: false,
            criteria: [{
              definitionId: 'c2',
              satisfied: false,
              landing: 'UNKNOWN' as const,
              landingReason: 'CODELESS' as const,
            }],
            counts: {
              criteria: 1,
              met: 0,
              landed: 0,
              onMain: 0,
              byReason: { IN_FLIGHT: 0, ON_PROJECT_BRANCH: 0, NOTHING_TO_LAND: 0, NO_RECEIPT: 0, CODELESS: 1 },
            },
          },
        }}
      />,
    );
    expect(html).toContain(PROJECT_DONE_COPY.waitingOnWork);
    expect(html).not.toContain(PROJECT_DONE_COPY.thisProjectIsDone);
  });
});

describe('the done cards, by the project’s main branch', () => {
  // Met work in each lane the cards name: on the main branch, in flight, and merged outside Orbit.
  const lanes = {
    ...project,
    derivedDone: {
      ...project.derivedDone,
      criteria: [
        { definitionId: 'c1', satisfied: true, landing: 'LANDED' as const, landingReason: null },
        { definitionId: 'c2', satisfied: true, landing: 'ON_INTEGRATION_LINE' as const, landingReason: 'IN_FLIGHT' as const },
        { definitionId: 'c3', satisfied: true, landing: 'UNKNOWN' as const, landingReason: 'NO_RECEIPT' as const },
      ],
      counts: {
        criteria: 3, met: 3, landed: 1, onMain: 1,
        byReason: { IN_FLIGHT: 1, ON_PROJECT_BRANCH: 0, NOTHING_TO_LAND: 0, NO_RECEIPT: 1, CODELESS: 0 },
      },
    },
    acceptanceCriteriaItems: [
      ...project.acceptanceCriteriaItems,
      { id: 'c3', ordinal: 3, text: 'The hotfix is merged' },
    ],
  };
  const on = (upstreamRef: string) => ({ ...lanes, integration: { upstreamRef } });

  it('says main word for word as before for a project on main', () => {
    expect([whyNotDoneOn(), whyNotDoneOn('main')]).toEqual(['on main', WHY_NOT_DONE_ON_MAIN]);
    expect([whyNotDoneWaitingDetail(), whyNotDoneWaitingDetail('main')])
      .toEqual(['Goes to main after the merge check — the coordinator is handling it.', WHY_NOT_DONE_WAITING_DETAIL]);
    expect([whyNotDoneNeedsCallDetail(), whyNotDoneNeedsCallDetail('main')]).toEqual([
      'Orbit saw no merge for it. The coordinator checked main has it and asked you to record the project done.',
      WHY_NOT_DONE_NEEDS_CALL_DETAIL,
    ]);
    expect([landedOn(), landedOn('main')]).toEqual(['landed on main', PROJECT_DONE_COPY.landedOnMain]);
    expect(landingReasonLabel(null)).toBe('Landed on main');
    for (const doc of [lanes, on('main')]) {
      const card = renderToStaticMarkup(<ProjectDoneCard project={doc} onRecordDone={() => {}} onNotYet={() => {}} />);
      expect(card).toContain('3 met · 1 landed on main<');
      expect(card).not.toContain('Orbit cannot prove this criterion');
      const why = renderToStaticMarkup(<ProjectWhyNotDoneCard project={doc} />);
      expect(why).toContain('3 criteria · 1 on main · 1 in flight · 1 merged outside Orbit');
      expect(why).toContain('Goes to main after the merge check — the coordinator is handling it.');
      expect(why).toContain('Orbit saw no merge for it. The coordinator checked main has it and asked you to record the project done.');
    }
  });

  it('names master in the tallies, the reasons and the details for a project on master', () => {
    const counts = lanes.derivedDone.counts;
    expect(projectDoneTally(counts, 'master')).toBe('3 criteria · 3 met · 1 landed on master · 1 in flight · 1 merged outside Orbit');
    expect(projectDoneCardTally(counts, 'master')).toBe('3 met · 1 landed on master');
    expect(projectDoneReceiptTally(counts, 2, 'master')).toBe('3 criteria met · 1 landed on master · 0 nothing to land · 2 gaps accepted');
    expect(projectWhyNotDoneTally(lanes.derivedDone, 'master')).toBe('3 criteria · 1 on master · 1 in flight · 1 merged outside Orbit');
    expect(landingReasonLabel(null, 'master')).toBe('Landed on master');
    expect(landingReasonLabel('IN_FLIGHT', 'master')).toBe('In flight');
    const card = renderToStaticMarkup(<ProjectDoneCard project={on('master')} onRecordDone={() => {}} onNotYet={() => {}} />);
    expect(card).toContain('3 met · 1 landed on master<');
    expect(card).not.toContain('Orbit cannot prove this criterion');
    // The rows are open now, so the criterion's own words are on the card; nothing else says main.
    expect(card.replace('The release is on main', '')).not.toContain('on main');
    const receipt = renderToStaticMarkup(<ProjectDoneCard project={{ ...on('master'), status: 'DONE', doneBy: 'OWNER' }} />);
    expect(receipt).toContain('3 criteria met · 1 landed on master · 0 nothing to land · 0 gaps accepted');
    const why = renderToStaticMarkup(<ProjectWhyNotDoneCard project={on('master')} />);
    expect(why).toContain('3 criteria · 1 on master · 1 in flight · 1 merged outside Orbit');
    expect(why).toContain('Goes to master after the merge check — the coordinator is handling it.');
    expect(why).toContain('Orbit saw no merge for it. The coordinator checked master has it and asked you to record the project done.');
    expect(renderToStaticMarkup(<ProjectWhyNotDoneCard project={{ ...on('master'), status: 'DONE' }} />))
      .toContain('3 criteria · 1 on master · 1 in flight · 1 merged outside Orbit');
  });

  it('leads with Not yet… on escalated RECORD_AS_DONE with ON_PROJECT_BRANCH findings and groups warnings', () => {
    const html = renderToStaticMarkup(
      <ProjectDoneCard
        project={{
          id: 'p1',
          title: 'Apple session pagination',
          status: 'OPEN',
          acceptanceCriteriaItems: [1, 2, 3, 4, 5].map((n) => ({ id: `c${n}`, key: `c${n}`, ordinal: n, text: `Criterion ${n}` })),
          derivedDone: {
            status: 'OPEN',
            done: false,
            withheld: ['CRITERION_UNLANDED'],
            confirmation: 'CONFIRMED',
            counts: {
              criteria: 5,
              met: 5,
              landed: 0,
              onMain: 0,
              byReason: { IN_FLIGHT: 0, ON_PROJECT_BRANCH: 5, NOTHING_TO_LAND: 0, NO_RECEIPT: 0, NO_BRANCH: 0, CODELESS: 0 },
            },
            criteria: [1, 2, 3, 4, 5].map((n) => ({
              definitionId: `c${n}`,
              satisfied: true,
              landing: 'ON_INTEGRATION_LINE' as const,
              landingReason: 'ON_PROJECT_BRANCH' as const,
            })),
          },
        }}
        escalated
        doneCheck={{
          criteriaDigest: '0'.repeat(64),
          stateDigest: '1'.repeat(64),
          ready: true,
          findings: [1, 2, 3, 4, 5].map((n) => ({
            severity: 'WARN' as const,
            code: 'DONE_CRITERION_UNLANDED' as const,
            message: `criterion ${n} on project branch`,
            requiredAction: 'Submit landing candidate.',
            criterion: { key: `c${n}`, ordinal: n, text: `Criterion ${n}` },
            reason: 'ON_PROJECT_BRANCH' as const,
            tasks: [],
            items: [],
            jobs: [],
          })),
        }}
        onRecordDone={() => {}}
        onNotYet={() => {}}
        onAskCoordinatorToLand={() => {}}
      />,
    );
    expect(html).toContain(PROJECT_DONE_COPY.escalatedMeta);
    expect(html).toContain('5 on the project branch');
    expect(html).toContain('is-met is-warn">met · On the project branch');
    expect(html).toContain('Criteria 1–5 are on the project branch, not on main yet');
    expect(html).toContain('Recording it done does not merge this work into main.');
    expect(html).toContain('Land project branch on main');
    expect(html).toContain(`card-action--primary">${PROJECT_DONE_COPY.notYet}<`);
    expect(html).toContain(`card-action--override">${PROJECT_DONE_COPY.recordAsDoneAnyway}<`);
  });

  it('omits the project-branch merge disclaimer when no finding is ON_PROJECT_BRANCH', () => {
    const html = renderToStaticMarkup(
      <ProjectDoneCard
        project={on('main')}
        escalated
        doneCheck={{
          criteriaDigest: '0'.repeat(64),
          stateDigest: '1'.repeat(64),
          ready: true,
          findings: [
            {
              severity: 'WARN' as const,
              code: 'DONE_CRITERION_UNLANDED' as const,
              message: 'criterion 3 not on main',
              requiredAction: 'Check main.',
              criterion: { key: 'c3', ordinal: 3, text: 'Criterion 3' },
              reason: 'NO_RECEIPT' as const,
              tasks: [],
              items: [],
              jobs: [],
            },
          ],
        }}
        onRecordDone={() => {}}
        onNotYet={() => {}}
      />,
    );
    expect(html).toContain('Criterion 3 is not on main');
    expect(html).not.toContain('Recording it done does not merge this work into main.');
  });
});
