const { AsyncLocalStorage } = require('async_hooks');
const { randomUUID } = require('crypto');
const pino = require('pino');
const pinoHttp = require('pino-http');
const Sentry = require('@sentry/node');
const { scrub } = require('./scrub');

// Holds { reqId } for the current request so every log line, even from services, carries it.
const requestContext = new AsyncLocalStorage();

const REDACT_PATHS = [
  'password', '*.password', 'token', '*.token', 'accessToken', '*.accessToken', 'refreshToken', '*.refreshToken',
  'secret', '*.secret', 'apiKey', '*.apiKey', 'cookie', '*.cookie', 'cookies', '*.cookies',
  'authorization', '*.authorization', 'email', '*.email',
  'headers', '*.headers', 'body', '*.body',
];

// Whitelist: axios/OAuth errors carry request config (auth headers, tokens) as enumerable props.
const errSerializer = (err) => {
  if (!(err instanceof Error)) return { message: scrub(String(err?.message ?? err)) };
  return {
    type: err.name,
    message: scrub(err.message),
    stack: scrub(err.stack),
    code: typeof err.code === 'string' || typeof err.code === 'number' ? err.code : undefined,
    status: err.status || err.statusCode || err.response?.status,
  };
};

const findError = (args) => {
  const [first] = args;
  if (first instanceof Error) return first;
  if (first && typeof first === 'object' && !first.res && first.err instanceof Error) return first.err;
  return null;
};

const createLogger = (destination) => {
  const env = process.env.NODE_ENV;
  const options = {
    level: process.env.LOG_LEVEL || (env === 'test' ? 'silent' : 'info'),
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    serializers: { err: errSerializer, error: errSerializer },
    mixin: () => {
      const ctx = requestContext.getStore();
      return ctx ? { reqId: ctx.reqId } : {};
    },
    hooks: {
      logMethod(args, method, level) {
        // Single Sentry capture point: controllers catch their own errors, so they never reach Express.
        if (level >= 50) {
          const err = findError(args);
          if (err) Sentry.captureException(err);
        }
        method.apply(this, args.map(scrub));
      },
    },
  };
  if (!destination && env === 'development') {
    options.transport = { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss' } };
  }
  return destination ? pino(options, destination) : pino(options);
};

const logger = createLogger();

const requestLogger = pinoHttp({
  logger,
  // Never trust an inbound X-Request-Id: it would let a client inject text into our logs.
  genReqId: (req, res) => {
    const id = randomUUID();
    res.setHeader('X-Request-Id', id);
    return id;
  },
  autoLogging: { ignore: (req) => req.url === '/api/health' },
  customLogLevel: (req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    return res.statusCode >= 400 ? 'warn' : 'info';
  },
  // Path only: OAuth callbacks put code/state in the query string. No headers (cookies, auth).
  serializers: {
    req: (req) => ({ id: req.id, method: req.method, path: (req.url || '').split('?')[0] }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});

const withRequestContext = (req, res, next) => requestContext.run({ reqId: req.id }, next);

module.exports = logger;
module.exports.createLogger = createLogger;
module.exports.requestContext = requestContext;
module.exports.requestLogger = requestLogger;
module.exports.withRequestContext = withRequestContext;
module.exports.errSerializer = errSerializer;
