const fs = require('fs');
const path = require('path');
const { readFile } = require('fs/promises');
const checkFileExists = require('../utils/checkFileExists');
const initConfig = require('../utils/init/initConfig');
const writeFileAtomic = require('../utils/writeFileAtomic');

// Runtime source of truth for configuration is `data/config.json`. The `config`
// SQLite table is legacy — it is only read once by the 01_new-config migration to
// seed config.json and is never read or written at runtime. Keep all runtime
// config flowing through this module so there is a single, cached source.
//
// config.json is tiny and read by nearly every request, so we cache the parsed
// object in memory instead of re-reading + re-parsing from disk each time. The
// cache is refreshed when the app writes config (see updateConfig) and dropped
// when the file changes on disk (e.g. an external/volume edit).

const CONFIG_PATH = 'data/config.json';

let cache = null;
// Bumped on every change, so a read that was already under way when the config
// changed doesn't put the old content back in the cache.
let generation = 0;
let watcherStarted = false;

// Watch the folder (not the file: replacing the file would end a watch on it)
// so external edits invalidate the cache. Best-effort: file
// watching can be unreliable on some bind mounts, so failures are non-fatal —
// the worst case is that an external edit isn't picked up until restart.
const startWatcher = () => {
  if (watcherStarted) return;
  watcherStarted = true;
  try {
    const watcher = fs.watch(path.dirname(CONFIG_PATH), (event, name) => {
      if (name === null || name === path.basename(CONFIG_PATH)) {
        loadConfig.clearCache();
      }
    });
    // Cache invalidation only: the watcher must not keep the process alive
    // (the HTTP server does that), or a script or test that reads config never exits.
    watcher.unref();
  } catch {
    watcherStarted = false;
  }
};

const loadConfig = async () => {
  if (cache) {
    // Hand out a shallow copy so callers (e.g. getConfig, which masks the
    // weather key) can't mutate the cached object.
    return { ...cache };
  }

  const configExists = await checkFileExists(CONFIG_PATH);

  if (!configExists) {
    await initConfig();
  }

  startWatcher();

  const readAt = generation;
  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf-8'));
  if (readAt === generation) cache = config;

  return { ...config };
};

// Refresh the cache from a known-good object after the app writes config, so the
// next read doesn't need to hit disk.
loadConfig.setCache = (config) => {
  generation++;
  cache = { ...config };
};

// Drop the cache so the next read re-parses from disk.
loadConfig.clearCache = () => {
  generation++;
  cache = null;
};

// Change the config: `change` gets the current config and returns the new one,
// which is saved and returned. Changes run one at a time. Before, two saves at
// the same moment both started from the old config and the second one undid the
// first.
let updates = Promise.resolve();
loadConfig.update = (change) => {
  const run = updates.then(async () => {
    const next = change(await loadConfig());
    await writeFileAtomic(CONFIG_PATH, JSON.stringify(next));
    loadConfig.setCache(next);
    return next;
  });
  updates = run.catch(() => {});
  return run;
};

module.exports = loadConfig;
