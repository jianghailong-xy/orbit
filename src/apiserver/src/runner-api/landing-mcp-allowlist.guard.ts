import {
  CallHandler,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Runner } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import type { Observable } from 'rxjs';
import { MACHINE_PROTOCOL } from '../common/machine-protocol';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Server-side MCP allowlist guard for `POLICY_GATE` and `LANDING_VERIFIER` sessions
 * (docs/design/agent-first-landing.md §6.1, §6.4, §9.2).
 *
 * Enforced server-side across every runner HTTP route whenever an authenticated runner calls on
 * behalf of a session (`X-Orbit-Session-Id`) whose `opened_by` is `POLICY_GATE` or
 * `LANDING_VERIFIER`:
 *   - `POLICY_GATE`: read-only system/resource discovery (runners, agents, sandboxes, browser
 *     status, model tiers, settings), read-only storage (files & Drive), read-only Repo Wiki &
 *     project/task/landing context, `policy_gate_submit_plan`, `policy_gate_record_verdict`, and
 *     `policy_gate_amend_plan`.
 *     Blocks all mutations, compute execution, orchestration, cross-session reads, and owner channels.
 *   - `LANDING_VERIFIER`: `file_upload` / file reads, `browser_*` (excluding `browser_request_sign_in`),
 *     `sandbox_*`, `bg_*`, and `verifier_report_step_result`.
 *
 * Runs as an interceptor (after `RunnerAuthGuard` authenticates `req.runner`) and scopes the
 * session lookup to `(id, runner.ownerId, assignedRunnerId = runner.id)` so an unauthenticated
 * caller or cross-tenant session ID never learns whether another account's session is a
 * `POLICY_GATE` or `LANDING_VERIFIER`.
 */

export const LANDING_SESSION_TOOL_FORBIDDEN = 'LANDING_SESSION_TOOL_FORBIDDEN';

export type RestrictedLandingOpenedBy = 'POLICY_GATE' | 'LANDING_VERIFIER';

export function isRestrictedLandingOpenedBy(openedBy: string | null | undefined): openedBy is RestrictedLandingOpenedBy {
  return openedBy === 'POLICY_GATE' || openedBy === 'LANDING_VERIFIER';
}

const POLICY_GATE_MCP_TOOLS: ReadonlySet<string> = new Set([
  // Gate actions (Turn 1 PLANNING + Turn 2 JUDGING, where the reviewer may amend its own plan).
  'policy_gate_submit_plan',
  'policy_gate_record_verdict',
  'policy_gate_amend_plan',
  // Read-only Repo Wiki.
  'wiki_search',
  'wiki_read',
  'wiki_get',
  // Read-only system, runner, sandbox, browser, model-tier & account discovery.
  'runner_list',
  'runner_engine_install_status',
  'agent_list',
  'model_tier_list',
  'sandbox_list',
  'browser_status',
  'settings_get',
  'guide',
  // Read-only storage (session files & Drive).
  'file_list',
  'file_fetch',
  'drive_list',
  'drive_get',
  // Read-only project, landing, task, task-list & condition context.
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
]);

const LANDING_VERIFIER_MCP_TOOLS: ReadonlySet<string> = new Set([
  'file_upload',
  'file_list',
  'file_fetch',
  'browser_status',
  'browser_open',
  'browser_clear_logins',
  'sandbox_create',
  'sandbox_list',
  'sandbox_wake',
  'sandbox_extend',
  'sandbox_stop',
  'sandbox_delete',
  'sandbox_mount',
  'sandbox_unmount',
  'bg_run',
  'bg_list',
  'bg_output',
  'bg_kill',
  'verifier_report_step_result',
]);

/** Pure MCP tool-name allowlist check (§9.2). */
export function isLandingSessionMcpToolAllowed(
  openedBy: RestrictedLandingOpenedBy,
  toolName: string,
): boolean {
  const normalized = toolName.trim();
  if (openedBy === 'POLICY_GATE') return POLICY_GATE_MCP_TOOLS.has(normalized);
  return LANDING_VERIFIER_MCP_TOOLS.has(normalized);
}

/** Normalize a request URL path to `/runner/...` without query string or `/api` prefix. */
export function normalizeRunnerRoutePath(rawUrl: string): string {
  const pathOnly = (rawUrl.split('?')[0] ?? '').replace(/\/+$/u, '');
  if (pathOnly.startsWith('/api/runner')) return pathOnly.slice('/api'.length);
  return pathOnly;
}

const SEG = '[^/]+';

const POLICY_GATE_ALLOWED_ROUTES: ReadonlyArray<{ method: string; pattern: RegExp }> = [
  // Read-only Repo Wiki (`wiki_search`, `wiki_read`, `wiki_get`).
  { method: 'GET', pattern: new RegExp(`^/runner/wiki(?:/.*)?$`) },
  // Read-only system, runner, agent, model-tier, sandbox, browser & settings discovery.
  { method: 'GET', pattern: new RegExp(`^/runner/runners$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/runners/${SEG}/engine-install$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/agents$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/model-tiers$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/sandboxes(?:/page)?$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/browser$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/settings$`) },
  // Read-only storage (`file_list`, `file_fetch`, `drive_list`, `drive_get`).
  { method: 'GET', pattern: new RegExp(`^/runner/files$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/sessions/${SEG}/files/${SEG}$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/sessions/${SEG}/attachments/${SEG}$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/drive/(?:list|stat|manifest|usage|changes)$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/drive/chunks/${SEG}$`) },
  // Read-only project, integration, landing, task, task-list, merge-receipt & condition inspection.
  { method: 'GET', pattern: new RegExp(`^/runner/projects/${SEG}$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/projects/${SEG}/integration$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/projects/${SEG}/landings$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/projects/${SEG}/handoffs$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/sessions/${SEG}/merge-receipts$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/tasks(?:/(?:page|labels))?$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/tasks/${SEG}(?:/(?:evidence|attribution|dependency-graph|progress))?$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/task-lists(?:/${SEG})?$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/conditions/${SEG}$`) },
  // Turn 1 (`PLANNING`): policy_gate_submit_plan.
  { method: 'POST', pattern: new RegExp(`^/runner/projects/${SEG}/landings/${SEG}/policy-gate/plan$`) },
  // Turn 2 (`JUDGING`): policy_gate_record_verdict.
  { method: 'POST', pattern: new RegExp(`^/runner/projects/${SEG}/landings/${SEG}/policy-gate/verdict$`) },
  // Turn 2 (`JUDGING`): policy_gate_amend_plan (docs/landing-agent-first-design.md §3.2).
  { method: 'POST', pattern: new RegExp(`^/runner/projects/${SEG}/landings/${SEG}/policy-gate/amend$`) },
];

const LANDING_VERIFIER_ALLOWED_ROUTES: ReadonlyArray<{ method: string; pattern: RegExp }> = [
  // Verifier result submission (`verifier_report_step_result`).
  { method: 'POST', pattern: new RegExp(`^/runner/projects/${SEG}/landings/${SEG}/steps/${SEG}/verifier-result$`) },
  // File uploads & reads (`file_upload`, `file_list`, `file_fetch`).
  { method: 'GET', pattern: new RegExp(`^/runner/files$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/sessions/${SEG}/files/${SEG}$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/sessions/${SEG}/attachments/${SEG}$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sessions/${SEG}/files$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sessions/${SEG}/attachments$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sessions/${SEG}/file-bundles$`) },
  // Browser isolation & visual checks (`browser_status`, `browser_open`, `browser_clear_logins`).
  // Deliberately excludes `POST /runner/browser/sign-in-requests`.
  { method: 'GET', pattern: new RegExp(`^/runner/browser$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/browser/open$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/browser/clear$`) },
  // Sandboxes (`sandbox_*`).
  { method: 'GET', pattern: new RegExp(`^/runner/sandboxes(?:/page)?$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sandboxes$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sandboxes/${SEG}/wake$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sandboxes/${SEG}/extend$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sandboxes/${SEG}/stop$`) },
  { method: 'DELETE', pattern: new RegExp(`^/runner/sandboxes/${SEG}$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sandboxes/${SEG}/seed/progress$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sandboxes/${SEG}/seed/end$`) },
  // Background job tools (`bg_*`).
  { method: 'POST', pattern: new RegExp(`^/runner/sessions/${SEG}/background-wake$`) },
  { method: 'GET', pattern: new RegExp(`^/runner/sessions/${SEG}/background(?:/.*)?$`) },
  { method: 'POST', pattern: new RegExp(`^/runner/sessions/${SEG}/background(?:/.*)?$`) },
];

/** Pure HTTP route allowlist check for `POLICY_GATE` and `LANDING_VERIFIER` (§9.2). */
export function isLandingSessionRouteAllowed(
  openedBy: RestrictedLandingOpenedBy,
  method: string,
  rawUrl: string,
): boolean {
  const upper = method.toUpperCase();
  const path = normalizeRunnerRoutePath(rawUrl);
  const allowlist = openedBy === 'POLICY_GATE'
    ? POLICY_GATE_ALLOWED_ROUTES
    : LANDING_VERIFIER_ALLOWED_ROUTES;
  return allowlist.some((rule) => rule.method === upper && rule.pattern.test(path));
}

export function landingSessionToolForbidden(
  openedBy: RestrictedLandingOpenedBy,
  method: string,
  path: string,
): ForbiddenException {
  return new ForbiddenException({
    code: LANDING_SESSION_TOOL_FORBIDDEN,
    openedBy,
    method: method.toUpperCase(),
    path,
    message: `${openedBy} sessions are restricted by server-side MCP allowlist and may not call ${method.toUpperCase()} ${path}.`,
  });
}

async function checkLandingSessionAccess(
  prisma: PrismaService,
  context: ExecutionContext,
): Promise<void> {
  // Machine protocol daemon routes are not agent MCP tool calls (`POST /runner/git-credential`
  // enforces its own write/push refusal directly in `RunnerGitCredentialController`).
  if (
    Reflect.getMetadata(MACHINE_PROTOCOL, context.getHandler()) === true
    || Reflect.getMetadata(MACHINE_PROTOCOL, context.getClass()) === true
  ) {
    return;
  }

  const req = context.switchToHttp().getRequest<{
    method?: string;
    originalUrl?: string;
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    runner?: Pick<Runner, 'id' | 'ownerId'>;
  }>();
  const rawUrl = req.originalUrl ?? req.url ?? '';
  const path = normalizeRunnerRoutePath(rawUrl);
  if (!path.startsWith('/runner/')) return;

  const runner = req.runner;
  if (!runner) return;

  const headerRaw = req.headers?.['x-orbit-session-id'];
  const header = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;
  const trimmed = header?.trim();
  if (!trimmed) return;

  let sessionId: string;
  try {
    sessionId = toUuid(trimmed);
  } catch {
    return;
  }

  const session = await prisma.session.findFirst({
    where: {
      id: sessionId,
      ownerId: runner.ownerId,
      assignedRunnerId: runner.id,
      deletedAt: null,
    },
    select: { openedBy: true },
  });
  if (!session || !isRestrictedLandingOpenedBy(session.openedBy)) return;

  const method = req.method ?? 'GET';
  if (!isLandingSessionRouteAllowed(session.openedBy, method, rawUrl)) {
    throw landingSessionToolForbidden(session.openedBy, method, path);
  }
}

/**
 * Global NestJS interceptor enforcing the server-side MCP allowlist on all authenticated runner
 * routes after `RunnerAuthGuard` resolves `req.runner`.
 */
@Injectable()
export class LandingMcpAllowlistInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    await checkLandingSessionAccess(this.prisma, context);
    return next.handle();
  }
}

/** Guard form for controller-level or direct unit-test invocation. */
@Injectable()
export class LandingMcpAllowlistGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await checkLandingSessionAccess(this.prisma, context);
    return true;
  }
}
