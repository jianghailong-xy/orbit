// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../api')>()), api }));

import { ProjectIntegrationLine } from './ProjectIntegrationLine';

const PROJECT = 'project19';
const SUMMARY = 'Waiting for the project line to sync: its conflict with main is still open';
let host: HTMLDivElement;
let root: Root;

const job = (over: object = {}) => ({
  jobId: 'job19', kind: 'STAGE_TASK', state: 'QUEUED', taskId: 'task19', taskTitle: 'Sync main',
  phase: null, startedAt: '2026-12-22T17:44:00.000Z', heartbeatAt: null,
  blockingReason: { code: 'WAITING_MAIN_SYNC', summary: SUMMARY }, ...over,
});

async function render(jobs: object[]) {
  const view = {
    line: 'PROJECT_BRANCH', ref: 'project/guide', upstreamRef: 'main', commitsAheadOfUpstream: 1,
    integratingCount: 0, queuedCount: jobs.length, mergeCheckOnTip: 'UNKNOWN', inFlight: null, inFlightJobs: jobs,
  };
  api.mockImplementation(async (path: string) => (path.endsWith('/integration') ? view : null));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(['project', PROJECT, 'integration'], view);
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><ProjectIntegrationLine projectId={PROJECT} started /></MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  api.mockReset();
});

it('says why staging is held and stops it through the owner’s door', async () => {
  await render([job()]);
  expect(host.textContent).toContain('Sync main');
  expect(host.textContent).toContain(SUMMARY);
  await act(async () => host.querySelector<HTMLButtonElement>('.project-land-task-stop')!.click());
  expect(api).toHaveBeenCalledWith(`/projects/${PROJECT}/tasks/task19/integration/stop`, { method: 'POST' });
});

it('draws no Stop for staging that is only waiting its turn, or for a LAND_TASK', async () => {
  await render([
    job({ blockingReason: { code: 'WAITING_DISPATCH', summary: 'Next' } }),
    job({ jobId: 'job20', kind: 'LAND_TASK' }),
  ]);
  expect(host.querySelector('.project-land-task-stop')).toBeNull();
});
