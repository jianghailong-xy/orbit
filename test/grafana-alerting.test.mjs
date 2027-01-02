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

// A target-down expression with the `address` label policies.yml groups by: the instance without its port. One $:
// Grafana reads no variables in a provisioned query, so $$1 would label every address "$1".
const addressed = (expr) => `label_replace(${expr}, "address", "$1", "instance", "(.*?)(:[0-9]+)?")`;

test('the rules cover every alert the monitoring criterion names, and the Watchdog', () => {
  const uids = [...read(`${dir}/rules.yml`).matchAll(/^ {6}- uid: (\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(uids.sort(), [
    'orbit-apiserver-down', 'orbit-app-domains-entry-5xx', 'orbit-app-domains-entry-allowlist-stale',
    'orbit-app-domains-entry-cert-expiring', 'orbit-app-domains-entry-down', 'orbit-app-domains-entry-probe-stale',
    'orbit-app-domains-entry-target-down', 'orbit-app-domains-entry-traffic-high', 'orbit-base-backup-old',
    'orbit-ceph-csi-check-stopped', 'orbit-ceph-csi-plugin-down', 'orbit-ceph-csi-slow-call',
    'orbit-ceph-health-err', 'orbit-ceph-health-warn', 'orbit-ceph-nbd-lost', 'orbit-ceph-osd-down', 'orbit-ceph-pool-80', 'orbit-ceph-raw-80', 'orbit-ceph-target-down',
    'orbit-db-proxy-backend-down', 'orbit-disk-85', 'orbit-disk-k3s-datastore', 'orbit-drive-accounts-full', 'orbit-drive-store-80', 'orbit-drive-store-95',
    'orbit-edge-target-down', 'orbit-gateway-5xx', 'orbit-gateway-internal-tls-expiring', 'orbit-http-5xx', 'orbit-http-p95', 'orbit-k3s-backup-old', 'orbit-k8s-node-condition', 'orbit-k8s-pod-failed',
    'orbit-k8s-pod-pending', 'orbit-k8s-pod-restarting', 'orbit-k8s-pvc-85', 'orbit-k8s-quota-90', 'orbit-k8s-target-down', 'orbit-machine-down',
    'orbit-machine-unreachable', 'orbit-memory-10', 'orbit-memory-5', 'orbit-mirror-failing',
    'orbit-nats-client-disconnected', 'orbit-nats-no-connections', 'orbit-nats-slow-consumers', 'orbit-postgres-conflicts', 'orbit-registry-5xx', 'orbit-registry-failures',
    'orbit-registry-target-down', 'orbit-registry-volume-85', 'orbit-runner-pool-80', 'orbit-runner-pool-95', 'orbit-runner-queued-10m',
    'orbit-sandbox-queue-length-10', 'orbit-sandbox-queued-10m', 'orbit-sandbox-queued-60m', 'orbit-sandbox-recycled-3d', 'orbit-sandbox-recycled-7d', 'orbit-standby-down', 'orbit-standby-not-in-recovery', 'orbit-standby-replay-lag',
    'orbit-standby-wal-receiver', 'orbit-wal-archive-failing', 'orbit-watchdog', 'orbit-work-no-runner',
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
  const capacity = JSON.parse(read('deploy/monitoring/grafana/dashboards/orbit/capacity.json'));
  assert.equal(capacity.title, 'Orbit capacity');
  assert.equal(capacity.uid, 'orbit-capacity');
  const exprs = capacity.panels.flatMap((panel) => panel.targets.map((target) => target.expr));
  const families = [...new Set(capacityFamilies())];
  assert.equal(families.length, 23, families.join(', '));
  // A histogram (the sandbox queue's wait) is read by its buckets.
  for (const family of families) assert.ok(exprs.some((expr) => new RegExp(`\\b${family}(?:_bucket)?\\b`).test(expr)), `no panel reads ${family}`);
  for (const expr of exprs) assert.deepEqual(outsideMax(expr), [], expr);
  for (const panel of capacity.panels) {
    assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
    assert.ok(panel.targets.length > 0, panel.title);
  }
});

test('the Capacity dashboard shows sandbox storage against the quota, the volume claims, and the sandboxes queued for room', () => {
  const capacity = JSON.parse(read('deploy/monitoring/grafana/dashboards/orbit/capacity.json'));
  const exprOf = (title) => {
    const panel = capacity.panels.find((p) => p.title === title);
    assert.ok(panel, title);
    return panel.targets.map((target) => target.expr).join('\n');
  };
  const storage = exprOf('Sandbox quota: storage');
  assert.match(storage, /resourcequota="sandbox-budget"/);
  assert.match(storage, /type=~"used\|hard"/);
  assert.ok(storage.includes('resource="requests.storage"'));
  assert.match(exprOf('Sandbox volume claims'), /kube_persistentvolumeclaim_info\{[^}]*namespace="orbit-cloud-sandboxes"/);
  assert.match(exprOf('Sandbox queue: length'), /orbit_sandbox_queue_length/);
  const ids = capacity.panels.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'panel ids repeat');
});

test('the Sandboxes dashboard shows the whole sandbox quota, the queue and the Pods that hold it', () => {
  const sandboxes = JSON.parse(read('deploy/monitoring/grafana/dashboards/orbit/sandboxes.json'));
  assert.equal(sandboxes.uid, 'orbit-sandboxes');
  const ids = sandboxes.panels.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'panel ids repeat');
  const exprs = sandboxes.panels.flatMap((panel) => panel.targets.map((target) => target.expr));
  for (const expr of exprs) assert.deepEqual(outsideMax(expr), [], expr);
  for (const panel of sandboxes.panels) assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
  // The memory limit holds the queue as often as the CPU does.
  const quota = sandboxes.panels.find((p) => p.title === 'Quota used').targets[0].expr;
  for (const resource of ['requests[.]cpu', 'requests[.]memory', 'limits[.]memory', 'requests[.]ephemeral-storage', 'requests[.]storage']) {
    assert.ok(quota.includes(resource), resource);
  }
  for (const family of ['orbit_sandboxes', 'orbit_sandbox_queue_length', 'orbit_sandbox_queue_oldest_wait_seconds', 'orbit_sandbox_recycled_youngest_age_seconds', 'kube_pod_info']) {
    assert.match(exprs.join('\n'), new RegExp(`\\b${family}\\b`), `no panel reads ${family}`);
  }
});

test('the Cloud runners dashboard sets what runners use beside what they reserve', () => {
  const runners = JSON.parse(read('deploy/monitoring/grafana/dashboards/orbit/cloud-runners.json'));
  assert.equal(runners.uid, 'orbit-cloud-runners');
  const ids = runners.panels.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'panel ids repeat');
  const exprs = runners.panels.flatMap((panel) => panel.targets.map((target) => target.expr));
  for (const expr of exprs) assert.deepEqual(outsideMax(expr), [], expr);
  for (const panel of runners.panels) assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
  for (const family of ['orbit_managed_runner_pool_limit', 'orbit_managed_runner_pool_reserved', 'orbit_managed_runner_storage_volumes', 'pod_cpu_usage_seconds_total', 'pod_memory_working_set_bytes', 'kubelet_volume_stats_available_bytes']) {
    assert.match(exprs.join('\n'), new RegExp(`\\b${family}\\b`), `no panel reads ${family}`);
  }
});

test('the Hosted apps and Drive dashboards read the families that answer for them', () => {
  for (const [file, uid, families] of [
    ['hosted-apps.json', 'orbit-hosted-apps', ['kube_resourcequota', 'kube_pod_status_ready', 'pod_memory_working_set_bytes', 'kubelet_volume_stats_available_bytes']],
    ['drive.json', 'orbit-drive', ['orbit_drive_store_used_bytes', 'orbit_drive_store_quota_bytes', 'orbit_drive_accounts_at_quota', 'orbit_drive_account_max_usage_ratio', 'orbit_drive_direct_probe_passed', 'orbit_http_request_duration_seconds_bucket']],
  ]) {
    const dashboard = JSON.parse(read(`deploy/monitoring/grafana/dashboards/orbit/${file}`));
    assert.equal(dashboard.uid, uid);
    const ids = dashboard.panels.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, 'panel ids repeat');
    const exprs = dashboard.panels.flatMap((panel) => panel.targets.map((target) => target.expr));
    // The probe is each apiserver's own, not a capacity gauge read from shared rows.
    for (const expr of exprs) assert.deepEqual(outsideMax(expr).filter((name) => !name.startsWith('orbit_drive_direct_probe')), [], expr);
    for (const panel of dashboard.panels) assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
    for (const family of families) assert.match(exprs.join('\n'), new RegExp(`\\b${family}\\b`), `${file} does not read ${family}`);
  }
});

// The Watch and wiki gauges are read from the database by every apiserver, so a sum over them counts each twice.
test('the Watches, Wiki and Runner link dashboards read their families, the database gauges with max', () => {
  for (const [file, uid, families] of [
    ['watches.json', 'orbit-watches', ['orbit_watch_delivery_lag_seconds', 'orbit_watch_evaluation_lag_seconds', 'orbit_watch_dead_letter_backlog', 'orbit_watch_alert_firing', 'orbit_watch_reconcile_repairs_total']],
    ['wiki.json', 'orbit-wiki', ['orbit_wiki_worker_heartbeat_age_seconds', 'orbit_wiki_model_state', 'orbit_wiki_model_queue_depth', 'orbit_wiki_model_calls_total', 'orbit_wiki_model_request_tokens_total']],
    ['runner-link.json', 'orbit-runner-link', ['link_connections', 'link_rtt_seconds_bucket', 'orbit_link_heartbeat_outcomes_total', 'orbit_nats_hints_dropped_total', 'orbit_background_loop_failed_ticks_total']],
  ]) {
    const dashboard = JSON.parse(read(`deploy/monitoring/grafana/dashboards/orbit/${file}`));
    assert.equal(dashboard.uid, uid);
    const ids = dashboard.panels.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, 'panel ids repeat');
    const exprs = dashboard.panels.flatMap((panel) => panel.targets.map((target) => target.expr));
    for (const family of families) assert.match(exprs.join('\n'), new RegExp(`\\b${family}\\b`), `${file} does not read ${family}`);
    for (const expr of exprs) {
      const bare = expr.replace(/max(?: by \([^)]*\))? \(?[^()]*\)|max\([^()]*\)/g, '');
      assert.doesNotMatch(bare, /orbit_wiki_|orbit_watch_(?:watches|deliveries|dead_letter_backlog|dead_letters_recent|ended_recent|\w+_lag_seconds|alert_firing)/, expr);
    }
  }
});

// Each Ceph rule by its uid: how long it waits, what it queries and the threshold. A deployment with no ceph target has no
// data for any of them, which must never alert; the target rule reads up{job="ceph"}, which exists only for a configured one.
// The others read the last value of 5 minutes, so one missed scrape does not send a rule back to Normal mid-wait.
test('the Capacity dashboard shows every resource of the hosted apps quota, used against its hard limit', () => {
  const capacity = JSON.parse(read('deploy/monitoring/grafana/dashboards/orbit/capacity.json'));
  const panels = capacity.panels.filter((p) => p.title.startsWith('Hosted apps quota'));
  assert.equal(panels.length, 4);
  for (const panel of panels) {
    const [{ expr }] = panel.targets;
    assert.ok(expr.includes('namespace="orbit-cloud-services",resourcequota="service-budget"'), panel.title);
    assert.match(expr, /type=~"used\|hard"|type="used".* \/ .*type="hard"/, panel.title);
  }
  // The memory limit is what fills first.
  for (const resource of ['requests[.]cpu', 'requests[.]memory', 'limits[.]memory', 'pods', 'requests[.]storage', 'persistentvolumeclaims']) {
    assert.ok(panels[0].targets[0].expr.includes(resource), resource);
  }
});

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
    ['orbit-ceph-target-down', '5m', addressed('up{job="ceph"}'), 'lt', '1'],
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

test('a machine short of memory alerts at 10% and 5% free, and names itself', () => {
  const rules = read(`${dir}/rules.yml`);
  for (const [uid, wait, severity, value] of [['orbit-memory-10', '15m', 'warning', '0.1'], ['orbit-memory-5', '5m', 'critical', '0.05']]) {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    const rule = rules.slice(start, rules.indexOf('\n  - orgId:', start));
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes("expr: 'min by (instance, host) (node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)', instant: true"), uid);
    assert.ok(rule.includes(`evaluator: {type: lt, params: [${value}]}`), uid);
    assert.match(rule, /summary: '.*\{\{ \.Labels\.host \}\} \{\{ \.Labels\.instance \}\}'/, uid);
  }
});

// Ceph-CSI's node plugin (deploy/monitoring/ceph-csi), on k3s nodes alone: no data must never alert. On 2026-12-31 a node lost
// all 13 of its volumes and nobody was told within the 300 seconds the kernel holds their I/O.
test('the Ceph-CSI rules name the node and the first step, and a lost volume is told of well inside 300 seconds', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    assert.ok(start >= 0, uid);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const interval = (uid) => rules.match(new RegExp(`name: ${uid}\n    folder: Orbit\n    interval: (\\S+)\n`))[1];
  const collector = read('deploy/monitoring/ceph-csi/ceph-csi-metrics');
  for (const [uid, every, wait, severity, expr, op, value] of [
    ['orbit-ceph-nbd-lost', '30s', '30s', 'critical', 'max by (instance, node) (last_over_time(orbit_rbd_nbd_devices_lost[1m]))', 'gt', '0'],
    ['orbit-ceph-csi-plugin-down', '1m', '2m', 'critical', 'min by (instance, node) (last_over_time(orbit_ceph_csi_plugin_up[2m]))', 'lt', '1'],
    // The plugin repeats its line every 30 seconds; the 2 minutes bridge a log file rotated between two of them.
    ['orbit-ceph-csi-slow-call', '30s', '0s', 'critical', 'max by (instance, node) (max_over_time(orbit_ceph_csi_slow_call_seconds[2m]))', 'gt', '180'],
    ['orbit-ceph-csi-check-stopped', '1m', '2m', 'warning', 'time() - max by (instance, node) (last_over_time(orbit_ceph_csi_check_timestamp_seconds[5m]))', 'gt', '120'],
  ]) {
    const rule = block(uid);
    assert.equal(interval(uid), every, uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    assert.ok(collector.includes(`"${expr.match(/orbit_\w+/)[0]}"`), `${uid} reads a metric ceph-csi-metrics does not write`);
    // A phone shows the summary alone, so it has both.
    assert.match(rule, /summary: 'Node \{\{ \.Labels\.node \}\}: .*First: /, uid);
    // An `address` label would put it in the group that waits 3m30s.
    assert.doesNotMatch(rule, /watchdog|"address"/, uid);
  }
  // From the loss to the notification leaving, at worst: written, scraped, evaluated, waited for, grouped.
  const seconds = (text) => Number(text.match(/^(\d+)s$/)[1]);
  const worst = Number(collector.match(/^EVERY = (\d+)$/m)[1])
    + seconds(read('deploy/monitoring/prometheus.yml').match(/^ {2}scrape_interval: (\S+)$/m)[1])
    + 2 * seconds(interval('orbit-ceph-nbd-lost'))
    + seconds(read(`${dir}/policies.yml`).match(/^ {4}group_wait: (\S+)$/m)[1]);
  assert.ok(worst <= 150, `${worst} s`);
});

// A hot standby of the database, scraped as job postgres-standby. Every rule selects that job, so a deployment with no
// standby target has no data for any of them, which must never alert.
test('the standby rules wait as long as they say, and stay quiet on a deployment without a standby', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const standby = 'job="postgres-standby"';
  for (const [uid, wait, expr, op, value] of [
    // up alone would miss a standby whose PostgreSQL died while its exporter still answers.
    ['orbit-standby-down', '5m', addressed(`min by (instance) ({__name__=~"up|pg_up", ${standby}})`), 'lt', '1'],
    ['orbit-standby-not-in-recovery', '1m', `pg_replication_is_replica{${standby}}`, 'lt', '1'],
    // Not pg_replication_lag_seconds, which is 0 once everything received is replayed, so a dead receiver reads as no lag.
    // The replay age counts only while the primary's WAL position moved, as either side reports it.
    ['orbit-standby-replay-lag', '2m', `pg_replication_last_replay_seconds{${standby}} * on () group_left () (max(delta(pg_replication_slots_slot_current_wal_lsn{job="postgres"}[5m]) or delta(pg_stat_replication_pg_current_wal_lsn_bytes{job="postgres"}[5m]) or delta(pg_stat_wal_receiver_latest_end_lsn{${standby}}[5m])) > bool 1048576)`, 'gt', '300'],
    ['orbit-standby-wal-receiver', '5m', `(pg_replication_is_replica{${standby}} == 1 unless on (instance) pg_stat_wal_receiver_latest_end_lsn{${standby}, status="streaming"}) or on (instance) pg_replication_is_replica{${standby}} * 0`, 'gt', '0'],
  ]) {
    const rule = block(uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
});

// A standby's exporter serves the same pg_* names as the primary's, so whatever reads PostgreSQL names its job.
test('every query of PostgreSQL series says whether it reads the primary or the standby', () => {
  const exprs = [...read(`${dir}/rules.yml`).matchAll(/expr: '(.*)', instant/g)].map((m) => m[1]);
  const database = JSON.parse(read('deploy/monitoring/grafana/dashboards/infrastructure/database.json'));
  exprs.push(...database.panels.flatMap((panel) => panel.targets.map((target) => target.expr)));
  for (const expr of exprs) {
    for (const [series] of expr.replace(/__name__=~"[^"]*"/g, '').matchAll(/\bpg_\w+(\{[^}]*\})?/g)) assert.match(series, /\{.*\bjob="postgres(-standby)?"/, expr);
  }
  const queries = database.panels.flatMap((panel) => panel.targets.map((target) => target.expr)).join('\n');
  for (const family of ['pg_replication_is_replica', 'pg_replication_last_replay_seconds', 'pg_stat_wal_receiver_latest_end_lsn', 'pg_stat_wal_receiver_flushed_lsn']) {
    assert.match(queries, new RegExp(`\\b${family}\\{job="postgres-standby"`), `no panel reads ${family}`);
  }
});

test('Prometheus reads the standby from a targets directory that install and upgrade make', () => {
  assert.match(read('deploy/monitoring/prometheus.yml'), /- job_name: postgres-standby\n\s+file_sd_configs:\n\s+- files: \[\/etc\/prometheus\/targets\/postgres-standby\/\*\.yml\]/);
  for (const script of ['scripts/install-server.sh', '.claude/skills/upgrade/upgrade.sh', '.agents/skills/upgrade/scripts/upgrade.sh', 'deploy/two-stage/deploy-stage.sh']) {
    assert.match(read(script), /mkdir -p [^\n)]*data\/monitoring\/targets\/postgres-standby/, script);
  }
});

test("the standby's exporter on k3s runs the pinned image, on the node's WireGuard NodePort, with the password in a file", () => {
  const manifest = read('deploy/pg-standby/standby.yaml');
  const image = read('deploy/two-stage/base-images.env').match(/^ORBIT_POSTGRES_EXPORTER_IMAGE=(\S+)$/m)[1];
  assert.ok(manifest.includes(`image: docker.io/${image}`), 'the exporter does not run the image base-images.env pins');
  assert.match(manifest, /args: \["--collector\.stat_wal_receiver"\]/);
  assert.match(manifest, /name: DATA_SOURCE_PASS_FILE\n\s+value: \/run\/orbit-monitor\/password/);
  assert.doesNotMatch(manifest, /DATA_SOURCE_PASS\n|DATA_SOURCE_NAME|hostNetwork/);
  assert.match(manifest, /nodePort: 30187/);
});

test('what Orbit runs on is in the Infrastructure folder and the rest in Orbit, each dashboard linking to all fifteen', () => {
  const dashboards = 'deploy/monitoring/grafana/dashboards';
  const provisioning = read('deploy/monitoring/grafana/provisioning/dashboards/orbit.yml');
  const folders = [...provisioning.matchAll(/^    folder: (.+)\n    options:\n      path: \/var\/lib\/grafana\/dashboards\/(.+)$/gm)].map((m) => [m[2], m[1]]);
  assert.deepEqual(Object.fromEntries(folders), { orbit: 'Orbit', infrastructure: 'Infrastructure' });
  // A file outside the two directories is loaded by neither provider.
  assert.deepEqual(readdirSync(path.join(repo, dashboards)).sort(), ['infrastructure', 'orbit']);
  const list = (directory) => readdirSync(path.join(repo, dashboards, directory)).sort();
  assert.deepEqual(list('infrastructure'), ['ceph.json', 'database.json', 'edge.json', 'host.json', 'kubernetes.json']);
  assert.deepEqual(list('orbit'), ['capacity.json', 'cloud-runners.json', 'drive.json', 'hosted-apps.json', 'overview.json', 'runner-link.json', 'runners-sessions.json', 'sandboxes.json', 'watches.json', 'wiki.json']);
  const all = Object.fromEntries(['infrastructure', 'orbit'].flatMap((directory) => list(directory)
    .map((file) => [file, JSON.parse(read(`${dashboards}/${directory}/${file}`))])));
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

// A Kubernetes cluster, scraped as jobs kube-state-metrics, kubelet and kubelet-resource. A deployment with no such
// target has no data for any of these rules, which must never alert; the target rule reads up for those jobs alone.
test('the Kubernetes rules wait as long as they say, and stay quiet on a deployment without a cluster', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const orbit = 'namespace=~"orbit-.*"';
  for (const [uid, wait, severity, expr, op, value] of [
    // More than 3 restarts in 15 minutes, counted exactly (a container's counter never goes back), or crash-looping at
    // any scrape of the last 2 minutes, which a single crash does not keep up for the rule's 5. Between two restarts
    // the kubelet reports the container now as waiting in CrashLoopBackOff, now as terminated in error (seen on k3s
    // 1.37, the first minutes above all), so the rule reads both.
    ['orbit-k8s-pod-restarting', '5m', 'warning', `max by (namespace, pod) (((kube_pod_container_status_restarts_total{${orbit}} - kube_pod_container_status_restarts_total{${orbit}} offset 15m) > bool 3) or max_over_time(kube_pod_container_status_waiting_reason{${orbit}, reason="CrashLoopBackOff"}[2m]) or (max_over_time(kube_pod_container_status_terminated_reason{${orbit}, reason!="Completed"}[2m]) and on (namespace, pod, container) kube_pod_container_status_restarts_total{${orbit}} > 0))`, 'gt', '0'],
    // A Pod that is deleted keeps its last value for the window, so the window is well under the wait: a Pod that was
    // Pending or Failed at its last scrape and then removed does not fire.
    ['orbit-k8s-pod-pending', '10m', 'warning', 'max by (namespace, pod) (last_over_time(kube_pod_status_phase{phase="Pending"}[2m])) unless on (namespace, pod) last_over_time(kube_pod_status_unschedulable{pod=~"mr-.*"}[2m])', 'gt', '0'],
    ['orbit-runner-queued-10m', '10m', 'warning', 'max by (namespace, pod) (last_over_time(kube_pod_status_unschedulable{pod=~"mr-.*"}[2m]))', 'gt', '0'],
    ['orbit-k8s-pod-failed', '5m', 'warning', 'max by (namespace, pod) (last_over_time(kube_pod_status_phase{phase="Failed"}[2m]))', 'gt', '0'],
    // Over 85% only with less than 10 GiB free, as the disk rule: a large volume with room to spare does not alert.
    ['orbit-k8s-pvc-85', '5m', 'warning', 'max by (namespace, persistentvolumeclaim) ((1 - last_over_time(kubelet_volume_stats_available_bytes[3m]) / last_over_time(kubelet_volume_stats_capacity_bytes[3m])) and last_over_time(kubelet_volume_stats_available_bytes[3m]) < 10 * 1024 * 1024 * 1024)', 'gt', '0.85'],
    // A resource whose hard limit is 0 has no ratio.
    ['orbit-k8s-quota-90', '15m', 'warning', 'max by (namespace, resourcequota, resource) (last_over_time(kube_resourcequota{type="used"}[5m]) / ignoring (type) (last_over_time(kube_resourcequota{type="hard"}[5m]) > 0)) unless max by (namespace, resourcequota, resource) (last_over_time(kube_resourcequota{namespace="orbit-cloud-sandboxes", resourcequota="sandbox-budget", resource=~"requests.storage|persistentvolumeclaims"}[5m]))', 'gt', '0.9'],
    // Ready is judged on status="true" being 0, which covers both false and unknown.
    ['orbit-k8s-node-condition', '5m', 'critical', 'max by (node, condition) ((last_over_time(kube_node_status_condition{condition="Ready", status="true"}[5m]) == bool 0) or last_over_time(kube_node_status_condition{condition=~"MemoryPressure|DiskPressure", status="true"}[5m]))', 'gt', '0'],
    ['orbit-k8s-target-down', '5m', 'critical', addressed('up{job=~"kube-state-metrics|kubelet|kubelet-resource"}'), 'lt', '1'],
  ]) {
    const rule = block(uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
  // Each alert names what it is about. .Labels, not $labels: provisioning would read a $ as a variable.
  assert.match(block('orbit-k8s-pod-restarting'), /summary: 'A Pod keeps restarting: \{\{ \.Labels\.namespace \}\}\/\{\{ \.Labels\.pod \}\}'/);
  assert.match(block('orbit-k8s-target-down'), /summary: 'Prometheus cannot scrape \{\{ \.Labels\.job \}\}: \{\{ \.Labels\.instance \}\}'/);
});

// Orbit Cloud's sandboxes (docs/sandbox-design.md): the ResourceQuota sandbox-budget bounds their volumes, and a create
// or wake that does not fit queues for room. On 2026-12-14 its storage filled and every new sandbox queued with nobody
// told. A deployment without Orbit Cloud has neither series, which must never alert.
test('the sandbox rules alert on stopped sandboxes deleted early, and on the sandbox queue\'s wait and length', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    assert.ok(start >= 0, uid);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const youngest = 'min(orbit_sandbox_recycled_youngest_age_seconds)';
  for (const [uid, wait, severity, expr, value, compare = 'gt'] of [
    // No sample with none deleted, which is no data and so OK: 7 and 3 days, in seconds.
    ['orbit-sandbox-recycled-7d', '5m', 'warning', youngest, '604800', 'lt'],
    ['orbit-sandbox-recycled-3d', '5m', 'critical', youngest, '259200', 'lt'],
    // The oldest wait is 0 with nothing queued, so it passes 600 only once a request has waited 10 minutes.
    ['orbit-sandbox-queued-10m', '1m', 'warning', 'max(orbit_sandbox_queue_oldest_wait_seconds)', '600'],
    ['orbit-sandbox-queued-60m', '1m', 'critical', 'max(orbit_sandbox_queue_oldest_wait_seconds)', '3600'],
    ['orbit-sandbox-queue-length-10', '15m', 'warning', 'sum(max by (cause) (orbit_sandbox_queue_length))', '10'],
  ]) {
    const rule = block(uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${compare}, params: [${value}]}`), `${uid} does not compare ${compare} ${value}`);
    assert.ok(rule.includes('datasourceUid: orbit-prometheus'), uid);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
  // Grafana keeps a rule that only left the file: it has to be named for deletion. A full storage quota is no fault.
  for (const uid of ['orbit-sandbox-storage-80', 'orbit-sandbox-storage-95']) assert.ok(rules.slice(0, rules.indexOf('groups:\n')).includes(`\n    uid: ${uid}\n`), uid);
});

test('Prometheus reads a Kubernetes cluster from targets directories that install and upgrade make', () => {
  const config = read('deploy/monitoring/prometheus.yml');
  for (const [job, sub] of [['kube-state-metrics', 'kube-state-metrics'], ['kubelet', 'kubelet'], ['kubelet-resource', 'kubelet']]) {
    assert.ok(config.includes(`  - job_name: ${job}\n    file_sd_configs:\n      - files: [/etc/prometheus/targets/${sub}/*.yml]\n`), job);
  }
  for (const script of ['scripts/install-server.sh', '.claude/skills/upgrade/upgrade.sh', '.agents/skills/upgrade/scripts/upgrade.sh', 'deploy/two-stage/deploy-stage.sh']) {
    assert.match(read(script), /mkdir -p [^\n)]*data\/monitoring\/targets\/kube-state-metrics data\/monitoring\/targets\/kubelet data\/monitoring\/targets\/registry \)/, script);
  }
});

test('the Kubernetes dashboard reads what the rules read, and CPU and memory by namespace', () => {
  const dashboard = JSON.parse(read('deploy/monitoring/grafana/dashboards/infrastructure/kubernetes.json'));
  assert.equal(dashboard.title, 'Kubernetes');
  assert.equal(dashboard.uid, 'orbit-kubernetes');
  const queries = dashboard.panels.flatMap((panel) => panel.targets.map((target) => target.expr)).join('\n');
  for (const family of [
    'kube_pod_status_phase', 'kube_pod_container_status_restarts_total', 'kube_node_status_condition', 'kube_resourcequota',
    'kubelet_volume_stats_available_bytes', 'kubelet_volume_stats_capacity_bytes', 'pod_cpu_usage_seconds_total', 'pod_memory_working_set_bytes',
  ]) assert.match(queries, new RegExp(`\\b${family}\\b`), `no panel reads ${family}`);
  assert.match(queries, /sum by \(namespace, phase\) \(kube_pod_status_phase\)/);
  for (const panel of dashboard.panels) {
    assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
    if (panel.type !== 'row') assert.ok(panel.targets.length > 0, panel.title);
  }
  // Node capacity: what each node offers, what Running and Pending Pods reserve, and what is in use, each panel explained.
  const row = dashboard.panels.findIndex((panel) => panel.type === 'row' && panel.title === 'Node capacity');
  assert.ok(row >= 0, 'no Node capacity row');
  const capacity = dashboard.panels.slice(row + 1);
  const capacityQueries = capacity.flatMap((panel) => panel.targets.map((target) => target.expr)).join('\n');
  for (const family of ['kube_node_status_allocatable', 'kube_pod_container_resource_requests', 'node_cpu_usage_seconds_total', 'node_memory_working_set_bytes']) {
    assert.match(capacityQueries, new RegExp(`\\b${family}\\b`), `no Node capacity panel reads ${family}`);
  }
  for (const expr of capacityQueries.split('\n').filter((expr) => expr.includes('kube_pod_container_resource_requests'))) {
    assert.ok(expr.includes('kube_pod_status_phase{phase=~"Running|Pending"} == 1'), expr);
  }
  for (const panel of capacity) assert.match(panel.description ?? '', /scheduler places a Pod by reservations/, panel.title);
  // Of the kubelet's /metrics, Prometheus keeps the volume statistics alone: a panel or a rule reads no other family of it.
  const exprs = queries + [...read(`${dir}/rules.yml`).matchAll(/expr: '(.*)', instant/g)].map((m) => m[1]).join('\n');
  assert.deepEqual([...new Set([...exprs.matchAll(/\bkubelet_\w+/g)].map((m) => m[0]))].filter((name) => !name.startsWith('kubelet_volume_stats_')), []);
});

// deploy/monitoring/k8s: what a cluster runs for these jobs. Read-only, pinned by digest, and no credential leaves the cluster.
test('the cluster manifests are read-only, pinned by digest and published as NodePorts', () => {
  const ksm = read('deploy/monitoring/k8s/kube-state-metrics.yaml');
  const kubelet = read('deploy/monitoring/k8s/kubelet-metrics.yaml');
  const images = [...`${ksm}\n${kubelet}`.matchAll(/^ +image: (\S+)/gm)].map((m) => m[1]);
  assert.equal(images.length, 2);
  for (const image of images) assert.match(image, /^[a-z0-9./-]+@sha256:[0-9a-f]{64}$/, image);
  // kube-state-metrics may list and watch exactly the kinds --resources names: no Secret, no ConfigMap.
  const resources = ksm.match(/^ +- --resources=(\S+)$/m)[1].split(',');
  assert.deepEqual(resources, ['nodes', 'persistentvolumeclaims', 'pods', 'resourcequotas']);
  assert.ok(ksm.includes(`rules:\n  - apiGroups: [""]\n    resources: [${resources.join(', ')}]\n    verbs: [list, watch]\n---`));
  // The proxy's own token may read the kubelet's metrics and nothing else, and it forwards two paths, GET only.
  assert.ok(kubelet.includes('rules:\n  - apiGroups: [""]\n    resources: [nodes/metrics]\n    verbs: [get]\n---'));
  assert.match(kubelet, /@metrics \{\n\s+method GET\n\s+path \/metrics \/metrics\/resource\n\s+\}/);
  assert.match(kubelet, /header_up Authorization "Bearer \{file\.\/var\/run\/secrets\/kubernetes\.io\/serviceaccount\/token\}"/);
  assert.match(kubelet, /tls_trust_pool file \/var\/run\/secrets\/kubernetes\.io\/serviceaccount\/ca\.crt/);
  assert.doesNotMatch(`${ksm}\n${kubelet}`, /kind: Secret|tls_insecure_skip_verify\n|hostNetwork|hostPort|privileged: true/);
  for (const text of [ksm, kubelet]) {
    assert.equal([...text.matchAll(/^kind: (Cluster)?Role$/gm)].length, 1);
    assert.match(text, /readOnlyRootFilesystem: true\n\s+capabilities:\n\s+drop: \[ALL\]/);
    assert.match(text, /runAsNonRoot: true/);
  }
  assert.deepEqual([...`${ksm}\n${kubelet}`.matchAll(/^ +nodePort: (\d+)$/gm)].map((m) => m[1]), ['30808', '30910']);
  assert.equal([...`${ksm}\n${kubelet}`.matchAll(/^ {2}namespace: (\S+)$/gm)].every((m) => m[1] === 'orbit-monitoring'), true);
});

// The web gateway, NATS and the database proxy. The gateway's 5xx come from nginx's access log in Loki, since its
// stub_status counts requests but no statuses; NATS and db-proxy have series only where the deployment runs them, so no
// data must never alert.
test('the gateway, NATS and database proxy rules wait as long as they say, and stay quiet without their service', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  for (const [uid, wait, severity, expr, op, value] of [
    ['orbit-nats-slow-consumers', '0s', 'warning', 'max(increase(gnatsd_varz_slow_consumers{job="nats"}[5m]))', 'gt', '0'],
    // Only while a runner is online: a stack nobody uses has nothing to say to NATS.
    ['orbit-nats-no-connections', '5m', 'critical', 'max(gnatsd_varz_connections{job="nats"}) and on() (max(orbit_runners{state="online"}) > 0)', 'lt', '1'],
    // Catches a one-sided disconnect (only apiserver or only link-gateway down), which gnatsd_varz_connections < 1 misses.
    ['orbit-nats-client-disconnected', '5m', 'critical', 'min by (job) ({__name__=~"link_nats_connected|orbit_nats_connected", job=~"link-gateway|apiserver"}) and on() (max(orbit_runners{state="online"}) > 0)', 'lt', '1'],
    ['orbit-db-proxy-backend-down', '2m', 'critical', 'min by (proxy) (haproxy_backend_active_servers{job="db-proxy",proxy="postgres"})', 'lt', '1'],
    // nginx_up too: the exporter answers while the gateway does not.
    ['orbit-edge-target-down', '5m', 'warning', 'min by (job) ({__name__=~"up|nginx_up", job=~"nginx|nats|db-proxy"})', 'lt', '1'],
  ]) {
    const rule = block(uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
  // The internal TLS listener's certificate (gateway/internal-listener/README.md): its end comes from certbot's hook,
  // only where a deployment runs the listener. 14 days in seconds: certbot renews at 30 days left.
  const tls = block('orbit-gateway-internal-tls-expiring');
  assert.match(tls, /^ {8}for: 1h\n {8}noDataState: OK$/m);
  assert.match(tls, /^ {10}severity: warning$/m);
  assert.ok(tls.includes("expr: 'min(orbit_gateway_internal_tls_not_after_seconds) - time()', instant: true"));
  assert.ok(tls.includes(`evaluator: {type: lt, params: [${14 * 86400}]}`));
  assert.ok(read('gateway/internal-listener/renew-hook.sh').includes('echo "orbit_gateway_internal_tls_not_after_seconds $not_after"'), 'the hook writes the series the rule reads');
  const gateway = block('orbit-gateway-5xx');
  assert.match(gateway, /^ {8}for: 5m\n {8}noDataState: OK$/m);
  assert.match(gateway, /datasourceUid: orbit-loki\n/);
  assert.match(gateway, /expr: '\(sum\(count_over_time\(\{service="gateway"\} \|~ `" 5\[0-9\]\{2\} \[0-9\]\+ "` \[5m\]\)\) or vector\(0\)\) \//);
  assert.match(gateway, /evaluator: \{type: gt, params: \[0\.05\]\}/);
  // The pattern the rule counts reads the status and size that follow the request line in the gateway's log format.
  assert.match(read('gateway/nginx.conf'), /"\$logged_request" '\n\s+'\$status \$body_bytes_sent "/);
  const edge = JSON.parse(read('deploy/monitoring/grafana/dashboards/infrastructure/edge.json'));
  assert.equal(edge.uid, 'orbit-edge');
  const queries = edge.panels.flatMap((panel) => panel.targets.map((target) => target.expr)).join('\n');
  for (const family of ['nginx_up', 'nginx_http_requests_total', 'nginx_connections_active', 'gnatsd_varz_connections',
    'gnatsd_varz_slow_consumers', 'haproxy_backend_active_servers', 'haproxy_backend_current_sessions']) {
    assert.match(queries, new RegExp(`\\b${family}\\b`), `no panel reads ${family}`);
  }
});

// The image registry, scraped as job registry. A deployment with no such target has no data for these rules, which must
// never alert; the volume rule reads the claim deploy/registry/registry.yaml makes.
// How much a registry counter grew over a window. increase() would miss what a series already holds when it first
// appears, which after a restart is a whole push; a series with nothing to subtract, or reset below it, counts in full.
// Only once the target is a window old, so that a Prometheus new to it does not count the registry's whole past.
const grew = (series, window) => `sum((${series} - ${series} offset ${window} >= 0 or ${series} * 1) and on (instance) up{job="registry"} offset ${window})`;

test('the registry rules wait as long as they say, and stay quiet on a deployment without a registry', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const served = 'job="registry",handler!="base"';
  const claim = '{namespace="orbit-registry",persistentvolumeclaim="registry-data"}';
  const available = `last_over_time(kubelet_volume_stats_available_bytes${claim}[3m])`;
  for (const [uid, wait, severity, expr, op, value] of [
    ['orbit-registry-target-down', '5m', 'critical', addressed('up{job="registry"}'), 'lt', '1'],
    ['orbit-registry-5xx', '10m', 'critical', `(sum(rate(registry_http_requests_total{${served},code=~"5.."}[5m])) or vector(0)) / sum(rate(registry_http_requests_total{${served}}[5m]))`, 'gt', '0.05'],
    // A 404 on a read is how a client asks whether an image exists, so only 5xx counts against a pull.
    ['orbit-registry-failures', '5m', 'warning', `label_replace(${grew('registry_http_requests_total{job="registry",handler=~"blob_upload|blob_upload_chunk|manifest",method=~"post|patch|put",code=~"[45].."}', '15m')}, "operation", "push", "", "") or label_replace(${grew('registry_http_requests_total{job="registry",handler=~"blob|manifest",method=~"get|head",code=~"5.."}', '15m')}, "operation", "pull", "", "")`, 'gt', '5'],
    ['orbit-registry-volume-85', '5m', 'warning', `max by (namespace, persistentvolumeclaim) ((1 - ${available} / last_over_time(kubelet_volume_stats_capacity_bytes${claim}[3m])) and ${available} < 20 * 1024 * 1024 * 1024)`, 'gt', '0.85'],
  ]) {
    const rule = block(uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
});

test('Prometheus reads the registry from a targets directory that install and upgrade make, and the Edge dashboard shows it', () => {
  assert.match(read('deploy/monitoring/prometheus.yml'), /- job_name: registry\n\s+file_sd_configs:\n\s+- files: \[\/etc\/prometheus\/targets\/registry\/\*\.yml\]/);
  for (const script of ['scripts/install-server.sh', '.claude/skills/upgrade/upgrade.sh', '.agents/skills/upgrade/scripts/upgrade.sh', 'deploy/two-stage/deploy-stage.sh']) {
    assert.match(read(script), /mkdir -p [^\n)]*data\/monitoring\/targets\/registry/, script);
  }
  const edge = JSON.parse(read('deploy/monitoring/grafana/dashboards/infrastructure/edge.json'));
  const from = edge.panels.findIndex((panel) => panel.type === 'row' && panel.title === 'Registry');
  assert.ok(from >= 0, 'no Registry row');
  const queries = edge.panels.slice(from + 1).flatMap((panel) => panel.targets.map((target) => target.expr)).join('\n');
  assert.match(queries, /sum by \(method, code\) \(rate\(registry_http_requests_total/);
  for (const family of ['registry_http_request_duration_seconds_bucket', 'kubelet_volume_stats_used_bytes', 'kubelet_volume_stats_available_bytes']) {
    assert.match(queries, new RegExp(`\\b${family}\\b`), `no panel reads ${family}`);
  }
  for (const method of ['put', 'get']) {
    const manifests = `registry_http_requests_total{job="registry",handler="manifest",method="${method}",code=~"2.."}`;
    assert.ok(queries.includes(grew(manifests, '5m')), `no panel counts manifests by ${method}`);
  }
});

// deploy/registry/registry.yaml: the debug server with Prometheus on, on a NodePort of its own beside the registry's.
test("the registry's manifest serves its metrics on a NodePort of its own and leaves the address deploys use", () => {
  const manifest = read('deploy/registry/registry.yaml');
  for (const [name, value] of [['ADDR', '":5001"'], ['PROMETHEUS_ENABLED', '"true"'], ['PROMETHEUS_PATH', '/metrics']]) {
    assert.ok(manifest.includes(`- name: REGISTRY_HTTP_DEBUG_${name}\n              value: ${value}\n`), name);
  }
  assert.match(manifest, /- name: registry\n\s+port: 5000\n\s+targetPort: 5000\n\s+nodePort: 30500\n/);
  assert.match(manifest, /- name: metrics\n\s+port: 5001\n\s+targetPort: 5001\n\s+nodePort: 30501/);
  assert.doesNotMatch(manifest, /hostNetwork|hostPort/);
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
  assert.match(policies, /- receiver: orbit-watchdog\n[\s\S]*\n {6}- receiver: orbit-app\n\s+object_matchers:\n\s+- \[alertname, "=~", "\$ORBIT_APP_ALERTS"\]\n\s+continue: true\n {8}routes:\n[\s\S]*\n {6}- receiver: \$ORBIT_ALERT_CONTACT\n {8}routes:\n/);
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

// The k3s datastore's disk: absolute room, not a share of the disk, and quiet where no machine has that mount.
test('the disk with the k3s datastore alerts below 200 GiB free', () => {
  const rules = read(`${dir}/rules.yml`);
  const start = rules.indexOf('- uid: orbit-disk-k3s-datastore\n');
  const rule = rules.slice(start, rules.indexOf('\n  - orgId:', start));
  assert.match(rule, /^ {8}for: 5m\n {8}noDataState: OK$/m);
  assert.match(rule, /^ {10}severity: warning$/m);
  assert.ok(rule.includes(`expr: 'min by (instance, mountpoint) (node_filesystem_avail_bytes{mountpoint="/mnt/develop"}) / 1024 / 1024 / 1024', instant: true`));
  assert.ok(rule.includes('evaluator: {type: lt, params: [200]}'));
  assert.doesNotMatch(rule, /watchdog/);
});

// The k3s datastore's daily backup. A machine that has the datastore's disk and no backup metric at all alerts too, which a rule on
// the metric alone would read as no data; an installation without that mount has neither series and stays quiet.
test('a backup of the k3s datastore older than 30 hours, or none at all, alerts', () => {
  const rules = read(`${dir}/rules.yml`);
  const start = rules.indexOf('- uid: orbit-k3s-backup-old\n');
  const rule = rules.slice(start, rules.indexOf('\n  - orgId:', start));
  assert.match(rule, /^ {8}for: 15m\n {8}noDataState: OK$/m);
  assert.match(rule, /^ {10}severity: critical$/m);
  assert.ok(rule.includes(`expr: 'max by (instance) (time() - orbit_k3s_backup_last_verified_timestamp_seconds) or on (instance) max by (instance) (node_filesystem_size_bytes{mountpoint="/mnt/develop"} * 0 + 1e9)', instant: true`));
  assert.ok(rule.includes('evaluator: {type: gt, params: [108000]}'));
  assert.match(read('deploy/k3s-backup/k3s-ceph-backup'), /^orbit_k3s_backup_last_verified_timestamp_seconds /m);
  assert.doesNotMatch(rule, /watchdog/);
});

// A machine that stops answering. Both rules read `up`, which a deployment with no extra target has only for the stack's
// own services: all answering, and each at an address of its own, so neither rule has anything to fire on.
test('a machine that stops answering alerts after 3 minutes, one alert per instance and one per address', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const every = addressed('up');
  for (const [uid, title, expr, op, value] of [
    ['orbit-machine-down', 'Machine down', addressed('up{job=~"node|node-extra"}'), 'lt', '1'],
    // Every target of an address down, and at least two host:port pairs there: kubelet and kubelet-resource, which
    // share one, do not make a machine by themselves.
    ['orbit-machine-unreachable', 'Machine unreachable from several jobs', `(max by (address) (${every}) == bool 0) and on (address) (count by (address) (count by (address, instance) (${every})) > 1)`, 'gt', '0'],
  ]) {
    const rule = block(uid);
    assert.ok(rule.includes(`title: '${title}'\n`), uid);
    assert.match(rule, /^ {8}for: 3m\n {8}noDataState: OK$/m, uid);
    assert.match(rule, /^ {10}severity: critical$/m, uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
  assert.match(block('orbit-machine-down'), /summary: 'Machine not answering: \{\{ \.Labels\.instance \}\}\{\{ if \.Labels\.host \}\} \(host \{\{ \.Labels\.host \}\}\)\{\{ end \}\}'/);
  assert.match(block('orbit-machine-unreachable'), /summary: '[^']*: \{\{ \.Labels\.address \}\}'/);
});

test('alerts about targets that do not answer are grouped by address for both contact points', () => {
  const rules = read(`${dir}/rules.yml`);
  // Every rule that reads up of a job whose targets are machines carries the address.
  const addressedRules = rules.split('\n  - orgId:').filter((group) => /label_replace\(.*"address"/.test(group)).map((group) => group.match(/- uid: (\S+)/)[1]);
  assert.deepEqual(addressedRules.sort(), ['orbit-app-domains-entry-target-down', 'orbit-ceph-target-down', 'orbit-k8s-target-down', 'orbit-machine-down', 'orbit-machine-unreachable', 'orbit-registry-target-down', 'orbit-standby-down']);
  const policies = read(`${dir}/policies.yml`);
  for (const receiver of ['orbit-app', '$ORBIT_ALERT_CONTACT']) {
    assert.ok(policies.includes(`        routes:
          - receiver: ${receiver}
            object_matchers:
              - [address, "=~", ".+"]
            group_by: [address]
            group_wait: 3m30s
`), receiver);
  }
  // A group of several rules has no common alert name: its title names the machine.
  assert.match(read(`${dir}/templates.yml`), /\{\{ if \.CommonLabels\.alertname \}\}\{\{ \.CommonLabels\.alertname \}\}\{\{ else \}\}Machine \{\{ \.CommonLabels\.address \}\}\{\{ end \}\}/);
});

test('the Host dashboard has a Machines row: up per machine and when each was last scraped', () => {
  const host = JSON.parse(read('deploy/monitoring/grafana/dashboards/infrastructure/host.json'));
  const row = host.panels.findIndex((panel) => panel.type === 'row' && panel.title === 'Machines');
  assert.ok(row >= 0, 'no Machines row');
  // Everything above the row is about the machine Orbit runs on: without the job, a node-extra target would be averaged
  // into its figures or drawn beside them unnamed.
  for (const { expr } of host.panels.slice(0, row).flatMap((panel) => panel.targets)) {
    for (const [selector] of expr.matchAll(/\bnode_\w+(\{[^}]*\})?/g)) assert.match(selector, /\{job="node"[,}]/, expr);
  }
  const panels = host.panels.slice(row + 1);
  assert.deepEqual(panels.map((panel) => [panel.title, panel.targets[0].expr]), [
    ['Machines up', 'up{job=~"node|node-extra"}'],
    ['Last scrape', 'timestamp(up{job=~"node|node-extra"}) * 1000'],
  ]);
  for (const panel of panels) {
    assert.equal(panel.datasource.uid, 'orbit-prometheus', panel.title);
    assert.equal(panel.targets[0].legendFormat, '{{host}} {{instance}}', panel.title);
    assert.equal(panel.targets[0].instant, true, panel.title);
  }
});

// Orbit's bare-domain entry proxy (deploy/app-domains-entry/README.md; docs/app-domains-design.md §6.5). Every rule
// has noDataState: OK so a deployment without the entry stays quiet.
test('the bare-domain entry rules watch outside availability, 14-day certificate expiry, allowlist sync and traffic', () => {
  const rules = read(`${dir}/rules.yml`);
  const block = (uid) => {
    const start = rules.indexOf(`- uid: ${uid}\n`);
    assert.ok(start >= 0, uid);
    return rules.slice(start, rules.indexOf('\n  - orgId:', start));
  };
  const probe = read('deploy/app-domains-entry/monitoring/orbit-app-domains-entry-probe');
  const helper = read('deploy/app-domains-entry/allowlist/main.go');
  for (const [uid, wait, severity, expr, op, value] of [
    ['orbit-app-domains-entry-down', '2m', 'critical', 'min by (target) (last_over_time(orbit_app_domains_entry_outside_probe_up[3m]))', 'lt', '1'],
    ['orbit-app-domains-entry-probe-stale', '5m', 'warning', 'time() - max by (target) (last_over_time(orbit_app_domains_entry_outside_probe_timestamp_seconds[10m]))', 'gt', '300'],
    ['orbit-app-domains-entry-target-down', '5m', 'critical', addressed('up{job="app-domains-entry"}'), 'lt', '1'],
    ['orbit-app-domains-entry-cert-expiring', '1h', 'warning', 'min by (domain) (orbit_app_domains_entry_cert_not_after_seconds{job="app-domains-entry",allowed="1"}) - time()', 'lt', String(14 * 86400)],
    ['orbit-app-domains-entry-allowlist-stale', '5m', 'warning', 'time() - max by (instance) (orbit_app_domains_entry_allowlist_last_sync_timestamp_seconds{job="app-domains-entry"})', 'gt', '300'],
    ['orbit-app-domains-entry-5xx', '5m', 'warning', '(sum(rate(caddy_http_request_duration_seconds_count{job="app-domains-entry",handler="reverse_proxy",code=~"5.."}[5m])) or vector(0)) / sum(rate(caddy_http_request_duration_seconds_count{job="app-domains-entry",handler="reverse_proxy"}[5m]))', 'gt', '0.05'],
    ['orbit-app-domains-entry-traffic-high', '5m', 'warning', 'sum(rate(caddy_http_requests_total{job="app-domains-entry",handler!="subroute"}[5m]))', 'gt', '100'],
  ]) {
    const rule = block(uid);
    assert.match(rule, new RegExp(`^ {8}for: ${wait}\n {8}noDataState: OK$`, 'm'), uid);
    assert.match(rule, new RegExp(`^ {10}severity: ${severity}$`, 'm'), uid);
    assert.ok(rule.includes(`expr: '${expr}', instant: true`), `${uid} does not query ${expr}`);
    assert.ok(rule.includes(`evaluator: {type: ${op}, params: [${value}]}`), `${uid} does not compare ${op} ${value}`);
    assert.doesNotMatch(rule, /watchdog/, uid);
  }
  assert.ok(probe.includes('orbit_app_domains_entry_outside_probe_up'), 'probe writes outside_probe_up');
  assert.ok(probe.includes('orbit_app_domains_entry_outside_probe_timestamp_seconds'), 'probe writes outside_probe_timestamp_seconds');
  assert.ok(helper.includes('orbit_app_domains_entry_cert_not_after_seconds'), 'allowlist writes cert_not_after_seconds');
  assert.ok(helper.includes('orbit_app_domains_entry_allowlist_last_sync_timestamp_seconds'), 'allowlist writes allowlist_last_sync_timestamp_seconds');

  assert.match(read('deploy/monitoring/prometheus.yml'), /- job_name: app-domains-entry\n\s+file_sd_configs:\n\s+- files: \[\/etc\/prometheus\/targets\/app-domains-entry\/\*\.yml\]/);
  for (const script of ['scripts/install-server.sh', '.claude/skills/upgrade/upgrade.sh', '.agents/skills/upgrade/scripts/upgrade.sh', 'deploy/two-stage/deploy-stage.sh']) {
    assert.match(read(script), /mkdir -p [^\n)]*data\/monitoring\/targets\/app-domains-entry/, script);
  }

  const edge = JSON.parse(read('deploy/monitoring/grafana/dashboards/infrastructure/edge.json'));
  const from = edge.panels.findIndex((panel) => panel.type === 'row' && panel.title === 'Bare-domain entry');
  assert.ok(from >= 0, 'no Bare-domain entry row');
  const ids = edge.panels.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'panel ids repeat');
  const queries = edge.panels.slice(from + 1).flatMap((panel) => panel.targets.map((target) => target.expr)).join('\n');
  for (const family of [
    'orbit_app_domains_entry_outside_probe_up',
    'orbit_app_domains_entry_cert_not_after_seconds',
    'orbit_app_domains_entry_allowlist_hosts',
    'caddy_http_requests_total',
    'caddy_http_request_duration_seconds_count',
    'orbit_app_domains_entry_rate_limited_total',
    'caddy_http_response_size_bytes_sum',
    'caddy_http_request_size_bytes_sum',
  ]) assert.match(queries, new RegExp(`\\b${family}\\b`), `no Bare-domain entry panel reads ${family}`);
});
