// Test-only env so modules that validate config at load time can be required.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_at_least_32_characters_long';
process.env.ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET || 'test_encryption_secret_at_least_32_chars';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';
process.env.CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';
process.env.SERVER_URL = process.env.SERVER_URL || 'http://localhost:5000';
// One BullMQ key prefix per test file: jest runs files in parallel against one Redis, and a worker from
// another file would otherwise take this file's jobs (without its mocks) or obliterate its queues.
process.env.QUEUE_PREFIX = `test-${require('crypto').randomUUID()}`;
