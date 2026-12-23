import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  Injectable,
  NestInterceptor,
  NotFoundException,
  SetMetadata,
  StreamableFile,
} from '@nestjs/common';
import { SSE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { catchError, from, type Observable, switchMap, takeUntil, throwError } from 'rxjs';
import type { AuthUser } from '../common/current-user.decorator';
import { MACHINE_PROTOCOL } from '../common/machine-protocol';
import { answeredBy } from '../owner-requests/request-deciders';
import { PrismaService } from '../prisma/prisma.service';
import { AgentViewers, CALLER_SESSION_HEADER } from './agent-viewer';
import { workOver } from './work-places';
import { idOf, idsIn, isHiddenRow, isRow, without } from './work-redaction';
import { hiddenWork, seesAll, viewerOf, workAmong, type WorkViewer, type WorkSeen } from './work-visibility';
import { WorkVisibilityWatch } from './work-visibility-watch';

/**
 * The door of a team's private work (docs/team-design.md §7.1), in front of every route a person or an agent calls, so a
 * route added tomorrow is behind it without saying so. It does nothing for a person in their own account.
 *
 * A request that names a piece of work its person does not see, or a row under one (work-places.ts), wherever in its
 * path, query or body it names it, is answered 404 before its handler runs, unless the row is a card they answer. A stream
 * of a piece of work ends once its reader no longer sees it. And because work a person sees may link to work they do not,
 * an answer has every such link taken out of it.
 *
 * A list, a search or a count names nothing, so it is each route's own to narrow, with `visibleSql` or `visibleWhere`:
 * taking rows out of an answer already made leaves its totals and its pages wrong.
 */

export const HIDDEN_WORK = 'orbit:hidden-work';

/**
 * What the door does on a route where refusing the whole request is wrong, and why (the reason is for the reader, and
 * for the census that lists these). LEFT_OUT: the route answers for each id it is asked about, so a hidden one is taken
 * out of what it is asked. OPEN: the route has a rule of its own for who may read the work.
 */
export const HiddenWork = (rule: 'LEFT_OUT' | 'OPEN', reason: string) => SetMetadata(HIDDEN_WORK, { rule, reason });

const MAKES_WORK = 'orbit:makes-work';

/**
 * A route an agent makes a piece of work with. In a team the work is the person's who asked for it (§5), so a call that
 * names no session, and so nobody, is refused, and what it is answered is what that person sees.
 */
export const MakesWork = () => SetMetadata(MAKES_WORK, true);

export const WORK_NEEDS_A_PERSON = 'WORK_NEEDS_A_PERSON';

interface Requested {
  user?: AuthUser;
  runner?: { id: string; ownerId: string };
  workViewer?: WorkViewer;
  headers: Record<string, string | string[] | undefined>;
  params?: unknown;
  query?: unknown;
  body?: unknown;
}

@Injectable()
export class WorkVisibilityInterceptor implements NestInterceptor {
  private readonly reflector = new Reflector();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agents: AgentViewers,
    private readonly watch: WorkVisibilityWatch,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<Requested>();
    const viewer = await this.viewerOn(req, context);
    if (!viewer || seesAll(viewer)) return next.handle();

    const rule = this.reflector.getAllAndOverride<{ rule: 'LEFT_OUT' | 'OPEN' } | undefined>(HIDDEN_WORK, [context.getHandler(), context.getClass()])?.rule;
    if (rule === 'OPEN') return next.handle();
    const named = await this.admit(req, viewer, rule === 'LEFT_OUT');
    if (Reflect.getMetadata(SSE_METADATA, context.getHandler())) {
      return next.handle().pipe(takeUntil(this.watch.hidden(req.user!, named)));
    }
    const makes = req.runner && this.reflector.get<boolean>(MAKES_WORK, context.getHandler());
    return next.handle().pipe(
      catchError((error: unknown) => from(this.refusal(viewer, error)).pipe(switchMap((shown) => throwError(() => shown)))),
      switchMap(async (body) => this.answer(makes ? await this.agents.makerFor(req.runner!, req.headers['x-orbit-session-id']) : viewer, body)),
    );
  }

  /** Who the request reads for; null on a route with no account of its own to read, and on the daemon's protocol. */
  private async viewerOn(req: Requested, context: ExecutionContext): Promise<WorkViewer | null> {
    if (req.user) return viewerOf(req.user);
    if (!req.runner || this.reflector.get<boolean>(MACHINE_PROTOCOL, context.getClass())) return null;
    const acting = req.headers['x-orbit-session-id'];
    const viewer = await this.agents.viewerFor(req.runner, acting ?? req.headers[CALLER_SESSION_HEADER]);
    if (!seesAll(viewer) && !acting && this.reflector.get<boolean>(MAKES_WORK, context.getHandler())) {
      throw new ForbiddenException({
        code: WORK_NEEDS_A_PERSON,
        message: 'In a team, work belongs to the person who asked for it, and this call names no session to tell who that is. '
          + 'Run it from an Orbit session.',
      });
    }
    return (req.workViewer = viewer);
  }

  /** Refuses the request if it names hidden work, or takes that out of it; answers the work it names. */
  private async admit(req: Requested, viewer: WorkViewer, leaveOut: boolean): Promise<string[]> {
    const ids = new Set([
      ...idsIn(req.params), ...idsIn(req.query, { lists: true }), ...idsIn(req.body, { whole: true }), ...idsIn(req.headers['x-orbit-session-id']),
    ]);
    const work = await workAmong(this.prisma, viewer, [...ids]);
    const under = [...ids].filter((id) => !work.has(id));
    let over = await workOver(this.prisma, viewer.ownerId, under);
    let above = await workAmong(this.prisma, viewer, over);
    const anyHidden = () => over.some((id) => !above.get(id)?.visible);
    if (anyHidden() && req.user) {
      // Whoever answers a card sees it, whatever work it was asked in.
      const theirs = await answeredBy(this.prisma, viewer, under);
      if (theirs.size > 0) {
        over = await workOver(this.prisma, viewer.ownerId, under.filter((id) => !theirs.has(id)));
        above = await workAmong(this.prisma, viewer, over);
      }
    }
    const underHidden = anyHidden();
    const hidden = new Set([...work].filter(([, { visible }]) => !visible).map(([id]) => id));
    if (hidden.size === 0 && !underHidden) return [...work.keys(), ...over];
    if (!leaveOut || underHidden) {
      const kind = [...work.values()].find(({ visible }) => !visible)?.kind;
      throw new NotFoundException(kind ? `${kind} not found` : 'not found');
    }
    // Express 5 reads `query` anew each time it is asked for, so what is left of it is set on the request itself.
    const listed = (value: unknown) => typeof value === 'string'
      ? value.split(',').filter((part) => !hidden.has(idOf(part.trim()) ?? '')).join(',')
      : without(value, hidden);
    Object.defineProperty(req, 'query', {
      value: Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).map(([key, value]) => [key, listed(value)])),
      configurable: true, enumerable: true, writable: true,
    });
    req.body = without(req.body, hidden);
    return [...work.keys()].filter((id) => !hidden.has(id));
  }

  /** What the handler answered, less what links to hidden work. */
  private async answer(viewer: WorkViewer, body: unknown): Promise<unknown> {
    if (typeof body !== 'object' || body === null || body instanceof StreamableFile) return body;
    const work = await workAmong(this.prisma, viewer, idsIn(body), true);
    const hidden = new Set([...work].filter(([, row]) => !row.visible).map(([id]) => id));
    if (isRow(body) && isHiddenRow(body, hidden)) throw new NotFoundException('not found');
    return this.describeWork(hidden.size ? without(body, hidden) : body, work);
  }

  /** A list row carries its effective visibility, including its parent's scope. */
  private describeWork(value: unknown, work: ReadonlyMap<string, WorkSeen>): unknown {
    if (Array.isArray(value)) return value.map((row) => this.describeWork(row, work));
    if (!isRow(value)) return value;
    const details = typeof value.title === 'string' ? work.get(idOf(value.id) ?? '')?.details : undefined;
    return {
      ...Object.fromEntries(Object.entries(value).map(([key, child]) => [
        key, key === 'payload' || key === 'input' ? child : this.describeWork(child, work),
      ])),
      ...details,
    };
  }

  /** A refusal's body is an answer too: a 409 names what stands in the way. */
  private async refusal(viewer: WorkViewer, error: unknown): Promise<unknown> {
    if (!(error instanceof HttpException)) return error;
    const body = error.getResponse();
    if (!isRow(body)) return error;
    const hidden = await hiddenWork(this.prisma, viewer, idsIn(body));
    return hidden.size === 0 ? error : Object.assign(error, { response: without(body, hidden) });
  }
}
