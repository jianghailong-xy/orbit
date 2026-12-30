"""The Orbit Assistant's routes for composer-fixture.py (apiserver help/help-ask.controller.ts): on once a scenario sets `assistant`.

What a question gets is decided by its words: "report" drafts a report, "recaps" proposes a setting, "slow" offers checks on a
machine, and anything else is answered in words. An answer and a collection each take SECONDS to arrive, as on a server."""
import time

ON = {'helpAsk': {'enabled': True}}
SECONDS = 6

def now(): at = time.time(); return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(at)) + f'.{int(at * 1000) % 1000:03d}Z'

RECAPS = ('Recaps are **off** now, so a long session opens on its last message [1]. I can turn them on.\n\n'
          'Sources:\n[1] [Session recaps](orbit:/help/workspaces-and-sessions/session-recaps)')
ITEMS = [{'name': 'runner-log', 'label': 'Runner log', 'note': 'The last 200 lines, without what your sessions said', 'selected': True},
         {'name': 'engine-status', 'engine': 'CLAUDE', 'label': 'Engine status · Claude Code', 'note': 'Its version and whether it is signed in', 'selected': True},
         {'name': 'disk-space', 'label': 'Disk space', 'note': 'How much is left on the work disk', 'selected': False}]
FOUND = {'runner-log': {'lines': ['10:02 connected', '10:03 disk almost full, new sessions wait']},
         'engine-status': {'facts': {'signedIn': True, 'version': '2.1.0'}}, 'disk-space': {'facts': {'freeGb': 3}}}

class Assistant:
    def __init__(self, setup):
        # `past`: the finished conversations the history lists. `admin`: who Still stuck can hand a question to.
        self.past = setup.get('past', []); self.admin = setup.get('admin'); self.asks = {}

    def view(self, ask):
        """The conversation as a read answers it: what was under way is done once its time has passed."""
        if time.time() >= ask['ready']:
            for check in ask['checks']:
                if check['state'] == 'collecting':
                    check.update(state='collected', collectedAt=now(), results=[{**{k: i[k] for k in ('name', 'engine', 'label') if k in i}, **FOUND[i['name']]}
                                                                                for i in ITEMS if i['name'] in check['asked']])
            if ask['status'] == 'working': self.answer(ask)
        return {k: v for k, v in ask.items() if k not in ('ready', 'stuck')}

    def answer(self, ask):
        words = ask['messages'][-1]['text'].lower(); said = {'role': 'assistant', 'at': now()}
        if any(c['state'] == 'sent' for c in ask['checks']):
            said['text'] = 'Its work disk is **almost full**, so new sessions wait. Free some space on build-box and they start by themselves.'
        elif 'report' in words:
            card = {'feedbackId': 'f1', 'feedback': 'bug', 'title': 'Recaps stop after a day', 'report': 'What I did\nOpened a session from yesterday.\n\nWhat happened\nIt had no recap.'}
            said.update(text='That looks like a bug in Orbit. I drafted a report for you.', card={'kind': 'send-feedback', **card})
            ask['feedback'] = [{'id': 'f1', 'state': 'offered', **{k: card[k] for k in ('feedback', 'title', 'report')}, 'attachmentIds': [], 'receivable': True,
                                'sentAt': None, 'status': None, 'updates': []}]
        elif 'recaps' in words:
            said.update(text=RECAPS, card={'kind': 'change-setting', 'actionId': 'a1'})
            ask['actions'] = [{'id': 'a1', 'kind': 'change-setting', 'state': 'pending', 'title': 'Change a setting', 'reason': 'You asked for a summary when you come back.',
                               'setting': {'key': 'recaps', 'title': 'Session recaps', 'from': False, 'to': True}, 'decidedAt': None}]
        elif 'slow' in words:
            said.update(text='build-box is online. Its log and its sign-ins would say more, and I can look at them.',
                        card={'kind': 'check-machine', 'offer': {'machineId': 'r1', 'machine': 'build-box', 'unavailable': None, 'items': ITEMS}})
        else: said['text'] = 'Open **Workspaces**, pick the machine, and start a session there.'
        ask['messages'].append(said); ask['status'] = 'answered'

    def get(self, path):
        if path == '/api/auth/capabilities': return ON
        rest = path[len('/api/help/ask/'):].split('/') if path.startswith('/api/help/ask/') else []
        if rest == ['conversations']:
            made = [{'id': a['id'], 'title': a['title'], 'origin': None, 'outcome': 'working' if a['status'] == 'working' else 'answered',
                     'createdAt': a['createdAt'], 'sentTo': None} for a in reversed(self.asks.values())]
            return {'questions': made + self.past}
        ask = self.asks.get(rest[0]) if rest else None
        if ask and len(rest) == 1: return self.view(ask)
        if ask and rest[1:] == ['stuck']: return {'admin': {'name': self.admin} if self.admin else None, 'sentToAdmin': ask['stuck']}
        return None

    def write(self, path, body):
        """The answer to a write, `{}` for one that answers nothing; None for a path this fixture does not have."""
        if path == '/api/help/feedback': return {}
        message = {'role': 'user', 'text': body.get('content', ''), 'at': now(), 'attachmentIds': body.get('attachmentIds', [])}
        if path == '/api/help/ask':
            key = f'q{len(self.asks) + 1}'
            self.asks[key] = {'id': key, 'title': message['text'], 'page': None, 'status': 'working', 'messages': [message], 'createdAt': now(),
                              'checks': [], 'actions': [], 'feedback': [], 'ready': time.time() + SECONDS, 'stuck': None}
            return {'id': key}
        rest = path[len('/api/help/ask/'):].split('/'); ask = self.asks.get(rest[0])
        if not ask: return None
        what = rest[1:]
        if what == ['messages']: ask['messages'].append(message); ask.update(status='working', ready=time.time() + SECONDS)
        elif what == ['checks']:
            check = {'id': f"c{len(ask['checks']) + 1}", 'machineId': 'r1', 'machine': 'build-box', 'state': 'collecting', 'askedAt': now(), 'collectedAt': None,
                     'results': [], 'asked': [i['name'] for i in body['probes']]}
            ask['checks'].append(check); ask['ready'] = time.time() + SECONDS; return check
        elif what[0] == 'checks' and what[-1] in ('send', 'discard'):
            check = next(c for c in ask['checks'] if c['id'] == what[1]); check['state'] = 'sent' if what[-1] == 'send' else 'discarded'
            if what[-1] == 'discard': return {}
            ask['messages'].append({**message, 'text': 'Here are the checks build-box collected. What do they show?'})
            ask.update(status='working', ready=time.time() + SECONDS)
        elif what[0] == 'actions':
            next(a for a in ask['actions'] if a['id'] == what[1]).update(state='approved' if what[-1] == 'approve' else 'dismissed', decidedAt=now())
        elif what[0] == 'feedback':
            if what[-1] == 'read': return {}
            ask['feedback'][0].update(state='sent', sentAt=now(), status='new')
        elif what == ['admin']:
            ask['stuck'] = {'adminName': self.admin, 'at': now()}; return {'taskId': 't1', **ask['stuck']}
        else: return {}
        return self.view(ask)
