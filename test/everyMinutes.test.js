const { test } = require('node:test');
const assert = require('node:assert');
const everyMinutes = require('../utils/everyMinutes');

const at = (time) => Date.parse(`2026-12-29T${time}Z`);

test('runs on the clock and stops when asked', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at('10:07:30') });
  const runs = [];
  const stop = everyMinutes(15, () => runs.push(new Date().toISOString().slice(11, 19)));

  t.mock.timers.tick(7 * 60 * 1000);
  assert.deepStrictEqual(runs, []);
  // One slot at a time: the mocked clock jumps to the end of a tick.
  t.mock.timers.tick(30 * 1000);
  t.mock.timers.tick(15 * 60 * 1000);
  assert.deepStrictEqual(runs, ['10:15:00', '10:30:00']);

  stop();
  t.mock.timers.tick(60 * 60 * 1000);
  assert.strictEqual(runs.length, 2);
});
