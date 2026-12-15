// One scrubber for log lines and Sentry events, so both drop the same secrets and PII.
const PATTERNS = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]'],
  [/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[jwt]'],
  [/\bxox[abposr]-[A-Za-z0-9-]+/g, '[slack-token]'],
  // The webhook URL path is itself the credential.
  [/https?:\/\/hooks\.slack\.com\/[^\s"'<>]*/gi, '[slack-webhook]'],
  // Credentials inside connection strings: scheme://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^:@/\s]+:[^@/\s]+@/gi, '$1[redacted]@'],
  [/([?&#](?:code|state|token|access_token|refresh_token|id_token|password|secret|api_key|key)=)[^&\s#]+/gi, '$1[redacted]'],
];

const scrub = (value) => {
  if (typeof value !== 'string') return value;
  return PATTERNS.reduce((out, [re, sub]) => out.replace(re, sub), value);
};

// Walks plain JSON data (Sentry events are JSON) and scrubs every string.
const scrubDeep = (value, depth = 0) => {
  if (typeof value === 'string') return scrub(value);
  if (!value || typeof value !== 'object' || depth > 12) return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, depth + 1);
  return out;
};

// Sentry beforeSend: no bodies, cookies, headers, query strings or user fields beyond the id.
const scrubEvent = (event) => {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.query_string;
    if (event.request.url) event.request.url = event.request.url.split('?')[0];
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
  return scrubDeep(event);
};

const scrubBreadcrumb = (crumb) => {
  if (crumb.category === 'console') return null;
  return scrubDeep(crumb);
};

module.exports = { scrub, scrubDeep, scrubEvent, scrubBreadcrumb };
