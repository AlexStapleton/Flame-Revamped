const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const createShutdown = require('../utils/shutdown');

const listen = async (handler) => {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
};

test('closes the database once, then exits, even with a request that never ends', async () => {
  const server = await listen(() => {}); // never answers
  const pending = fetch(`http://127.0.0.1:${server.address().port}/`).catch(() => 'cut off');
  await new Promise((r) => server.once('request', r));

  const calls = [];
  const shutdown = createShutdown({
    server,
    closeDb: async () => calls.push('db'),
    exit: (code) => calls.push(`exit ${code}`),
    graceMs: 50,
  });
  await Promise.all([shutdown('SIGTERM'), shutdown('SIGTERM')]);

  assert.deepStrictEqual(calls, ['db', 'exit 0']);
  assert.strictEqual(await pending, 'cut off');
});

test('still exits when closing the database fails', async () => {
  const server = await listen(() => {});
  const codes = [];
  await createShutdown({
    server,
    closeDb: async () => {
      throw new Error('busy');
    },
    exit: (code) => codes.push(code),
  })('SIGINT');
  assert.deepStrictEqual(codes, [0]);
});
