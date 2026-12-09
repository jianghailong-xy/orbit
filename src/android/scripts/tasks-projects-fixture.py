#!/usr/bin/env python3
"""A11 controlled HTTP fixture; source contracts, not a real cross-client account.

Cards are inherited from the shared A08 corpus. /__stats exposes requests and final
resource records independently of UI assertions; /__control changes authority.
No production URL, credentials, Docker or device operation is used here.
"""
import argparse
import base64
import copy
import importlib.util
import io
import json
import pathlib
import socket
import time
from email.parser import BytesParser
from email.policy import default as email_policy
from http.server import ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

spec = importlib.util.spec_from_file_location('cards_fixture', pathlib.Path(__file__).with_name('cards-fixture.py'))
cards = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cards)
SID, PID, TID, WS = cards.SID, cards.PID, cards.TID, cards.WS
OUTSIDE, PREREQUISITE, LIST, PROJECT_PREREQUISITE = ['34ZaIKb2sLBtndX7DqxH' + end for end in ('H', 'I', 'J', 'K')]
IDS = dict(session=SID, project=PID, task=TID, outside=OUTSIDE, prerequisite=PREREQUISITE, list=LIST, projectPrerequisite=PROJECT_PREREQUISITE, workspace=WS)
NOW = '2026-10-05T00:00:00.000Z'
# The server's 409 PROJECT_ALWAYS_AUTOMATIC (design docs/all-projects-automatic-design.md §3.4).
ALWAYS_AUTOMATIC = ('Every project is Automatic now: its coordinator decides when tasks are done, handles failed checks and merges a project '
                    'branch into main. To stop a project, pause it. Update the app if it still shows an Automatic switch.')
LOCK, state = cards.LOCK, cards.state
original_snapshot = cards.snapshot
original_normalize = cards.normalize


def normalize(path):
    path = original_normalize(path)
    for value in (OUTSIDE, PREREQUISITE, LIST, PROJECT_PREREQUISITE):
        path = path.replace(cards.storage_id(value), value)
    return path


cards.normalize = normalize


def task(identifier, title, project=None, status='OPEN', labels=None):
    return dict(id=identifier, title=title, description='A controlled **task description** with a [project](orbit-project:' + PID + ').',
                status=status, projectId=project, project=None, listId=LIST, assigneeId=WS,
                assignee=dict(id=WS, name='A11 workspace', runner=dict(id='fixture-runner')),
                list=dict(id=LIST, title='A11 release checklist'), provider='codex', model='gpt-6-astra',
                completionCriterion='EVIDENCE_JUDGMENT', completionPolicy='MANUAL', acceptanceCriteria='The source contract is checked.',
                acceptanceCommand=None, acceptanceExpectedExitCode=None, verifiesTaskId=None, verificationState=None,
                verifier=None, supersededByTaskId=None, terminalReason=None, running=False, queued=False,
                runnable=status == 'OPEN', blocked=False, dependencyState='NONE', autoRunWhenReady=False,
                runAt=None, priority=0, labels=labels or ['Mobile'], createdAt=NOW, updatedAt=NOW,
                creatorSessionId=SID, creatorType='USER', creatorId='a08-user', creatorAgent=None,
                attachments=[], sessions=[], comments=[], dependsOn=[], dependedOnBy=[], _count=dict(comments=0, sessions=0, subtasks=0),
                awaitingOwnerConfirmation=False, confirmationUnderReview=False, modelHint=None, modelHintOptions=[])


def reset():
    old_journal = state.get('journal', [])
    generation = state.get('generation', 0) + 1
    state.update(case='normal', pending=True, denied=False, mode='', assignment=None, final=None,
                 denyTasks=False, denyProjects=False, readError=False, generation=generation, journal=old_journal,
                 runTriggers={}, mutations=0, streamDown=False, eventStorm=False, delays={}, dropNext={}, manyJobs=False, createdTasks=False, pageLimit=None)
    state.update(shares={}, watches=[], attachments={})
    # A11c: crossings this project is an end of, the account's smart selection switch, the session's route, the merge's own job.
    state.update(crossings=[], modelRouting=False, route=None, promotionExecution=None, declined=None)
    state['tasks'] = {
        OUTSIDE: task(OUTSIDE, 'A11 task checklist', labels=['Mobile', 'Sprint, one']),
        PREREQUISITE: task(PREREQUISITE, 'A11 prerequisite', status='DONE', labels=['Mobile']),
        TID: task(TID, 'A11 project delivery', PID, labels=['Release']),
        PROJECT_PREREQUISITE: task(PROJECT_PREREQUISITE, 'A11 project prerequisite', PID, status='DONE', labels=['Release']),
    }
    state['tasks'][TID]['project'] = dict(id=PID, title='A11 Android launch', status='OPEN')
    state['tasks'][TID]['sessions'] = [dict(id=SID, title='A11 coordinator review', runState='AWAITING_INPUT', lifecycleState='OPEN', status='AWAITING_INPUT', provider='codex', model='gpt-6-astra', createdAt=NOW)]
    state['tasks'][TID]['dependsOn'] = [dict(taskId=TID, dependsOnTaskId=PROJECT_PREREQUISITE, dependsOnTask=dict(id=PROJECT_PREREQUISITE, title='A11 project prerequisite', status='DONE'))]
    state['tasks'][TID]['dependencyState'] = 'READY'
    state['tasks'][PROJECT_PREREQUISITE]['dependedOnBy'] = [dict(taskId=TID, dependsOnTaskId=PROJECT_PREREQUISITE, task=dict(id=TID, title='A11 project delivery', status='OPEN'))]
    state['lists'] = {LIST: dict(id=LIST, title='A11 release checklist', instructions='Follow the checked plan.', paused=False,
                               maxConcurrent=2, createdAt=NOW, updatedAt=NOW, _count=dict(tasks=4), tasksOutsideProjects=2,
                               runningTasks=0, completedTasks=2, failedTasks=0, doneCount=2, taskCount=4)}
    project = copy.deepcopy(cards.CORPUS['snapshot']['standing']['project'])
    project.update(title='A11 Android launch', goal='Ship **Tasks and Projects** with server authority.', instructions='Keep review decisions in their original conversation.',
                   startedAt=NOW, pausedAt=None, pauseReason=None, configRevision='1', maxConcurrentTasks=2,
                   coordinatorAgentId=WS, exceptionEscalationSeconds=3600, createdAt=NOW, updatedAt=NOW, lastActivityAt=NOW,
                   _count=dict(tasks=2), blockers=dict(open=[], resolved=[], resolvedCount=0), criteriaConfirmed=True)
    # Every project is Automatic: a read the server may serve once it stops sending the switch carries neither name.
    for retired in ('automatic', 'coordinatorEnabled'): project.pop(retired, None)
    for criterion in project['acceptanceCriteriaItems']:
        criterion.update(key='cards', satisfied=False, landing='NONE', taskCount=1, doneCount=0, unmet=[dict(taskId=TID, title='A11 project delivery', status='OPEN')], heldUpBy=[], definitionId=criterion['id'])
    # The owner's done door (`POST /projects/:id/done`) and the projection it is read beside (`derivedDone`).
    project.update(doneBy=None, doneAt=None, acceptedGaps=[], derivedDone=dict(status='OPEN', done=False, withheld=['CRITERION_UNSATISFIED'],
        criteria=[dict(definitionId=c['id'], satisfied=False, landing='UNKNOWN', independence='INDEPENDENT', conflicts=[], remedy=None,
                       landingReason='NO_RECEIPT', withheld=['CRITERION_UNSATISFIED']) for c in project['acceptanceCriteriaItems']],
        confirmation='CONFIRMED', counts=dict(criteria=len(project['acceptanceCriteriaItems']), met=0, landed=0, onMain=0,
                                              byReason=dict(IN_FLIGHT=0, ON_PROJECT_BRANCH=0, NOTHING_TO_LAND=0,
                                                            NO_RECEIPT=len(project['acceptanceCriteriaItems']), CODELESS=0))))
    state['project'] = project
    state['integration'] = dict(line='PROJECT_BRANCH', lineAbsentReason=None, ref='project/a11', upstreamRef='main', source='EXPLICIT',
                                locked=False, startedAt=None, mergeCheckCommand='true', mergeCheckCommandAbsentReason=None,
                                mergeCheckTimeoutSeconds=600, escalationSeconds=3600, commitsAheadOfUpstream=1,
                                commitsAheadOfUpstreamAbsentReason=None, lastUpstreamSyncAt=NOW, lastUpstreamSyncAbsentReason=None,
                                integratingCount=0, queuedCount=0, mergeCheckOnTip='UNKNOWN', inFlight=None, landTasks=[])


PLAN = [('A', 'A · 提醒规则做成两端共用的真源', 'EVIDENCE_JUDGMENT', []), ('B', 'B · OrbitKit：提醒规则、文案、DTO 与接口', 'EVIDENCE_JUDGMENT', ['A']),
        ('C', 'C · web：Runners 列表与 runner 详情页', 'EVIDENCE_JUDGMENT', ['A']), ('D', 'D · iOS/macOS：Runners 列表、Add Runner、Edit', 'EVIDENCE_JUDGMENT', ['B']),
        ('E', 'E · 上线', 'OWNER_CONFIRMED', ['C', 'D'])]


def plan():
    for row in state['tasks'].values():
        if row['projectId'] == PID: row['projectId'] = None
    ids = {label: '34ZaIKb2sLBtndX7DqxP' + label for label, *_ in PLAN}
    for label, title, criterion, after in PLAN:
        row = task(ids[label], title, PID, labels=['Plan'])
        row.update(completionCriterion=criterion, autoRunWhenReady=True, project=dict(id=PID, title=state['project']['title'], status='OPEN'),
                   dependsOn=[dict(taskId=ids[label], dependsOnTaskId=ids[a], dependsOnTask=dict(id=ids[a], title=a, status='OPEN')) for a in after])
        state['tasks'][ids[label]] = row
    state['project']['_count'] = dict(tasks=len(PLAN))


def bump(resource=None):
    state['mutations'] += 1
    state['generation'] += 1
    if resource is not None:
        resource['updatedAt'] = f'2026-10-05T00:00:{state["mutations"] % 60:02d}.000Z'


def snapshot():
    value = original_snapshot()
    value['detail'].update(title='A11 coordinator review', workspaceId=WS)
    value['standing']['project'] = copy.deepcopy(state['project'])
    if state['case'] in ('start', 'own-start'):
        value['standing']['project']['startedAt'] = None
    view = value['standing']['ownerConfirmation']
    view.update(title=state['tasks'].get(TID, {}).get('title', 'A11 project delivery'))
    if state['case'] not in ('owner', 'owner-review'):
        view.update(completionCriterion='EVIDENCE_JUDGMENT', waiting=None)
    if state['case'] == 'done-request':
        value['standing']['openItems']['doneRequest'] = done_request_row()
        value['detail']['waitingKind'] = 'DONE_REQUEST'
    if state.get('route'):
        value['detail'].update(provider='claude', model=state['route']['model'], effort=state['route'].get('effort'), route=copy.deepcopy(state['route']))
    if state['case'] == 'promotion' and state.get('promotionExecution') is not None:
        value['standing']['promotion'].update(state='CONFIRMED', execution=copy.deepcopy(state['promotionExecution']))
    if state['mode'] == 'unknown':
        value['standing']['openItems']['needsYou'].append(dict(itemId='future-item', kind='FUTURE_ACTION', title='New server item',
            detailLine='Read the current server details.', assignee='OWNER', assigneeReason='DEFAULT', waitingSince=NOW,
            actions=['FUTURE_DECISION'], taskId=None, sessionId=None, question=None, facts=None))
    return value


cards.snapshot = snapshot


def done_request_row():
    # The coordinator's DONE_REQUEST, as the open-items read serves it beside the groups (main's ProjectOpenItemsView.doneRequest).
    gap = dict(criterionKey='cards', title=state['project']['acceptanceCriteriaItems'][0]['text'], whyNotProven='Orbit saw no merge for its work.',
               coordinatorChecked='main contains the release files', evidenceRefs=['run-42'])
    return dict(itemId='done1', kind='DONE_REQUEST', title='Is this project done?', detailLine='The coordinator asked · 1 gap it couldn’t prove',
                assignee='OWNER', assigneeReason='DEFAULT', waitingSince='2026-10-04T23:35:00.000Z', escalateAt=None, escalatedAt=None,
                taskId=None, sessionId=None, promotionId=None, fuseEpisodeId=None, actions=['REVIEW'], question=None, facts=None,
                delivery=dict(state='DELIVERED', sessionId=SID, at=NOW),
                doneRequest=dict(criteriaDigest=cards.CORPUS['snapshot']['standing']['acceptanceConfirmation']['currentVersion']['digest'],
                                 judgment='The goal is met: every criterion is on main. I checked the release evidence below.', gaps=[gap]))


def close_out():
    # Every criterion met by work Orbit saw no merge for: what the coordinator's request is about.
    project = state['project']
    for criterion in project['acceptanceCriteriaItems']:
        criterion.update(satisfied=True, landing='UNKNOWN', unmet=[])
    project['derivedDone'].update(criteria=[dict(c, satisfied=True, withheld=['CRITERION_UNLANDED']) for c in project['derivedDone']['criteria']])
    project['derivedDone']['counts'].update(met=len(project['acceptanceCriteriaItems']))


def crossing_rows():
    # A move asked into this project and a filing asked out of it, as GET /projects/:id/handoffs serves them (main's handoff list row).
    return [
        dict(id='34cHandoffMove1', publicId='34cHandoffMove1', fromProjectId='34cOtherProject', fromProjectPublicId='34cOtherProject',
             toProjectId=PID, toProjectPublicId=PID, fromProject=dict(title='A11 runner hardening', status='OPEN'),
             toProject=dict(title=state['project']['title'], status='OPEN'), kind='MOVE_TASK', subjectTaskId=OUTSIDE, subjectTaskPublicId=OUTSIDE,
             subjectTask=dict(id=OUTSIDE, publicId=OUTSIDE, title=state['tasks'][OUTSIDE]['title']),
             requestedCriterion=dict(key='cards', text=state['project']['acceptanceCriteriaItems'][0]['text']),
             withdrawnCriterion=dict(key='34cSourceCriterion', text='The runner restarts a wedged drain within a minute.'),
             crossingKey='k' * 64, state='PENDING', title='A11 task checklist (as first asked)', reason='the checklist belongs to the launch',
             requestedAt='2026-10-04T22:00:00.000Z', decidedAt=None, expiresAt=None),
        dict(id='34cHandoffFile1', publicId='34cHandoffFile1', fromProjectId=PID, fromProjectPublicId=PID, toProjectId='34cReleaseTrain',
             toProjectPublicId='34cReleaseTrain', fromProject=dict(title=state['project']['title'], status='OPEN'),
             toProject=dict(title='A11 release train', status='OPEN'), kind='FILE_TASK', subjectTaskId=None, subjectTask=None,
             requestedCriterion=None, withdrawnCriterion=None, crossingKey='f' * 64, state='DENIED', title='Publish the release notes',
             reason=None, requestedAt='2026-10-03T09:00:00.000Z', decidedAt='2026-10-03T10:00:00.000Z', expiresAt=None),
    ]


def landing_jobs():
    # The 21:57 screen: a landing whose runner went silent past its limit, and a merge into main queued behind it.
    stuck = dict(jobId='34cJobStuck', kind='LAND_TASK', state='RUNNING', phase='FETCH', taskId=TID, taskTitle='A11 project delivery', generation=1,
                 startedAt='2026-10-04T22:07:00.000Z', queuedAt='2026-10-04T22:06:50.000Z', heartbeatAt='2026-10-04T22:07:10.000Z',
                 runnerName='workstation-gpu', retriedBy=None, timedOut=True, limitSeconds=600, retryable=True)
    merge = dict(jobId='34cJobMerge', kind='LAND_PROMOTION', state='QUEUED', phase=None, taskId=None, taskTitle=None, generation=1,
                 startedAt='2026-10-04T23:16:00.000Z', queuedAt='2026-10-04T23:16:00.000Z', heartbeatAt=None, runnerName=None, retriedBy=None,
                 timedOut=False, limitSeconds=None, retryable=False)
    return dict(integratingCount=1, queuedCount=1, inFlight=dict(taskTitle='A11 project delivery', kind='LAND_TASK', phase='FETCH', state='RUNNING',
                startedAt=stuck['startedAt'], heartbeatAt=stuck['heartbeatAt']), inFlightJobs=[stuck, merge])


reset()


def counts(rows):
    result = {name: sum(row['status'] == status for row in rows) for name, status in (
        ('open', 'OPEN'), ('inProgress', 'IN_PROGRESS'), ('done', 'DONE'), ('failed', 'FAILED'), ('cancelled', 'CANCELLED'))}
    result.update(total=len(rows), running=sum(row['running'] for row in rows), queued=sum(row['queued'] for row in rows),
                  runnable=sum(row['runnable'] for row in rows), inProjects=dict(tasks=sum(r['projectId'] is not None for r in state['tasks'].values()), projects=1))
    return result


def scoped(query, filtered=False):
    rows = list(state['tasks'].values())
    for key in ('projectId', 'listId', 'assigneeId', 'creatorSessionId'):
        if key in query:
            expected = query[key][0]
            rows = [row for row in rows if (row.get(key) is None if expected == 'none' else row.get(key) == expected)]
    rows = [row for row in rows if all(label in row['labels'] for label in query.get('labels', []))]
    if filtered:
        status = query.get('status', [''])[0]
        if status == 'RUNNABLE': rows = [r for r in rows if r['runnable']]
        elif status == 'RUNNING': rows = [r for r in rows if r['running'] or r['queued']]
        elif status == 'ONGOING': rows = [r for r in rows if r['status'] in ('OPEN', 'IN_PROGRESS')]
        elif status: rows = [r for r in rows if r['status'] == status]
        term = query.get('q', [''])[0].lower()
        if term: rows = [r for r in rows if term in (r['title'] + ' ' + r['description']).lower()]
    return copy.deepcopy(rows)


def graph(project=False, focus=None):
    rows = [r for r in state['tasks'].values() if r['projectId'] == PID] if project else list(state['tasks'].values())
    if not project:
        connected = {focus}
        while True:
            before = len(connected)
            for row in rows:
                for edge in row['dependsOn']:
                    if row['id'] in connected or edge['dependsOnTaskId'] in connected:
                        connected.update((row['id'], edge['dependsOnTaskId']))
            if len(connected) == before: break
        rows = [row for row in rows if row['id'] in connected]
    ids = {r['id'] for r in rows}
    edges = [dict(sourceTaskId=e['dependsOnTaskId'], targetTaskId=r['id']) for r in rows for e in r['dependsOn'] if e['dependsOnTaskId'] in ids]
    if project:
        return dict(projectId=PID, taskCount=len(rows), edgeCount=len(edges), truncated=False,
                    marks=[dict(kind='TASK', id=r['id'], taskId=r['id'], title=r['title'], status=r['status'], running=r['running'], queued=r['queued'], taskCount=1,
                                statusCounts={r['status']: 1}, members=[], samples=[], expandable=False,
                                # main's taskMark (project-graph-fold.ts): what the start card reads.
                                completionCriterion=r['completionCriterion'], autoRunWhenReady=r['autoRunWhenReady']) for r in rows],
                    edges=[dict(sourceMarkId=e['sourceTaskId'], targetMarkId=e['targetTaskId']) for e in edges])
    return dict(focusTaskId=focus, nodes=[dict(id=r['id'], title=r['title'], status=r['status'], depth=0 if r['id'] == focus else 1,
                                             running=r['running'], queued=r['queued']) for r in rows], edges=edges, truncated=False,
                counts=dict(upstream=len(state['tasks'][focus]['dependsOn']), downstream=len(state['tasks'][focus]['dependedOnBy'])))


def project_buckets():
    rows = [r for r in state['tasks'].values() if r['projectId'] == PID]
    return dict(running=sum(r['running'] for r in rows), ready=sum(r['runnable'] for r in rows), blocked=sum(r['blocked'] for r in rows),
                awaitingVerification=0, done=sum(r['status'] == 'DONE' for r in rows), failed=sum(r['status'] == 'FAILED' for r in rows),
                cancelled=sum(r['status'] == 'CANCELLED' for r in rows), integrating=0, onIntegrationLine=0, onUpstream=0, doneNotIntegrated=0, waitingForLanding=0)


def project_row(row):
    # The project page's row, with the work fields the server derives (`ProjectTaskRow`).
    work = 'RUNNING' if row['running'] or row['queued'] else 'READY' if row['runnable'] else row['status'] if row['status'] in ('DONE', 'FAILED', 'CANCELLED') else 'BLOCKED'
    blocks = sum(1 for other in state['tasks'].values() for edge in other['dependsOn'] if edge['dependsOnTaskId'] == row['id'])
    unmet = sum(1 for edge in row['dependsOn'] if edge['dependsOnTask']['status'] != 'DONE')
    return dict(row, workState=work, topoLevel=1 if row['dependsOn'] else 0, unmetCount=unmet, blocksCount=blocks, landingWaitCount=0, integration=None)


class Handler(cards.Handler):
    def reply(self, body, code=200):
        if getattr(self, '_journal_row', None) is not None:
            self._journal_row['status'] = code
        return super().reply(body, code)

    def journal(self, path, query=None, body=None):
        self._journal_row = dict(method=self.command, path=path, case=state['case'], query=query or {}, body=body)
        state['journal'].append(self._journal_row)

    def do_GET(self):
        self._journal_row = None
        url = urlparse(self.path)
        path, query = normalize(url.path), parse_qs(url.query)
        if path == '/__ids': return self.reply(IDS)
        if path == '/__stats':
            with LOCK: return self.reply(copy.deepcopy(state))
        if not path.startswith('/api/'): return super().do_GET()
        if self.headers.get('Authorization') != 'Bearer a08-fixture-access': return self.reply({}, 401)
        if path == '/api/events':
            if state.get('streamDown'): return self.reply(dict(message='Controlled stream outage'), 503)
            return self.control_stream()
        # "GET <path>?cursor" delays only the next pages of a paged read, "GET <path>" every read of the path.
        wait = (state['delays'].get('GET ' + path + '?cursor') if 'cursor' in query else None) or state['delays'].get('GET ' + path)
        if wait: time.sleep(wait / 1000)
        with LOCK:
            self.journal(path, query)
            if state['readError'] and (path.startswith('/api/tasks') or path.startswith('/api/projects')):
                return self.reply(dict(message='Controlled read failure'), 503)
            if state['denyTasks'] and path.startswith('/api/tasks/') and path != '/api/tasks/evidence-decisions/pending':
                return self.reply(dict(message='Permission denied'), 403)
            if state['denyProjects'] and path.startswith('/api/projects/'):
                return self.reply(dict(message='Permission denied'), 403)
            if path == '/api/workspaces': return self.reply([dict(id=WS, name='A11 workspace', enabled=True, runnerId='fixture-runner', workDir='/fixture', lastProvider='codex')])
            if path == '/api/users/me': return self.reply(dict(id='a08-user', email='a08@example.test', name='A08', preferences=dict(modelRouting=state['modelRouting'])))
            if path == '/api/projects/' + PID + '/handoffs': return self.reply(copy.deepcopy(state['crossings']))
            if path == '/api/runners': return self.reply([dict(id='fixture-runner', name='A11 fixture runner', status='ONLINE')])
            if path == '/api/runners/fixture-runner': return self.reply(dict(id='fixture-runner', name='A11 fixture runner', status='ONLINE', supportedProviders=['codex'], modelCatalog={'codex': [dict(value='gpt-6-astra', label='GPT-6 Astra')]}))
            if path == '/api/providers': return self.reply([])
            if path == '/api/watches': return self.reply(state['watches'])
            if path.startswith('/api/watches/'):
                watch = next((w for w in state['watches'] if w['id'] == path.split('/')[-1]), None)
                return self.reply(watch or dict(message='Watch not found'), 200 if watch else 404)
            if path.startswith('/api/attachments/'):
                attachment = state['attachments'].get(path.split('/')[-1])
                if attachment is None: return self.reply(dict(message='Attachment not found'), 404)
                data = base64.b64decode(attachment['data'])
                self._journal_row['status'] = 200
                self.send_response(200); self.send_header('Content-Type', attachment['mimeType']); self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data)
                return
            if path.endswith('/share') and (path.startswith('/api/tasks/') or path.startswith('/api/projects/')):
                return self.reply(dict(link=state['shares'].get(path), counts=dict(tasks=2 if path.startswith('/api/projects/') else 1, comments=0, files=0, runs=1, transcripts=1)))
            if path in ('/api/projects', '/api/projects/sidebar'):
                project = copy.deepcopy(state['project'])
                if state['case'] in ('start', 'own-start'): project['startedAt'] = None
                project.update(buckets=project_buckets(), attention=dict(ownerItems=[], coordinatorItems=None, userBlockers=0, systemBlockers=0, coordinatorBlockers=0,
                                                                         doneRequest=dict(waitingSince=done_request_row()['waitingSince']) if state['case'] == 'done-request' else None),
                               integration=dict(line=state['integration']['line'], activeJobCount=state['integration']['integratingCount'], queuedJobCount=0, commitsAheadOfUpstream=1),
                               coordinatorActivity=dict(working=False, lastTurnAt=NOW))
                return self.reply([project])
            if path == '/api/task-lists': return self.reply(list(state['lists'].values()))
            if path == '/api/task-lists/' + LIST: return self.reply(state['lists'][LIST])
            if path == '/api/tasks/page':
                rows = scoped(query, True)
                start, limit = int(query.get('cursor', ['0'])[0]), min(int(query.get('limit', ['100'])[0]), state.get('pageLimit') or 200)
                body = dict(items=rows[start:start + limit], nextCursor=str(start + limit) if len(rows) > start + limit else None)
                mode = query.get('counts', ['full'])[0]
                if mode != 'none': body['total'] = len(rows)
                if mode == 'full': body['counts'] = counts(scoped(query))
                return self.reply(body)
            if path == '/api/tasks/counts': return self.reply(counts(scoped(query)))
            if path == '/api/tasks/active':
                rows = [r for r in scoped(query) if r['running'] or r['queued'] or r['status'] in ('IN_PROGRESS', 'FAILED')]
                return self.reply(dict(items=rows, total=len(rows), truncated=False))
            if path == '/api/tasks/labels':
                rows = scoped(query)
                return self.reply(dict(items=[dict(label=label, **{k: v for k, v in counts([r for r in rows if label in r['labels']]).items() if k in ('total', 'open', 'inProgress', 'done', 'failed', 'cancelled')})
                                              for label in sorted({label for r in rows for label in r['labels']})],
                                       labelTotal=len({label for r in rows for label in r['labels']}), truncated=False))
            if path.startswith('/api/tasks/'):
                parts = path.split('/')[3:]
                row = state['tasks'].get(parts[0])
                if row is not None:
                    if len(parts) == 1 or parts[1:] == ['row']: return self.reply(row)
                    if parts[1:] == ['dependency-graph']: return self.reply(graph(focus=parts[0]))
                    if parts[1:] == ['attribution']:
                        return self.reply(dict(taskId=row['id'], owning=dict(projectId=PID, title='A11 Android launch', status=state['project']['status']) if row['projectId'] else None,
                                               owningAbsentReason=None if row['projectId'] else 'FILED_UNDER_NO_PROJECT',
                                               discovery=dict(recorded=False, absentReason='NO_DISCOVERY_RECORDED', project=None, triggerEvent=None, task=None, session=None, authority='EVIDENCE_ONLY'), crossing=None, crossingAbsentReason='NO_CROSSING_DECLARED',
                                               blocker=None, blockerAbsentReason='NOTHING_BLOCKING_ATTRIBUTION'))
                    if parts[1:] == ['owner-confirmation'] and parts[0] != TID:
                        return self.reply(dict(taskId=row['id'], title=row['title'], completionCriterion=row['completionCriterion'], status=row['status'], projectId=row['projectId'],
                                               acceptanceCriteria=row['acceptanceCriteria'], waiting=None, decisions=[], reviewerReturns=[]))
                elif parts[0] != 'evidence-decisions': return self.reply(dict(message='Task not found'), 404)
            if path.startswith('/api/projects/' + PID):
                suffix = path[len('/api/projects/' + PID):]
                if suffix == '/panorama': return self.reply(dict(buckets=project_buckets(), shape=dict(taskCount=2, edgeCount=1)))
                if suffix == '/integration': return self.reply(state['integration'])
                if suffix == '/dependency-graph': return self.reply(graph(project=True))
                if suffix == '/tasks/page': return self.reply(dict(items=[project_row(r) for r in state['tasks'].values() if r['projectId'] == PID], nextCursor=None))
                if suffix == '/panorama/ready':
                    rows = [r for r in state['tasks'].values() if r['projectId'] == PID and (r['runnable'] or r['running'] or r['queued'])]
                    return self.reply(dict(total=len(rows), readyCount=sum(r['runnable'] for r in rows), runningCount=sum(r['running'] for r in rows), queuedCount=sum(r['queued'] for r in rows), pausedCount=0,
                                           items=[dict(taskId=r['id'], title=r['title'], status=r['status'], runState='RUNNING' if r['running'] else 'QUEUED' if r['queued'] else 'READY',
                                                       sessionId=SID if r['running'] or r['queued'] else None, pausedList=None, downstreamBlocked=0) for r in rows], impactTruncated=None))
                if suffix == '/coordinator/status':
                    return self.reply(dict(projectId=PID, readAt=NOW, state='LIVE',
                        coordination=dict(sessionId=SID, session=snapshot()['detail'], coordinatorGeneration='1', workspaceId=WS, workspaceName='A11 workspace', agentName='A11 workspace',
                                          wakeups=dict(state='NONE', at=None), fuse=dict(selfStartedToday=0, limit=10, paused=False, episodeId=None)),
                        openability=dict(canOpen=True, willCreate=False, refusalCode=None, refusalDetail=None, requiredAction=None, landing=dict(workspaceId=WS, workspaceName='A11 workspace'))))
            # A conversation long enough below its cards that the first card starts off screen.
            if path == '/api/sessions/' + SID + '/background' and state.get('manyJobs'):
                return self.reply([dict(id=f'job-{i}', taskId=None, description=f'Background check {i + 1}', status='COMPLETED',
                                        command='true', exitCode=0, outputTail='ok') for i in range(14)])
            # The conversation's created-tasks card, with the task it filed.
            if path == '/api/sessions/' + SID + '/created-tasks' and state.get('createdTasks'):
                row = state['tasks'][OUTSIDE]
                return self.reply(dict(total=1, running=0, failed=0, done=0, projects=[],
                                       items=[dict(id=OUTSIDE, title=row['title'], status=row['status'], running=row['running'], replaces=None)]))
            if path.endswith('/events/page'):
                return self.reply(dict(events=[dict(seq=1, type='user', payload=dict(text='A11 source conversation')),
                                                dict(seq=2, type='assistant', payload=dict(text='[Open A11 task](orbit-task:' + OUTSIDE + ')\n\n[Open A11 project](orbit-project:' + PID + ')\n\nProject work: [A11 project delivery](orbit-task:' + TID + ').')),
                                                dict(seq=3, type='turn_end', payload={})], hasMore=False, after=None))
        return super().do_GET()

    def control_stream(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        previous = state['generation']
        try:
            while not state.get('streamDown'):
                generation = state['generation']
                value = dict(type='task.changed', sessionId=SID, data=dict(taskId=OUTSIDE)) if generation != previous or state.get('eventStorm') else dict(type='ping')
                self.wfile.write(('data: ' + json.dumps(value) + '\n\n').encode())
                self.wfile.flush()
                previous = generation
                time.sleep(0.25)
            # A controlled outage ends the stream: close the socket so the client sees it end.
            self.close_connection = True
        except (BrokenPipeError, ConnectionResetError): pass

    def do_POST(self):
        self._journal_row = None
        raw = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        url = urlparse(self.path)
        path = normalize(url.path)
        if path == '/api/attachments' and self.command == 'POST': return self.upload(raw, parse_qs(url.query))
        body = json.loads(raw or b'{}')
        if path == '/__control':
            with LOCK:
                if body.get('reset'): reset()
                for key in ('case', 'mode', 'pending', 'denied', 'denyTasks', 'denyProjects', 'readError', 'assignment', 'streamDown', 'eventStorm', 'delays', 'dropNext', 'manyJobs', 'createdTasks', 'pageLimit'):
                    if key in body: state[key] = body[key]
                if 'case' in body: state['pending'] = body.get('pending', True)
                if 'task' in body:
                    patch = dict(body['task']); identifier = patch.pop('id', OUTSIDE)
                    state['tasks'][identifier].update(patch)
                if 'project' in body: state['project'].update(body['project'])
                if 'integration' in body: state['integration'].update(body['integration'])
                if body.get('plan'): plan()
                if body.get('crossings'): state['crossings'] = crossing_rows()
                for key in ('modelRouting', 'route', 'promotionExecution'):
                    if key in body: state[key] = body[key]
                if body.get('closeOut'): close_out()
                if body.get('landingJobs'): state['integration'].update(landing_jobs())
                if state['case'] in ('owner', 'owner-review'):
                    state['tasks'][TID].update(completionCriterion='OWNER_CONFIRMED', status='IN_PROGRESS', awaitingOwnerConfirmation=True, runnable=False)
                if body.get('mode') == 'unknown': state['tasks'][OUTSIDE].update(status='FUTURE_STATUS', runnable=False)
                bump()
            return self.reply(dict(ok=True))
        if path.startswith('/api/auth/'):
            return self.delegate_post(raw)
        if self.headers.get('Authorization') != 'Bearer a08-fixture-access': return self.reply({}, 401)
        # The composer's pasted-link previews: a read by POST, which must not reach the cards fixture's write door (it settles the card).
        if path == '/api/link-previews': return self.reply(dict(previews=[]))
        rule = f'{self.command} {path}'
        with LOCK:
            dropped = state['dropNext'].get(rule, 0) > 0
            if dropped:
                state['dropNext'][rule] -= 1
                state['journal'].append(dict(method=self.command, path=path, case=state['case'], query={}, body=body, status='dropped'))
        if dropped:
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR); self.connection.close()
            return
        if state['delays'].get(rule): time.sleep(state['delays'][rule] / 1000)
        with LOCK:
            local = path.startswith('/api/tasks/') and '/owner-confirmation' not in path and '/evidence/' not in path
            local = local or path.startswith('/api/task-lists/') or path in ('/api/projects/' + PID, '/api/projects/' + PID + '/integration',
                '/api/projects/' + PID + '/pause', '/api/projects/' + PID + '/resume', '/api/projects/' + PID + '/coordinator', '/api/projects/' + PID + '/coordinator/replace')
            local = local or (path == '/api/projects/' + PID + '/start' and state['case'] == 'own-start') or path.startswith('/api/projects/' + PID + '/blockers/')
            local = local or path == '/api/projects/' + PID + '/done'
            local = local or path.startswith('/api/projects/' + PID + '/done-requests/') or path.startswith('/api/projects/' + PID + '/handoffs/')
            local = local or path.startswith('/api/projects/' + PID + '/integration/jobs/')
            local = local or path.endswith('/share') or path == '/api/watches' or path.startswith('/api/attachments/')
            if not local: return self.delegate_post(raw)
            self.journal(path, body=body)
            if state['mode'] == 'forbidden' or state['denyTasks'] and path.startswith('/api/tasks/') or state['denyProjects'] and path.startswith('/api/projects/'):
                return self.reply(dict(message='Permission denied'), 403)
            if state['mode'] == 'conflict':
                return self.reply(dict(code='STALE_CONFIG_REVISION' if path.startswith('/api/projects/') else 'TASK_ACTIVE_RUN', message='The resource changed on another client.', requiredAction='Refresh the current record.', sessionId=SID), 409)
            result, code = self.mutate(path, body)
            if code < 400:
                state['final'] = copy.deepcopy(result)
                self._journal_row['final'] = copy.deepcopy(result)
                if state['mode'] == 'lost-response':
                    self._journal_row.update(status=200, lostResponse=True)
                    self.close_connection = True
                    self.connection.shutdown(socket.SHUT_RDWR); self.connection.close()
                    return
            return self.reply(result, code)

    def delegate_post(self, raw):
        original = self.rfile
        self.rfile = io.BytesIO(raw)
        try: return super().do_POST()
        finally: self.rfile = original

    def mutate(self, path, body):
        if path.endswith('/share'):
            link = state['shares'].get(path)
            if self.command == 'DELETE': state['shares'].pop(path, None); bump(); return dict(ok=True), 200
            if self.command != 'PUT': return dict(message='Unsupported share method'), 405
            if link is None:
                # The server's link view names its root's kind (share-links.service.ts view()); the panel checks it is this one's.
                link = dict(id='fixture-share', kind='TASK' if path.startswith('/api/tasks/') else 'PROJECT', token='a11-controlled-public-token', state='ACTIVE',
                            include=dict(taskPages=True, commentsAndFiles=True, conversations=True, toolOutput=True),
                            expiresAt=None, viewCount=0, lastViewedAt=None, createdAt=NOW, updatedAt=NOW,
                            root=dict(id=path.split('/')[-2], title='Controlled share', status='OPEN'))
            if 'include' in body: link['include'].update(body['include'])
            if 'expiresAt' in body: link['expiresAt'] = body['expiresAt']
            bump(link); state['shares'][path] = link; return link, 200
        if path == '/api/watches':
            existing = next((w for w in state['watches'] if w.get('idempotencyKey') == body.get('idempotencyKey')), None)
            if existing: return existing, 200
            if body.get('action') != 'NOTIFY_USER' or body.get('predicate', {}).get('leaf') not in ('TASK_TERMINAL', 'TASK_DONE', 'TASK_FAILED'):
                return dict(message='Unsupported controlled watch predicate'), 400
            watch = dict(body, id='34ZaIKb2sLBtndX7DqxHL', state='ARMED', createdAt=NOW, updatedAt=NOW, expiresAt='2026-10-06T00:00:00.000Z',
                         lastEvaluatedAt=NOW, triggeredAt=None, failure=None)
            state['watches'].append(watch); bump(); return watch, 200
        if path.startswith('/api/attachments/'):
            identifier = path.split('/')[-1]
            if identifier not in state['attachments']: return dict(message='Attachment not found'), 404
            del state['attachments'][identifier]
            for row in state['tasks'].values(): row['attachments'] = [a for a in row['attachments'] if a['id'] != identifier]
            bump(); return {}, 200
        if path == '/api/task-lists/' + LIST + '/console': return dict(sessionId=SID), 200
        if path == '/api/task-lists/' + LIST:
            state['lists'][LIST].update(body); bump(state['lists'][LIST]); return state['lists'][LIST], 200
        project = state['project']
        if path == '/api/projects/' + PID:
            if self.command == 'DELETE': return dict(code='PROJECT_NOT_EMPTY', message='Project still contains tasks.'), 409
            # The server's rule for an old sender (design §3.4): off is refused and writes nothing; on is accepted and writes nothing.
            if any(body.get(key) is False for key in ('automatic', 'coordinatorEnabled')): return dict(code='PROJECT_ALWAYS_AUTOMATIC', message=ALWAYS_AUTOMATIC), 409
            body = {k: v for k, v in body.items() if k not in ('automatic', 'coordinatorEnabled')}
            if 'maxConcurrentTasks' in body:
                if body.get('expectedConfigRevision') != project['configRevision']: return dict(code='STALE_CONFIG_REVISION', message='Reload the project settings.'), 409
                project['configRevision'] = str(int(project['configRevision']) + 1)
            project.update({k: v for k, v in body.items() if k != 'expectedConfigRevision'})
            if body.get('status') == 'DONE' and not all(c.get('satisfied') for c in project['acceptanceCriteriaItems']): project['status'] = 'OPEN'
            bump(project); return project, 200
        if path == '/api/projects/' + PID + '/integration':
            if 'line' in body and state['integration']['locked']: return dict(code='INTEGRATION_LINE_LOCKED', message='Integration has started.'), 409
            patch = dict(body)
            if 'exceptionEscalationSeconds' in patch:
                project['exceptionEscalationSeconds'] = patch['exceptionEscalationSeconds']
                patch['escalationSeconds'] = patch.pop('exceptionEscalationSeconds')
            state['integration'].update(patch); bump(); return state['integration'], 200
        if path in ('/api/projects/' + PID + '/pause', '/api/projects/' + PID + '/resume'):
            project['pausedAt'] = NOW if path.endswith('/pause') else None
            project['pauseReason'] = 'OWNER' if project['pausedAt'] else None
            bump(project); return dict(projectId=PID, pausedAt=project['pausedAt'], pauseReason=project['pauseReason']), 200
        if '/coordinator' in path: return dict(projectId=PID, sessionId=SID, created=False, workspaceId=WS), 200
        if path == '/api/projects/' + PID + '/done':
            if body.get('criteriaDigest') != cards.CORPUS['snapshot']['standing']['acceptanceConfirmation']['currentVersion']['digest']:
                return dict(code='CRITERIA_DIGEST_MOVED', message='The criteria changed since you read them; read them again.'), 409
            if not isinstance(body.get('acceptedGaps'), list) or 'requestId' not in body:
                return dict(message='criteriaDigest, acceptedGaps and requestId are required'), 400
            if body['requestId'] is not None and (state['case'] != 'done-request' or body['requestId'] != 'done1'):
                return dict(code='DONE_REQUEST_SUPERSEDED', message='That request is no longer open.'), 409
            if state['case'] == 'done-request': state['case'] = 'normal'
            project.update(status='DONE', doneBy='OWNER', doneAt=NOW, acceptedGaps=body['acceptedGaps'])
            project['derivedDone'].update(status='DONE', done=True)
            bump(project)
            return dict(projectId=PID, status='DONE', doneBy='OWNER', doneAt=NOW, criteriaDigest=body['criteriaDigest'],
                        acceptedGaps=body['acceptedGaps'], requestId=body['requestId']), 200
        if path.startswith('/api/projects/' + PID + '/done-requests/') and path.endswith('/decline'):
            item = path.split('/')[-2]
            if state['case'] != 'done-request' or item != 'done1': return dict(code='DONE_REQUEST_NOT_OPEN', message='That request is no longer open.'), 409
            if not str(body.get('note', '')).strip(): return dict(message='A note is required'), 400
            state['case'] = 'normal'; state['declined'] = dict(itemId=item, note=body['note'])
            bump(project); return dict(itemId=item), 200
        if path.startswith('/api/projects/' + PID + '/handoffs/') and path.endswith('/decision'):
            identifier = path.split('/')[-2]
            row = next((r for r in state['crossings'] if r['publicId'] == identifier or r['id'] == identifier), None)
            if row is None: return dict(message='Crossing not found'), 404
            if body.get('acknowledgedCrossingKey') != row['crossingKey']:
                return dict(code='APPROVAL_TARGET_MISMATCH', message='That answer names another crossing than this row.'), 409
            if row['state'] != 'PENDING': return dict(message=f"handoff approval {identifier} is {row['state']} and cannot be {body.get('decision')}D"), 409
            if state['mode'] == 'landing-in-flight' and row['kind'] == 'MOVE_TASK' and body.get('decision') == 'APPROVE':
                return dict(code='MOVE_TASK_LANDING_IN_FLIGHT', message='task ' + OUTSIDE + ' is being landed — nothing was written and the request is still waiting.'), 409
            if body.get('decision') == 'APPROVE':
                row.update(state='APPLIED' if row['kind'] == 'MOVE_TASK' else 'APPROVED', decidedAt=NOW)
                if row['kind'] == 'MOVE_TASK': state['tasks'][OUTSIDE].update(projectId=PID, project=dict(id=PID, title=project['title'], status='OPEN'))
            elif body.get('decision') == 'DENY': row.update(state='DENIED', decidedAt=NOW)
            else: return dict(message='decision must be APPROVE or DENY'), 400
            bump(); return copy.deepcopy(row), 200
        if path.startswith('/api/projects/' + PID + '/integration/jobs/') and path.endswith('/retry'):
            identifier = path.split('/')[-2]
            jobs = state['integration'].get('inFlightJobs') or []
            job = next((j for j in jobs if j['jobId'] == identifier), None)
            if job is None or not job['retryable']: return dict(code='INTEGRATION_JOB_NOT_RETRYABLE', message='That job is not one a retry can end.'), 409
            index = jobs.index(job)
            jobs[index] = dict(job, jobId=identifier + '-g2', state='QUEUED', phase=None, generation=job['generation'] + 1, startedAt=NOW, queuedAt=NOW,
                               heartbeatAt=None, runnerName=None, retriedBy='OWNER', timedOut=False, limitSeconds=None, retryable=False)
            state['integration']['inFlight'] = dict(state['integration']['inFlight'], state='QUEUED', phase=None, startedAt=NOW, heartbeatAt=None)
            state['integration'].update(integratingCount=0, queuedCount=len(jobs))
            bump(); return copy.deepcopy(state['integration']), 200
        if path == '/api/projects/' + PID + '/start':
            required = ('criteriaDigest', 'line', 'maxConcurrentTasks', 'mergeCheckCommand', 'requestId')
            if any(key not in body for key in required): return dict(message='Every start setting is required'), 400
            if body.get('automatic') is False: return dict(code='PROJECT_ALWAYS_AUTOMATIC', message=ALWAYS_AUTOMATIC), 409
            if body['criteriaDigest'] != cards.CORPUS['snapshot']['standing']['acceptanceConfirmation']['currentVersion']['digest']:
                return dict(code='CRITERIA_DIGEST_MOVED', message='The criteria changed; read them again.'), 409
            if body['requestId'] is not None: return dict(message='No start request is open'), 409
            if 'projectBranchName' in body and body['line'] != 'PROJECT_BRANCH': return dict(message='A branch name needs a project branch'), 400
            state['case'] = 'normal'
            project.update(startedAt=NOW, maxConcurrentTasks=body['maxConcurrentTasks'],
                           configRevision=str(int(project['configRevision']) + 1))
            state['integration'].update(line=body['line'], mergeCheckCommand=body['mergeCheckCommand'])
            bump(project); return dict(projectId=PID, startedAt=NOW), 200
        if path.startswith('/api/projects/' + PID + '/blockers/') and path.endswith('/resolve'):
            identifier = path.split('/')[-2]
            blocker = next((b for b in project['blockers']['open'] if b['id'] == identifier), None)
            if blocker is None: return dict(code='BLOCKER_NOT_OPEN', message='This blocker is no longer open.'), 409
            if not str(body.get('reason', '')).strip(): return dict(message='A reason is required'), 400
            project['blockers']['open'].remove(blocker)
            project['blockers']['resolved'].insert(0, dict(blocker, resolvedAt=NOW, resolvedBy='USER', resolutionNote=body['reason']))
            project['blockers']['resolvedCount'] += 1
            bump(project); return dict(blocker, resolvedAt=NOW, resolvedBy='USER', resolutionNote=body['reason']), 200
        parts = path.split('/')[3:]
        if parts[0].startswith('batch-'):
            results = []
            skipped = []
            for identifier in body.get('taskIds', []):
                if identifier not in state['tasks']: continue
                action = parts[0][6:]
                row = state['tasks'][identifier]
                if action == 'delete': del state['tasks'][identifier]
                elif action == 'assign': row.update(assigneeId=body.get('assigneeId'), assignee=None if body.get('assigneeId') is None else dict(id=WS, name='A11 workspace', runner=dict(id='fixture-runner')))
                elif action == 'stop': row.update(running=False, queued=False, status='OPEN', runnable=True)
                elif action == 'execute':
                    if not body.get('triggerId'): return dict(message='triggerId required'), 400
                    if not row['runnable']:
                        skipped.append(dict(id=identifier, title=row['title'], reason='The task is not runnable'))
                        continue
                    row.update(running=True, runnable=False, status='IN_PROGRESS')
                results.append(dict(id=identifier, ok=True, sessionId=SID))
            bump()
            if parts[0] == 'batch-execute': return dict(dispatched=len(results), failed=[], skipped=skipped, results=results), 200
            if parts[0] == 'batch-stop': return dict(stopped=len(results), failed=[]), 200
            if parts[0] == 'batch-delete': return dict(deleted=len(results)), 200
            return dict(updated=len(results)), 200
        row = state['tasks'].get(parts[0])
        if row is None: return dict(message='Task not found'), 404
        if len(parts) == 1:
            if self.command == 'DELETE': del state['tasks'][parts[0]]; bump(); return {}, 200
            if body.get('status') == 'DONE': return dict(code='DIRECT_TASK_DONE_REFUSED', criterion=row['completionCriterion'], requiredAction='SUBMIT_EVIDENCE', message='Completion is derived by the declared criterion.'), 403
            if state['mode'] == 'refuse-acceptance' and 'acceptanceCriteria' in body:
                return dict(code='COMPLETION_CRITERION_OVERRIDE_REASON_REQUIRED',
                            message='completionCriterionOverrideReason is required: this edit changes how the task is judged.'), 400
            if body.get('status') == 'OPEN' and row.get('terminalReason') and ('terminalReason' not in body or body.get('terminalReason') is not None or 'supersededByTaskId' not in body or body.get('supersededByTaskId') is not None):
                return dict(code='TASK_RETIRED', message='Clear both retirement fields when reopening.'), 409
            row.update(body)
            if 'status' in body: row.update(runnable=body['status'] == 'OPEN', running=False, queued=False)
            bump(row); return row, 200
        if parts[1] == 'execute':
            trigger = body.get('triggerId')
            if not trigger: return dict(message='triggerId required'), 400
            if trigger in state['runTriggers']: return state['runTriggers'][trigger], 200
            if not row['runnable']: return dict(code='TASK_ACTIVE_RUN' if row['running'] else 'TASK_NOT_RUNNABLE', sessionId=SID, message='The task cannot start another run.'), 409
            row.update(running=True, queued=False, runnable=False, status='IN_PROGRESS', runAt=None)
            result = dict(sessionId=SID, taskId=row['id'])
            state['runTriggers'][trigger] = result; bump(row); return result, 200
        if parts[1] == 'comments':
            comment = dict(id='comment-' + str(state['mutations']), body=body.get('body', ''), creatorType='USER', creatorId='a08-user', createdAt=NOW)
            row['comments'].append(comment); row['_count']['comments'] = len(row['comments']); bump(row); return comment, 200
        if parts[1] == 'dependencies':
            identifier = parts[2] if len(parts) > 2 else body.get('dependsOnTaskId')
            if identifier not in state['tasks']: return dict(message='Prerequisite not found'), 404
            if identifier == row['id']: return dict(message='Task cannot depend on itself'), 400
            other = state['tasks'][identifier]
            if self.command == 'DELETE':
                row['dependsOn'] = [edge for edge in row['dependsOn'] if edge['dependsOnTaskId'] != identifier]
                other['dependedOnBy'] = [edge for edge in other['dependedOnBy'] if edge['taskId'] != row['id']]
            elif not any(edge['dependsOnTaskId'] == identifier for edge in row['dependsOn']):
                ref = lambda value: {key: value[key] for key in ('id', 'title', 'status')}
                row['dependsOn'].append(dict(taskId=row['id'], dependsOnTaskId=identifier, dependsOnTask=ref(other)))
                other['dependedOnBy'].append(dict(taskId=row['id'], dependsOnTaskId=identifier, task=ref(row)))
            row['blocked'] = any(edge['dependsOnTask']['status'] != 'DONE' for edge in row['dependsOn'])
            row['dependencyState'] = 'BLOCKED' if row['blocked'] else 'READY' if row['dependsOn'] else 'NONE'
            row['runnable'] = not row['blocked'] and row['status'] == 'OPEN'
            bump(row); return row, 200
        return dict(message='No fixture route'), 404

    def upload(self, raw, query):
        if self.headers.get('Authorization') != 'Bearer a08-fixture-access': return self.reply({}, 401)
        with LOCK:
            identifier = query.get('taskId', [''])[0]
            if identifier not in state['tasks']: return self.reply(dict(message='Task not found'), 404)
            self.journal('/api/attachments', query)
            if state['denyTasks'] or state['mode'] == 'forbidden': return self.reply(dict(message='Permission denied'), 403)
            parsed = BytesParser(policy=email_policy).parsebytes(('Content-Type: ' + self.headers.get('Content-Type', '') + '\r\nMIME-Version: 1.0\r\n\r\n').encode() + raw)
            file = next((part for part in parsed.iter_parts() if part.get_param('name', header='content-disposition') == 'file'), None)
            if file is None: return self.reply(dict(message='file field required'), 400)
            content = file.get_payload(decode=True)
            if len(content) > 25 * 1024 * 1024: return self.reply(dict(message='File too large'), 413)
            attachment_id = '34ZaIKb2sLBtndX7DqxHM'
            metadata = dict(id=attachment_id, fileName=file.get_filename() or 'input', mimeType=file.get_content_type(), sizeBytes=len(content), createdAt=NOW)
            state['attachments'][attachment_id] = dict(metadata, data=base64.b64encode(content).decode())
            state['tasks'][identifier]['attachments'].append(metadata)
            self._journal_row['body'] = dict(fileName=metadata['fileName'], mimeType=metadata['mimeType'], sizeBytes=len(content))
            bump(state['tasks'][identifier]); return self.reply(dict(id=attachment_id))

    do_PATCH = do_POST
    do_DELETE = do_POST
    do_PUT = do_POST


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=18771)
    args = parser.parse_args()
    ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()
