jest.mock('../lib/prisma', () => ({
  integration: { findMany: jest.fn() },
}));
jest.mock('axios');
jest.mock('../lib/crypto', () => ({ decryptToken: () => null }));

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const prisma = require('../lib/prisma');
const { generateCSV } = require('../services/export.service');
const { sendSlackEventNotification } = require('../services/slack.service');
const { escapeHtml } = require('../lib/escape');

describe('CSV formula injection (C11)', () => {
  const row = (title, extra = {}) => ({
    id: 't1', title, description: null, status: 'TODO', priority: 'LOW', tags: [], createdAt: new Date(), ...extra,
  });

  it.each(['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1'])(
    'neutralises a cell starting with %j',
    (title) => {
      const csv = generateCSV([row(title)]);
      const dataLine = csv.split('\n')[1];
      expect(dataLine).toContain(`'${title.replace(/"/g, '""')}`);
    }
  );

  it('neutralises names and tags too', () => {
    const csv = generateCSV([row('ok', { assignee: { name: '=cmd' }, creator: { name: '@me' }, tags: ['=x'] })]);
    expect(csv).toContain("'=cmd");
    expect(csv).toContain("'@me");
    expect(csv).toContain("'=x");
  });

  it('leaves ordinary text alone', () => {
    expect(generateCSV([row('Fix login page')]).split('\n')[1]).toContain('"Fix login page"');
  });
});

describe('Slack mrkdwn escaping (C11)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.integration.findMany.mockResolvedValue([{ events: [], webhookUrl: 'https://hooks.slack.test/x' }]);
    axios.post.mockResolvedValue({});
  });

  it('escapes &, < and > so task text cannot ping @channel or forge links', async () => {
    await sendSlackEventNotification({
      projectId: 'p1', eventType: 'TASK_CREATED', title: 'New <!channel>',
      message: 'Created task "<https://evil.test|click> & <!here>"',
      task: { title: '<!channel> <https://evil.test|login>', priority: 'LOW', status: 'TODO' },
      details: '<@U123>',
    });
    const payload = axios.post.mock.calls[0][1];
    // The header block is plain_text, which Slack never parses; only mrkdwn fields matter.
    const sent = JSON.stringify([payload.text, payload.blocks[1].text.text]);
    expect(sent).not.toMatch(/<!channel>|<!here>|<https:|<@U123>/);
    expect(sent).toContain('&lt;!channel&gt;');
    expect(sent).toContain('&amp;');
  });
});

describe('email HTML escaping (A11)', () => {
  it('escapes HTML metacharacters', () => {
    expect(escapeHtml('<img src=x onerror="a()">&\'')).toBe('&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;');
  });

  it('add-member email escapes the project name', () => {
    const src = fs.readFileSync(path.join(__dirname, '../controllers/project.controller.js'), 'utf8');
    expect(src).toContain('<strong>${escapeHtml(project.name)}</strong>');
  });
});
