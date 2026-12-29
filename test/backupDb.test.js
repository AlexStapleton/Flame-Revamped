const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Sequelize } = require('sequelize');
const backupDB = require('../db/utils/backupDb');
const { slugify } = require('../db/utils/slugify');

const open = (storage) =>
  new Sequelize({ dialect: 'sqlite', storage, logging: false });

const setup = async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flame-backup-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = open(dbPath);
  await db.query('PRAGMA journal_mode = WAL;');
  await db.query('CREATE TABLE t (v TEXT);');
  await db.query("INSERT INTO t VALUES ('recent');");
  t.after(async () => {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const backupDir = path.join(dir, 'db_backups');
  return { db, dbPath, backupDir, dest: path.join(backupDir, slugify()) };
};

test('the backup includes changes that are still in the write-ahead log', async (t) => {
  const { db, dbPath, backupDir, dest } = await setup(t);
  // Precondition: the row is not in db.sqlite itself yet.
  assert.ok(fs.statSync(`${dbPath}-wal`).size > 0);

  await backupDB(db, { dbPath, backupDir });

  const copy = open(dest);
  const [rows] = await copy.query('SELECT v FROM t;');
  await copy.close();
  assert.deepStrictEqual(rows, [{ v: 'recent' }]);
});

test('an existing backup is kept, and a leftover partial one is replaced', async (t) => {
  const { db, dbPath, backupDir, dest } = await setup(t);
  fs.mkdirSync(backupDir);
  fs.writeFileSync(`${dest}.tmp`, 'partial');
  await backupDB(db, { dbPath, backupDir });
  assert.deepStrictEqual(fs.readdirSync(backupDir), [slugify()]);

  fs.writeFileSync(dest, 'first');
  await backupDB(db, { dbPath, backupDir });
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'first');
});
