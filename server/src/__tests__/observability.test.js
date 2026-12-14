const Sentry = require('@sentry/node');
const { Writable } = require('stream');
const { scrub, scrubEvent, scrubBreadcrumb } = require('../lib/scrub');
const { createLogger, requestContext } = require('../lib/logger');

// Fake values only. Not JWT-shaped, so secret scanners stay quiet.
const FAKE_EMAIL = 'jane.doe@example.com';
const FAKE_BEARER = 'Bearer fakeTokenValue123';
const FAKE_DB_URL = 'postgresql://dbuser:fakepass@db.example.com/app';
const FAKE_CALLBACK = '/api/auth/google/callback?code=fakecode123&state=fakestate456';

describe('scrub', () => {
  it('removes emails, bearer tokens, URL credentials and OAuth params', () => {
    const out = scrub(`user ${FAKE_EMAIL} sent ${FAKE_BEARER} to ${FAKE_DB_URL} via ${FAKE_CALLBACK}`);
    expect(out).not.toContain(FAKE_EMAIL);
    expect(out).not.toContain('fakeTokenValue123');
    expect(out).not.toContain('fakepass');
    expect(out).not.toContain('fakecode123');
    expect(out).not.toContain('fakestate456');
    expect(out).toContain('[email]');
  });

  it('leaves non-strings alone', () => {
    expect(scrub(42)).toBe(42);
    expect(scrub(null)).toBe(null);
  });
});

describe('Sentry scrubEvent', () => {
  it('drops request body, cookies, headers, query and user fields except id', () => {
    const event = {
      message: `Login failed for ${FAKE_EMAIL}`,
      request: {
        url: `https://api.example.com${FAKE_CALLBACK}`,
        data: { email: FAKE_EMAIL, password: 'hunter2' },
        cookies: { token: 'fakecookie' },
        headers: { authorization: FAKE_BEARER, cookie: 'token=fakecookie' },
        query_string: 'code=fakecode123',
      },
      user: { id: 'u1', email: FAKE_EMAIL, ip_address: '203.0.113.9' },
      exception: { values: [{ type: 'Error', value: `bad user ${FAKE_EMAIL}` }] },
      extra: { nested: { deep: [FAKE_EMAIL] } },
    };
    const json = JSON.stringify(scrubEvent(event));
    for (const secret of [FAKE_EMAIL, 'hunter2', 'fakecookie', 'fakeTokenValue123', 'fakecode123', '203.0.113.9']) {
      expect(json).not.toContain(secret);
    }
    expect(json).toContain('"id":"u1"');
  });

  it('drops console breadcrumbs and scrubs the rest', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'x' })).toBeNull();
    expect(scrubBreadcrumb({ category: 'http', data: { url: FAKE_CALLBACK } }).data.url).not.toContain('fakecode123');
  });
});

describe('logger', () => {
  const capture = () => {
    const lines = [];
    const stream = new Writable({ write(chunk, enc, cb) { lines.push(JSON.parse(chunk)); cb(); } });
    const prevLevel = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'info';
    const log = createLogger(stream);
    process.env.LOG_LEVEL = prevLevel;
    return { log, lines };
  };

  it('redacts secret fields and scrubs PII from messages and errors', () => {
    const { log, lines } = capture();
    const err = new Error(`lookup failed for ${FAKE_EMAIL}`);
    // axios-style error: request config with auth header must never reach logs
    err.config = { headers: { Authorization: FAKE_BEARER } };
    err.response = { status: 502, data: { access_token: 'fakeaccess' } };
    log.error({ err, password: 'hunter2', user: { email: FAKE_EMAIL, token: 'faketok' } }, `failed for ${FAKE_EMAIL}`);
    const raw = JSON.stringify(lines);
    for (const secret of [FAKE_EMAIL, 'hunter2', 'faketok', 'fakeTokenValue123', 'fakeaccess']) {
      expect(raw).not.toContain(secret);
    }
    expect(lines[0].err.status).toBe(502);
  });

  it('stamps the request ID from async context on every line', () => {
    const { log, lines } = capture();
    requestContext.run({ reqId: 'req-123' }, () => log.info('inside'));
    log.info('outside');
    expect(lines[0].reqId).toBe('req-123');
    expect(lines[1].reqId).toBeUndefined();
  });

  it('reports logged errors to Sentry once, but not pino-http request-finished lines', () => {
    const spy = jest.spyOn(Sentry, 'captureException').mockImplementation(() => {});
    const { log } = capture();
    const err = new Error('db down');
    log.error({ err }, 'Get tasks error');
    log.error({ err: new Error('failed with status code 500'), res: { statusCode: 500 } }, 'request errored');
    log.warn({ err: new Error('busy') }, 'not an error level');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(err);
    spy.mockRestore();
  });
});
