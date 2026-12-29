const { writeFile, rename, stat, unlink } = require('fs/promises');

// Write to a temporary file next to `path`, then rename it into place, so a
// reader (or a crash halfway) never sees a partly written file. Keeps the
// existing file's permissions. A file that can't be replaced, such as one
// bind-mounted on its own, is written in place instead.
const writeFileAtomic = async (path, data) => {
  const tmp = `${path}.tmp`;
  const mode = await stat(path).then((s) => s.mode & 0o777, () => 0o644);
  try {
    await writeFile(tmp, data, { mode, flush: true });
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    if (!['EBUSY', 'EPERM', 'EACCES', 'EXDEV'].includes(err.code)) throw err;
    await writeFile(path, data);
  }
};

module.exports = writeFileAtomic;
