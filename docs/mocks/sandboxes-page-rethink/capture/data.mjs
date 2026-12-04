// Sample Settings → Sandboxes data shaped like the owner's 2026-12-04 screenshot (sample titles; the repo is public).
export const NOW = '2026-12-04T05:00:00.000Z';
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
const HOURS = [0.68, 0, 1.22, 0.08, 2.56, 0.01, 1.25, 0.54, 0.33, 0.26, 0.01, 0.24, 0.04];
const shares = SANDBOXES.map((s, i) => ({ sandboxId: s.id, coreHours: HOURS[i] })).filter((s) => s.coreHours > 0).sort((a, b) => b.coreHours - a.coreHours);
export const USAGE = {
  asOf: NOW,
  months: [
    { month: '2026-12', coreHours: 7.23, sandboxes: shares },
    { month: '2026-11', coreHours: 5.8, sandboxes: [{ sandboxId: SANDBOXES[14].id, coreHours: 4.1 }, { sandboxId: SANDBOXES[13].id, coreHours: 1.7 }] },
  ],
  sandboxes: [...shares, { sandboxId: SANDBOXES[14].id, coreHours: 4.1 }, { sandboxId: SANDBOXES[13].id, coreHours: 1.7 }],
};
export const HISTORY = (sid) => {
  const s = SANDBOXES.find((r) => r.id === sid);
  const ev = [{ id: 'e1', kind: 'CREATED', at: s.createdAt, stopReason: null, purgeReason: null, sessionId: s.runsForSessionId, sessionTitle: s.runsForSessionTitle, detail: null }];
  if (s.state === 'FAILED') ev.push({ id: 'e2', kind: 'FAILED', at: s.createdAt, stopReason: null, purgeReason: null, sessionId: null, sessionTitle: null, detail: s.failure });
  if (s.state === 'STOPPED') ev.push({ id: 'e2', kind: 'STOPPED', at: at(19), stopReason: s.stopReason, purgeReason: null, sessionId: null, sessionTitle: null, detail: null });
  return ev;
};
