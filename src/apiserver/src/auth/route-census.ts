import { type DynamicModule, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../app.module';
import { MACHINE_PROTOCOL } from '../common/machine-protocol';
import { RunnerAuthGuard } from '../runner-api/runner-auth.guard';
import { RunnerSessionAuthGuard } from '../runner-api/runner-session-auth.guard';
import { JwtAuthGuard } from './jwt-auth.guard';

/**
 * The PAT and tenant-isolation censuses' shared walk: the controllers the
 * production app mounts, read the way Nest mounts them — AppModule's imports followed all the way down — and each
 * controller's handlers as Nest's route explorer finds them. Test-only; nothing in the app imports it.
 */
export type Controller = new (...args: never[]) => unknown;

/** Every controller the production app mounts. */
export async function mountedControllers(): Promise<Set<Controller>> {
  const seen = new Set<unknown>();
  const controllers = new Set<Controller>();
  const visit = async (entry: unknown): Promise<void> => {
    // `ConfigModule.forRoot()` is a promise of its module; `forwardRef(() => X)` names one lazily.
    let node = await entry;
    if (node && typeof node === 'object' && 'forwardRef' in node) node = (node as { forwardRef: () => unknown }).forwardRef();
    if (!node || seen.has(node)) return;
    seen.add(node);
    const dynamic = typeof node === 'object' ? (node as DynamicModule) : undefined;
    const declared = (key: string) => (Reflect.getMetadata(key, dynamic ? dynamic.module : (node as object)) ?? []) as unknown[];
    for (const c of [...declared(MODULE_METADATA.CONTROLLERS), ...(dynamic?.controllers ?? [])]) controllers.add(c as Controller);
    for (const i of [...declared(MODULE_METADATA.IMPORTS), ...(dynamic?.imports ?? [])]) await visit(i);
  };
  await visit(AppModule);
  return controllers;
}

export const isJwtAuthGuard = (guard: unknown) => guard === JwtAuthGuard || guard instanceof JwtAuthGuard;
export const isRunnerGuard = (guard: unknown) =>
  [RunnerAuthGuard, RunnerSessionAuthGuard].some((g) => guard === g || guard instanceof g);
export const guardsOf = (target: object) => (Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[];

/** A controller's handlers, inherited ones included, as Nest's route explorer finds them. */
export function handlersOf(controller: Controller): Array<[string, (...args: unknown[]) => unknown]> {
  const found = new Map<string, (...args: unknown[]) => unknown>();
  for (let proto = controller.prototype as object; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const value = Object.getOwnPropertyDescriptor(proto, name)?.value;
      if (name === 'constructor' || found.has(name) || typeof value !== 'function') continue;
      if (Reflect.getMetadata(METHOD_METADATA, value) === undefined) continue;
      found.set(name, value);
    }
  }
  return [...found];
}

export const join = (...parts: string[]) => '/' + parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');

/** Every route behind such a guard, as `GET /tasks/:id`, with the handler and controller the guard is asked about. */
async function routesBehind(isGuard: (guard: unknown) => boolean): Promise<Array<{ route: string; controller: Controller; handler: (...args: unknown[]) => unknown }>> {
  return [...(await mountedControllers())].flatMap((controller) =>
    handlersOf(controller)
      .filter(([, handler]) => [...guardsOf(controller), ...guardsOf(handler)].some(isGuard))
      .flatMap(([, handler]) => {
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        const paths = (target: object) => [Reflect.getMetadata(PATH_METADATA, target) ?? ''].flat() as string[];
        return paths(controller).flatMap((prefix) =>
          paths(handler).map((sub) => ({ route: `${method} ${join(prefix, sub)}`, controller, handler })));
      }));
}

/** Every route behind JwtAuthGuard. */
export const jwtRoutes = () => routesBehind(isJwtAuthGuard);

/**
 * Every route past the runner gate that an agent calls: all but the daemon's own protocol, which is the machine's. It
 * hosts everybody's sessions, and says itself which one it speaks of (docs/team-design.md §7.3).
 */
export const agentRoutes = async () =>
  (await routesBehind(isRunnerGuard)).filter(({ controller }) => Reflect.getMetadata(MACHINE_PROTOCOL, controller) !== true);
