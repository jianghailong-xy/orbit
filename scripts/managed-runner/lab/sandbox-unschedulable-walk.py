#!/usr/bin/env python3
"""The 2026-12-05 queue amendments (docs/sandbox-design.md §16.10's lab step, S33-S35) walked on the lab's k3s.

Each case is printed as a transcript with UTC times:
  node   (S33) the node's CPU filled from outside the sandboxes' namespace: a 1-core create's unpack Pod is
         Unschedulable, the sandbox is QUEUED within a minute with its volume kept and the Pod gone, the queue's gauge
         says cause="scheduler", and it runs once the filler goes; its history has QUEUED (cause SCHEDULER, read from the
         database: no surface shows it) and QUEUE_ENDED STARTED;
  wait   (S35) a create the quota has no room for is still QUEUED past 30 minutes, with no queueEndsAt anywhere, and
         runs when the one ahead of it stops;
  stuck  (S34) run against a profile whose pull ceiling is 1 s (LAB_STUCK=1, see below): an unpack Pod still pulling
         fails, and its failure quotes Kubernetes' own latest event, with no cluster address in it.

Usage: sandbox-unschedulable-walk.py node|wait|stuck ...   (each named case, in order)

Needs what sandbox-queue-walk.py needs: the lab VM up, `test-server.sh start --managed --sandbox` with
LAB_TEST_SERVER_DIR set, and the owner's token in LAB_TEST_SERVER_DIR/state/owner.json. Since S35 the profile must not
name `sandbox.deadlines.queuedSeconds`. For `stuck`, the profile's `sandbox.deadlines.unpacking` is
{"pullSeconds": 12, "megabytesPerSecond": 1000}, long enough for the unpack Pod to be made, and LAB_STUCK_IMAGE an
image the node has not pulled and cannot pull in that time (gcc:14; node:22 pulled in 15 s here).
"""

import importlib.util
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

LAB = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('queue_walk', LAB / 'sandbox-queue-walk.py')
walk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(walk)
say, check, call, kubectl, follow, history, quota = walk.say, walk.check, walk.call, walk.kubectl, walk.follow, walk.history, walk.quota

FILLER_NS = 'orbit-lab-filler'
PAUSE = 'docker.io/rancher/mirrored-pause:3.6'
# What a failure, a notice or a body may never carry (§16.12): an IP address, a host:port, the node, a cluster name.
ADDRESSES = re.compile(r'\b\d{1,3}(\.\d{1,3}){3}\b|\b[a-z0-9-]+\.[a-z0-9.-]+:\d+\b|orbit-mr-lab|\.svc\b|\.cluster\.local\b')


def brief(s):
    keys = ('id', 'state', 'queuePosition', 'queuedAt', 'stopsAt', 'stopReason', 'failure')
    return json.dumps({k: s.get(k) for k in keys if k in s} | {'queueEndsAt in body': 'queueEndsAt' in s})


walk.brief = brief


def kube_any(*args):
    """kubectl outside the sandboxes' namespace (the filler's, the node)."""
    command = [str(walk.LAB_DIR / 'bin/kubectl'), '--kubeconfig', str(walk.LAB_DIR / 'kubeconfig.json'), '--context', walk.ENV['LAB_NAME'], *args]
    result = subprocess.run(command, capture_output=True, text=True, input=None)
    if result.returncode:
        raise SystemExit(f'kubectl {" ".join(args[:3])}: {result.stderr.strip()}')
    return result.stdout


def kube_apply(manifest):
    command = [str(walk.LAB_DIR / 'bin/kubectl'), '--kubeconfig', str(walk.LAB_DIR / 'kubeconfig.json'), '--context', walk.ENV['LAB_NAME'], 'apply', '-f', '-']
    result = subprocess.run(command, capture_output=True, text=True, input=json.dumps(manifest))
    if result.returncode:
        raise SystemExit(f'kubectl apply: {result.stderr.strip()}')
    say('  ' + result.stdout.strip().replace('\n', '; '))


def millis(quantity):
    return int(float(quantity[:-1])) if quantity.endswith('m') else int(float(quantity) * 1000)


def node_cpu():
    """The node's allocatable CPU and what its Pods already request, in millicores."""
    node = json.loads(kube_any('get', 'node', walk.ENV['LAB_NAME'], '-o', 'json'))
    allocatable = millis(node['status']['allocatable']['cpu'])
    pods = json.loads(kube_any('get', 'pods', '-A', '--field-selector', f"spec.nodeName={walk.ENV['LAB_NAME']}", '-o', 'json'))['items']
    requested = 0
    for pod in pods:
        if pod['status'].get('phase') in ('Succeeded', 'Failed'):
            continue
        for c in pod['spec'].get('containers', []):
            requested += millis(c.get('resources', {}).get('requests', {}).get('cpu', '0'))
    return allocatable, requested


def fill(leave_millis):
    """A Deployment of pause Pods in a namespace of its own whose CPU requests take all but `leave_millis`."""
    scale(0)
    time.sleep(5)
    allocatable, requested = node_cpu()
    take = allocatable - requested - leave_millis
    say(f'node {walk.ENV["LAB_NAME"]}: allocatable {allocatable}m, requested {requested}m; the filler takes {take}m, leaving {leave_millis}m')
    kube_apply({'apiVersion': 'v1', 'kind': 'Namespace', 'metadata': {'name': FILLER_NS}})
    kube_apply({
        'apiVersion': 'apps/v1', 'kind': 'Deployment', 'metadata': {'name': 'filler', 'namespace': FILLER_NS},
        'spec': {
            'replicas': 1, 'selector': {'matchLabels': {'app': 'filler'}},
            'template': {'metadata': {'labels': {'app': 'filler'}}, 'spec': {
                'terminationGracePeriodSeconds': 0,
                'containers': [{'name': 'pause', 'image': PAUSE, 'resources': {'requests': {'cpu': f'{take}m', 'memory': '8Mi'}}}],
            }},
        },
    })
    for _ in range(60):
        if 'Running' in kube_any('get', 'pods', '-n', FILLER_NS, '--no-headers'):
            break
        time.sleep(2)
    say('  filler: ' + kube_any('get', 'pods', '-n', FILLER_NS, '--no-headers').strip())


def scale(replicas):
    if FILLER_NS in kube_any('get', 'ns', '--no-headers', '-o', 'custom-columns=N:.metadata.name').split():
        if 'filler' in kube_any('get', 'deploy', '-n', FILLER_NS, '--no-headers', '-o', 'custom-columns=N:.metadata.name').split():
            kube_any('scale', 'deploy/filler', '-n', FILLER_NS, f'--replicas={replicas}')
            say(f'filler scaled to {replicas}')


def pending_unpack_pod():
    pods = json.loads(kubectl('get', 'pods', '-o', 'json'))['items']
    for pod in pods:
        conditions = pod['status'].get('conditions', [])
        if pod['metadata']['name'].endswith('-unpack') and any(c['type'] == 'PodScheduled' and c['status'] == 'False' for c in conditions):
            return pod
    return None


def psql(query):
    secret = (walk.SERVER / 'secrets' / 'pg-password').read_text().strip()
    result = subprocess.run(['docker', 'exec', '-e', f'PGPASSWORD={secret}', 'orbit-mr-lab-pg', 'psql', '-U', 'orbit', '-d', 'orbit',
                             '-At', '-F', ' | ', '-c', query], capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(f'psql: {result.stderr.strip()}')
    return result.stdout.strip()


def queue_metrics():
    status, text = call('GET', '/metrics')
    lines = [line for line in (text if isinstance(text, str) else '').splitlines() if line.startswith('orbit_sandbox_queue_length')]
    for line in lines:
        say('  metric: ' + line)
    return lines


def apiserver_log(pattern, since_bytes):
    log = walk.SERVER / 'logs' / 'apiserver.log'
    text = log.read_bytes()[since_bytes:].decode(errors='replace')
    return [line for line in text.splitlines() if re.search(pattern, line)]


def log_size():
    return (walk.SERVER / 'logs' / 'apiserver.log').stat().st_size


def create(purpose, cpu, image=None):
    body = {'purpose': purpose, 'cpu': cpu, 'ttlMinutes': 120}
    if image:
        body['image'] = image
    for _ in range(36):
        status, answer = call('POST', '/sandboxes', body)
        say(f'POST /sandboxes ({purpose}) -> {status} {json.dumps(answer)}')
        # Just after the server starts, its canary has not proven the network yet (§16.6): wait for it.
        if not (status == 503 and isinstance(answer, dict) and answer.get('code') == 'SANDBOX_NETWORK_UNPROVEN'):
            break
        time.sleep(5)
    assert status == 202, answer
    return answer


def events_of(sandbox_id):
    """The sandbox's history lines with each QUEUED line's cause, which only the database holds (§16.11)."""
    lines = history(sandbox_id)
    rows = psql("SELECT e.kind, coalesce(e.queue_cause::text, '-'), coalesce(e.queue_outcome::text, '-'), coalesce(e.waited_ms::text, '-') "
                "FROM managed_sandbox_event e JOIN managed_sandbox s ON s.id = e.sandbox_id "
                f"WHERE s.purpose = '{purpose_of(sandbox_id)}' ORDER BY e.at, e.id")
    for row in rows.splitlines():
        say('  db event: ' + row)
    return lines, rows


PURPOSES = {}


def purpose_of(sandbox_id):
    return PURPOSES[sandbox_id].replace("'", "''")


def case_node():
    say('== node (S33): the node has no room for the unpack Pod; the sandbox is queued, and runs once the filler goes')
    fill(500)
    hard, used = quota()
    say(f"quota: cpu {used.get('requests.cpu')} of {hard.get('requests.cpu')} (not full)")
    logged = log_size()
    a = create('s33 walk: the node has no room', 1)
    PURPOSES[a['id']] = 's33 walk: the node has no room'
    pod = None
    for _ in range(30):
        pod = pending_unpack_pod()
        if pod:
            break
        time.sleep(2)
    check('its unpack Pod is Pending on no node', bool(pod and not pod['spec'].get('nodeName')))
    if pod:
        condition = next(c for c in pod['status']['conditions'] if c['type'] == 'PodScheduled')
        say('  kubectl get pod ' + pod['metadata']['name'] + ' -o yaml (status): ' + json.dumps(pod['status']))
        check('PodScheduled False, Unschedulable, Insufficient cpu',
              condition.get('reason') == 'Unschedulable' and 'Insufficient cpu' in condition.get('message', ''), json.dumps(condition))
    queued = follow(a['id'], ('QUEUED', 'RUNNING', 'FAILED'), 120)
    check('within a minute or two it is QUEUED (position 1)', bool(queued and queued['state'] == 'QUEUED' and queued.get('queuePosition') == 1), brief(queued or {}))
    check('no body names queueEndsAt', bool(queued) and 'queueEndsAt' not in queued)
    time.sleep(3)
    check('its unpack Pod is gone', pending_unpack_pod() is None)
    pvcs = walk.pvc_names()
    say(f'  PVCs: {pvcs}')
    check('its PVC is there', len(pvcs) >= 1)
    lines = queue_metrics()
    check('orbit_sandbox_queue_length{kind="create",cause="scheduler"} 1', any('cause="scheduler"} 1' in line and 'kind="create"' in line for line in lines))
    found = apiserver_log(r'scheduler could not place', logged)
    for line in found:
        say('  apiserver log: ' + line[-400:])
    check("the operator's log has the scheduler's message", any('Insufficient cpu' in line for line in found))
    status, account = call('GET', '/sandboxes/account')
    row = next((s for s in account if s['id'] == a['id']), {})
    check('Settings → Sandboxes lists it QUEUED with no cause', row.get('state') == 'QUEUED' and not any('cause' in k.lower() for k in row), brief(row))

    scale(0)
    freed = time.monotonic()
    ran = follow(a['id'], ('RUNNING', 'FAILED'), 600)
    check('once the filler goes it is RUNNING', bool(ran and ran['state'] == 'RUNNING'), f'{time.monotonic() - freed:.0f} s after the scale-down')
    lines, rows = events_of(a['id'])
    check("its history has QUEUED, cause SCHEDULER, and QUEUE_ENDED STARTED",
          'QUEUED | SCHEDULER' in rows and any(l['kind'] == 'QUEUE_ENDED' and l.get('queueOutcome') == 'STARTED' for l in lines))
    walk.show_cluster()
    return a


def keep_active(sandbox):
    """Hold the one ahead off its 15-minute idle stop (§6). In use, a command running in it does that; the lab has no
    runner to run one, so the walk writes the time a command would have, and says so each time."""
    at = psql(f"UPDATE managed_sandbox SET last_active_at = now() WHERE purpose = '{purpose_of(sandbox['id'])}' AND state = 'RUNNING' RETURNING last_active_at")
    say(f"  lab: {sandbox['id']} kept active (last_active_at = {at or 'not RUNNING'}), standing in for a command running in it")


def case_wait(ahead):
    say('== wait (S35): a create the quota has no room for waits past 30 minutes, and runs when room frees')
    keep_active(ahead)
    hard, used = quota()
    room = millis(used.get('requests.cpu', '0')) + 500
    walk_quota = {'requests.cpu': f'{room}m'}
    before = {k: hard.get(k) for k in walk_quota}
    kubectl('patch', 'resourcequota', walk.QUOTA, '--type', 'merge', '-p', json.dumps({'spec': {'hard': walk_quota}}))
    say(f'quota set: {json.dumps(walk_quota)} (used {used.get("requests.cpu")}): no room for another core')
    try:
        b = create('s35 walk: waits past 30 minutes', 1)
        PURPOSES[b['id']] = 's35 walk: waits past 30 minutes'
        queued = follow(b['id'], ('QUEUED', 'RUNNING', 'FAILED'), 300)
        check('it is QUEUED', bool(queued and queued['state'] == 'QUEUED'), brief(queued or {}))
        started = time.monotonic()
        while time.monotonic() - started < 31 * 60:
            time.sleep(300)
            keep_active(ahead)
            s = walk.view(b['id'])
            say(f"after {(time.monotonic() - started) / 60:.0f} min: {brief(s or {})}")
            queue_metrics()
        s = walk.view(b['id'])
        check('past 30 minutes it is still QUEUED, with no failure and no queueEndsAt',
              bool(s and s['state'] == 'QUEUED' and not s.get('failure') and 'queueEndsAt' not in s), brief(s or {}))
        say('  db row: ' + psql(f"SELECT state, coalesce(state_deadline_at::text, 'null'), coalesce(queue_cause::text, '-'), queued_at FROM managed_sandbox WHERE purpose = '{purpose_of(b['id'])}'"))
        status, answer = call('POST', f"/sandboxes/{ahead['id']}/stop")
        say(f"POST /sandboxes/{ahead['id']}/stop -> {status} {brief(answer)}")
        ran = follow(b['id'], ('RUNNING', 'FAILED'), 900)
        check('it runs once the one ahead stops', bool(ran and ran['state'] == 'RUNNING'))
        lines, rows = events_of(b['id'])
        ended = [l for l in lines if l['kind'] == 'QUEUE_ENDED']
        check('QUEUE_ENDED STARTED after more than 30 minutes, and nothing TIMED_OUT',
              bool(ended) and ended[-1].get('queueOutcome') == 'STARTED' and (ended[-1].get('waitedMs') or 0) > 30 * 60_000
              and 'TIMED_OUT' not in rows)
        return b
    finally:
        kubectl('patch', 'resourcequota', walk.QUOTA, '--type', 'merge', '-p', json.dumps({'spec': {'hard': before}}))
        say(f'quota put back: {json.dumps(before)}')


def case_stuck():
    say('== stuck (S34): an unpack Pod still pulling at the pull ceiling fails quoting Kubernetes')
    # An image the node has not pulled and cannot pull within the profile's ceiling, once its Pod exists.
    image = os.environ.get('LAB_STUCK_IMAGE', 'python:3.13-slim')
    logged = log_size()
    c = create('s34 walk: still pulling at the ceiling', 0.5, image)
    PURPOSES[c['id']] = 's34 walk: still pulling at the ceiling'
    failed = follow(c['id'], ('FAILED', 'RUNNING'), 600)
    failure = (failed or {}).get('failure') or ''
    say(f'  failure: {failure}')
    # A quote, not "Kubernetes gave no reason" (which is what a manager without `events: list` writes).
    quoted = re.search(r"Kubernetes said |Kubernetes' latest (warning|event) was |Kubernetes refused its Pod: ", failure)
    check('it FAILED quoting Kubernetes', bool(failed and failed['state'] == 'FAILED' and quoted), failure)
    check('the quote carries no address, host:port, node or cluster name', not ADDRESSES.search(failure.replace(image, '')), failure)
    check('"pulling its image" only where Kubernetes said so', 'pulling its image' not in failure.lower() or 'Pulling' in failure)
    for line in apiserver_log(r'failed:', logged):
        say('  apiserver log: ' + line[-500:])
    events_of(c['id'])


def main(cases):
    try:
        ahead = None
        for name in cases:
            if name == 'node':
                ahead = case_node()
            elif name == 'wait':
                if not ahead:
                    ahead = create('s35 walk: the one ahead', 0.5)
                    PURPOSES[ahead['id']] = 's35 walk: the one ahead'
                if ahead['state'] != 'RUNNING':
                    follow(ahead['id'], ('RUNNING',), 900)
                case_wait(ahead)
            elif name == 'stuck':
                case_stuck()
            else:
                raise SystemExit(f'no case {name}')
    finally:
        scale(0)
        for s in call('GET', '/sandboxes')[1]:
            if s['state'] not in ('PURGED',):
                status, _ = call('DELETE', f"/sandboxes/{s['id']}")
                say(f"cleanup: DELETE {s['id']} -> {status}")
    print(f"WALK: {'PASS' if not walk.FAILURES else 'FAIL ' + ', '.join(walk.FAILURES)}", flush=True)
    sys.exit(1 if walk.FAILURES else 0)


if __name__ == '__main__':
    main(sys.argv[1:] or ['node', 'wait'])
