import { describe, expect, it } from 'vitest';
import { approvalKeys, newApprovalLanding, waitingSessions, type WaitingSession } from './approvalLanding';
import type { SessionProjectEntry } from './sessionProjects';

type Row = WaitingSession & { waitingKind?: string };
const needsYou = (s: Row) => (s.pendingApprovals ?? 0) > 0 && s.waitingKind !== 'START_REQUEST';
const session = (row: Row): SessionProjectEntry<Row> => ({ ...row, kind: 'session' }) as SessionProjectEntry<Row>;
const project = (projectId: string, coordinator: Row, waiting: Row[]): SessionProjectEntry<Row> =>
  ({ kind: 'project', projectId, coordinator, members: [coordinator, ...waiting], waiting }) as unknown as SessionProjectEntry<Row>;

const coordinator: Row = { id: 'coord', pendingApprovals: 0 };
const merges: Row = { id: 'p118', pendingApprovals: 1 };
const chat: Row = { id: 'chat', pendingApprovals: 0 };

describe('approval landing on entering a workspace', () => {
  it("opens the project's waiting member, not its coordinator, with the project's column", () => {
    const waiting = waitingSessions([project('ceph', coordinator, [merges]), session(chat)], needsYou);
    expect(newApprovalLanding(waiting, undefined)).toEqual({ session: merges, projectId: 'ceph' });
  });

  it('lets an approval already waiting when the owner left keep them where they were', () => {
    const entries = [project('ceph', coordinator, [merges]), session(chat)];
    const seen = new Set(waitingSessions(entries, needsYou).flatMap(({ session: s }) => approvalKeys(s)));
    expect(newApprovalLanding(waitingSessions(entries, needsYou), seen)).toBeNull();
  });

  it('opens an approval that came in after they left, passing over the one they had seen', () => {
    const seen = new Set(approvalKeys(merges));
    const later: Row = { id: 'fresh', pendingApprovals: 1, ownerItems: [{ itemId: 'item-1' }] };
    const waiting = waitingSessions([project('ceph', coordinator, [merges]), session(later)], needsYou);
    expect(newApprovalLanding(waiting, seen)?.session.id).toBe('fresh');
  });

  it("counts a second approval on a session they had seen waiting", () => {
    const seen = new Set(approvalKeys(merges));
    const waiting = waitingSessions([project('ceph', coordinator, [{ ...merges, pendingApprovals: 2 }])], needsYou);
    expect(newApprovalLanding(waiting, seen)?.session.id).toBe('p118');
  });

  it('counts a new owner item on a session they had seen waiting', () => {
    const before: Row = { id: 's', pendingApprovals: 1, ownerItems: [{ itemId: 'a' }] };
    const after: Row = { id: 's', pendingApprovals: 1, ownerItems: [{ itemId: 'b' }] };
    expect(newApprovalLanding(waitingSessions([session(after)], needsYou), new Set(approvalKeys(before)))?.session.id).toBe('s');
  });

  it('passes over a project waiting only to be started', () => {
    const start: Row = { id: 'start', pendingApprovals: 1, waitingKind: 'START_REQUEST' };
    expect(newApprovalLanding(waitingSessions([session(start)], needsYou), undefined)).toBeNull();
  });
});
