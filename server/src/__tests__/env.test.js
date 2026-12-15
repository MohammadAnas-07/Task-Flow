const { validateEnv } = require('../config/env');

describe('startup env validation', () => {
  const good = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    JWT_SECRET: 'j'.repeat(32),
    ENCRYPTION_SECRET: 'e'.repeat(32),
  };

  test('accepts a complete config', () => {
    expect(() => validateEnv(good)).not.toThrow();
  });

  test.each(['DATABASE_URL', 'JWT_SECRET', 'ENCRYPTION_SECRET'])('fails when %s is missing', (name) => {
    expect(() => validateEnv({ ...good, [name]: undefined })).toThrow(name);
  });

  test.each(['JWT_SECRET', 'ENCRYPTION_SECRET'])('fails when %s is shorter than 32 chars', (name) => {
    expect(() => validateEnv({ ...good, [name]: 'short' })).toThrow(name);
  });

  test('requires CLIENT_URL in production', () => {
    expect(() => validateEnv({ ...good, NODE_ENV: 'production', REDIS_URL: 'redis://r:6379' })).toThrow('CLIENT_URL');
    expect(() => validateEnv({ ...good, NODE_ENV: 'production', REDIS_URL: 'redis://r:6379', CLIENT_URL: 'https://app.example.com' })).not.toThrow();
  });

  test('requires REDIS_URL in production only', () => {
    expect(() => validateEnv({ ...good, NODE_ENV: 'production', CLIENT_URL: 'https://app.example.com' })).toThrow('REDIS_URL');
    expect(() => validateEnv(good)).not.toThrow();
  });
});

describe('token encryption key', () => {
  test('refuses to encrypt without ENCRYPTION_SECRET (no built-in fallback key)', () => {
    const saved = process.env.ENCRYPTION_SECRET;
    delete process.env.ENCRYPTION_SECRET;
    try {
      const { encryptToken } = require('../lib/crypto');
      expect(() => encryptToken('secret-value')).toThrow();
    } finally {
      process.env.ENCRYPTION_SECRET = saved;
    }
  });
});
