// Execution engine pieces that need no database: the run state machine and the redactor.
const { TRANSITIONS, canTransition } = require('../modules/execution/runState.ts');
const { redact, redactText, REDACT_LIMITS } = require('../modules/execution/redact.ts');
const { RUN_STATUSES, TERMINAL_RUN_STATUSES } = require('../modules/workflows/repository.ts');

describe('run state machine', () => {
  it('lists every run status and nothing else', () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...RUN_STATUSES].sort());
  });

  it('allows the normal lifecycle', () => {
    expect(canTransition('PENDING', 'QUEUED')).toBe(true);
    expect(canTransition('QUEUED', 'RUNNING')).toBe(true);
    expect(canTransition('RUNNING', 'WAITING')).toBe(true);
    expect(canTransition('WAITING', 'RUNNING')).toBe(true);
    expect(canTransition('RUNNING', 'SUCCEEDED')).toBe(true);
  });

  it('rejects skipping the queue and leaving a terminal state', () => {
    expect(canTransition('PENDING', 'RUNNING')).toBe(false);
    expect(canTransition('PENDING', 'SUCCEEDED')).toBe(false);
    expect(canTransition('WAITING', 'SUCCEEDED')).toBe(false);
    for (const terminal of TERMINAL_RUN_STATUSES) {
      for (const to of RUN_STATUSES) expect(canTransition(terminal, to)).toBe(false);
    }
  });

  it('can cancel or fail any unfinished run', () => {
    for (const from of ['PENDING', 'QUEUED', 'RUNNING', 'WAITING']) {
      expect(canTransition(from, 'CANCELLED')).toBe(true);
      expect(canTransition(from, 'FAILED')).toBe(true);
    }
  });

  it('rejects unknown statuses', () => {
    expect(canTransition('NOPE', 'RUNNING')).toBe(false);
  });
});

describe('redact', () => {
  const FAKE_SLACK = 'xoxb-1111-2222-fakefakefake';
  const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';

  it('drops secret-named keys at any depth', () => {
    const out = redact({ ok: 1, apiKey: 'k', nested: { accessToken: 't', password: 'p', webhookUrl: 'https://hooks', authorization: 'a' } });
    expect(out).toEqual({
      ok: 1,
      apiKey: '[redacted]',
      nested: { accessToken: '[redacted]', password: '[redacted]', webhookUrl: '[redacted]', authorization: '[redacted]' },
    });
  });

  it('scrubs tokens and emails inside strings', () => {
    const text = JSON.stringify(redact({ note: `send ${FAKE_SLACK} and ${FAKE_JWT} to bob@example.com`, list: [`Bearer abc.def`] }));
    expect(text).not.toContain(FAKE_SLACK);
    expect(text).not.toContain(FAKE_JWT);
    expect(text).not.toContain('bob@example.com');
    expect(text).not.toContain('abc.def');
  });

  it('caps long strings, deep nesting and long arrays', () => {
    expect(redactText('x'.repeat(5000)).length).toBeLessThan(REDACT_LIMITS.maxString + 40);
    let deep = { v: 1 };
    for (let i = 0; i < 20; i++) deep = { deep };
    expect(JSON.stringify(redact(deep))).toContain('[too deep]');
    expect(redact(Array.from({ length: 500 }, (_, i) => i))).toHaveLength(REDACT_LIMITS.maxItems);
  });

  it('keeps plain values and turns dates into ISO strings', () => {
    expect(redact({ n: 3, b: false, z: null, d: new Date('2026-01-02T00:00:00Z') })).toEqual({
      n: 3,
      b: false,
      z: null,
      d: '2026-01-02T00:00:00.000Z',
    });
  });
});
