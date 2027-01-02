import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Req, RequestMethod } from '@nestjs/common';
import { CONTROLLER_WATERMARK, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { auditActor } from '../accounts/team-audit';
import { CurrentUser } from '../common/current-user.decorator';
import { isRunnerLinkCall } from '../common/runner-link-call';
import { refuseActingSession } from '../dingtalk/dingtalk-setup-sessions.controller';
import { refuseSetupActingSession } from '../feishu/feishu-setup-sessions.controller';
import { writeHashedTempFile } from '../files/file-store';
import { orbitModelsOwnerOnly } from '../providers/orbit-models-credit.controller';
import { readBody } from '../providers/pool-gateway.service';
import { linkTokenArrival } from '../runner-api/runner-link-token.controller';
import { refusePageChatFromSession, scheduleActorOf } from '../schedules/schedules.controller';
import { cameThroughTrustedProxy, nearestHop, visitorAddress } from '../shared/public-surface.guard';
import { tokenIdOf } from './access-tokens.controller';
import { untilMembershipEnds } from './account-memberships';
import { listViewerOf, viewerOf } from './work-visibility';
import { OWNER_ACTOR_READS, type OwnerActorField } from './owner-actor-reads.decorator';
import { workspaceConfinement } from './pat-scope.decorator';
import { type Controller, handlersOf, join, mountedControllers } from './route-census';

// The owner/actor census (docs/team-design.md §3.1, §9 phase 1). A request carries the account it acts in
// (`ownerId`) and the person making it (`actorId`) as two values, and every controller route declares which of
// them it reads: @Reads('ownerId'), @Reads('actorId'), @Reads('ownerId', 'actorId'), or @ReadsNeither(). One that
// declares nothing is red here, which is where its author decides whether the route filters by the account,
// records the person, or both.
//
// A declaration is held to the code, not taken on its word. The handler's source is read for what it takes from
// its AuthUser (the @CurrentUser() parameter, or `req.user` off a @Req() parameter), and the user (or the request)
// is followed into every function it is handed to whole: the controller's own methods, the methods of the services
// Nest injects into it, and the functions listed in FOLLOWED, as deep as FOLLOW_DEPTH. A route declares exactly the
// fields that code reads. A route whose user or request goes somewhere this cannot read (assigned away, spread, or
// passed to a function it cannot reach) is red too: list that function in FOLLOWED, or hand on the field instead of
// the user.
//
// Under IMPERSONATION `actorId` is the viewed user (the administrator is `credential.administratorId`), so a route
// that records the person records the viewed user; impersonation is read-only, so no such write happens.
//
// Routes are read the way the app mounts them (route-census.ts), every one of them, signed in or not.

const FIELDS: readonly OwnerActorField[] = ['actorId', 'ownerId'];

interface Route {
  route: string;
  at: string;
  /** The fields declared, sorted; undefined when the route declares nothing. */
  declared: OwnerActorField[] | undefined;
  /** What the handler's source reads of its AuthUser. */
  reads: Reads;
}

interface Reads {
  /** The fields read off the AuthUser: by the handler, or by a function it hands the user to that is followed. */
  direct: Set<OwnerActorField>;
  /** The AuthUser, or the request, goes somewhere this census cannot read. */
  opaque: boolean;
  /** What it is handed to, where that is a call: the callee's name. */
  handedTo: Set<string>;
  /** The handler takes the signed-in user: a @CurrentUser() parameter, or `req.user` read off a @Req() one. */
  takesUser: boolean;
}

// Nest records each decorated argument under `__routeArguments__`: @Req() keyed `paramtype:index`, a param
// decorator `<its id>__customRouteArgs__:index` with its factory. Neither is public API, so both are read off a probe.
class Probe {
  probe(@Req() _req: unknown, @CurrentUser() _user: unknown) {}
}
const [REQUEST_KEY, USER_FACTORY] = (() => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, Probe, 'probe') as Record<string, { index: number; factory?: unknown }>;
  const req = Object.keys(args).find((key) => args[key].index === 0)!;
  const user = Object.values(args).find((arg) => arg.index === 1)!;
  return [req.split(':')[0], user.factory];
})();

/**
 * A function's source with what cannot read a user blanked out: comments, and the text of string and template
 * literals (a template's `${}` expressions are kept). Offsets are unchanged.
 */
function scrub(source: string): string {
  const cached = scrubbed.get(source);
  if (cached !== undefined) return cached;
  const out = source.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  // Each open template, with the brace depth its `${` was opened at.
  const templates: number[] = [];
  let depth = 0;
  let i = 0;
  const inTemplateText = () => templates.length > 0 && templates[templates.length - 1] === depth;
  while (i < source.length) {
    const c = source[i];
    if (inTemplateText()) {
      if (c === '\\') {
        blank(i, i + 2);
        i += 2;
      } else if (c === '`') {
        templates.pop();
        i++;
      } else if (c === '$' && source[i + 1] === '{') {
        depth++;
        i += 2;
      } else {
        blank(i, i + 1);
        i++;
      }
      continue;
    }
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const to = end === -1 ? source.length : end;
      blank(i, to);
      i = to;
    } else if (c === '/' && source[i + 1] === '*') {
      const to = source.indexOf('*/', i + 2) + 2;
      blank(i, to);
      i = to;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
    } else if (c === '`') {
      templates.push(depth);
      i++;
    } else {
      if (c === '{') depth++;
      if (c === '}') depth--;
      i++;
    }
  }
  const result = out.join('');
  scrubbed.set(source, result);
  return result;
}
const scrubbed = new Map<string, string>();

/** The index of the bracket that closes the one at `open`. */
function closing(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if ('([{'.includes(source[i])) depth++;
    if (')]}'.includes(source[i]) && --depth === 0) return i;
  }
  return source.length;
}

/** The top-level comma-separated spans between `open` and its closing bracket. */
function argumentsAt(source: string, open: number): Array<[number, number]> {
  const close = closing(source, open);
  const spans: Array<[number, number]> = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    if ('([{'.includes(source[i])) depth++;
    if (')]}'.includes(source[i])) depth--;
    if (source[i] === ',' && depth === 0) {
      spans.push([start, i]);
      start = i + 1;
    }
  }
  if (source.slice(start, close).trim()) spans.push([start, close]);
  return spans;
}

/** A function's parameter names, in order (null for one that is destructured), and its scrubbed body. */
function parametersOf(fn: Function): { names: Array<string | null>; body: string } {
  const source = scrub(fn.toString());
  const open = source.indexOf('(');
  return {
    names: argumentsAt(source, open).map(([a, b]) => /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(source.slice(a, b))?.[1] ?? null),
    body: source.slice(closing(source, open) + 1),
  };
}

/**
 * Functions outside the controllers that handlers hand a whole AuthUser or request to, read here as the handlers'
 * own code is: by name, as the handler calls them.
 */
const FOLLOWED: Readonly<Record<string, Function>> = {
  auditActor,
  cameThroughTrustedProxy,
  isRunnerLinkCall,
  linkTokenArrival,
  nearestHop,
  orbitModelsOwnerOnly,
  readBody,
  refusePageChatFromSession,
  refuseActingSession,
  refuseSetupActingSession,
  scheduleActorOf,
  tokenIdOf,
  untilMembershipEnds,
  viewerOf,
  listViewerOf,
  visitorAddress,
  workspaceConfinement,
  writeHashedTempFile,
};

/** node:stream's own functions, which read a request only as the bytes of its body. */
const STREAMED: ReadonlySet<string> = new Set(['pipeline']);

/**
 * A lookbehind for a name that is no member of something else: `a.user` and `a?.user` are not `user`, but
 * `...user`, a spread of it, is.
 */
const NOT_A_MEMBER = '(?<![\\w$])(?<![^.]\\.)';

const escape = (name: string) => name.replace(/[.$]/g, '\\$&');

/** The class Nest injects as `this.<prop>` into `owner`: a constructor parameter of that name, by its design type. */
function injected(owner: Function, prop: string): Function | undefined {
  for (let cls: Function | null = owner; cls && cls !== Function.prototype; cls = Object.getPrototypeOf(cls) as Function | null) {
    const source = scrub(cls.toString());
    const at = /\bconstructor\s*\(/.exec(source);
    if (!at) continue;
    const names = argumentsAt(source, at.index + at[0].length - 1).map(([a, b]) => source.slice(a, b).trim());
    const types = (Reflect.getMetadata('design:paramtypes', cls) ?? []) as unknown[];
    const type = types[names.indexOf(prop)];
    return typeof type === 'function' && type !== Object ? type : undefined;
  }
  return undefined;
}

/**
 * The call the mention at `at` is passed to whole, as an argument of its own: the callee as written, the function
 * this census follows it into when it can, the class that function's `this` is, and the argument's position. It
 * follows `this.fn(…)` (a method of the class being read), `this.service.fn(…)` (a method of the class Nest
 * injects there) and `fn(…)` for a function in FOLLOWED. Null when the mention is not a call's argument on its own.
 */
function callOf(body: string, at: number, name: string, owner: Function): { callee: string; fn?: Function; owner: Function; index: number } | null {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (')]}'.includes(body[i])) depth++;
    else if ('([{'.includes(body[i]) && depth-- === 0) {
      if (body[i] !== '(') return null;
      const index = argumentsAt(body, i).findIndex(([a, b]) => a <= at && at < b && body.slice(a, b).trim() === name);
      if (index === -1) return null;
      const before = body.slice(0, i);
      // An imported function, as CommonJS calls it: `(0, module_1.fn)(…)`.
      const imported = /\(\s*0\s*,\s*[A-Za-z_$][\w$]*\s*\.\s*([A-Za-z_$][\w$]*)\s*\)\s*$/.exec(before);
      // `this.fn(…)`, `this.service.fn(…)`, `a.b.fn(…)` or `fn(…)`.
      const named = /((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*)([A-Za-z_$][\w$]*)\s*$/.exec(before);
      const [prefix, fnName] = imported ? ['', imported[1]] : named ? [named[1].replace(/\s+/g, ''), named[2]] : ['', ''];
      if (!fnName) return { callee: '(an expression)', owner, index };
      const service = /^this\.([A-Za-z_$][\w$]*)\.$/.exec(prefix);
      const into = prefix === 'this.' ? owner : service ? injected(owner, service[1]) : undefined;
      const fn = into ? (into.prototype as Record<string, unknown>)[fnName] : prefix === '' ? FOLLOWED[fnName] : undefined;
      return { callee: prefix + fnName, fn: typeof fn === 'function' ? fn : undefined, owner: into ?? owner, index };
    }
  }
  return null;
}

/** How many calls deep a user or request is followed before it counts as handed on. */
const FOLLOW_DEPTH = 6;

/** Where the mention at `at` goes, followed into the function it is handed to when that can be read. */
function follow(
  body: string,
  at: number,
  name: string,
  reads: Reads,
  owner: Function,
  depth: number,
  then: (param: string, body: string, owner: Function) => void,
): void {
  const call = depth < FOLLOW_DEPTH ? callOf(body, at, name, owner) : null;
  const into = call?.fn ? parametersOf(call.fn) : null;
  const param = into?.names[call!.index];
  if (call && into && param) return then(param, into.body, call.owner);
  reads.opaque = true;
  reads.handedTo.add(call?.callee ?? '(not a call)');
}

/**
 * What `name`, an AuthUser, is read for in `body`: its fields read off it, and whether it is handed on whole. Handed
 * to a function this census can read, it is followed there.
 */
function readsOfUser(name: string, body: string, reads: Reads, owner: Function, depth = 0): void {
  const n = escape(name);
  for (const m of body.matchAll(new RegExp(`${NOT_A_MEMBER}${n}\\s*\\??\\.\\s*(ownerId|actorId)\\b`, 'g'))) {
    reads.direct.add(m[1] as OwnerActorField);
  }
  for (const m of body.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${n}(?![\\w$])`, 'g'))) {
    for (const field of FIELDS) if (new RegExp(`(?<![\\w$])${field}(?![\\w$])`).test(m[1])) reads.direct.add(field);
  }
  // Any other mention that is not a member read, nor an object key of the same name, hands the user on.
  for (const m of body.matchAll(new RegExp(`${NOT_A_MEMBER}${n}(?![\\w$])`, 'g'))) {
    const after = body.slice(m.index + m[0].length);
    const before = body.slice(0, m.index);
    if (/^\s*\??\./.test(after)) continue;
    if (/^\s*:/.test(after) && /[{,]\s*$/.test(before)) continue;
    if (/\{[^{}]*$/.test(before) && /^[^{}]*\}\s*=/.test(after)) continue;
    // `const { actorId } = user`, read above; a rest element (`...rest`) takes the fields it does not name, unseen.
    const pattern = /\{([^{}]*)\}\s*=\s*$/.exec(before);
    if (pattern && !pattern[1].includes('...')) continue;
    follow(body, m.index, name, reads, owner, depth, (param, into, next) => readsOfUser(param, into, reads, next, depth + 1));
  }
}

/** What `name`, a request, is read for in `body`: `req.user` read as an AuthUser, or the request handed on whole. */
function readsOfRequest(name: string, body: string, reads: Reads, owner: Function, depth = 0): void {
  const user = new RegExp(`${NOT_A_MEMBER}${escape(name)}\\s*\\??\\.\\s*user(?![\\w$])`, 'g');
  if (user.test(body)) {
    reads.takesUser = true;
    readsOfUser(`${name}.user`, body.replace(user, `${name}.user`), reads, owner, depth);
  }
  // Handed on whole, it may be read for its user where this cannot see, unless it goes where this census can read.
  // A member read (`req.headers`, `req[KEY]`), a test of whether there is a request at all or of its type, and a
  // stream function reading its bytes hand nothing on.
  for (const m of body.matchAll(new RegExp(`${NOT_A_MEMBER}${escape(name)}(?![\\w$])`, 'g'))) {
    const after = body.slice(m.index + m[0].length);
    if (/^\s*(\??\.|\[|\?(?![.?])|[!=]==?)/.test(after) || /typeof\s+$/.test(body.slice(0, m.index))) continue;
    if (STREAMED.has(callOf(body, m.index, name, owner)?.callee ?? '')) continue;
    follow(body, m.index, name, reads, owner, depth, (param, into, next) => readsOfRequest(param, into, reads, next, depth + 1));
  }
}

function readsOf(controller: Controller, method: string, handler: Function): Reads {
  const reads: Reads = { direct: new Set(), opaque: false, handedTo: new Set(), takesUser: false };
  const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {}) as Record<string, { index: number; factory?: unknown }>;
  const { names, body } = parametersOf(handler);
  for (const [key, arg] of Object.entries(args)) {
    const name = names[arg.index];
    if (arg.factory === USER_FACTORY) reads.takesUser = true;
    if (arg.factory !== USER_FACTORY && key.split(':')[0] !== REQUEST_KEY) continue;
    if (!name) {
      reads.opaque = true;
      reads.handedTo.add('(a destructured parameter)');
    } else if (arg.factory === USER_FACTORY) readsOfUser(name, body, reads, controller);
    else readsOfRequest(name, body, reads, controller);
  }
  return reads;
}

function routesOf(controller: Controller): Route[] {
  const prefixes = [Reflect.getMetadata(PATH_METADATA, controller) ?? ''].flat() as string[];
  const onClass = Reflect.getMetadata(OWNER_ACTOR_READS, controller) as OwnerActorField[] | undefined;
  const routes: Route[] = [];
  for (const [name, handler] of handlersOf(controller)) {
    const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
    const declared = (Reflect.getMetadata(OWNER_ACTOR_READS, handler) as OwnerActorField[] | undefined) ?? onClass;
    const reads = readsOf(controller, name, handler);
    for (const prefix of prefixes) {
      for (const sub of [Reflect.getMetadata(PATH_METADATA, handler) ?? ''].flat() as string[]) {
        routes.push({ route: `${method} ${join(prefix, sub)}`, at: `${controller.name}.${name}`, declared, reads });
      }
    }
  }
  return routes;
}

const describe = (fields: readonly string[] | undefined) =>
  fields === undefined ? 'nothing' : fields.length === 0 ? '@ReadsNeither()' : `@Reads(${fields.map((f) => `'${f}'`).join(', ')})`;

const census = (async () => {
  const controllers = await mountedControllers();
  return { controllers, routes: [...controllers].flatMap(routesOf) };
})();

test('the census reads every controller the production app mounts', async () => {
  const { controllers, routes } = await census;
  assert.ok(controllers.size > 100, `found ${controllers.size} controllers — the module walk broke, not the app`);
  assert.ok(routes.length > 800, `found ${routes.length} routes — the metadata shape changed, not the routes`);
  // The probe found what it reads by: a census that sees no user anywhere would pass everything.
  assert.ok(routes.filter((r) => r.reads.takesUser).length > 500, 'the @CurrentUser() probe no longer matches');

  const unreached: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.controller.js')) {
        for (const value of Object.values(require(full) as Record<string, unknown>)) {
          if (typeof value === 'function' && Reflect.getMetadata(CONTROLLER_WATERMARK, value) && !controllers.has(value as Controller)) {
            unreached.push(`${path.relative(dir, full)}: ${value.name}`);
          }
        }
      }
    }
  };
  walk(path.resolve(__dirname, '..'));
  assert.deepEqual(unreached, [], 'a controller the module walk does not reach is outside the census');
});

test('every route declares whether it reads the account (ownerId), the person (actorId), both or neither', async (t) => {
  const { routes } = await census;
  const undeclared = routes.filter((r) => r.declared === undefined).map((r) => `${r.route} (${r.at})`);
  assert.deepEqual(
    undeclared,
    [],
    "declare @Reads('ownerId'), @Reads('actorId'), @Reads('ownerId', 'actorId') or @ReadsNeither() on the handler "
      + '(docs/team-design.md §3.1): what it filters by, what it records, or neither',
  );
  const count = (label: string) => routes.filter((r) => describe(r.declared) === label).length;
  t.diagnostic(
    `${routes.length} routes: ${count("@Reads('ownerId')")} read the account, ${count("@Reads('actorId')")} the person, `
      + `${count("@Reads('actorId', 'ownerId')")} both, ${count('@ReadsNeither()')} neither; `
      + `${routes.filter((r) => r.reads.opaque).length} hand their AuthUser or request on whole`,
  );
});

test('@Reads sits on a handler only; a controller may declare only @ReadsNeither()', async () => {
  const { controllers } = await census;
  const wrong = [...controllers]
    .filter((c) => {
      const fields = Reflect.getMetadata(OWNER_ACTOR_READS, c) as unknown[] | undefined;
      return fields !== undefined && fields.length > 0;
    })
    .map((c) => c.name);
  assert.deepEqual(wrong, []);
});

test('every route hands its AuthUser and its request only where this census reads them', async () => {
  const { routes } = await census;
  const unseen = routes.filter((r) => r.reads.opaque).map((r) => `${r.route} (${r.at}) hands it to ${[...r.reads.handedTo].join(', ')}`);
  assert.deepEqual(
    unseen,
    [],
    'a route whose user goes where this cannot read could read either field unseen: add the function to FOLLOWED, '
      + 'or pass it ownerId or actorId rather than the whole AuthUser',
  );
});

test("each declaration is exactly what the route's code reads of its AuthUser", async () => {
  const { routes } = await census;
  const wrong: string[] = [];
  for (const r of routes) {
    if (r.declared === undefined || r.reads.opaque) continue;
    const reads = FIELDS.filter((f) => r.reads.direct.has(f));
    if (describe(r.declared) !== describe(reads)) {
      wrong.push(`${r.route} (${r.at}) declares ${describe(r.declared)} but reads ${describe(reads)}`
        + (r.reads.takesUser ? '' : ', taking no signed-in user'));
    }
  }
  assert.deepEqual(wrong, []);
});

// The reading itself, on handlers whose answer is known: a census that missed a read would pass a wrong declaration.
class Fixture {
  direct(@CurrentUser() user: AuthUserLike) { return user.ownerId; }
  helper(@CurrentUser() user: AuthUserLike) { return this.recorded(user); }
  request(@Req() req: { user?: AuthUserLike }) { return [req.user?.ownerId, req.user!.actorId]; }
  destructured(@CurrentUser() user: AuthUserLike) { const { actorId } = user; return actorId; }
  aliased(@CurrentUser() user: AuthUserLike) { const who = user; return who; }
  spread(@CurrentUser() user: AuthUserLike) { return { ...user }; }
  rest(@CurrentUser() user: AuthUserLike) { const { email, ...rest } = user; return [email, rest]; }
  unreachable(@CurrentUser() user: AuthUserLike) { return JSON.stringify(user); }
  words(@CurrentUser() user: AuthUserLike) { return `user.ownerId ${user.email} user`; /* user.actorId */ }
  parameter(@CurrentUser() { ownerId }: AuthUserLike) { return ownerId; }
  followed(@CurrentUser() user: AuthUserLike, @Req() req: Record<string, unknown>) { return [scheduleActorOf(user as never, req as never), req.headers]; }
  requestOn(@Req() req: unknown) { return this.recorded((req as { user: AuthUserLike }).user); }
  private recorded(user: AuthUserLike) { return user.actorId; }
}
type AuthUserLike = { ownerId: string; actorId: string; email: string };

test("the census's reading: fields read directly, in a helper, off req.user or destructured; anything it cannot follow is unseen", () => {
  const read = (method: keyof Fixture) => {
    const r = readsOf(Fixture as Controller, method, Fixture.prototype[method] as Function);
    return r.opaque ? 'unseen' : describe(FIELDS.filter((f) => r.direct.has(f)));
  };
  assert.deepEqual(
    Object.fromEntries((['direct', 'helper', 'request', 'destructured', 'aliased', 'spread', 'unreachable', 'words', 'parameter', 'followed', 'requestOn', 'rest'] as const)
      .map((m) => [m, read(m)])),
    {
      direct: "@Reads('ownerId')",
      helper: "@Reads('actorId')",
      request: "@Reads('actorId', 'ownerId')",
      destructured: "@Reads('actorId')",
      aliased: 'unseen',
      spread: 'unseen',
      unreachable: 'unseen',
      words: '@ReadsNeither()',
      parameter: 'unseen',
      followed: "@Reads('actorId', 'ownerId')",
      // A cast is gone from the compiled code: `(req as …).user` is `req.user`.
      requestOn: "@Reads('actorId')",
      rest: 'unseen',
    },
  );
});
