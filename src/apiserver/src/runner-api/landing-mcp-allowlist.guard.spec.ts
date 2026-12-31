import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isLandingSessionMcpToolAllowed,
  isLandingSessionRouteAllowed,
} from './landing-mcp-allowlist.guard';

test('POLICY_GATE allows read-only system, storage, runner, sandbox, project, task, and wiki tools & routes', () => {
  for (const tool of [
    'policy_gate_submit_plan',
    'policy_gate_record_verdict',
    'policy_gate_amend_plan',
    'wiki_search',
    'wiki_read',
    'wiki_get',
    'runner_list',
    'runner_engine_install_status',
    'agent_list',
    'model_tier_list',
    'sandbox_list',
    'browser_status',
    'settings_get',
    'guide',
    'file_list',
    'file_fetch',
    'drive_list',
    'drive_get',
    'project_get',
    'project_integration_get',
    'project_landing_get',
    'project_crossings',
    'merge_receipts',
    'task_list',
    'task_get',
    'task_labels',
    'task_evidence_list',
    'task_attribution',
    'task_dependency_graph',
    'tasklist_list',
    'tasklist_get',
    'condition_get',
  ]) {
    assert.equal(isLandingSessionMcpToolAllowed('POLICY_GATE', tool), true, `POLICY_GATE must allow tool ${tool}`);
  }

  for (const [method, url] of [
    ['GET', '/api/runner/wiki/search?q=landing'],
    ['GET', '/api/runner/runners'],
    ['GET', '/api/runner/runners/r-1/engine-install'],
    ['GET', '/api/runner/agents'],
    ['GET', '/api/runner/model-tiers'],
    ['GET', '/api/runner/sandboxes'],
    ['GET', '/api/runner/sandboxes/page?limit=10'],
    ['GET', '/api/runner/browser'],
    ['GET', '/api/runner/settings'],
    ['GET', '/api/runner/files?sessionId=s1'],
    ['GET', '/api/runner/sessions/s1/files/f1'],
    ['GET', '/api/runner/sessions/s1/attachments/f1'],
    ['GET', '/api/runner/drive/list?path=/'],
    ['GET', '/api/runner/drive/stat?path=/README.md'],
    ['GET', '/api/runner/drive/manifest?path=/README.md'],
    ['GET', '/api/runner/drive/chunks/deadbeef'],
    ['GET', '/api/runner/drive/usage'],
    ['GET', '/api/runner/drive/changes'],
    ['GET', '/api/runner/projects/p1'],
    ['GET', '/api/runner/projects/p1/integration'],
    ['GET', '/api/runner/projects/p1/landings?candidateId=c1'],
    ['GET', '/api/runner/projects/p1/handoffs'],
    ['GET', '/api/runner/sessions/s1/merge-receipts'],
    ['GET', '/api/runner/tasks'],
    ['GET', '/api/runner/tasks/page?limit=10'],
    ['GET', '/api/runner/tasks/labels'],
    ['GET', '/api/runner/tasks/t1'],
    ['GET', '/api/runner/tasks/t1/evidence'],
    ['GET', '/api/runner/tasks/t1/attribution'],
    ['GET', '/api/runner/tasks/t1/dependency-graph'],
    ['GET', '/api/runner/tasks/t1/progress'],
    ['GET', '/api/runner/task-lists'],
    ['GET', '/api/runner/task-lists/tl1'],
    ['GET', '/api/runner/conditions/cond1'],
    ['POST', '/api/runner/projects/p1/landings/c1/policy-gate/plan'],
    ['POST', '/api/runner/projects/p1/landings/c1/policy-gate/verdict'],
    ['POST', '/api/runner/projects/p1/landings/c1/policy-gate/amend'],
  ] as const) {
    assert.equal(isLandingSessionRouteAllowed('POLICY_GATE', method, url), true, `POLICY_GATE must allow ${method} ${url}`);
  }
});

test('POLICY_GATE blocks mutations, compute execution, orchestration, cross-session reads, and owner channels', () => {
  for (const tool of [
    'task_create',
    'task_update',
    'task_delete',
    'task_start',
    'project_create',
    'project_update',
    'project_delete',
    'project_merge_evidence',
    'wiki_propose',
    'wiki_note',
    'wiki_draft',
    'merge_receipt',
    'landing_submit_candidate',
    'landing_policy_propose_change',
    'landing_hold_request',
    'landing_hold_release',
    'verifier_report_step_result',
    'session_create',
    'session_list',
    'session_search',
    'session_get',
    'session_turns',
    'session_send',
    'delegate',
    'subagent_send',
    'sandbox_create',
    'sandbox_wake',
    'sandbox_stop',
    'sandbox_delete',
    'sandbox_mount',
    'sandbox_unmount',
    'sandbox_extend',
    'browser_open',
    'browser_clear_logins',
    'browser_request_sign_in',
    'bg_run',
    'bg_kill',
    'file_upload',
    'file_pin',
    'drive_put',
    'drive_move',
    'drive_delete',
    'drive_sync',
    'runner_delete',
    'runner_engine_install',
    'agent_create',
    'agent_update',
    'agent_delete',
    'provider_create',
    'settings_propose',
    'ask_owner',
    'request_owner_action',
    'notify',
  ]) {
    assert.equal(isLandingSessionMcpToolAllowed('POLICY_GATE', tool), false, `POLICY_GATE must block tool ${tool}`);
  }

  for (const [method, url] of [
    ['POST', '/api/runner/tasks'],
    ['PATCH', '/api/runner/tasks/t1'],
    ['DELETE', '/api/runner/tasks/t1'],
    ['POST', '/api/runner/projects'],
    ['PATCH', '/api/runner/projects/p1'],
    ['POST', '/api/runner/wiki/notes'],
    ['POST', '/api/runner/wiki/changesets'],
    ['POST', '/api/runner/sessions'],
    ['GET', '/api/runner/sessions'],
    ['GET', '/api/runner/sessions/search?q=secret'],
    ['GET', '/api/runner/sessions/s1'],
    ['GET', '/api/runner/sessions/s1/turns'],
    ['POST', '/api/runner/sandboxes'],
    ['POST', '/api/runner/sandboxes/sb1/stop'],
    ['DELETE', '/api/runner/sandboxes/sb1'],
    ['POST', '/api/runner/browser/open'],
    ['POST', '/api/runner/browser/sign-in-requests'],
    ['POST', '/api/runner/settings-proposals'],
    ['POST', '/api/runner/drive/create'],
    ['POST', '/api/runner/drive/commit'],
    ['POST', '/api/runner/drive/delete'],
    ['POST', '/api/runner/drive/rename'],
    ['POST', '/api/runner/sessions/s1/files'],
    ['DELETE', '/api/runner/runners/r1'],
    ['POST', '/api/runner/runners/r1/engine-install'],
    ['POST', '/api/runner/agents'],
    ['POST', '/api/runner/owner-requests'],
    ['POST', '/api/runner/projects/p1/landings/c1/steps/st1/verifier-result'],
  ] as const) {
    assert.equal(isLandingSessionRouteAllowed('POLICY_GATE', method, url), false, `POLICY_GATE must block ${method} ${url}`);
  }
});

test('LANDING_VERIFIER allows paginated sandbox_list and file_fetch attachment downloads', () => {
  assert.equal(isLandingSessionRouteAllowed('LANDING_VERIFIER', 'GET', '/api/runner/sandboxes/page?limit=10'), true);
  assert.equal(isLandingSessionRouteAllowed('LANDING_VERIFIER', 'GET', '/api/runner/sessions/s1/attachments/f1'), true);
  assert.equal(isLandingSessionRouteAllowed('LANDING_VERIFIER', 'POST', '/api/runner/browser/sign-in-requests'), false);
});

test('policy_gate_amend_plan belongs to POLICY_GATE alone (docs/landing-agent-first-design.md §8.4)', () => {
  assert.equal(isLandingSessionMcpToolAllowed('POLICY_GATE', 'policy_gate_amend_plan'), true);
  assert.equal(isLandingSessionMcpToolAllowed('LANDING_VERIFIER', 'policy_gate_amend_plan'), false);
  assert.equal(isLandingSessionRouteAllowed('LANDING_VERIFIER', 'POST', '/api/runner/projects/p1/landings/c1/policy-gate/amend'), false);
});
