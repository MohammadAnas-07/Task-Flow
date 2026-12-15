const request = require('supertest');
const { signToken } = require('../lib/token');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn() },
  project: { findUnique: jest.fn(), findFirst: jest.fn() },
  projectMember: { findUnique: jest.fn() },
  task: { findMany: jest.fn(), count: jest.fn() },
  exportJob: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
}));

const mockGenerateContent = jest.fn();
jest.mock('@google/genai', () => ({
  GoogleGenAI: jest.fn(() => ({ models: { generateContent: (...args) => mockGenerateContent(...args) } })),
}));

const prisma = require('../lib/prisma');
const { app } = require('../index');
const { processExportJob, markExportFailed } = require('../services/export.service');

const SECRET_DETAIL = 'connection to db-host-internal:5432 refused';
const cookie = `token=${signToken({ id: 'u-err', tokenVersion: 0 })}`;
const ORIGIN = process.env.CLIENT_URL;

// Runs fn with env vars set (string) or removed (undefined), then restores them exactly.
const withEnv = async (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (v) => Object.entries(v).forEach(([k, val]) => (val === undefined ? delete process.env[k] : (process.env[k] = val)));
  apply(vars);
  try { return await fn(); } finally { apply(saved); }
};

beforeEach(() => {
  jest.clearAllMocks();
  prisma.user.findUnique.mockResolvedValue({ tokenVersion: 0 });
});

describe('generic error responses (B23)', () => {
  it.each(['slack', 'google-calendar'])('%s authorize hides internal error text', async (provider) => {
    prisma.project.findUnique.mockRejectedValue(new Error(SECRET_DETAIL));
    const res = await withEnv({ SLACK_CLIENT_ID: 'slack-id', GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret' }, () =>
      request(app).get(`/api/integrations/${provider}/authorize?projectId=p1`).set('Cookie', cookie));
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('db-host');
  });

  it('does not name server env vars when Slack is not configured', async () => {
    const res = await withEnv({ SLACK_CLIENT_ID: undefined }, () =>
      request(app).get('/api/integrations/slack/authorize?projectId=p1').set('Cookie', cookie));
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/SLACK_CLIENT_ID|environment/);
  });

  it('does not name server env vars when AI is not configured', async () => {
    const res = await withEnv({ GEMINI_API_KEY: undefined }, () =>
      request(app).post('/api/ai/meeting-notes').set('Origin', ORIGIN).set('Cookie', cookie).send({ notes: 'Ship it by Friday' }));
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/GEMINI|Gemini API key/);
  });

  describe('Gemini overload', () => {
    const overloaded = (status, body = '{"error":{"status":"UNAVAILABLE"}}') =>
      Object.assign(new Error(body), { status });
    const postNotes = () => withEnv({ GEMINI_API_KEY: 'test-key' }, () =>
      request(app).post('/api/ai/meeting-notes').set('Origin', ORIGIN).set('Cookie', cookie).send({ notes: 'Ship it by Friday' }));

    it('answers 503 with a busy message and Retry-After after one retry', async () => {
      mockGenerateContent
        .mockRejectedValueOnce(overloaded(503))
        .mockRejectedValueOnce(overloaded(429, '{"error":{"details":[{"retryDelay":"30s"}]}}'));
      const res = await postNotes();
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: 'AI is busy, please try again in a minute' });
      expect(res.headers['retry-after']).toBe('30');
      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    });

    it('returns tasks when the retry succeeds', async () => {
      mockGenerateContent
        .mockRejectedValueOnce(overloaded(503))
        .mockResolvedValueOnce({ text: '[{"title":"Ship","description":"Ship it","priority":"HIGH"}]' });
      const res = await postNotes();
      expect(res.status).toBe(200);
      expect(res.body.tasks).toEqual([{ title: 'Ship', description: 'Ship it', priority: 'HIGH' }]);
      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    });

    it('does not retry other Gemini errors and keeps them generic', async () => {
      mockGenerateContent.mockRejectedValueOnce(Object.assign(new Error(SECRET_DETAIL), { status: 400 }));
      const res = await postNotes();
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Failed to process meeting notes' });
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });
  });

  it('stores a generic message on a failed export job', async () => {
    prisma.exportJob.findUnique.mockRejectedValue(new Error(SECRET_DETAIL));
    prisma.exportJob.updateMany.mockResolvedValue({ count: 1 });
    // The detail goes to the queue (logged by the worker); the row only ever gets the generic text.
    await expect(processExportJob('job-1')).rejects.toThrow(SECRET_DETAIL);
    await markExportFailed('job-1');
    expect(prisma.exportJob.updateMany.mock.calls[0][0].data).toEqual({ status: 'FAILED', error: 'Export failed' });
  });
});
