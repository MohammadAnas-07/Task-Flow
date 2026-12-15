// Redis-down behavior needs no Redis: it points at a closed port.
const queues = require('../modules/queues/index.ts');

describe('queues without a reachable Redis', () => {
  const saved = process.env.REDIS_URL;
  afterEach(async () => {
    await queues.closeQueues();
    if (saved === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = saved;
  });

  it('enqueue throws QueueUnavailableError when REDIS_URL is unset', async () => {
    delete process.env.REDIS_URL;
    await expect(queues.enqueue('test', {})).rejects.toBeInstanceOf(queues.QueueUnavailableError);
    expect(await queues.pingRedis()).toBeNull();
  });

  it('enqueue fails fast (not hang) when Redis is down', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:1';
    const started = Date.now();
    await expect(queues.enqueue('test', {})).rejects.toBeInstanceOf(queues.QueueUnavailableError);
    expect(Date.now() - started).toBeLessThan(queues.ENQUEUE_TIMEOUT_MS + 1000);
    expect(await queues.pingRedis()).toBe(false);
  }, 10000);
});

describe('withTimeout', () => {
  it('rejects a promise that overruns', async () => {
    await expect(queues.withTimeout(new Promise(() => {}), 20, 'too slow')).rejects.toThrow('too slow');
  });

  it('passes through a value in time', async () => {
    await expect(queues.withTimeout(Promise.resolve(1), 20, 'too slow')).resolves.toBe(1);
  });
});
