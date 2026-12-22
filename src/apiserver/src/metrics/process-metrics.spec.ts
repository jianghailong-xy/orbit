import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { rotateDelayWindows } from '../common/process-metrics';
import { MetricsController } from './metrics.controller';

const SECRET = 'process-metrics-spec-not-a-real-secret';

@Module({
  imports: [JwtModule.register({ secret: SECRET })],
  controllers: [MetricsController],
  providers: [JwtAuthGuard, Reflector],
})
class LiveModule {}

/** The same body from the route's handler; with no database, the gauges read from it are absent. */
const scrape = () => new MetricsController().read();

function value(body: string, series: string): number {
  const line = body.split('\n').find((one) => one.startsWith(`${series} `));
  assert.ok(line, `${series} is not in the exposition:\n${body}`);
  return Number(line.slice(series.length + 1));
}

const MAX = 'orbit_event_loop_delay_max_seconds';

test('GET /api/metrics declares the event-loop and CPU series, with these names, types and labels', async (t) => {
  const app = await NestFactory.create(LiveModule, { logger: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const token = await app.get(JwtService).signAsync({ sub: 'u1', email: 'operator@example.test' });
  const response = await fetch(`${await app.getUrl()}/api/metrics`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  const body = await response.text();
  const ours = body.split('\n').filter((line) => /\borbit_(event_loop|process)_/.test(line));
  assert.deepEqual(ours.filter((line) => line.startsWith('# TYPE ')), [
    '# TYPE orbit_event_loop_delay_p50_seconds gauge',
    '# TYPE orbit_event_loop_delay_p99_seconds gauge',
    '# TYPE orbit_event_loop_delay_max_seconds gauge',
    '# TYPE orbit_event_loop_seconds_total counter',
    '# TYPE orbit_process_cpu_seconds_total counter',
  ]);
  const series = ours.filter((line) => !line.startsWith('#')).map((line) => line.split(' ')[0]);
  assert.deepEqual(series, [
    'orbit_event_loop_delay_p50_seconds',
    'orbit_event_loop_delay_p99_seconds',
    'orbit_event_loop_delay_max_seconds',
    'orbit_event_loop_seconds_total{state="active"}',
    'orbit_event_loop_seconds_total{state="idle"}',
    'orbit_process_cpu_seconds_total{mode="user"}',
    'orbit_process_cpu_seconds_total{mode="system"}',
  ]);
  for (const one of series) assert.ok(Number.isFinite(value(body, one)) && value(body, one) >= 0, one);
});

test('a stall is in every scrape until its window has passed, and in the counters for good', async () => {
  const before = await scrape();
  await sleep(50);
  const until = performance.now() + 300;
  while (performance.now() < until); // the main thread, held
  await sleep(50);

  const first = await scrape();
  assert.ok(value(first, MAX) >= 0.25, `max ${value(first, MAX)}`);
  assert.ok(value(first, 'orbit_event_loop_delay_p50_seconds') < value(first, MAX));
  for (const one of ['orbit_event_loop_seconds_total{state="active"}', 'orbit_process_cpu_seconds_total{mode="user"}']) {
    assert.ok(value(first, one) > value(before, one), one);
  }
  // Another scraper reads the same stall: a scrape empties nothing.
  assert.ok(value(await scrape(), MAX) >= 0.25);
  // The window that becomes the older one was recording too, so a rotation does not lose the stall either.
  rotateDelayWindows();
  assert.ok(value(await scrape(), MAX) >= 0.25);
  // The next one does: what it reads began after the stall.
  rotateDelayWindows();
  assert.ok(value(await scrape(), MAX) < 0.25);
});
