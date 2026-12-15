// Redactor for everything the engine stores or logs about a run: secret-named keys, tokens and emails
// inside strings (the same patterns as log scrubbing), long strings, deep nesting. The byte cap comes
// afterwards from repository.summarize.
import { scrub } from '../../lib/scrub.js';

export const REDACT_LIMITS = { maxString: 500, maxDepth: 8, maxItems: 50 };

const SECRET_KEY = /pass(word)?|secret|token|authori[sz]ation|api[-_]?key|credential|cookie|webhook|signature|private[-_]?key/i;

export const redactText = (text: string, max = REDACT_LIMITS.maxString): string => {
  const clean: string = scrub(text);
  return clean.length > max ? `${clean.slice(0, max)}... [${clean.length - max} more chars]` : clean;
};

export const redact = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') return redactText(value);
  if (value instanceof Date) return value.toISOString();
  if (value === null || typeof value !== 'object') return value;
  if (depth >= REDACT_LIMITS.maxDepth) return '[too deep]';
  if (Array.isArray(value)) return value.slice(0, REDACT_LIMITS.maxItems).map((v) => redact(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [key, SECRET_KEY.test(key) ? '[redacted]' : redact(v, depth + 1)])
  );
};
