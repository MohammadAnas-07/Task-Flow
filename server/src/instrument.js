// Load before express so Sentry can patch http. Off when SENTRY_DSN is unset.
const Sentry = require('@sentry/node');
const { scrubEvent, scrubBreadcrumb } = require('./lib/scrub');

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV,
    // Render sets RENDER_GIT_COMMIT at runtime; SENTRY_RELEASE overrides it elsewhere.
    release: process.env.SENTRY_RELEASE || process.env.RENDER_GIT_COMMIT,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
    // index.js owns the process-level handlers (log, report, graceful exit); avoid double reports.
    integrations: (defaults) => defaults.filter((i) => !['OnUncaughtException', 'OnUnhandledRejection'].includes(i.name)),
  });
}

module.exports = Sentry;
