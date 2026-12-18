import { Prisma } from '@prisma/client';
import {
  runnerActiveTurns,
  runnerBackgroundHeldSessions,
  runnerSubagentSlots,
} from './session-tree-sql';

/**
 * Hold new, never-run sessions while a machine's disk is saturated (Linux PSI I/O `full avg60` over the hold
 * threshold), releasing once pressure drops below the release threshold or after the max hold duration.
 *
 * Only a session's first run (`started_at IS NULL`) and not one whose owner pressed Start anyway
 * (`disk_floor_waived_at IS NULL`): follow-up messages never wait here so running work can keep going.
 * Never hold on an otherwise idle machine (nothing else active or holding a slot on the runner).
 * Fail-open when no fresh reading is present (e.g. macOS, or a heartbeat older than RUNNER_DISK_PRESSURE_READING_FRESH_MS).
 */
export const RUNNER_DISK_BUSY = 'runner_disk_busy';

export const DEFAULT_DISK_PRESSURE_HOLD_PERCENT = 60;
export const DEFAULT_DISK_PRESSURE_RELEASE_PERCENT = 40;
export const DEFAULT_DISK_PRESSURE_MAX_HOLD_MINUTES = 15;
export const RUNNER_DISK_PRESSURE_READING_FRESH_MS = 2 * 60_000;

export interface DiskPressureGateConfig {
  enabled: boolean;
  holdPercent: number;
  releasePercent: number;
  maxHoldMs: number;
}

export function diskPressureGateConfig(): DiskPressureGateConfig {
  const rawMaxMins = Number(process.env.ORBIT_DISK_PRESSURE_MAX_HOLD_MINUTES);
  const maxMins =
    Number.isFinite(rawMaxMins) && rawMaxMins > 0 ? rawMaxMins : DEFAULT_DISK_PRESSURE_MAX_HOLD_MINUTES;
  const maxHoldMs = Math.round(maxMins * 60_000);

  const rawHold = process.env.ORBIT_DISK_PRESSURE_HOLD_PERCENT?.trim().toLowerCase();
  if (!rawHold || rawHold === '0' || rawHold === 'off' || rawHold === 'false') {
    // Observation mode is the shipped default until thresholds are set from a week of readings.
    // Keep prepared SQL shape identical while ensuring PSI in [0, 100] never triggers.
    return { enabled: false, holdPercent: 101, releasePercent: 101, maxHoldMs };
  }

  let holdPercent: number;
  if (rawHold === 'on' || rawHold === 'true' || rawHold === 'default') {
    holdPercent = DEFAULT_DISK_PRESSURE_HOLD_PERCENT;
  } else {
    const parsedHold = Number(rawHold);
    if (!Number.isFinite(parsedHold) || parsedHold <= 0 || parsedHold > 100) {
      return { enabled: false, holdPercent: 101, releasePercent: 101, maxHoldMs };
    }
    holdPercent = parsedHold;
  }

  const rawRelease = process.env.ORBIT_DISK_PRESSURE_RELEASE_PERCENT?.trim();
  const parsedRelease = rawRelease !== undefined && rawRelease !== '' ? Number(rawRelease) : Number.NaN;
  const releasePercent =
    Number.isFinite(parsedRelease) && parsedRelease >= 0 && parsedRelease <= holdPercent
      ? parsedRelease
      : Math.min(DEFAULT_DISK_PRESSURE_RELEASE_PERCENT, holdPercent);

  return { enabled: true, holdPercent, releasePercent, maxHoldMs };
}

/** True while `runnerIdSql` has a fresh PSI reading above the hold threshold (or still within the hysteresis band). */
export function runnerDiskPressureSaturatedSql(runnerIdSql: Prisma.Sql): Prisma.Sql {
  const { holdPercent, releasePercent } = diskPressureGateConfig();
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "runner_presence" disk_pressure_p
     WHERE disk_pressure_p."runner_id" = ${runnerIdSql}
       AND CASE
         WHEN jsonb_typeof(disk_pressure_p."resources"->'at') = 'number'
           AND jsonb_typeof(disk_pressure_p."resources"->'latest'->'ioPressureFullAvg60') = 'number'
         THEN (disk_pressure_p."resources"->>'at')::float8
              > extract(epoch FROM now()) * 1000 - ${RUNNER_DISK_PRESSURE_READING_FRESH_MS}::float8
          AND (
            (disk_pressure_p."resources"->'latest'->>'ioPressureFullAvg60')::float8 > ${holdPercent}::float8
            OR (
              (disk_pressure_p."resources"->>'diskPressureHeld') = 'true'
              AND (disk_pressure_p."resources"->'latest'->>'ioPressureFullAvg60')::float8 >= ${releasePercent}::float8
            )
          )
         ELSE false
       END
  )`;
}

/** True while the session `alias` names has never run, was not waived, has waited under maxHoldMs, and its busy runner's disk is saturated. */
export function sessionDiskPressureHoldSql(alias: string): Prisma.Sql {
  const s = Prisma.raw(alias);
  const { maxHoldMs } = diskPressureGateConfig();
  return Prisma.sql`(${s}."started_at" IS NULL
    AND ${s}."disk_floor_waived_at" IS NULL
    AND ${s}."assigned_runner_id" IS NOT NULL
    AND COALESCE(${s}."last_turn_at", ${s}."created_at")
        > (now() AT TIME ZONE 'UTC') - (${maxHoldMs} * interval '1 millisecond')
    AND (${runnerActiveTurns(Prisma.sql`${s}."assigned_runner_id"`, Prisma.sql`${s}."id"`)}
         + ${runnerBackgroundHeldSessions(Prisma.sql`${s}."assigned_runner_id"`, Prisma.sql`${s}."id"`)}
         + ${runnerSubagentSlots(Prisma.sql`${s}."assigned_runner_id"`)}) > 0
    AND ${runnerDiskPressureSaturatedSql(Prisma.sql`${s}."assigned_runner_id"`)})`;
}
