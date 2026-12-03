// The monitoring profile's alerting (docs/self-hosting.md, "Monitoring", "Alerts"): every rule, contact point and route
// is a file under deploy/monitoring/grafana/provisioning/alerting, and the variables they read reach Grafana from Compose.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = 'deploy/monitoring/grafana/provisioning/alerting';
const read = (file) => readFileSync(path.join(repo, file), 'utf8');

test('the rules cover every alert the monitoring criterion names, and the Watchdog', () => {
  const uids = [...read(`${dir}/rules.yml`).matchAll(/^ {6}- uid: (\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(uids.sort(), [
    'orbit-apiserver-down', 'orbit-base-backup-old',
    'orbit-ceph-health-err', 'orbit-ceph-health-warn', 'orbit-ceph-osd-down', 'orbit-ceph-pool-80', 'orbit-ceph-raw-80', 'orbit-ceph-target-down',
    'orbit-disk-85', 'orbit-http-5xx', 'orbit-http-p95', 'orbit-mirror-failing',
    'orbit-postgres-conflicts', 'orbit-wal-archive-failing', 'orbit-watchdog', 'orbit-work-no-runner',
  ]);
});

// Each Ceph rule by its uid: how long it waits, what it queries and the threshold. A deployment with no ceph target has no
// data for any of them, which must never alert; the target rule reads up{job="ceph"}, which exists only for a configured one.
// The others read the last value of 5 minutes, so one missed scrape does not send a rule back to Normal mid-wait.
test('the Ceph rules wait as long as they say, and stay quiet on a deployment without Ceph', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    const end = rules.indexOf('\n  - orgId:', start);
    return rules.slice(start, end);
  };
  for (const [uid, wait, expr, op, value] of [
    ['orbit-ceph-health-err', '5m', 'max(last_over_time(ceph_health_status[5m])) == bool 2', 'gt', '0'],
    ['orbit-ceph-health-warn', '15m', '(max by (name) (last_over_time(ceph_health_detail[5m]) == 1) and on() (max(last_over_time(ceph_health_status[5m])) == 1)) or on() (max(last_over_time(ceph_health_status[5m])) == 1)', 'gt', '0'],
    ['orbit-ceph-osd-down', '5m', '(min by (ceph_daemon) (last_over_time(ceph_osd_up[5m])) == bool 0) + (min by (ceph_daemon) (last_over_time(ceph_osd_in[5m])) == bool 0)', 'gt', '0'],
    ['orbit-ceph-pool-80', '15m', 'max by (pool_id) (last_over_time(ceph_pool_percent_used[5m])) * on (pool_id) group_left (name) max by (pool_id, name) (last_over_time(ceph_pool_metadata[5m]))', 'gt', '0.8'],
    ['orbit-ceph-raw-80', '15m', 'max(last_over_time(ceph_cluster_total_used_bytes[5m])) / max(last_over_time(ceph_cluster_total_bytes[5m]))', 'gt', '0.8'],
    ['orbit-ceph-target-down', '5m', 'up{job="ceph"}', 'lt', '1'],
  ]) {
    const rule = block(uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    // Neither the Watchdog's route nor a label of its own: they go where every other alert goes.
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
  // The WARN alert's summary names the health check. .Labels, not $labels: provisioning would read a $ as a variable.
  assert.match(block('orbit-ceph-health-warn'), /summary: 'Ceph is in HEALTH_WARN\{\{ if \.Labels\.name \}\}: \{\{ \.Labels\.name \}\}\{\{ end \}\}'/);
});

test('the Ceph dashboard sits beside the others, each linking to all five', () => {
  const dashboards = 'deploy/monitoring/grafana/dashboards';
  const all = Object.fromEntries(readdirSync(path.join(repo, dashboards)).map((file) => [file, JSON.parse(read(`${dashboards}/${file}`))]));
  assert.deepEqual(Object.keys(all).sort(), ['ceph.json', 'database.json', 'host.json', 'overview.json', 'runners-sessions.json']);
  const uids = Object.values(all).map((dashboard) => dashboard.uid).sort();
  for (const [file, dashboard] of Object.entries(all)) {
    assert.deepEqual(dashboard.links.map((link) => link.url.replace('/d/', '')).sort(), uids, file);
  }
  const ceph = all['ceph.json'];
  assert.equal(ceph.title, 'Ceph');
  const queries = ceph.panels.flatMap((panel) => panel.targets.map((target) => target.expr)).join('\n');
  for (const family of [
    'ceph_health_status', 'ceph_health_detail', 'ceph_osd_up', 'ceph_osd_in', 'ceph_cluster_total_bytes', 'ceph_cluster_total_used_bytes',
    'ceph_pool_percent_used', 'ceph_pool_max_avail', 'ceph_pool_rd_bytes', 'ceph_pool_wr_bytes', 'ceph_pool_rd', 'ceph_pool_wr',
    'ceph_osd_apply_latency_ms', 'ceph_osd_commit_latency_ms',
  ]) assert.match(queries, new RegExp(`\\b${family}\\b`), `no panel reads ${family}`);
  for (const panel of ceph.panels) assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
});

test('apiserver down is judged across every target, so a two-stage handover does not fire it', () => {
  const rules = read(`${dir}/rules.yml`);
  assert.match(rules, /expr: 'sum\(up\{job="apiserver"\}\) or vector\(0\)'/);
});

test('the Watchdog reads no data source and goes to its own contact point', () => {
  const rules = read(`${dir}/rules.yml`);
  const watchdog = rules.slice(rules.indexOf('uid: orbit-watchdog'));
  assert.doesNotMatch(watchdog, /datasourceUid: orbit-prometheus/);
  assert.match(read(`${dir}/policies.yml`), /receiver: orbit-watchdog\n\s+object_matchers:\n\s+- \[watchdog, "=", "true"\]/);
  assert.match(read(`${dir}/contact-points.yml`), /url: \$ORBIT_ALERT_HEARTBEAT_URL/);
});

test('ntfy is the default contact point, with email and webhook as the alternatives', () => {
  const compose = read('docker-compose.yml');
  assert.match(compose, /ORBIT_ALERT_CONTACT: \$\{ORBIT_ALERT_CONTACT:-orbit-ntfy\}/);
  const contacts = read(`${dir}/contact-points.yml`);
  for (const name of ['orbit-ntfy', 'orbit-email', 'orbit-webhook', 'orbit-watchdog', 'orbit-app']) assert.match(contacts, new RegExp(`name: ${name}\\n`));
  assert.match(read(`${dir}/policies.yml`), /receiver: \$ORBIT_ALERT_CONTACT/);
});

test('the Orbit app takes every alert but the Watchdog while ORBIT_NOTIFY_TOKEN is set, beside ORBIT_ALERT_CONTACT', () => {
  const contacts = read(`${dir}/contact-points.yml`);
  const app = contacts.slice(contacts.indexOf('name: orbit-app'));
  // Over the project network, by the alias every apiserver answers to, never the public origin.
  assert.match(app, /url: http:\/\/orbit-apiservers:3000\/api\/notify\n/);
  assert.match(app, /authorization_scheme: Bearer\n\s+authorization_credentials: \$ORBIT_NOTIFY_TOKEN\n/);
  assert.match(app, /template: '\{\{ template "orbit\.app" \. \}\}'/);
  assert.match(read(`${dir}/templates.yml`), /define "orbit\.app"/);
  const policies = read(`${dir}/policies.yml`);
  // In order: the Watchdog stops at its own route; the Orbit app matches every name or none, and continues; the
  // contact point ORBIT_ALERT_CONTACT names takes everything that reaches it.
  assert.match(policies, /- receiver: orbit-watchdog\n[\s\S]*- receiver: orbit-app\n\s+object_matchers:\n\s+- \[alertname, "=~", "\$ORBIT_APP_ALERTS"\]\n\s+continue: true\n\s+- receiver: \$ORBIT_ALERT_CONTACT\n$/);
  const compose = read('docker-compose.yml');
  assert.match(compose, /^ {6}ORBIT_APP_ALERTS: \$\{ORBIT_NOTIFY_TOKEN:\+\.\+\}$/m);
  assert.match(compose, /^ {6}ORBIT_NOTIFY_TOKEN: \$\{ORBIT_NOTIFY_TOKEN:-\}$/m);
});

test('every variable the alerting files read is passed to Grafana', () => {
  const compose = read('docker-compose.yml');
  const text = ['contact-points', 'policies', 'rules'].map((f) => read(`${dir}/${f}.yml`)).join('\n');
  for (const name of new Set([...text.matchAll(/\$(ORBIT_[A-Z_]+)/g)].map((m) => m[1]))) {
    assert.match(compose, new RegExp(`^ {6}${name}: `, 'm'), `${name} is not in the grafana service's environment`);
  }
});
