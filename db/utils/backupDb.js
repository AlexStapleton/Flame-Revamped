const fs = require('fs');
const { slugify } = require('./slugify');
const Logger = require('../../utils/Logger');
const logger = new Logger();

const DB_PATH = 'data/db.sqlite';
const BACKUP_DIR = 'data/db_backups';

// Copy the database once per Flame version, before its migrations run.
// VACUUM INTO writes a complete copy, including changes that are still in
// db.sqlite-wal. Copying db.sqlite alone silently missed those.
const backupDB = async (
  sequelize,
  { dbPath = DB_PATH, backupDir = BACKUP_DIR } = {}
) => {
  fs.mkdirSync(backupDir, { recursive: true });
  const destPath = `${backupDir}/${slugify()}`;
  if (fs.existsSync(destPath)) return;

  // Written under a temporary name, so an interrupted copy isn't mistaken for
  // a finished backup on the next start.
  const tmpPath = `${destPath}.tmp`;
  fs.rmSync(tmpPath, { force: true });
  try {
    await sequelize.query(`VACUUM INTO ${sequelize.escape(tmpPath)}`);
  } catch (err) {
    logger.log(
      `Database backup with VACUUM INTO failed (${err.message}); copying the file instead`,
      'WARN'
    );
    fs.rmSync(tmpPath, { force: true });
    fs.copyFileSync(dbPath, tmpPath);
  }
  fs.renameSync(tmpPath, destPath);
};

module.exports = backupDB;
