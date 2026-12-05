// Sample Settings → Sandboxes data shaped like the owner's 2026-12-04 screenshot (sample titles; the repo is public).
export const NOW = process.env.SBX_NOW ?? '2026-12-18T09:00:00.000Z';
const at = (h) => new Date(Date.parse(NOW) - h * 3600_000).toISOString();
const later = (h) => new Date(Date.parse(NOW) + h * 3600_000).toISOString();
let n = 0;
// Valid base62 public ids (22 chars, well under 2^128).
const id = () => `1Sbx${String(++n).padStart(4, '0')}a1B2c3D4e5F6g7`.slice(0, 22);
const S1 = '1Ses0001a1B2c3D4e5F6g7', S2 = '1Ses0002a1B2c3D4e5F6g7', S3 = '1Ses0003a1B2c3D4e5F6g7', S4 = '1Ses0004a1B2c3D4e5F6g7';
const IMG = '10.66.0.3:30500/orbit-sandbox', DIG = 'sha256:cb431e6fe6ae0d8a1c97ff13b4a0f6c2bd8e33a1f0e7c5b2a99d1e4f6a7b8c9d';
const base = { imageRef: IMG, imageDigest: DIG, cpuMillis: 2000, memoryMiB: 8192, diskGiB: 10, ttlMinutes: 240, stopsAt: null, stopReason: null,
  purgeAt: null, diskUsedBytes: null, failure: null, seedFailure: null, purgeReason: null, purgedAt: null, purpose: null };
const GB = (g) => String(Math.round(g * 1024 ** 3));
const row = (o) => { const r = { ...base, id: id(), createdBySessionId: o.runsForSessionId ?? null, ...o }; r.publicId = r.id; return r; };

export const SANDBOXES = [
  row({ state: 'RUNNING', purpose: 'Run the claim-mode and schedule-grant pg specs for condition guards', runsForSessionId: S1,
    runsForSessionTitle: 'Task: Condition guards: hold a condition-started run to its diagnostic commands', createdAt: at(0.4), stopsAt: later(3.67), diskUsedBytes: GB(4.1) }),
  row({ state: 'FAILED', purpose: 'Run runner-go, shared, web and apiserver checks for the per-model quota limit change', runsForSessionId: S2,
    runsForSessionTitle: 'Clearer error messages', createdAt: at(0.9), failure: 'PROVISIONING: no room on the cluster for 8 cores right now.' }),
  row({ state: 'RUNNING', purpose: 'Verify the alerts switch merged with main: push pg specs, apiserver unit specs, web tests', runsForSessionId: S3,
    runsForSessionTitle: 'Add notification settings to the Lark integration', createdAt: at(1.6), stopsAt: later(2.4), diskUsedBytes: GB(4.2) }),
  row({ state: 'STOPPED', purpose: 'Settings → Sandboxes walk test', runsForSessionId: S4, runsForSessionTitle: 'Settings → Sandboxes walk',
    createdAt: at(20), stopReason: 'IDLE', purgeAt: later(24 * 29.2), diskUsedBytes: GB(1.3) }),
  row({ state: 'STOPPED', runsForSessionId: S4, runsForSessionTitle: 'Settings → Sandboxes walk', createdAt: at(26), stopReason: 'TTL', purgeAt: later(24 * 28.9), diskUsedBytes: GB(2.7) }),
  row({ state: 'PURGED', purpose: 'Settings walk re-enabled create probe', runsForSessionId: S4, runsForSessionTitle: 'Settings → Sandboxes walk', createdAt: at(22), purgeReason: 'OWNER', purgedAt: at(21) }),
  row({ state: 'PURGED', runsForSessionId: S1, runsForSessionTitle: 'Task: Condition guards: hold a condition-started run to its diagnostic commands', createdAt: at(30), purgeReason: 'AGENT', purgedAt: at(28) }),
  row({ state: 'PURGED', runsForSessionId: S2, runsForSessionTitle: 'Clearer error messages', createdAt: at(34), purgeReason: 'AGENT', purgedAt: at(31) }),
  row({ state: 'PURGED', runsForSessionId: null, runsForSessionTitle: null, createdAt: at(40), purgeReason: 'OWNER', purgedAt: at(38) }),
  row({ state: 'PURGED', runsForSessionId: S3, runsForSessionTitle: 'Add notification settings to the Lark integration', createdAt: at(46), purgeReason: 'AGENT', purgedAt: at(44) }),
  row({ state: 'PURGED', imageRef: 'postgres:17', imageDigest: null, runsForSessionId: S3, runsForSessionTitle: 'Add notification settings to the Lark integration', createdAt: at(50), purgeReason: 'AGENT', purgedAt: at(49) }),
  row({ state: 'PURGED', runsForSessionId: S2, runsForSessionTitle: 'Clearer error messages', createdAt: at(60), purgeReason: 'RECYCLED', purgedAt: at(52) }),
  row({ state: 'PURGED', runsForSessionId: S2, runsForSessionTitle: 'Clearer error messages', createdAt: at(70), purgeReason: 'AGENT', purgedAt: at(66) }),
  row({ state: 'PURGED', purpose: 'Run the web suite for the drive move', runsForSessionId: S3, runsForSessionTitle: 'Add notification settings to the Lark integration', createdAt: at(24 * 12), purgeReason: 'EXPIRED', purgedAt: at(30) }),
  row({ state: 'PURGED', purpose: 'Load-test the gateway with 200 sessions', runsForSessionId: S1, runsForSessionTitle: 'Task: Condition guards: hold a condition-started run to its diagnostic commands', createdAt: at(24 * 16), purgeReason: 'OWNER', purgedAt: at(24 * 9) }),
];

// Shares this month, and days that add up to them; last month by day for the running-total variant.
const today = new Date(NOW).getUTCDate();
const month = NOW.slice(0, 7);
const scale = today / 4;
const HOURS = [0.68, 0, 1.22, 0.08, 2.56, 0.01, 1.25, 0.54, 0.33, 0.26, 0.01, 0.24, 0.04, 0, 0].map((h) => Math.round(h * scale * 100) / 100);
const shares = SANDBOXES.map((s, i) => ({ sandboxId: s.id, coreHours: HOURS[i] })).filter((s) => s.coreHours > 0).sort((a, b) => b.coreHours - a.coreHours);
const total = Math.round(shares.reduce((a, b) => a + b.coreHours, 0) * 100) / 100;
const SHAPE = [1.1, 0.4, 2.6, 1.4, 0.2, 0, 0.9, 3.8, 2.2, 1.6, 0.3, 0.1, 1.2, 4.4, 2.9, 1.0, 0.6, 1.7, 0.8, 0.2, 0.1, 2.0, 1.3, 0.5, 0.9, 0.4, 1.1, 0.3, 0.6, 0.2, 0.1];
const weights = SHAPE.slice(0, today);
weights[today - 1] = 0.55; // today, 09:00 UTC: part of a day
const wsum = weights.reduce((a, b) => a + b, 0);
const pad = (d) => String(d).padStart(2, '0');
let left = total;
const thisDays = weights.map((w, i) => {
  const v = i === today - 1 ? Math.round(left * 100) / 100 : Math.round((total * w / wsum) * 100) / 100;
  left -= v;
  return { day: `${month}-${pad(i + 1)}`, coreHours: Math.max(0, v), sandboxes: v > 0 ? 1 + ((i * 7) % 4) : 0 };
}).filter((d) => d.coreHours > 0);
const LAST = [0.6, 1.2, 0.2, 0, 0.3, 2.4, 1.8, 0.7, 0.4, 0.1, 1.9, 2.6, 1.1, 0.8, 0.3, 0.2, 1.4, 1.0, 2.2, 3.1, 0.9, 0.4, 0.2, 1.6, 2.0, 1.2, 0.6, 3.4, 2.1, 0.7];
const lastDays = LAST.map((v, i) => ({ day: `2026-11-${pad(i + 1)}`, coreHours: v, sandboxes: v > 0 ? 1 + ((i * 5) % 3) : 0 })).filter((d) => d.coreHours > 0);
const lastTotal = Math.round(LAST.reduce((a, b) => a + b, 0) * 100) / 100;
const last = [{ sandboxId: SANDBOXES[14].id, coreHours: Math.round(lastTotal * 0.62 * 100) / 100 }, { sandboxId: SANDBOXES[13].id, coreHours: Math.round(lastTotal * 0.38 * 100) / 100 }];
export const USAGE = {
  asOf: NOW,
  months: [
    { month, coreHours: total, sandboxes: shares },
    { month: '2026-11', coreHours: lastTotal, sandboxes: last },
    { month: '2026-10', coreHours: 12.4, sandboxes: [{ sandboxId: SANDBOXES[14].id, coreHours: 12.4 }] },
  ],
  sandboxes: [...shares, ...last],
  days: [...lastDays, ...thisDays],
};
export const HISTORY = (sid) => {
  const s = SANDBOXES.find((r) => r.id === sid);
  const ev = [{ id: 'e1', kind: 'CREATED', at: s.createdAt, stopReason: null, purgeReason: null, sessionId: s.runsForSessionId, sessionTitle: s.runsForSessionTitle, detail: null }];
  if (s.state === 'FAILED') ev.push({ id: 'e2', kind: 'FAILED', at: s.createdAt, stopReason: null, purgeReason: null, sessionId: null, sessionTitle: null, detail: s.failure });
  if (s.state === 'STOPPED') ev.push({ id: 'e2', kind: 'STOPPED', at: at(19), stopReason: s.stopReason, purgeReason: null, sessionId: null, sessionTitle: null, detail: null });
  return ev;
};
// A sandbox still on its way to running (pending): no core-hours yet.
SANDBOXES.push(row({ state: 'STARTING', purpose: 'Run the wiki pg specs for the space import', runsForSessionId: S2, runsForSessionTitle: 'Clearer error messages', createdAt: at(0.02) }));
