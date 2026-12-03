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
    'orbit-disk-85', 'orbit-drive-accounts-full', 'orbit-drive-store-80', 'orbit-drive-store-95', 'orbit-http-5xx', 'orbit-http-p95', 'orbit-mirror-failing',
    'orbit-postgres-conflicts', 'orbit-runner-pool-80', 'orbit-runner-pool-95', 'orbit-wal-archive-failing', 'orbit-watchdog', 'orbit-work-no-runner',
  ]);
});

// The capacity gauges (src/apiserver/src/metrics/capacity-metrics.ts): the families the apiserver serves, by its source.
const capacityFamilies = () => [...read('src/apiserver/src/metrics/capacity-metrics.ts').matchAll(/^\s+'(orbit_[a-z_]+)',?$/gm)]
  .map((m) => m[1]).concat([...read('src/apiserver/src/metrics/capacity-metrics.ts').matchAll(/gauge\(lines, '(orbit_[a-z_]+)'/g)].map((m) => m[1]));

// Every apiserver reads the capacity gauges from the same rows, so two apiservers serve each series twice: an
// expression that read one outside max() would double it (sum) or fail to match one side to the other (a ratio).
const outsideMax = (expr) => {
  let rest = expr;
  // Drop every max(...) and max by (...) (...) with what it wraps, innermost first; a capacity gauge left over is bare.
  for (let previous = ''; previous !== rest;) {
    previous = rest;
    rest = rest.replace(/\b(?:max|min)(?: by \([a-z_, ]*\))? ?\((?:[^()]|\{[^}]*\})*\)/g, '1');
  }
  return [...rest.matchAll(/\borbit_(?:managed_runner|sandbox|sandboxes|drive|capacity)[a-z_]*/g)].map((m) => m[0]);
};

test('each pool alerts at 80% and 95% for 15 minutes, Drive accounts at their quota, and none without its series', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const pool = 'max by (resource) (orbit_managed_runner_pool_fullest_ratio)';
  const store = 'max(orbit_drive_store_used_bytes) / max(orbit_drive_store_quota_bytes)';
  for (const [uid, severity, expr, value] of [
    ['orbit-runner-pool-80', 'warning', pool, '0.8'],
    ['orbit-runner-pool-95', 'critical', pool, '0.95'],
    ['orbit-drive-store-80', 'warning', store, '0.8'],
    ['orbit-drive-store-95', 'critical', store, '0.95'],
    ['orbit-drive-accounts-full', 'warning', 'max(orbit_drive_accounts_at_quota{percent="100"})', '0'],
  ]) {
    const rule = block(uid);
    // No data is OK: a deployment with managed runners off, or no store quota, serves no series for its rule.
    assert.match(rule, /^ {8}for: 15m\n {8}noDataState: OK$/m, uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: gt, params: [${value}]}`), `${uid} does not compare gt ${value}`);
    assert.deepEqual(outsideMax(expr), [], `${uid} reads a capacity gauge outside max()`);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
  // One alert for each resource of the pool, named in its summary. .Labels, not $labels, as the Ceph rules.
  assert.match(block('orbit-runner-pool-80'), /summary: 'The managed runner pool is over 80% reserved: \{\{ \.Labels\.resource \}\}'/);
  // Every rule that reads a capacity gauge, these five or a later one, combines the apiservers with max.
  for (const [, expr] of rules.matchAll(/expr: '([^']*)', instant: true/g)) assert.deepEqual(outsideMax(expr), [], expr);
  // The check itself tells the two apart.
  assert.deepEqual(outsideMax('sum(orbit_drive_store_used_bytes) / max(orbit_drive_store_quota_bytes)'), ['orbit_drive_store_used_bytes']);
  assert.deepEqual(outsideMax('orbit_sandboxes{state="running"}'), ['orbit_sandboxes']);
  assert.deepEqual(outsideMax('max by (state) (orbit_sandboxes{state!="purged"})'), []);
});

test('the Capacity dashboard reads every capacity family, each combined across apiservers with max', () => {
  const capacity = JSON.parse(read('deploy/monitoring/grafana/dashboards/capacity.json'));
  assert.equal(capacity.title, 'Orbit capacity');
  assert.equal(capacity.uid, 'orbit-capacity');
  const exprs = capacity.panels.flatMap((panel) => panel.targets.map((target) => target.expr));
  const families = [...new Set(capacityFamilies())];
  assert.equal(families.length, 17, families.join(', '));
  for (const family of families) assert.ok(exprs.some((expr) => new RegExp(`\\b${family}\\b`).test(expr)), `no panel reads ${family}`);
  for (const expr of exprs) assert.deepEqual(outsideMax(expr), [], expr);
  for (const panel of capacity.panels) {
    assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
    assert.ok(panel.targets.length > 0, panel.title);
  }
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

test('the Ceph and Capacity dashboards sit beside the others, each linking to all six', () => {
  const dashboards = 'deploy/monitoring/grafana/dashboards';
  const all = Object.fromEntries(readdirSync(path.join(repo, dashboards)).map((file) => [file, JSON.parse(read(`${dashboards}/${file}`))]));
  assert.deepEqual(Object.keys(all).sort(), ['capacity.json', 'ceph.json', 'database.json', 'host.json', 'overview.json', 'runners-sessions.json']);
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
