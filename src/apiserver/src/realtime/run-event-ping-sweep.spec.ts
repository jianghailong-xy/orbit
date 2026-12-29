import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readRunEventPingSweepSwitch, runEventPingSweepOn } from './run-event-ping-sweep';

test('ORBIT_RUN_EVENT_PING_SWEEP: unset, empty or on is on; off is off; anything else is off', () => {
  assert.equal(runEventPingSweepOn({}), true);
  assert.equal(runEventPingSweepOn({ ORBIT_RUN_EVENT_PING_SWEEP: '' }), true);
  assert.equal(runEventPingSweepOn({ ORBIT_RUN_EVENT_PING_SWEEP: '  ' }), true);
  assert.equal(runEventPingSweepOn({ ORBIT_RUN_EVENT_PING_SWEEP: 'on' }), true);
  assert.equal(runEventPingSweepOn({ ORBIT_RUN_EVENT_PING_SWEEP: ' ON ' }), true);
  assert.equal(runEventPingSweepOn({ ORBIT_RUN_EVENT_PING_SWEEP: 'off' }), false);
  assert.equal(runEventPingSweepOn({ ORBIT_RUN_EVENT_PING_SWEEP: ' OFF ' }), false);

  for (const value of ['false', '0', 'no', 'disabled', '"off"', 'of', 'yes']) {
    const reading = readRunEventPingSweepSwitch({ ORBIT_RUN_EVENT_PING_SWEEP: value });
    assert.equal(reading.on, false, value);
    assert.equal(
      reading.problem,
      `ORBIT_RUN_EVENT_PING_SWEEP=${JSON.stringify(value)} is none of on, off: the sweep is off`,
    );
  }
});
