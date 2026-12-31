const { test } = require('node:test');
const assert = require('node:assert');
const releaseInfo = require('../.github/scripts/release-info');

const changelog = [
  '### v2.1.1 (2026-12-30)',
  'Security release. See [docs](docs/X.md) and [site](https://example.com).',
  '',
  '### v2.1.0 (2026-11-07)',
  'Older.',
  '',
  '### v2.1.1 (2021-12-02)',
  'Upstream.',
].join('\n');
const base = {
  serverVersion: '2.1.1',
  clientVersion: '2.1.1',
  changelog,
  repoUrl: 'https://github.com/o/r',
};

test("returns the version's own changelog section with working links", () => {
  assert.deepStrictEqual(releaseInfo(base), {
    version: '2.1.1',
    notes:
      'Security release. See [docs](https://github.com/o/r/blob/v2.1.1/docs/X.md) and [site](https://example.com).',
  });
});

test('refuses a release that is not fully prepared', () => {
  const bad = (change) => () => releaseInfo({ ...base, ...change });
  assert.throws(bad({ clientVersion: '2.1.0' }), /client\/package\.json is 2\.1\.0/);
  assert.throws(bad({ serverVersion: '3.0.0', clientVersion: '3.0.0' }), /no "### v3\.0\.0/);
  assert.throws(bad({ changelog: '### v2.1.1 (x)\n\n### v2.1.0 (y)' }), /is empty/);
  for (const v of ['2.1.1-rc1', '2.1', '1.0.0\nnew=true', undefined]) {
    assert.throws(bad({ serverVersion: v, clientVersion: v }), /is not a version/);
  }
});
