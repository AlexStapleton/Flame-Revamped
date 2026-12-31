// Works out what release.yml should publish:
//   node .github/scripts/release-info.js <notes file>
// Prints version=X.Y.Z and writes that version's CHANGELOG.md section to the
// notes file. Fails when the version numbers disagree or the changelog has no
// section for it, so a half-prepared release never gets as far as an approval.
const fs = require('fs');
const path = require('path');

const releaseInfo = ({ serverVersion, clientVersion, changelog, repoUrl }) => {
  // Only plain versions: a pre-release must not become the `latest` image.
  if (!/^\d+\.\d+\.\d+$/.test(serverVersion)) {
    throw new Error(`"${serverVersion}" is not a version like 2.1.1`);
  }
  if (clientVersion !== serverVersion) {
    throw new Error(
      `package.json is ${serverVersion} but client/package.json is ${clientVersion}`
    );
  }

  // The first match is this project's: some old upstream versions reuse numbers.
  const lines = changelog.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`### v${serverVersion} (`));
  if (start === -1) {
    throw new Error(`CHANGELOG.md has no "### v${serverVersion} (date)" section`);
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('### '));
  const notes = (end === -1 ? rest : rest.slice(0, end))
    .join('\n')
    .trim()
    // Links to files in the repo don't resolve on the release page.
    .replace(/\]\((?!https?:|#)([^)]+)\)/g, `](${repoUrl}/blob/v${serverVersion}/$1)`);
  if (!notes) throw new Error(`The v${serverVersion} section in CHANGELOG.md is empty`);

  return { version: serverVersion, notes };
};

module.exports = releaseInfo;

if (require.main === module) {
  const root = path.join(__dirname, '../..');
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const { version, notes } = releaseInfo({
    serverVersion: JSON.parse(read('package.json')).version,
    clientVersion: JSON.parse(read('client/package.json')).version,
    changelog: read('CHANGELOG.md'),
    repoUrl: `https://github.com/${process.env.GITHUB_REPOSITORY || 'AlexStapleton/Flame-Revamped'}`,
  });
  if (process.argv[2]) fs.writeFileSync(process.argv[2], `${notes}\n`);
  console.log(`version=${version}`);
}
