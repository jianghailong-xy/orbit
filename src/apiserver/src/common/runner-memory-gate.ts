import { Prisma } from '@prisma/client';

/**
 * A Cloud Runner's turn memory gate, as the session list names it (queuedReason). The managed runner itself decides:
 * it claims nothing while its container has less than one more turn's memory free (runner-go memory_reserve.go,
 * turnMemoryReserveBytes), so the session waits queued and the server, which sees no gate of its own, used to say
 * nothing but "Queued". This reads the same container reading the runner beats every 30 seconds
 * (runner_presence.resources, runner-resources.ts; its memAvailableBytes is runner-go cgroupMemory, the gate's own
 * reading) and names the hold while that reading is below the reserve.
 *
 * Only a managed runner: anywhere else the runner has no such gate. Only a fresh reading (RUNNER_MEMORY_READING_FRESH_MS):
 * an old one says nothing about now. Fail-open on a missing reading, as the runner is.
 */
export const RUNNER_MEMORY_LOW = 'runner_memory_low';

/** runner-go turnMemoryReserveBytes: the memory a managed runner keeps free for one more turn. */
export const RUNNER_TURN_MEMORY_RESERVE_BYTES = 1024 * 1024 * 1024;

/** How old a reading may be and still name the gate: a few of the runner's 30-second beats. */
export const RUNNER_MEMORY_READING_FRESH_MS = 2 * 60_000;

/** True while the managed runner `runner` aliases last reported, recently, less free memory than one more turn needs. */
export function runnerMemoryLowSql(runner: string): Prisma.Sql {
  const r = Prisma.raw(runner);
  return Prisma.sql`(EXISTS (SELECT 1 FROM "managed_runner" mem_gate_m WHERE mem_gate_m."runner_id" = ${r}."id")
    AND EXISTS (
      SELECT 1 FROM "runner_presence" mem_gate_p
       WHERE mem_gate_p."runner_id" = ${r}."id"
         AND jsonb_typeof(mem_gate_p."resources"->'at') = 'number'
         AND jsonb_typeof(mem_gate_p."resources"->'latest'->'memAvailableBytes') = 'number'
         AND (mem_gate_p."resources"->>'at')::float8
             > extract(epoch FROM now()) * 1000 - ${RUNNER_MEMORY_READING_FRESH_MS}::float8
         AND (mem_gate_p."resources"->'latest'->>'memAvailableBytes')::float8 < ${RUNNER_TURN_MEMORY_RESERVE_BYTES}::float8
    ))`;
}
