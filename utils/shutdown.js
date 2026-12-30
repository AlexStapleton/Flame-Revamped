const Logger = require('./Logger');
const logger = new Logger();

// Builds the SIGTERM/SIGINT handler. Without one, `docker stop` waits 10 s and
// then kills the container (Node ignores SIGTERM as PID 1), which also leaves
// recent changes in db.sqlite-wal instead of db.sqlite.
// `closeDb` always runs before exit; a second signal is ignored.
const createShutdown = ({
  server,
  closeDb,
  exit = process.exit,
  graceMs = 3000,
}) => {
  let started = false;

  return async (signal) => {
    if (started) return;
    started = true;
    logger.log(`${signal} received, shutting down`);

    // Let requests in progress finish, but don't wait for keep-alive or
    // WebSocket connections.
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        server.closeAllConnections();
        resolve();
      }, graceMs);
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });

    try {
      await closeDb();
    } catch (err) {
      logger.log(`Closing the database failed: ${err.message}`, 'ERROR');
    }
    exit(0);
  };
};

module.exports = createShutdown;
