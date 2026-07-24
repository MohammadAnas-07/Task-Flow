const { encryptToken, decryptToken } = require('../lib/crypto');
const { parse: parseCsv } = require('json2csv');

describe('Phase 2: Integrations and Reporting Engine', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_SECRET = 'test_secret_32_bytes_long_key_sample!';
  });

  test('should securely encrypt and decrypt OAuth tokens at rest with AES-256-GCM', () => {
    const rawToken = 'xoxb-123456789-987654321-sample-slack-bot-token';
    const encrypted = encryptToken(rawToken);

    expect(encrypted).not.toBeNull();
    expect(encrypted).not.toEqual(rawToken);
    expect(encrypted).toContain(':'); // Contains iv:authTag:cipher

    const decrypted = decryptToken(encrypted);
    expect(decrypted).toBe(rawToken);
  });

  test('should return null when decrypting invalid or tampered ciphertext', () => {
    const tampered = 'invalid:auth:ciphertext';
    const decrypted = decryptToken(tampered);
    expect(decrypted).toBeNull();
  });

  test('should format task dataset into valid CSV export string', () => {
    const dummyTasks = [
      {
        id: 'task-1',
        title: 'Build Integration Layer',
        description: 'Slack and Google Calendar',
        status: 'IN_PROGRESS',
        priority: 'HIGH',
        assignee: { name: 'Alice' },
        creator: { name: 'Bob' },
        dueDate: '2026-08-01T00:00:00.000Z',
        tags: ['backend', 'oauth'],
        createdAt: '2026-07-24T00:00:00.000Z',
      },
    ];

    const fields = [
      { label: 'Task ID', value: 'id' },
      { label: 'Title', value: 'title' },
      { label: 'Status', value: 'status' },
      { label: 'Priority', value: 'priority' },
      { label: 'Assignee', value: (row) => row.assignee?.name || 'Unassigned' },
    ];

    const csv = parseCsv(dummyTasks, { fields });
    expect(csv).toContain('Task ID');
    expect(csv).toContain('Build Integration Layer');
    expect(csv).toContain('IN_PROGRESS');
    expect(csv).toContain('Alice');
  });
});
