const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prune } = require('../.docker/prune-node-modules');

const setup = (t, packages) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flame-prune-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [dir, pkg] of Object.entries(packages)) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(pkg));
  }
  return root;
};
const has = (root, p) => fs.existsSync(path.join(root, 'node_modules', p));

test('removes only what nothing but the sqlite3 build needs', (t) => {
  const root = setup(t, {
    '.': { name: 'app', dependencies: { sqlite3: '1', '@k8s/client': '1' } },
    'node_modules/sqlite3': {
      name: 'sqlite3',
      dependencies: { bindings: '1', tar: '1' },
      optionalDependencies: { 'node-gyp': '1' },
    },
    'node_modules/bindings': { name: 'bindings' },
    'node_modules/tar': { name: 'tar', dependencies: { yallist: '1' } },
    'node_modules/yallist': { name: 'yallist' },
    'node_modules/node-gyp': { name: 'node-gyp', dependencies: { undici: '1' } },
    // Shared with a package that is needed: stays, nested copy included.
    'node_modules/undici': { name: 'undici' },
    'node_modules/@k8s/client': { name: '@k8s/client', dependencies: { undici: '2', ws: '1' } },
    'node_modules/@k8s/client/node_modules/undici': { name: 'undici' },
    'node_modules/ws': { name: 'ws', peerDependencies: { bufferutil: '1' } },
  });
  const sqlite = path.join(root, 'node_modules/sqlite3');
  fs.mkdirSync(path.join(sqlite, 'build/Release/obj'), { recursive: true });
  fs.mkdirSync(path.join(sqlite, 'lib'));
  fs.mkdirSync(path.join(sqlite, 'deps'));
  for (const f of ['LICENSE', 'lib/sqlite3.js', 'deps/x.tar.gz', 'build/Release/obj/a.o', 'build/Release/node_sqlite3.node']) {
    fs.writeFileSync(path.join(sqlite, f), 'x');
  }

  const removed = prune(root).sort();

  assert.deepStrictEqual(removed, ['node-gyp', 'tar', 'undici', 'yallist']);
  for (const p of ['bindings', 'ws', '@k8s/client/node_modules/undici', 'sqlite3/lib/sqlite3.js', 'sqlite3/build/Release/node_sqlite3.node']) {
    assert.ok(has(root, p), `${p} should be kept`);
  }
  assert.ok(!has(root, 'sqlite3/deps'));
  assert.ok(!has(root, 'sqlite3/build/Release/obj'));
});

test('refuses to run on an incomplete install', (t) => {
  const root = setup(t, { '.': { name: 'app', dependencies: { express: '5' } } });
  assert.throws(() => prune(root), /needs express, which is not installed/);
});
