const REQUIRED = ['DATABASE_URL', 'JWT_SECRET', 'ENCRYPTION_SECRET'];
const MIN_SECRET_LENGTH = 32;

// Neon direct hosts allow few connections; the app must use the pooler (E1.20). Warn only, never block boot.
const poolerWarnings = (env) => {
  try {
    const { hostname } = new URL(env.DATABASE_URL);
    if (env.NODE_ENV === 'production' && hostname.endsWith('.neon.tech') && !hostname.split('.')[0].endsWith('-pooler')) {
      return ['DATABASE_URL uses a Neon direct host; use the -pooler host for the app'];
    }
  } catch {
    // unparsable URL: Prisma reports it on first query
  }
  return [];
};

// Throws on missing or weak config so the server never boots with insecure defaults. Returns warnings to log.
const validateEnv = (env = process.env) => {
  const problems = REQUIRED.filter((name) => !env[name]).map((name) => `${name} is required`);

  for (const name of ['JWT_SECRET', 'ENCRYPTION_SECRET']) {
    if (env[name] && env[name].length < MIN_SECRET_LENGTH) {
      problems.push(`${name} must be at least ${MIN_SECRET_LENGTH} characters`);
    }
  }

  if (env.NODE_ENV === 'production' && !env.CLIENT_URL) {
    problems.push('CLIENT_URL is required in production');
  }

  // Exports (and later automations) run on BullMQ; without Redis they would only fail at request time.
  if (env.NODE_ENV === 'production' && !env.REDIS_URL) {
    problems.push('REDIS_URL is required in production');
  }

  if (problems.length) {
    throw new Error(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
  }
  return poolerWarnings(env);
};

module.exports = { validateEnv };
