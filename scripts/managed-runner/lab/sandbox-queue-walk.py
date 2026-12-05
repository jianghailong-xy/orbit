#!/usr/bin/env python3
"""The no-room queue (docs/sandbox-design.md §16) walked on the lab's k3s, against the test server.

Two cases, each printed as a transcript with UTC times:
  1. a create the quota has no room for is QUEUED behind a running one, and starts RUNNING once that one stops;
  2. a create queued behind a running one ends FAILED SANDBOX_NO_CAPACITY at the queue's limit, with no PVC left.

It sets the lab namespace's ResourceQuota so that one 0.5-core sandbox and the canary fit and two sandboxes do not,
and puts the quota back as it found it at the end. The queue's limit is the test server profile's
`sandbox.deadlines.queuedSeconds` (300 in test-server-queue), so case 2 takes about five minutes.

Needs: the lab VM up, `test-server.sh start --managed --sandbox` with LAB_TEST_SERVER_DIR set, and
`single-writer.py owner` run once against it (the owner's token in LAB_TEST_SERVER_DIR/state/owner.json).
"""

import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

LAB = Path(__file__).resolve().parent
ENV = dict(re.findall(r'^([A-Z][A-Z0-9_]*)=(\S*)', (LAB / 'lab.env').read_text(), re.M))
LAB_DIR = Path(ENV['LAB_DIR'])
SERVER = Path(os.environ['LAB_TEST_SERVER_DIR'])
API = f"http://127.0.0.1:{ENV['LAB_TEST_API_PORT']}/api"
NAMESPACE = 'orbit-cloud-sandboxes'
QUOTA = 'sandbox-budget'
# One sandbox (500m, 512Mi) and the canary (100m, 128Mi) fit; a second sandbox's 500m does not.
WALK_QUOTA = {'requests.cpu': '900m', 'requests.memory': '1Gi', 'limits.memory': '1Gi'}
TOKEN = json.loads((SERVER / 'state' / 'owner.json').read_text())['accessToken']
FAILURES = []


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def say(text):
    print(f'{now()}  {text}', flush=True)


def check(name, ok, detail=''):
    print(f"{now()}  {'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}", flush=True)
    if not ok:
        FAILURES.append(name)


def kubectl(*args):
    command = [str(LAB_DIR / 'bin/kubectl'), '--kubeconfig', str(LAB_DIR / 'kubeconfig.json'),
               '--context', ENV['LAB_NAME'], '--namespace', NAMESPACE, *args]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(f'kubectl {" ".join(args[:2])}: {result.stderr.strip()}')
    return result.stdout


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {'Authorization': 'Bearer ' + TOKEN}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    request = urllib.request.Request(API + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            text = response.read().decode()
            return response.status, (json.loads(text) if text and text[0] in '[{' else text)
    except urllib.error.HTTPError as error:
        text = error.read().decode()
        try:
            return error.code, json.loads(text)
        except ValueError:
            return error.code, text


def quota():
    item = json.loads(kubectl('get', 'resourcequota', QUOTA, '-o', 'json'))
    return item['spec']['hard'], item.get('status', {}).get('used', {})


def show_cluster():
    hard, used = quota()
    say(f"quota used: cpu {used.get('requests.cpu')} of {hard.get('requests.cpu')}, "
        f"memory {used.get('requests.memory')} of {hard.get('requests.memory')}, pods {used.get('pods')}, "
        f"PVCs {used.get('persistentvolumeclaims')}")
    for line in kubectl('get', 'pods,pvc', '--no-headers', '-o', 'wide').splitlines():
        say('  ' + ' '.join(line.split()[:5]))


def pvc_names():
    return kubectl('get', 'pvc', '--no-headers', '-o', 'custom-columns=NAME:.metadata.name').split()


def view(sandbox_id):
    status, answer = call('GET', '/sandboxes')
    assert status == 200, (status, answer)
    return next((s for s in answer if s['id'] == sandbox_id), None)


def brief(s):
    keys = ('id', 'state', 'queuePosition', 'queuedAt', 'queueEndsAt', 'stopsAt', 'stopReason', 'failure')
    return json.dumps({k: s.get(k) for k in keys if k in s})


def follow(sandbox_id, until, seconds):
    """Print each state the sandbox passes through until one of `until`, or None at the deadline."""
    deadline, last = time.monotonic() + seconds, None
    while time.monotonic() < deadline:
        s = view(sandbox_id)
        if s and s['state'] != last:
            last = s['state']
            say(f'{sandbox_id}: {brief(s)}')
        if s and s['state'] in until:
            return s
        time.sleep(2)
    return None


def create(purpose):
    status, answer = call('POST', '/sandboxes', {'purpose': purpose, 'cpu': 0.5, 'diskGiB': 2, 'ttlMinutes': 60})
    say(f'POST /sandboxes ({purpose}) -> {status} {json.dumps(answer)}')
    assert status == 202, answer
    return answer


def history(sandbox_id):
    status, answer = call('GET', f'/sandboxes/{sandbox_id}/history')
    assert status == 200, (status, answer)
    for line in answer:
        say('  history: ' + json.dumps({k: line.get(k) for k in
                                        ('at', 'kind', 'stopReason', 'detail', 'queueOutcome', 'waitedMs')}))
    return answer


def metrics():
    status, text = call('GET', '/metrics')
    for line in (text if isinstance(text, str) else '').splitlines():
        if line.startswith(('orbit_sandbox_queue', 'orbit_sandboxes{state="queued"', 'orbit_sandbox_reserved')):
            say('  metric: ' + line)


def main():
    hard_before, _ = quota()
    say(f'quota {QUOTA} before the walk: {json.dumps(hard_before, sort_keys=True)}')
    kubectl('patch', 'resourcequota', QUOTA, '--type', 'merge', '-p', json.dumps({'spec': {'hard': WALK_QUOTA}}))
    say(f'quota set for the walk: {json.dumps(WALK_QUOTA)}')
    try:
        walk()
    finally:
        for s in call('GET', '/sandboxes')[1]:
            if s['state'] not in ('PURGED',):
                status, _ = call('DELETE', f"/sandboxes/{s['id']}")
                say(f"cleanup: DELETE {s['id']} -> {status}")
        restore = {k: hard_before.get(k) for k in WALK_QUOTA}
        kubectl('patch', 'resourcequota', QUOTA, '--type', 'merge', '-p', json.dumps({'spec': {'hard': restore}}))
        say(f'quota put back: {json.dumps(restore)}')
    print(f"WALK: {'PASS' if not FAILURES else 'FAIL ' + ', '.join(FAILURES)}", flush=True)
    sys.exit(1 if FAILURES else 0)


def walk():
    say('== case 1: a create queued behind a full quota starts RUNNING after another sandbox stops')
    a = create('queue walk: the one that fills the quota')
    a_run = follow(a['id'], ('RUNNING', 'FAILED'), 900)
    check('A reaches RUNNING', bool(a_run and a_run['state'] == 'RUNNING'))
    show_cluster()

    b = create('queue walk: the one that waits for room')
    b_q = follow(b['id'], ('QUEUED', 'RUNNING', 'FAILED'), 300)
    check('B is QUEUED while A runs', bool(b_q and b_q['state'] == 'QUEUED'), brief(b_q or {}))
    check('B has a position, queuedAt and queueEndsAt',
          bool(b_q and b_q.get('queuePosition') == 1 and b_q.get('queuedAt') and b_q.get('queueEndsAt')))
    check('a queued sandbox has no stopsAt', bool(b_q and b_q.get('stopsAt') is None))
    show_cluster()
    metrics()

    status, answer = call('POST', f"/sandboxes/{a['id']}/stop")
    stopped_at = time.monotonic()
    say(f"POST /sandboxes/{a['id']}/stop -> {status} {brief(answer)}")
    follow(a['id'], ('STOPPED',), 300)
    b_run = follow(b['id'], ('RUNNING', 'FAILED', 'STOPPED'), 900)
    check('B reaches RUNNING after A stops', bool(b_run and b_run['state'] == 'RUNNING'),
          f'{time.monotonic() - stopped_at:.0f} s after the stop call')
    lines = history(b['id'])
    kinds = [line['kind'] for line in lines]
    ended = [line for line in lines if line['kind'] == 'QUEUE_ENDED']
    check("B's history has QUEUED then QUEUE_ENDED STARTED",
          'QUEUED' in kinds and bool(ended) and ended[-1].get('queueOutcome') == 'STARTED')
    show_cluster()
    metrics()

    say('== case 2: a create queued behind a full quota ends at the queue limit as §16.4 says')
    c = create('queue walk: the one that times out')
    c_q = follow(c['id'], ('QUEUED', 'RUNNING', 'FAILED'), 300)
    check('C is QUEUED while B runs', bool(c_q and c_q['state'] == 'QUEUED'), brief(c_q or {}))
    show_cluster()
    pvcs_queued = set(pvc_names())
    c_end = follow(c['id'], ('FAILED', 'RUNNING'), 900)
    check('C ends FAILED', bool(c_end and c_end['state'] == 'FAILED'), brief(c_end or {}))
    check('its failure starts SANDBOX_NO_CAPACITY',
          bool(c_end and (c_end.get('failure') or '').startswith('SANDBOX_NO_CAPACITY')))
    if c_end and c_q and c_q.get('queueEndsAt'):
        say(f"queueEndsAt was {c_q['queueEndsAt']}; it ended at {now()}")
    lines = history(c['id'])
    ended = [line for line in lines if line['kind'] == 'QUEUE_ENDED']
    check("C's history has QUEUE_ENDED TIMED_OUT and a FAILED line",
          bool(ended) and ended[-1].get('queueOutcome') == 'TIMED_OUT' and any(l['kind'] == 'FAILED' for l in lines))
    time.sleep(10)  # the PVC's delete is asked for as C ends; give Kubernetes a moment to remove the object
    pvcs_after = set(pvc_names())
    check("C left no PVC: only A's and B's are there",
          len(pvcs_after) == 2 and pvcs_after <= pvcs_queued,
          f'while queued {sorted(pvcs_queued)}, after {sorted(pvcs_after)}')
    show_cluster()
    metrics()


if __name__ == '__main__':
    main()
