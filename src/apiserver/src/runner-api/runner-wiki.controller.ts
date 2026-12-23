import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Optional,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Runner } from '@prisma/client';
import { JUDGMENT_DISPATCH_ORIGIN } from '../projects/coordinator-authority';
import { toUuid } from '@orbit/shared';
import { AgentViewer } from '../auth/agent-viewer';
import type { WorkReader } from '../auth/work-visibility';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { WikiProposeDto } from '../wiki/dto';
import { WikiChatDrafts } from '../wiki/wiki-chat-drafts';
import { readWikiChat } from '../wiki/wiki-chat-read';
import { registerWikiNote, wikiImportPrincipal, WikiNoteDto, WikiSessionNoteDto, writeSessionNote } from '../wiki/wiki-import';
import { createWikiImportJob, readWikiImportJob, wikiImportExecutor, WikiImportJobDto } from '../wiki/wiki-import-jobs';
import { flagParam, listParam, unavailableSearch, WikiRetrieval } from '../wiki/wiki-retrieval';
import { WikiRolloutGuard } from '../wiki/wiki-rollout';
import { enqueueWikiVerifyJob } from '../wiki/wiki-verify-jobs';
import { answerFor, WikiService, WikiRefusalError, type WikiPrincipal } from '../wiki/wiki.service';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * The runner door: `/api/runner/wiki/*`, reached by `orbit mcp` and the `orbit wiki` CLI from inside a
 * session (design §5.1, contract `agentSurface.doors.runner`).
 *
 * THE CALLING SESSION IS THE ACTOR. `X-Orbit-Session-Id` is a session this runner hosts for its owner,
 * checked the way `runner-watches.controller.ts` checks it — never a body field, so nothing a model
 * writes can name another session. An agent's proposal is recorded against that session, its
 * workspace decides which space it is filed in, and it can never be decided from here.
 *
 * THERE IS NO DECIDE ON THIS DOOR, deliberately and not by omission: `decide` exists on the user door
 * only, and a session that could reach it would be a session deciding what the owner keeps. What it
 * does have is the verification's two routes, and they are no decide: they say how many of the calling
 * session's OWN proposals in an Automatic space wait for their verdict, and ask the server's own job to
 * give it (contract `reviewModes.verification`) — nothing of anybody else's, and no verdict of its own.
 *
 * A HEADLESS CALL — no session header — is an agent with no session: it may still PROPOSE (contract
 * `changesetOrigins.agent`), and it must name the space, because it has no workspace for one to be
 * derived from. Reads need a session: what a session may read is what its bound workspace shares.
 *
 * NO SERVICE TOKEN. The guard is the machine's runner credential; a service token authenticates
 * nothing here (contract `refusalRules.serviceToken`), which is why this controller does not use
 * `RunnerSessionAuthGuard` the way the session routes do.
 *
 * NOT FOR AN ACCOUNT THE WIKI IS OFF FOR. Such a runner's owner is answered 404 WIKI_DISABLED on every
 * route here (ORBIT_WIKI, `wiki-rollout.ts`) — which a runner that knows the flag reports as the wiki
 * being off, and one that predates the wiki reads as the door not being there.
 */
@UseGuards(RunnerAuthGuard, WikiRolloutGuard)
@Controller('runner/wiki')
@ReadsNeither()
export class RunnerWikiController {
  private readonly logger = new Logger(RunnerWikiController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wiki: WikiService,
    private readonly retrieval: WikiRetrieval,
    // A wiki chat's cards (contract `agentSurface.chat`): what a chat's wiki_propose, wiki_note corrects and wiki_draft
    // make. Optional, so the specs that stand this door up with the wiki's two services still do; a chat's call there is
    // refused rather than filed as a proposal.
    @Optional() private readonly drafts?: WikiChatDrafts,
  ) {}

  /**
   * `wiki_search` (contract `agentSurface.toolSpecs`): entries only, each saying which legs found it.
   *
   * WHAT A SESSION SEES IS THE ROLE'S, NOT THIS REQUEST'S. It reads `active` entries of the space its
   * workspace is bound to — a pending proposal is visible only to the session that made it
   * (`readBoundary`), so this route takes no status parameter and the session's own proposals are
   * added by the retrieval behind it, never by a caller asking for them.
   *
   * `kind` (the tool spec's `kinds`, joined with commas), `topic`, `trust`, `paths` and `limit`
   * narrow within that boundary and cannot widen it: the space is resolved from the calling session,
   * and another codebase's entries are simply not in scope.
   */
  @Get('search')
  async search(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Query('q') q?: string,
    @Query('kind') kind?: string | string[],
    @Query('topic') topic?: string,
    @Query('trust') trust?: string | string[],
    @Query('paths') paths?: string | string[],
    @Query('limit') limit?: string,
    @Query('semantic') semantic?: string,
    @Query('includeChallenged') includeChallenged?: string,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ) {
    const sessionId = await this.callingSession(runner, callingSessionId);
    if (!sessionId) {
      throw new BadRequestException(
        'missing session context: what a session may read is what its bound workspace shares, so this door needs X-Orbit-Session-Id',
      );
    }
    await this.assertNotExcluded(sessionId);
    // No wiki is nothing found, not a refusal (design docs/wiki-explicit-creation-design.md §3.3): every session is asked
    // to search before it edits a file. No exposure is recorded: there is no space to record one in.
    const found = await this.wiki.locateSpaceForCall(runner.ownerId, sessionId, null);
    if (!('spaceId' in found)) return unavailableSearch(q, found.unavailable);
    const spaceId = found.spaceId;
    const answer = await this.retrieval.search({
      ownerId: runner.ownerId,
      viewer,
      sessionId,
      spaceId,
      q,
      kinds: listParam(kind),
      topic: topic?.trim() || undefined,
      trust: listParam(trust),
      paths: listParam(paths),
      limit: limit === undefined ? undefined : Number(limit),
      semantic: flagParam(semantic),
      includeChallenged: flagParam(includeChallenged),
    });
    await this.recordExposure(runner.ownerId, sessionId, 'search', answer.hits.map((hit) => hit.id));
    return answer;
  }

  /**
   * Propose what this session learned: the one write an agent has (`wiki_propose`).
   *
   * The answer is per op — pending, applied, conflict or refused — and a request that recorded
   * something was accepted. `dryRun` checks the batch and records nothing.
   */
  @Post('changesets')
  @HttpCode(HttpStatus.OK)
  async propose(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Body() dto: WikiProposeDto,
  ) {
    const sessionId = await this.callingSession(runner, callingSessionId);
    if (sessionId) await this.assertNotExcluded(sessionId);
    const spaceId = await this.wiki.resolveSpaceForCall(runner.ownerId, sessionId, dto.spaceId ?? null);
    const principal: WikiPrincipal = {
      origin: 'agent',
      ownerId: runner.ownerId,
      userId: null,
      sessionId,
    };
    // A wiki chat's proposal is a card the owner may press (contract `agentSurface.chat.propose`): nothing is filed.
    const chat = await this.chatOf(runner.ownerId, sessionId, spaceId);
    if (chat) {
      const answer = await this.chatDrafts().proposeInChat({ ...principal, sessionId: sessionId! }, chat.spaceId, dto);
      return { ...(answer.status === 'draft' ? answer : answerFor(answer)), ...(await this.wiki.proposalNotice(runner.ownerId, sessionId)) };
    }
    return { ...answerFor(await this.wiki.submitChangeset(principal, spaceId, dto)), ...(await this.wiki.proposalNotice(runner.ownerId, sessionId)) };
  }

  /**
   * `wiki_draft` (contract `agentSurface.chat.draft`): a card that rewrites sections from main, for the owner of a wiki
   * chat to press. A chat's alone: any other session is refused WIKI_SESSION_EXCLUDED, and so is a session that verifies,
   * forems or judges work, as on every route here. Nothing is accepted, confirmed or written but the card.
   */
  @Post('drafts')
  @HttpCode(HttpStatus.OK)
  async draft(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Body(PublicIdPipe.forFields('replaces')) body: unknown,
  ) {
    // The pipe hands a blank id through as it came; refused here, it never reaches a uuid column as "".
    const replaces = (body as { replaces?: unknown } | null)?.replaces;
    if (typeof replaces === 'string' && replaces.trim() === '') {
      throw new WikiRefusalError({
        code: 'WIKI_SCHEMA',
        message: 'replaces names an open card of this chat, or is left out',
        errors: [{ path: 'replaces', message: 'is blank' }],
      });
    }
    const sessionId = await this.callingSession(runner, callingSessionId);
    if (!sessionId) {
      throw new BadRequestException(
        'missing session context: a card is drafted in the wiki chat it is for, so this door needs X-Orbit-Session-Id',
      );
    }
    await this.assertNotExcluded(sessionId);
    const spaceId = await this.wiki.resolveSpaceForCall(runner.ownerId, sessionId, null);
    const chat = await this.chatOf(runner.ownerId, sessionId, spaceId);
    if (!chat) {
      throw new WikiRefusalError({
        code: 'WIKI_SESSION_EXCLUDED',
        message: 'wiki_draft works only in a wiki chat, where the owner presses each card: this session is no wiki chat. A change to '
          + 'what the wiki knows is wiki_propose; a document is rewritten from main by the server on its own.',
      });
    }
    return this.chatDrafts().draftInChat(
      { origin: 'agent', ownerId: runner.ownerId, userId: null, sessionId },
      chat.spaceId,
      body,
    );
  }

  /**
   * `wiki_read` (contract `chat.read`): a wiki chat's read of its space — the contents, a search, a document or one section
   * of it, or a card of this chat — opening with the header that says it is a view and not a source, and cut at
   * `chat.rules.readMaxChars` with `more`. A chat's alone, as wiki_draft is: any other session is refused
   * WIKI_SESSION_EXCLUDED, and so is a session that verifies, forems or judges work. The entries the answer's sentences came
   * through are recorded as an exposure of channel get (`exposureRules.reads`).
   */
  @Get('read')
  async read(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Query('q') q?: string,
    @Query('doc') doc?: string,
    @Query('section') section?: string,
    @Query('draft') draft?: string,
    @Query('more') more?: string,
  ) {
    const sessionId = await this.callingSession(runner, callingSessionId);
    if (!sessionId) {
      throw new BadRequestException(
        'missing session context: wiki_read reads the wiki of the chat it is called in, so this door needs X-Orbit-Session-Id',
      );
    }
    await this.assertNotExcluded(sessionId);
    const spaceId = await this.wiki.resolveSpaceForCall(runner.ownerId, sessionId, null);
    const chat = await this.chatOf(runner.ownerId, sessionId, spaceId);
    if (!chat) {
      throw new WikiRefusalError({
        code: 'WIKI_SESSION_EXCLUDED',
        message: 'wiki_read works only in a wiki chat: this session is no wiki chat. What the wiki knows is read with wiki_search '
          + 'and wiki_get.',
      });
    }
    const one = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
    const read = await readWikiChat(this.prisma, {
      ownerId: runner.ownerId, spaceId: chat.spaceId, sessionId,
      q: one(q), doc: one(doc), section: one(section), draft: one(draft), more: one(more),
    });
    await this.recordExposure(runner.ownerId, sessionId, 'get', read.exposed);
    return read.answer;
  }

  /**
   * The space a calling session is a wiki chat of (contract `chat.binding.is`), or null for a session that is no chat. A
   * chat writes its cards into its own space, which its workspace must still be in: the read boundary is a chat's too.
   */
  private async chatOf(ownerId: string, sessionId: string | null, spaceId: string): Promise<{ spaceId: string } | null> {
    if (!sessionId) return null;
    const session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId }, select: { wikiChatSpaceId: true } });
    if (!session?.wikiChatSpaceId) return null;
    if (session.wikiChatSpaceId !== spaceId) {
      throw new WikiRefusalError({
        code: 'WIKI_SPACE_UNBOUND',
        message: "This chat's workspace is no longer in the wiki space the chat belongs to, so nothing can be read or drafted for it: "
          + 'the owner chooses where the space\'s chats run again in Wiki settings.',
      });
    }
    return { spaceId: session.wikiChatSpaceId };
  }

  private chatDrafts(): WikiChatDrafts {
    if (!this.drafts) throw new Error('a wiki chat called the runner door, and this server was built without its cards (WikiChatDrafts)');
    return this.drafts;
  }

  /**
   * `wiki_note` (contract `agentSurface.note`): what this session wants the wiki to know, kept as a claim for the next
   * maintenance run to read against the session's own records. So it needs a session, whose records those are; a session
   * that verifies, forems or judges work is refused as it is everywhere on this door. `corrects` also flags an entry, at once.
   */
  @Post('notes')
  @HttpCode(HttpStatus.OK)
  async note(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Body() dto: WikiSessionNoteDto,
  ) {
    const sessionId = await this.callingSession(runner, callingSessionId);
    if (!sessionId) {
      throw new BadRequestException(
        'missing session context: a note is read against the records of the session that wrote it, so this door needs X-Orbit-Session-Id',
      );
    }
    await this.assertNotExcluded(sessionId);
    const spaceId = await this.wiki.resolveSpaceForCall(runner.ownerId, sessionId, null);
    const principal = { origin: 'agent' as const, ownerId: runner.ownerId, userId: null, sessionId };
    // In a wiki chat, `corrects` drafts its challenge as a card (contract `agentSurface.chat.note`); the note is kept as anywhere.
    const chat = dto.corrects ? await this.chatOf(runner.ownerId, sessionId, spaceId) : null;
    return writeSessionNote(this.prisma, this.wiki, principal, spaceId, dto, chat
      ? { correct: (input) => this.chatDrafts().correctInChat(principal, chat.spaceId, input) }
      : undefined);
  }

  /**
   * The ops this session proposed that wait for their verification in the space (contract
   * `reviewModes.verification.list`): what `orbit wiki verify` waits on.
   *
   * THE PROPOSER'S OWN, AND ONLY WITH A SESSION. The verdict is given to the session that proposed the op
   * and to no other, so a headless call — no session to be the proposer — is refused, and a session counts
   * its own ops alone: another session's, and another owner's space, are not there.
   *
   * THE SERVER VERIFIES (contract `reviewModes.verification.servedBy`): the ops are verified by the server's
   * worker (`jobs.kindRuns.verify`), so the list hands no session anything to verify — `items` is empty and
   * `servedBy` says who does — and `waiting` says how many of the session's ops still wait, so the command
   * that waits for the verdict is done when it reaches zero. A runner that predates the server's verification
   * reads the empty list and stops, asking no model of its own.
   */
  @Get('spaces/:id/verifications')
  async verifications(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    const principal = await this.proposer(runner, callingSessionId);
    const space = await this.wiki.requireSpace(runner.ownerId, id);
    return {
      spaceId: space.id, mode: space.settings.reviewMode, items: [], next: null, servedBy: 'server',
      waiting: await this.wiki.countWaitingVerifications(principal, space.id),
    };
  }

  /**
   * Ask the server to verify the ops this session proposed, and answer which job is doing it (contract
   * `reviewModes.verification.routes.request`, P3): what `orbit wiki verify` calls — the command waits for
   * the verdict rather than asking a model itself (`agentSurface.verify.serverExecution`).
   *
   * ONE JOB PER SESSION AND SPACE, the same identity a submission's own trigger makes, so asking twice
   * while one is queued is one job.
   */
  @Post('spaces/:id/verifications/request')
  @HttpCode(HttpStatus.OK)
  async requestVerification(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    const principal = await this.proposer(runner, callingSessionId);
    // The space is the caller's own, first: another owner's is the same 404 as one that does not exist, and
    // nothing of it is written (the job's foreign key names both the space and the account).
    const space = await this.wiki.requireSpace(runner.ownerId, id);
    const jobId = await enqueueWikiVerifyJob(this.prisma, {
      ownerId: runner.ownerId, spaceId: space.id, sessionId: principal.sessionId as string,
    });
    return { spaceId: space.id, servedBy: 'server', jobId };
  }

  /**
   * `orbit wiki import`, first step (contract `import.note`): one file registered as the `note` its
   * entries will cite — redacted before it is hashed or kept, and the note the space already holds when
   * the text is one it has.
   *
   * THE SERVER READS IT (contract `import.server`): the text is the server's to hand to its own model and no
   * session's, so a runner that says the server reads it (`readBy: server`) is answered without it, and one
   * that does not — an `orbit wiki import` that predates the server's import, and would read the text with
   * the session's own provider — is refused WIKI_SERVER_EXECUTES before anything is registered.
   */
  @Post('spaces/:id/notes')
  @HttpCode(HttpStatus.OK)
  async registerNote(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: WikiNoteDto,
  ) {
    await this.importer(runner, callingSessionId, id);
    if (dto.readBy !== 'server') {
      throw serverExecutes('the wiki import runs on the Orbit server: the server reads each note with its System model, '
        + 'and this orbit wiki import predates that — it would read the note with the session\'s own model. Nothing was '
        + 'registered or read: upgrade the runner, then run the import again.');
    }
    const { text: _text, sessionId: _sessionId, ...registered } = await registerWikiNote(this.prisma, this.wiki, runner.ownerId, id, dto);
    return registered;
  }

  /**
   * `orbit wiki import`, before it reads anything (contract `import.server.executor`): which path this space's
   * import takes — the server's import job — and the System model the server reads with.
   */
  @Get('spaces/:id/import')
  async importExecutor(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    await this.importer(runner, callingSessionId, id);
    return wikiImportExecutor(this.prisma);
  }

  /**
   * `orbit wiki import` on the server (contract `import.server.create`): the notes the command registered, as
   * one import job of the space, recorded against the calling session. The command names the job's id, so the
   * same request sent again after a lost answer is answered with the job it already made.
   */
  @Post('spaces/:id/import-jobs')
  @HttpCode(HttpStatus.OK)
  async createImportJob(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: WikiImportJobDto,
  ) {
    const principal = await this.importer(runner, callingSessionId, id);
    return createWikiImportJob(this.prisma, this.wiki, {
      ownerId: runner.ownerId,
      spaceId: id,
      sessionId: principal.sessionId as string,
      body: dto,
    });
  }

  /** The import job the command waits on (contract `import.server.read`): where it is, and its report. */
  @Get('spaces/:id/import-jobs/:jobId')
  async readImportJob(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('jobId', PublicIdPipe) jobId: string,
  ) {
    await this.importer(runner, callingSessionId, id);
    return readWikiImportJob(this.prisma, { ownerId: runner.ownerId, spaceId: id, jobId });
  }

  /** One entry, as the calling session's space shares it. */
  @Get('entries/:id')
  async getEntry(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    /** What the answer carries: nothing, or `sources` (the default) and `all` for its history too. */
    @Query('include') include?: string,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ) {
    const sessionId = await this.callingSession(runner, callingSessionId);
    if (!sessionId) {
      throw new BadRequestException(
        'missing session context: what a session may read is what its bound workspace shares, so this door needs X-Orbit-Session-Id',
      );
    }
    await this.assertNotExcluded(sessionId);
    // Resolving the space FIRST is the read boundary: a session whose workspace is in no wiki is answered that there is
    // none (404, design §3.3) rather than shown another codebase's entries.
    const found = await this.wiki.locateSpaceForCall(runner.ownerId, sessionId, null);
    if (!('spaceId' in found)) {
      throw new WikiRefusalError({ code: 'WIKI_SPACE_UNBOUND', message: 'This workspace has no wiki.' }, HttpStatus.NOT_FOUND);
    }
    const spaceId = found.spaceId;
    const entry = await this.wiki.getEntry(
      viewer,
      id,
      { sources: include !== 'none', history: include === 'all', exposure: false },
      spaceId,
    );
    await this.recordExposure(runner.ownerId, sessionId, 'get', [id]);
    return entry;
  }

  /**
   * What this session was just given (contract `exposureRules`): one row per entry, naming the revision
   * the entry is at, and all under one `at`, which is how the usage read tells one search from several.
   * The read has its answer by now, and the record of it is worth less than the answer, so nothing that
   * goes wrong here reaches the caller: it is logged and the answer goes out.
   */
  private async recordExposure(ownerId: string, sessionId: string, channel: 'search' | 'get', entryIds: string[]): Promise<void> {
    if (entryIds.length === 0) return;
    try {
      const entries = await this.prisma.wikiEntry.findMany({
        where: { ownerId, id: { in: entryIds } },
        select: { id: true, currentRevision: true },
      });
      const at = new Date();
      await this.prisma.wikiExposure.createMany({
        data: entries.map((entry) => ({ ownerId, entryId: entry.id, revision: entry.currentRevision, sessionId, channel, at })),
      });
    } catch (error) {
      this.logger.warn(`wiki ${channel} exposure not recorded for session ${sessionId}: ${(error as Error)?.message}`);
    }
  }

  /**
   * The calling session, when it is one this runner hosts for its owner; null when the call is headless.
   *
   * The same check `runner-watches.controller.ts` makes, with one difference that is the whole of
   * this door's shape: an absent header is not an error, it is a headless caller.
   */
  private async callingSession(runner: Pick<Runner, 'id' | 'ownerId'>, header: string | undefined): Promise<string | null> {
    const named = header?.trim();
    if (!named) return null;
    let id: string;
    try {
      id = toUuid(named);
    } catch {
      throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: runner.ownerId, assignedRunnerId: runner.id, deletedAt: null },
      select: { id: true },
    });
    if (!session) throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    return session.id;
  }

  /**
   * The caller of a verification route: the session this runner hosts that proposed the ops, which
   * the header must name (contract `agentSurface.doors.runner.verificationNote`).
   */
  private async proposer(runner: Pick<Runner, 'id' | 'ownerId'>, header: string | undefined): Promise<WikiPrincipal> {
    const sessionId = await this.callingSession(runner, header);
    if (!sessionId) {
      throw new BadRequestException(
        'missing session context: a verdict is reported by the session that proposed the op, so this door needs X-Orbit-Session-Id',
      );
    }
    await this.assertNotExcluded(sessionId);
    return { origin: 'agent', ownerId: runner.ownerId, userId: null, sessionId };
  }

  /**
   * The caller of an import route: a session this runner hosts (contract `import.note.who`), whose
   * changesets the import's ops are recorded on — so the ones an automatic space holds back are that
   * session's to verify. It reaches the space its workspace is bound to and no other the path names: another
   * space of the owner's is another repository's.
   */
  private async importer(runner: Pick<Runner, 'id' | 'ownerId'>, header: string | undefined, spaceId: string): Promise<WikiPrincipal> {
    const sessionId = await this.callingSession(runner, header);
    if (!sessionId) {
      throw new BadRequestException(
        'missing session context: an import is recorded against the session that runs it, so this door needs X-Orbit-Session-Id',
      );
    }
    await this.assertNotExcluded(sessionId);
    // The named space first: another owner's is the plain 404, whatever the session's workspace is in.
    const space = await this.wiki.requireSpace(runner.ownerId, spaceId);
    if (await this.wiki.resolveSpaceForCall(runner.ownerId, sessionId, null) !== space.id) {
      throw new WikiRefusalError({
        code: 'WIKI_SPACE_MISMATCH',
        message: "This session's workspace is in another wiki, so it cannot import into this space: run the import from a session "
          + 'of a workspace in this wiki.',
      });
    }
    return wikiImportPrincipal(runner.ownerId, sessionId);
  }

  /**
   * Knowledge is not evidence (design §7.3, hard constraint): a session that verifies, forems or judges
   * work neither reads the wiki nor proposes to it, so it is refused WIKI_SESSION_EXCLUDED.
   */
  private async assertNotExcluded(sessionId: string): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId },
      select: { dispatchOrigin: true, task: { select: { verifiesTaskId: true, isForeman: true } } },
    });
    const judging = session?.dispatchOrigin === JUDGMENT_DISPATCH_ORIGIN;
    const systemRun = session?.task?.isForeman === true || session?.task?.verifiesTaskId != null;
    if (judging || systemRun) {
      throw new WikiRefusalError({
        code: 'WIKI_SESSION_EXCLUDED',
        message:
          'this session verifies, forems or judges work, and knowledge is not evidence: such a session '
            + 'neither reads the wiki nor proposes to it.',
      });
    }
  }
}

/**
 * The refusal a runner door route answers a runner that predates server execution, asking for what the server
 * does itself (contract `refusals`).
 */
function serverExecutes(message: string): WikiRefusalError {
  return new WikiRefusalError({ code: 'WIKI_SERVER_EXECUTES', message });
}
