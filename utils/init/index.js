const initConfig = require('./initConfig');
const initFiles = require('./initFiles');
const normalizeTheme = require('./normalizeTheme');

const initApp = async () => {
  await initFiles();
  await initConfig();
  await normalizeTheme();
};

module.exports = initApp;
