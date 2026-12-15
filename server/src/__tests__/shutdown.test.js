const { createShutdown } = require('../lib/shutdown');

const makeDeps = (overrides = {}) => {
  const calls = [];
  const deps = {
    server: { close: jest.fn(() => calls.push('server.close')) },
    io: { close: jest.fn((cb) => { calls.push('io.close'); cb(); }) },
    prisma: { $disconnect: jest.fn(async () => calls.push('prisma.$disconnect')) },
    flushAll: jest.fn(async () => { calls.push('flushAll'); return 2; }),
    closeQueues: jest.fn(async () => calls.push('closeQueues')),
    flushReports: jest.fn(async () => calls.push('flushReports')),
    logger: { info: jest.fn(), error: jest.fn() },
    exit: jest.fn((code) => calls.push(`exit:${code}`)),
    timeoutMs: 10000,
    ...overrides,
  };
  return { deps, calls };
};

describe('graceful shutdown', () => {
  afterEach(() => jest.useRealTimers());

  it('stops HTTP, flushes Yjs, closes sockets, closes queues, disconnects Prisma, then exits 0 in that order', async () => {
    const { deps, calls } = makeDeps();
    await createShutdown(deps)('SIGTERM');
    expect(calls).toEqual(['server.close', 'flushAll', 'io.close', 'closeQueues', 'prisma.$disconnect', 'flushReports', 'exit:0']);
  });

  it('does not wait for server.close (open websockets keep it pending) before flushing', async () => {
    const { deps, calls } = makeDeps({ server: { close: jest.fn() } }); // callback never fires
    await createShutdown(deps)('SIGTERM');
    expect(calls).toEqual(['flushAll', 'io.close', 'closeQueues', 'prisma.$disconnect', 'flushReports', 'exit:0']);
  });

  it('runs once even if a second signal arrives mid-shutdown', async () => {
    const { deps } = makeDeps();
    const shutdown = createShutdown(deps);
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
    expect(deps.flushAll).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledTimes(1);
  });

  it('passes a non-zero exit code through (used after an uncaught exception)', async () => {
    const { deps } = makeDeps();
    await createShutdown(deps)('uncaughtException', 1);
    expect(deps.exit).toHaveBeenCalledWith(1);
  });

  it('still exits 1 when a step fails', async () => {
    const { deps } = makeDeps({ prisma: { $disconnect: jest.fn().mockRejectedValue(new Error('db gone')) } });
    await createShutdown(deps)('SIGTERM');
    expect(deps.logger.error).toHaveBeenCalled();
    expect(deps.exit).toHaveBeenCalledWith(1);
  });

  it('forces exit 1 after the hard timeout when a step hangs', async () => {
    jest.useFakeTimers();
    const { deps } = makeDeps({ flushAll: jest.fn(() => new Promise(() => {})) });
    createShutdown(deps)('SIGTERM');
    jest.advanceTimersByTime(9999);
    expect(deps.exit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(deps.exit).toHaveBeenCalledWith(1);
  });
});
