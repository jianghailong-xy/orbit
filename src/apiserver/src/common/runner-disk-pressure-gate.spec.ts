import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_DISK_PRESSURE_HOLD_PERCENT,
  DEFAULT_DISK_PRESSURE_MAX_HOLD_MINUTES,
  DEFAULT_DISK_PRESSURE_RELEASE_PERCENT,
  diskPressureGateConfig,
} from './runner-disk-pressure-gate';

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('diskPressureGateConfig defaults to observation mode (holds nothing) when ORBIT_DISK_PRESSURE_HOLD_PERCENT is unset', () => {
  withEnv(
    {
      ORBIT_DISK_PRESSURE_HOLD_PERCENT: undefined,
      ORBIT_DISK_PRESSURE_RELEASE_PERCENT: undefined,
      ORBIT_DISK_PRESSURE_MAX_HOLD_MINUTES: undefined,
    },
    () => {
      assert.deepEqual(diskPressureGateConfig(), {
        enabled: false,
        holdPercent: 101,
        releasePercent: 101,
        maxHoldMs: DEFAULT_DISK_PRESSURE_MAX_HOLD_MINUTES * 60_000,
      });
    },
  );
});

test('diskPressureGateConfig enables 60/40/15 via on/true/60, accepts custom thresholds, and stays off on 0/off/false', () => {
  for (const on of ['on', 'true', 'default', ' ON ', '60']) {
    withEnv(
      {
        ORBIT_DISK_PRESSURE_HOLD_PERCENT: on,
        ORBIT_DISK_PRESSURE_RELEASE_PERCENT: undefined,
        ORBIT_DISK_PRESSURE_MAX_HOLD_MINUTES: undefined,
      },
      () => {
        assert.deepEqual(diskPressureGateConfig(), {
          enabled: true,
          holdPercent: DEFAULT_DISK_PRESSURE_HOLD_PERCENT,
          releasePercent: DEFAULT_DISK_PRESSURE_RELEASE_PERCENT,
          maxHoldMs: DEFAULT_DISK_PRESSURE_MAX_HOLD_MINUTES * 60_000,
        });
      },
    );
  }

  for (const off of ['', '0', 'off', 'false', ' OFF ', '-5', '150', 'garbage']) {
    withEnv({ ORBIT_DISK_PRESSURE_HOLD_PERCENT: off }, () => {
      const cfg = diskPressureGateConfig();
      assert.equal(cfg.enabled, false);
      assert.equal(cfg.holdPercent, 101);
      assert.equal(cfg.releasePercent, 101);
    });
  }

  withEnv(
    {
      ORBIT_DISK_PRESSURE_HOLD_PERCENT: '75',
      ORBIT_DISK_PRESSURE_RELEASE_PERCENT: '50',
      ORBIT_DISK_PRESSURE_MAX_HOLD_MINUTES: '10',
    },
    () => {
      assert.deepEqual(diskPressureGateConfig(), {
        enabled: true,
        holdPercent: 75,
        releasePercent: 50,
        maxHoldMs: 10 * 60_000,
      });
    },
  );

  // Release above hold clamps to holdPercent; invalid maxHold falls back to 15 minutes.
  withEnv(
    {
      ORBIT_DISK_PRESSURE_HOLD_PERCENT: '30',
      ORBIT_DISK_PRESSURE_RELEASE_PERCENT: '55',
      ORBIT_DISK_PRESSURE_MAX_HOLD_MINUTES: '-5',
    },
    () => {
      assert.deepEqual(diskPressureGateConfig(), {
        enabled: true,
        holdPercent: 30,
        releasePercent: 30,
        maxHoldMs: 15 * 60_000,
      });
    },
  );
});
