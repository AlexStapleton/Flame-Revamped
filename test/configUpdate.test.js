const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const loadConfig = require('../utils/loadConfig');
const writeFileAtomic = require('../utils/writeFileAtomic');

// config.json is found relative to the working directory, so run in a temp one.
const cwd = process.cwd();
let dir;
const onDisk = () => JSON.parse(fs.readFileSync('data/config.json', 'utf8'));

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flame-config-'));
  fs.mkdirSync(path.join(dir, 'data'));
  process.chdir(dir);
});

after(() => {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  fs.writeFileSync('data/config.json', JSON.stringify({ a: 0, b: 0 }));
  loadConfig.clearCache();
});

test('two changes at the same moment are both kept', async () => {
  await Promise.all([
    loadConfig.update((c) => ({ ...c, a: 1 })),
    loadConfig.update((c) => ({ ...c, b: 2 })),
  ]);
  assert.deepStrictEqual(onDisk(), { a: 1, b: 2 });
  assert.deepStrictEqual(await loadConfig(), { a: 1, b: 2 });
});

test('a change that throws rejects, and does not block later ones', async () => {
  await assert.rejects(
    loadConfig.update(() => {
      throw new Error('no');
    }),
    /no/
  );
  await loadConfig.update((c) => ({ ...c, a: 3 }));
  assert.strictEqual(onDisk().a, 3);
});

test('an external edit is picked up, also after the file has been replaced', async () => {
  await loadConfig.update((c) => ({ ...c, a: 4 })); // replaces the file
  fs.writeFileSync('data/config.json', JSON.stringify({ a: 5 }));
  const deadline = Date.now() + 3000;
  while ((await loadConfig()).a !== 5 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual((await loadConfig()).a, 5);
});

test('writeFileAtomic keeps permissions and leaves no temporary file', async () => {
  fs.chmodSync('data/config.json', 0o600);
  await writeFileAtomic('data/config.json', '{}');
  assert.strictEqual(fs.statSync('data/config.json').mode & 0o777, 0o600);
  assert.deepStrictEqual(fs.readdirSync('data'), ['config.json']);
});
