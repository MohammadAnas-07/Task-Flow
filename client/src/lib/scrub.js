// Mirrors server/src/lib/scrub.js: Sentry events leave the browser without secrets or PII.
const PATTERNS = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]'],
  [/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[jwt]'],
  [/([?&#](?:code|state|token|access_token|refresh_token|id_token|password|secret|api_key|key)=)[^&\s#]+/gi, '$1[redacted]'],
];

export const scrub = (value) => {
  if (typeof value !== 'string') return value;
  return PATTERNS.reduce((out, [re, sub]) => out.replace(re, sub), value);
};

export const scrubDeep = (value, depth = 0) => {
  if (typeof value === 'string') return scrub(value);
  if (!value || typeof value !== 'object' || depth > 12) return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, depth + 1);
  return out;
};

// beforeSend: no bodies, cookies, headers, query strings or user fields beyond the id.
export const scrubEvent = (event) => {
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

// Console breadcrumbs can echo anything the app logged; drop them.
export const scrubBreadcrumb = (crumb) => (crumb.category === 'console' ? null : scrubDeep(crumb));
