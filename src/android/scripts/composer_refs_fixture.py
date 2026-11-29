"""The composer's `@` and `#` reads for composer-fixture.py (docs/composer-references-design.md rev. 3).

Session hits are the apiserver's own `GET /sessions/search` payloads (scripts/acceptance/session-three-state-check/search/
search-payloads.json, written by the server's SessionsService), re-titled and re-timed: a hit's shape and state fields are the
server's, only the words and times are this fixture's."""
import json, time
from pathlib import Path

SEARCH = {c['name']: c['searchHit'] for c in json.loads(
    (Path(__file__).resolve().parents[3] / 'scripts/acceptance/session-three-state-check/search/search-payloads.json').read_text())}

B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
def public(uuid):
    n = int(uuid.replace('-', ''), 16); out = ''
    while n: n, r = divmod(n, 62); out = B62[r] + out
    return out or '0'

def iso(minutes_ago):
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(time.time() - minutes_ago * 60))

# (template case, id, title, workspace, minutes ago, task run?)
SESSIONS = [
    ('RUNNING', '01a0cca7-8609-70ed-a0e2-d4b55b832c01', 'Deploy main to staging', 'orbit-prod', 0.4, False),
    ('FAILED', '01a0cca7-8609-70ed-a0e2-d4b55b832c02', 'Claude region check: stop the probe', 'mac-mini', 12, False),
    ('waiting on an approval', '01a0cca7-8609-70ed-a0e2-d4b55b832c03', 'Coordinator · Runner link hardening', 'orbit-ws04', 64, False),
    ('RUNNING', '01a0cca7-8609-70ed-a0e2-d4b55b832c04', 'Task: write the release notes', 'orbit-ws01', 90, True),
    ('SUCCEEDED', '01a0cca7-8609-70ed-a0e2-d4b55b832c05', 'Upgrade compose stack', 'orbit-ws01', 190, False),
    ('SUCCEEDED', '01a0cca7-8609-70ed-a0e2-d4b55b832c06', 'Nightly cleanup of stale sessions', 'orbit-data', 26 * 60, False),
    ('SUCCEEDED', '01a0cca7-8609-70ed-a0e2-d4b55b832c07', 'Help center article sweep', 'orbit-ws04', 5 * 24 * 60 + 30, False),
]

def hits(current, current_title, q):
    rows = []
    # The conversation itself is a recent session too: the server answers it, the client leaves it out.
    rows.append({**SEARCH['SUCCEEDED'], 'id': current, 'title': current_title, 'taskId': None, 'taskTitle': None,
                 'agent': {'id': 'fixture-ws', 'name': 'Composer fixture'}, 'lastTurnAt': iso(0.1), 'listedAt': iso(0.1)})
    for case, sid, title, ws, ago, task_run in SESSIONS:
        base = SEARCH[case]
        rows.append({**base, 'id': sid, 'title': title, 'agent': {'id': 'ws-' + ws, 'name': ws}, 'lastTurnAt': iso(ago), 'listedAt': iso(ago),
                     'createdAt': iso(ago + 30), **({} if task_run else {'taskId': None, 'taskTitle': None})})
    q = q.strip().lower()
    if q:
        rows = [{**r, 'matchField': 'title', 'snippet': r['title']} for r in rows if q in r['title'].lower()]
    return {'q': q, 'contentSearched': len(q) >= 3, 'total': len(rows), 'hits': rows[:20]}

def projects(own):
    return [
        {'id': '01a0cca7-8609-70ed-a0e2-d4b55b832d02', 'title': 'Help center', 'status': 'OPEN', 'createdAt': iso(20 * 24 * 60),
         'startedAt': iso(20 * 24 * 60), 'lastActivityAt': iso(3 * 60), 'buckets': {'running': 0},
         'taskCounts': {'done': 5, 'failed': 1, 'total': 7}, 'attention': None, 'coordinatorActivity': None, 'integration': None},
        {'id': own, 'title': 'Runner link hardening', 'status': 'OPEN', 'createdAt': iso(9 * 24 * 60), 'startedAt': iso(9 * 24 * 60),
         'lastActivityAt': iso(2), 'buckets': {'running': 2}, 'taskCounts': {'done': 3, 'failed': 0, 'total': 8},
         'attention': None, 'coordinatorActivity': None, 'integration': None},
        {'id': '01a0cca7-8609-70ed-a0e2-d4b55b832d03', 'title': 'Stable session list order', 'status': 'OPEN', 'createdAt': iso(6 * 24 * 60),
         'startedAt': None, 'lastActivityAt': iso(26 * 60), 'buckets': {'running': 0},
         'taskCounts': {'done': 0, 'failed': 0, 'total': 4}, 'attention': None, 'coordinatorActivity': None, 'integration': None},
    ]

TASKS = [
    {'id': '01a0cca7-8609-70ed-a0e2-d4b55b832e01', 'title': 'Runner link: retry the handshake', 'status': 'OPEN'},
    {'id': '01a0cca7-8609-70ed-a0e2-d4b55b832e02', 'title': 'Runner link: drop stale tokens', 'status': 'DONE'},
    {'id': '01a0cca7-8609-70ed-a0e2-d4b55b832e03', 'title': 'Help center: translate the index', 'status': 'OPEN'},
]

def tasks(q):
    q = q.strip().lower()
    return {'items': [t for t in TASKS if q in t['title'].lower()][:8], 'nextCursor': None}

def previews(refs, current, current_title):
    titles = {sid: title for _, sid, title, _, _, _ in SESSIONS}
    titles[current] = current_title
    out = []
    for ref in refs:
        title = titles.get(ref.get('id'))
        if ref.get('kind') == 'session' and title:
            out.append({'kind': 'session', 'id': public(ref['id']), 'state': 'ok', 'session': {'title': title}})
        else:
            out.append({'kind': ref.get('kind'), 'id': ref.get('id'), 'state': 'unavailable'})
    return {'previews': out}
