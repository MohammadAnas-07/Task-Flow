const request = require('supertest');

jest.mock('../lib/prisma', () => ({}));

const { app } = require('../index');

describe('GET /api/health', () => {
  it('returns 200 without auth or DB', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
