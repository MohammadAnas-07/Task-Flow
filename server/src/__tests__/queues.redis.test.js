// Runs against a real Redis (CI service container, or `docker compose up -d redis`). Skipped unless RUN_REDIS_TESTS=1.
const crypto = require('crypto');
const queues = require('../modules/queues/index.ts');

const describeRedis = process.env.RUN_REDIS_TESTS === '1' ? describe : describe.skip;
const fast = { backoff: { type: 'fixed', delay: 10 } };

const waitFor = (worker, event) => new Promise((resolve) => worker.on(event, (...args) => resolve(args)));

describeRedis('queues on real Redis', () => {
  beforeAll(() => {
    process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  });
  afterEach(() => queues.closeQueues());

  const name = () => `test-${crypto.randomUUID()}`;

  it('pings Redis', async () => {
    expect(await queues.pingRedis()).toBe(true);
  });

  it('runs a job and applies the default options', async () => {
    const q = name();
    const worker = queues.createWorker(q, async (job) => job.data.n * 2);
    const done = waitFor(worker, 'completed');
    const job = await queues.enqueue(q, { n: 21 });
    expect(job.opts.attempts).toBe(queues.defaultJobOptions.attempts);
    const [, result] = await done;
    expect(result).toBe(42);
  });

  it('retries a job that throws, then succeeds', async () => {
    const q = name();
    let calls = 0;
    const worker = queues.createWorker(q, async () => {
      calls += 1;
      if (calls < 2) throw new Error('flaky');
      return 'ok';
    });
    const done = waitFor(worker, 'completed');
    await queues.enqueue(q, {}, fast);
    await done;
    expect(calls).toBe(2);
  });

  it('gives up after the configured attempts', async () => {
    const q = name();
    let calls = 0;
    const worker = queues.createWorker(q, async () => {
      calls += 1;
      throw new Error('always');
    });
    const exhausted = new Promise((resolve) => worker.on('failed', (job) => {
      if (job.attemptsMade >= 3) resolve();
    }));
    await queues.enqueue(q, {}, fast);
    await exhausted;
    expect(calls).toBe(3);
  });

  it('fails an attempt that overruns the job timeout', async () => {
    const q = name();
    const worker = queues.createWorker(q, () => new Promise(() => {}), 50);
    const failed = waitFor(worker, 'failed');
    await queues.enqueue(q, {}, { attempts: 1 });
    const [, err] = await failed;
    expect(err.message).toMatch(/timed out/);
  });

  it('ignores a duplicate jobId', async () => {
    const q = name();
    const a = await queues.enqueue(q, {}, { jobId: 'same' });
    const b = await queues.enqueue(q, {}, { jobId: 'same' });
    expect(b.id).toBe(a.id);
    expect(await queues.getQueue(q).getJobCountByTypes('waiting')).toBe(1);
  });
});
