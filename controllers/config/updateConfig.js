const asyncWrapper = require('../../middleware/asyncWrapper');
const loadConfig = require('../../utils/loadConfig');

// Keep only the keys from `body` that already exist in `existingConfig`, so a
// request can't inject arbitrary keys to pollute config.json. Pure + testable.
const pickKnownKeys = (existingConfig, body) => {
  const updates = {};
  for (const key of Object.keys(body || {})) {
    if (Object.prototype.hasOwnProperty.call(existingConfig, key)) {
      updates[key] = body[key];
    }
  }
  return updates;
};

// @desc      Update config
// @route     PUT /api/config/
// @access    Public
const updateConfig = asyncWrapper(async (req, res, next) => {
  const newConfig = await loadConfig.update((existingConfig) => ({
    ...existingConfig,
    ...pickKnownKeys(existingConfig, req.body),
  }));

  // Weather is not fetched here: Weather settings calls GET /api/weather/update
  // after saving, which fetches once and pushes the result to open dashboards.

  res.status(200).send({
    success: true,
    data: newConfig,
  });
});

updateConfig.pickKnownKeys = pickKnownKeys;
module.exports = updateConfig;
