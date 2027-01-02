import { Body, type DynamicModule, Param, Query, RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { AppModule } from '../app.module';
import { PREVIEW_PREFIX_EXCLUSIONS } from '../preview/preview.controller';

/**
 * The external HTTP API reference (docs/api-reference.md), generated from the controllers this
 * application mounts rather than from a hand-kept list.
 *
 * The route set is read the way Nest mounts it — AppModule's imports followed all the way down,
 * as `pat-route-coverage.spec.ts` reads it — and each route's method, path, guards, body type and
 * named query/path parameters come from the metadata the decorators leave behind.
 * `api-reference.spec.ts` fails when the committed document and this renderer disagree, so a
 * controller added, renamed or re-guarded without regenerating the page turns CI red.
 *
 * It deliberately says nothing reflection cannot read: response shapes and status codes belong to
 * the handlers and their DTOs, so the page points at them instead of inventing a schema.
 */

type Controller = new (...args: never[]) => unknown;

/** Who a route admits, in the order the page lists them. */
export const CALLERS = ['public', 'user', 'admin', 'runner', 'channel', 'link gateway', 'domain entry'] as const;
export type Caller = (typeof CALLERS)[number];

export const CALLER_LABELS: Record<Caller, string> = {
  public: 'Anyone who can reach the gateway. A share-link route is also rate-limited per visitor.',
  user:
    'A signed-in person’s access token, or a personal access token with the scope the route declares. ' +
    'A personal access token is the user, so the route’s owner checks apply to it unchanged.',
  admin: 'A signed-in administrator. The role is read from the database on every request, so a promotion or demotion applies at once.',
  runner:
    'A runner’s own credential: its machine token, or an orchestration proof minted for one session and task. ' +
    'Runtime logins never leave the runner machine, so no route here carries a model-provider credential.',
  channel: 'A managed-runner channel’s admission credential.',
  'link gateway': 'The runner link gateway, presenting `RUNNER_LINK_GATEWAY_TOKEN`.',
  'domain entry': 'Orbit’s bare-domain entry proxy, presenting `ORBIT_SERVICE_DOMAIN_ENTRY_SECRET`.',
};

/**
 * What each guard says about the caller. Every guard a mounted route uses must appear here, or
 * `collectApiRoutes` throws — a new guard is a decision about who may call, and the page cannot
 * guess it.
 */
const GUARD_CALLERS: Record<string, Caller> = {
  JwtAuthGuard: 'user',
  AdminRoleGuard: 'admin',
  SessionOwnerGuard: 'user',
  GuestInvitationGuard: 'user',
  WikiRolloutGuard: 'user',
  ManagedRunnerEnabledGuard: 'user',
  ManagedRunnerBrowserEnabledGuard: 'user',
  RunnerAuthGuard: 'runner',
  RunnerSessionAuthGuard: 'runner',
  ManagedRunnerAdmissionGuard: 'channel',
  RunnerLinkGatewayGuard: 'link gateway',
  RunnerLinkGatewayCallGuard: 'link gateway',
  PublicSurfaceGuard: 'public',
  SharedStreamGuard: 'public',
  // The help doors: open signed out; a credential sent along only says whether the reader is an admin.
  HelpReaderGuard: 'public',
  // The Drive switch admits nobody by itself: the drive door's credential guard says who, and the download link's
  // signed token, which no guard checks, keeps it public.
  DriveEnabledGuard: 'public',
  // The sandbox switch admits nobody by itself (it only answers 404 while off): the credential guard beside it, the
  // owner's login or a runner's, says who.
  SandboxesAvailableGuard: 'public',
  // The hosted services switch admits nobody by itself (404 while off): the credential guard beside it says who.
  ServicesAvailableGuard: 'public',
  // The billing switch admits nobody by itself (404 while off): AdminRoleGuard beside it says who.
  BillingEnabledGuard: 'public',
  // Orbit's bare-domain entry proxy, presenting Authorization: Bearer <ORBIT_SERVICE_DOMAIN_ENTRY_SECRET>.
  ServiceDomainEntryGuard: 'domain entry',
};

const REQUEST_METHODS: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.DELETE]: 'DELETE',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.ALL]: 'ALL',
  [RequestMethod.OPTIONS]: 'OPTIONS',
  [RequestMethod.HEAD]: 'HEAD',
  [RequestMethod.SEARCH]: 'SEARCH',
};

export interface ApiRoute {
  method: string;
  path: string;
  caller: Caller;
  guards: string[];
  body?: string;
  query: string[];
  params: string[];
  handler: string;
}

/** Every controller the production application mounts. */
async function mountedControllers(): Promise<Set<Controller>> {
  const seen = new Set<unknown>();
  const controllers = new Set<Controller>();
  const visit = async (entry: unknown): Promise<void> => {
    // ConfigModule.forRoot() is a promise of its module; forwardRef(() => X) names one lazily.
    let node = await entry;
    if (node && typeof node === 'object' && 'forwardRef' in node) {
      node = (node as { forwardRef: () => unknown }).forwardRef();
    }
    if (!node || seen.has(node)) return;
    seen.add(node);
    const dynamic = typeof node === 'object' ? (node as DynamicModule) : undefined;
    const declared = (key: string) =>
      (Reflect.getMetadata(key, dynamic ? dynamic.module : (node as object)) ?? []) as unknown[];
    for (const c of [...declared(MODULE_METADATA.CONTROLLERS), ...(dynamic?.controllers ?? [])]) {
      controllers.add(c as Controller);
    }
    for (const i of [...declared(MODULE_METADATA.IMPORTS), ...(dynamic?.imports ?? [])]) await visit(i);
  };
  await visit(AppModule);
  return controllers;
}

/**
 * Which decorated argument is the body, the query and the path. RouteParamtypes is not public
 * API, so a probe reads the three numbers Nest records, as `public-id-coverage.spec.ts` does.
 */
function argumentKinds(): { body: number; query: number; param: number } {
  class Probe {
    probe(@Body() _body: unknown, @Query('probeQuery') _query?: string, @Param('probeParam') _param?: string) {}
  }
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, Probe, 'probe') as Record<string, { data?: unknown }>;
  const kindOf = (data: unknown) =>
    Number(Object.entries(args).find(([, entry]) => entry.data === data)![0].split(':')[0]);
  const bodyKey = Object.keys(args).find((key) => key.endsWith(':0'))!;
  return { body: Number(bodyKey.split(':')[0]), query: kindOf('probeQuery'), param: kindOf('probeParam') };
}

function guardNames(target: object): string[] {
  return ((Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[]).map(
    (guard) => (guard as { name?: string }).name ?? String(guard),
  );
}

/** Throws on a guard nobody has classified: the page must not silently guess who may call. */
export function callerOf(guards: string[]): Caller {
  const callers = new Set<Caller>();
  for (const guard of guards) {
    const caller = GUARD_CALLERS[guard];
    if (!caller) {
      throw new Error(
        `The API reference does not know who ${guard} admits. Classify it in GUARD_CALLERS (src/apiserver/src/api-reference/api-reference.ts).`,
      );
    }
    callers.add(caller);
  }
  // A route with no auth guard is public. Where a route carries more than one caller, the most
  // specific one is the one that decides: admin over user, a machine credential over a person's.
  const order: Caller[] = ['domain entry', 'link gateway', 'channel', 'runner', 'admin', 'user', 'public'];
  const caller = order.find((entry) => callers.has(entry)) ?? 'public';
  return caller;
}

function joinPath(...parts: string[]): string {
  const path = parts
    .flatMap((part) => part.split('/'))
    .filter((part) => part.length > 0)
    .join('/');
  return path.length ? `/${path}` : '/';
}

/** Nest accepts one path or a list per decorator; each mounted path is a row of its own. */
function pathsOf(value: string | string[] | undefined): string[] {
  if (value === undefined) return [''];
  return Array.isArray(value) ? value : [value];
}

/** Every route the application mounts, with what reflection can say about it. */
export async function collectApiRoutes(): Promise<ApiRoute[]> {
  const kinds = argumentKinds();
  const routes: ApiRoute[] = [];
  for (const controller of await mountedControllers()) {
    const basePaths = pathsOf(Reflect.getMetadata(PATH_METADATA, controller) as string | string[] | undefined);
    const classGuards = guardNames(controller);
    const seenMethods = new Set<string>();
    let prototype: object | null = controller.prototype;
    while (prototype && prototype !== Object.prototype) {
      for (const name of Object.getOwnPropertyNames(prototype)) {
        if (name === 'constructor' || seenMethods.has(name)) continue;
        const handler = (prototype as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        const requestMethod = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (requestMethod === undefined) continue;
        seenMethods.add(name);
        const methodPaths = pathsOf(Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined);
        const guards = [...classGuards, ...guardNames(handler)];
        const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ?? {}) as Record<
          string,
          { data?: unknown }
        >;
        const types = (Reflect.getMetadata('design:paramtypes', prototype, name) ?? []) as unknown[];
        let body: string | undefined;
        const query: string[] = [];
        const params: string[] = [];
        for (const [key, entry] of Object.entries(args)) {
          const [kindText, indexText] = key.split(':');
          const kind = Number(kindText);
          const index = Number(indexText);
          if (kind === kinds.body) {
            const type = types[index] as { name?: string } | undefined;
            body = entry.data === undefined ? (type?.name ?? 'unknown') : `${type?.name ?? 'unknown'} (${String(entry.data)})`;
          } else if (kind === kinds.query && typeof entry.data === 'string') {
            query.push(entry.data);
          } else if (kind === kinds.param && typeof entry.data === 'string') {
            params.push(entry.data);
          }
        }
        for (const basePath of basePaths) {
          for (const methodPath of methodPaths) {
            // This reference is for the control plane's /api surface; the preview host's own callbacks are excluded in main.ts.
            const routePath = joinPath(basePath, methodPath);
            if (PREVIEW_PREFIX_EXCLUSIONS.some((route) => route.method === requestMethod && joinPath(route.path) === routePath)) continue;
            routes.push({
              method: REQUEST_METHODS[requestMethod] ?? `METHOD_${requestMethod}`,
              path: joinPath('api', basePath, methodPath),
              caller: callerOf(guards),
              guards,
              body,
              query: query.sort(),
              params: params.sort(),
              handler: `${controller.name}.${name}`,
            });
          }
        }
      }
      prototype = Object.getPrototypeOf(prototype) as object | null;
    }
  }
  return routes.sort(
    (a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method) || a.handler.localeCompare(b.handler),
  );
}

const cell = (text: string): string => text.replace(/\|/g, '\\|');

function requestCell(route: ApiRoute): string {
  const parts: string[] = [];
  if (route.body) parts.push(`body \`${route.body}\``);
  if (route.params.length) parts.push(`path ${route.params.map((name) => `\`${name}\``).join(', ')}`);
  if (route.query.length) parts.push(`query ${route.query.map((name) => `\`${name}\``).join(', ')}`);
  return parts.length ? parts.join('; ') : '—';
}

/** The page, as committed. Deterministic: routes are sorted and nothing carries a timestamp. */
/**
 * The one route the page shows a call for: POST /api/notify (push/notify.controller.ts) is the route people script
 * against first — a monitoring system, a cron job — so its body, answers and limits are written out with a curl that
 * works as written once the two variables are set.
 */
const SENDING_A_NOTIFICATION: readonly string[] = [
  '## Sending a notification',
  '',
  '`POST /api/notify` pushes a notification to your own Orbit apps (iOS and Android). It needs a personal access',
  'token with the `notify` scope (Settings → Access tokens → New token → Custom → Notifications: Send), and reaches',
  'nothing else with it. Grafana’s "Orbit app" contact point calls it (docs/self-hosting.md, "Monitoring").',
  '',
  '```sh',
  'curl -sS -X POST "$PUBLIC_ORIGIN/api/notify" \\',
  '  -H "Authorization: Bearer $ORBIT_NOTIFY_TOKEN" \\',
  '  -H "Content-Type: application/json" \\',
  '  -d \'{"title": "Backup finished", "message": "The nightly base backup took 4 minutes.", "priority": "low"}\'',
  '```',
  '',
  '| Field | Required | Meaning |',
  '| --- | --- | --- |',
  '| `title` | yes | Up to 100 characters. |',
  '| `message` | yes | Up to 800 characters. |',
  '| `priority` | no | `low` (silent), `normal` (the default, with sound) or `high` (also time-sensitive on iOS). |',
  '| `url` | no | An `http` or `https` link of up to 500 characters, carried in the push payload as `url`. |',
  '',
  'A longer or blank field is refused `400`. Each token may send 20 notifications a minute on each apiserver; past that',
  'it is answered `429` and nothing is sent. Otherwise the answer is `200` and says what happened:',
  '',
  '- `{"delivered": true, "devices": 2}`: APNs or FCM accepted it for that many of your devices.',
  '- `{"delivered": false, "reason": "PUSH_NOT_CONFIGURED"}`: this server has no APNs or FCM credentials',
  '  (docs/configuration.md), so it sends no push. The call is still accepted; it is not an error.',
  '- `{"delivered": false, "reason": "NO_DEVICES"}`: no Orbit app is signed in to your account on a device this',
  '  server can push to.',
  '- `{"delivered": false, "reason": "NOT_ACCEPTED"}`: APNs and FCM accepted it for none of your devices.',
];

/**
 * GET /api/sessions/listing pages a workspace's session list (docs/session-list-scale-design.md §3.2). Its answer
 * has a field a client must act on, `restarted`, so the shape is written out here.
 */
const PAGING_A_SESSION_LIST: readonly string[] = [
  '## Paging a workspace’s session list',
  '',
  '`GET /api/sessions/listing?workspaceId=<id>&view=open|completed[&folderId=<id>][&limit=40][&after=<cursor>]`',
  'answers one page of the list as top-level entries, with an ETag answered `304` when nothing moved:',
  '',
  '| Field | Meaning |',
  '| --- | --- |',
  '| `folders` | The folder rows, `{ folderId, rowCount, needsYou, running, jobs, waiting, queued, waitingCount, preview }`: only on a first page without `folderId`; `waiting` is a full runner\'s free-slot wait, `queued` any queued turn in the folder; `waitingCount` how many of its sessions a full runner holds (0 while one in it runs or has a job moving); `preview` `{ title, timestamp, needsYou }`, the session its second line names (the newest that needs you, with a null `timestamp`; else the newest running; else the newest), or `null` for an empty folder. |',
  '| `entries` | `{ kind: "session", session }` or `{ kind: "project", projectId, placedAt, spokeAt, memberCount, running, jobs, coordinator }`, in list order (in Open: Pinned, then Needs you, then Working, then the rest, each newest listed first, as the web\'s sections draw them); a project\'s `running` / `jobs` say whether a member it holds runs / has a background job moving. |',
  '| `next` | The `after` of the following page, or `null` at the end. |',
  '| `restarted` | `true` when `after` was written under an order the list no longer has (Completed switches order on whether any session is held by a project): this is the first page again, with its `folders`, and replaces the pages already read. Absent otherwise. |',
  '',
  '`limit` is 1 to 200 (40 when absent); a malformed `after` is refused `400`.',
];

/**
 * GET /api/app-domains/entry/allowed lists the custom domains allowed on Orbit's bare-domain entry proxy
 * (docs/app-domains-design.md §6.5). Read by the entry's companion program every 10 seconds from PostgreSQL
 * (never triggers a DNS lookup).
 */
const APP_DOMAIN_ENTRY_ALLOWED: readonly string[] = [
  '## Listing allowed bare-domain entry hosts',
  '',
  '`GET /api/app-domains/entry/allowed` returns the sorted list of custom domains allowed to request and use TLS',
  'certificates through Orbit’s bare-domain entry (`via = entry` or `pending_via = entry`, verified and in',
  '`PROVISIONING_CERT` or `LIVE` state on an active, non-deleted app). It reads only PostgreSQL and never performs',
  'a DNS lookup (docs/app-domains-design.md §6.5).',
  '',
  '```sh',
  'curl -sS "$PUBLIC_ORIGIN/api/app-domains/entry/allowed" \\',
  '  -H "Authorization: Bearer $ORBIT_SERVICE_DOMAIN_ENTRY_SECRET"',
  '```',
  '',
  '- `200 OK` (`Cache-Control: no-store`): `{"hosts": ["example.com", "other.example.org"]}` — sorted lowercase ASCII',
  '  hostnames.',
  '- `401 Unauthorized` (`code: "ENTRY_SECRET_INVALID"`): missing or wrong bearer secret.',
  '- `404 Not Found`: app domains or `ORBIT_SERVICE_DOMAIN_ENTRY_SECRET` are not configured on this server.',
];

export function renderApiReference(routes: ApiRoute[]): string {
  const lines: string[] = [];
  lines.push('# External HTTP API reference');
  lines.push('');
  lines.push(
    '<!-- Generated by `npm run api:reference` from the controllers the application mounts. Do not edit this file by',
  );
  lines.push(
    '     hand: `api-reference.spec.ts` regenerates it and fails when the committed page and the code disagree. -->',
  );
  lines.push('');
  lines.push(
    'Every route the control plane serves, under the `/api` prefix: the web app, the native clients, the `orbit` CLI,',
  );
  lines.push(
    'runners, and the runner link gateway are all clients of these routes. The page is generated from the NestJS',
  );
  lines.push(
    'controllers and their decorators, so it lists what the server mounts, not what a design note once proposed.',
  );
  lines.push('');
  lines.push('## Who may call a route');
  lines.push('');
  lines.push('| Caller | Meaning |');
  lines.push('| --- | --- |');
  for (const caller of CALLERS) lines.push(`| \`${caller}\` | ${cell(CALLER_LABELS[caller])} |`);
  lines.push('');
  lines.push('## Conventions');
  lines.push('');
  lines.push(
    '- **Base path.** Every path below begins with `/api`. The web bundle and the API share one origin through the',
  );
  lines.push(
    '  gateway, so a browser calls `/api/…` directly; a script calls `${PUBLIC_ORIGIN}/api/…`.',
  );
  lines.push(
    '- **Authentication.** User and runner routes read `Authorization: Bearer <token>`. A user token is an access',
  );
  lines.push(
    '  token from a sign-in, or a personal access token (Settings → Access tokens); a runner token is the long-lived',
  );
  lines.push(
    '  credential `orbit register` stored in the runner’s `config.json`. The link-gateway routes take',
  );
  lines.push('  `RUNNER_LINK_GATEWAY_TOKEN` instead.');
  lines.push(
    '- **Ids.** Every id a caller supplies is either the base62 short form the clients put in URLs or the raw UUID;',
  );
  lines.push(
    '  both resolve to the same record, and anything else is a `400` that names the field. Responses carry the base62',
  );
  lines.push('  form.');
  lines.push(
    '- **Bodies and responses.** JSON. Request bodies are validated by the DTO class named in the table. A refusal',
  );
  lines.push(
    '  answers its HTTP status with a JSON body: Nest’s `{ "statusCode", "message" }` in the ordinary case, and many',
  );
  lines.push(
    '  product refusals add a stable `code` and a `requiredAction` saying what the caller should do instead.',
  );
  lines.push(
    '- **"Public" means no guard refuses at the door.** A route can still answer `401` or `403` from its own handler:',
  );
  lines.push(
    '  the two `/api/gw/…` model gateways validate the session token they are handed, and a paging route can refuse a',
  );
  lines.push('  caller who does not own the record it names.');
  lines.push(
    '- **Paging.** List routes that page state it in their handler and DTO (`cursor`, `limit`, or a `page` route);',
  );
  lines.push('  a route without one returns its whole result.');
  lines.push('');
  lines.push(...SENDING_A_NOTIFICATION, '');
  lines.push(...PAGING_A_SESSION_LIST, '');
  lines.push(...APP_DOMAIN_ENTRY_ALLOWED, '');
  const byCaller = new Map<Caller, ApiRoute[]>(CALLERS.map((caller) => [caller, []]));
  for (const route of routes) byCaller.get(route.caller)!.push(route);
  lines.push('## Summary');
  lines.push('');
  lines.push('| Caller | Routes |');
  lines.push('| --- | --- |');
  for (const caller of CALLERS) lines.push(`| \`${caller}\` | ${byCaller.get(caller)!.length} |`);
  lines.push(`| **Total** | **${routes.length}** |`);
  lines.push('');
  for (const caller of CALLERS) {
    const group = byCaller.get(caller)!;
    lines.push(`## ${caller[0].toUpperCase()}${caller.slice(1)} routes`);
    lines.push('');
    if (group.length === 0) {
      lines.push('None.');
      lines.push('');
      continue;
    }
    lines.push('| Method | Path | Request | Handler |');
    lines.push('| --- | --- | --- | --- |');
    for (const route of group) {
      lines.push(
        `| \`${route.method}\` | \`${cell(route.path)}\` | ${cell(requestCell(route))} | \`${route.handler}\` |`,
      );
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
