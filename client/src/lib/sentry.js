import * as Sentry from '@sentry/react';
import { scrubEvent, scrubBreadcrumb } from './scrub.js';

// Off when VITE_SENTRY_DSN is unset. Errors only: no tracing, no session replay.
export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: __APP_RELEASE__ || undefined,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  });
}
