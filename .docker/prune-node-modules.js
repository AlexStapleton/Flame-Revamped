// Shrinks node_modules for the runtime image. Run it as the last step of the
// stage that installs the server's dependencies:
//   node prune-node-modules.js /app
//
// sqlite3 lists the tools that download or compile its binary (tar, node-gyp,
// prebuild-install, node-addon-api) as normal dependencies, so
// `npm ci --omit=dev` installs them. The server never loads them, and they
// were behind 23 of the advisories in the December 2026 review.
const fs = require('fs');
const path = require('path');

// Dependencies that only matter while installing or compiling a package.
const BUILD_ONLY = {
  sqlite3: ['node-addon-api', 'node-gyp', 'prebuild-install', 'tar'],
};
// The only parts of the sqlite3 package used at runtime.
const SQLITE_KEEP = ['package.json', 'LICENSE', 'lib', 'build/Release/node_sqlite3.node'];

const readPkg = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));

// Find an installed dependency the way Node does: from the package's own
// node_modules upwards, no further than the app's root.
const resolveDep = (root, from, name) => {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === root) return null;
  }
};

// Every package folder the app can reach through its production dependencies.
const reachable = (root) => {
  const keep = new Set();
  const visit = (dir) => {
    const pkg = readPkg(dir);
    const skip = (dir !== root && BUILD_ONLY[pkg.name]) || [];
    const names = Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies,
    });
    for (const name of names) {
      if (skip.includes(name)) continue;
      const dep = resolveDep(root, dir, name);
      if (dep) {
        if (!keep.has(dep)) {
          keep.add(dep);
          visit(dep);
        }
      } else if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name]) {
        throw new Error(`${pkg.name} needs ${name}, which is not installed`);
      }
    }
  };
  visit(root);
  return keep;
};

// Package folders directly inside a node_modules folder, scoped ones included.
const packagesIn = (nodeModules) => {
  if (!fs.existsSync(nodeModules)) return [];
  return fs
    .readdirSync(nodeModules, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .flatMap((e) => {
      const dir = path.join(nodeModules, e.name);
      return e.name.startsWith('@')
        ? fs.readdirSync(dir).map((name) => path.join(dir, name))
        : [dir];
    });
};

const prune = (appRoot) => {
  const root = path.resolve(appRoot);
  const keep = reachable(root);
  const removed = [];

  const sweep = (nodeModules) => {
    for (const dir of packagesIn(nodeModules)) {
      if (keep.has(dir)) {
        sweep(path.join(dir, 'node_modules'));
      } else {
        fs.rmSync(dir, { recursive: true, force: true });
        removed.push(path.relative(path.join(root, 'node_modules'), dir));
      }
    }
  };
  const top = path.join(root, 'node_modules');
  sweep(top);
  // Links to the packages' commands, and npm's own list of what is installed,
  // which is no longer true. Nothing at runtime uses either.
  fs.rmSync(path.join(top, '.bin'), { recursive: true, force: true });
  fs.rmSync(path.join(top, '.package-lock.json'), { force: true });

  // sqlite3's sources and compiler output.
  const sqlite = path.join(top, 'sqlite3');
  if (fs.existsSync(sqlite)) {
    const kept = `${sqlite}.keep`;
    for (const file of SQLITE_KEEP) {
      fs.cpSync(path.join(sqlite, file), path.join(kept, file), { recursive: true });
    }
    fs.rmSync(sqlite, { recursive: true });
    fs.renameSync(kept, sqlite);
  }
  return removed;
};

module.exports = { prune };

if (require.main === module) {
  if (!process.argv[2]) {
    console.error('Usage: node prune-node-modules.js <app folder>');
    process.exit(1);
  }
  const removed = prune(process.argv[2]);
  console.log(`Removed ${removed.length} packages: ${removed.join(', ')}`);
}
