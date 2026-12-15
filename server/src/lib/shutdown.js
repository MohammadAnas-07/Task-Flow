// Graceful stop for SIGTERM/SIGINT (Render sends SIGTERM on deploy). Deps are injected so tests can drive it.
const createShutdown = ({ server, io, prisma, flushAll, closeQueues, flushReports, logger, exit, timeoutMs = 10000 }) => {
  let running = null;

  return (signal, code = 0) => {
    if (running) return running;
    logger.info({ signal }, 'Shutting down');

    const timer = setTimeout(() => {
      logger.error({ signal }, 'Shutdown timed out; forcing exit');
      exit(1);
    }, timeoutMs);
    if (timer.unref) timer.unref();

    running = (async () => {
      let exitCode = code;
      try {
        server.close(); // stop accepting new HTTP connections
        const saved = await flushAll();
        logger.info({ saved }, 'Flushed pending collaborative edits');
        // io.close() disconnects sockets and closes the (already closing) HTTP server; its error is expected.
        await new Promise((resolve) => io.close(() => resolve()));
        await closeQueues(); // workers finish active jobs (they use Prisma), so before $disconnect
        await prisma.$disconnect();
      } catch (err) {
        logger.error({ err }, 'Shutdown step failed');
        exitCode = 1;
      }
      try {
        await flushReports();
      } catch (err) {
        logger.error({ err }, 'Error report flush failed');
      }
      clearTimeout(timer);
      exit(exitCode);
    })();
    return running;
  };
};

module.exports = { createShutdown };
