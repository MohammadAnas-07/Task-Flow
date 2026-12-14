import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, scrubEvent, scrubBreadcrumb } from './scrub.js';

// Fake values only; none are real credentials.
const FAKE_EMAIL = 'jane.doe@example.test';

test('scrub removes emails, bearer tokens and OAuth query params', () => {
  const out = scrub(`user ${FAKE_EMAIL} Bearer abc.def-123 /cb?code=fakecode123&state=fakestate`);
  assert.ok(!out.includes(FAKE_EMAIL));
  assert.ok(!out.includes('abc.def-123'));
  assert.ok(!out.includes('fakecode123'));
  assert.ok(!out.includes('fakestate'));
});

test('scrubEvent drops request body, cookies, headers, query and user PII', () => {
  const event = scrubEvent({
    message: `Failed for ${FAKE_EMAIL}`,
    request: {
      url: 'https://app.example.test/login?token=faketoken',
      data: { password: 'fake-password' },
      cookies: { session: 'fake-cookie' },
      headers: { Authorization: 'Bearer fake' },
      query_string: 'token=faketoken',
    },
    user: { id: 'u1', email: FAKE_EMAIL, ip_address: '203.0.113.9' },
    exception: { values: [{ value: `no account ${FAKE_EMAIL}` }] },
  });
  const json = JSON.stringify(event);
  for (const secret of [FAKE_EMAIL, 'fake-password', 'fake-cookie', 'faketoken', '203.0.113.9']) {
    assert.ok(!json.includes(secret), `leaked ${secret}`);
  }
  assert.deepEqual(event.user, { id: 'u1' });
  assert.equal(event.request.url, 'https://app.example.test/login');
});

test('scrubBreadcrumb drops console crumbs and scrubs the rest', () => {
  assert.equal(scrubBreadcrumb({ category: 'console', message: 'x' }), null);
  assert.ok(!JSON.stringify(scrubBreadcrumb({ category: 'fetch', data: { url: `/u?email=${FAKE_EMAIL}` } })).includes(FAKE_EMAIL));
});
