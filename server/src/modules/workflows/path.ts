// Dotted path lookup ("task.assignee.name", "task.tags.0") shared by templates and the condition evaluator.
// Reads own data properties of plain objects and arrays only: no prototype chain, no calls, no class instances.
import { FORBIDDEN_KEYS } from './safeInput.ts';

export const MAX_PATH_LENGTH = 200;
export const MAX_PATH_SEGMENTS = 10;
const SEGMENT = /^[A-Za-z0-9_]{1,64}$/;

// Returns the segments, or null when the expression is not a plain dotted path.
export const parsePath = (expression: string): string[] | null => {
  if (expression.length === 0 || expression.length > MAX_PATH_LENGTH) return null;
  const segments = expression.split('.');
  if (segments.length > MAX_PATH_SEGMENTS) return null;
  for (const segment of segments) {
    if (!SEGMENT.test(segment) || FORBIDDEN_KEYS.has(segment)) return null;
  }
  return segments;
};

const isPlainContainer = (value: object): boolean => {
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

// undefined = missing. Functions are never returned, so nothing found here can be called.
export const resolvePath = (root: unknown, segments: readonly string[]): unknown => {
  let current: unknown = root;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object' || !isPlainContainer(current)) return undefined;
    if (Array.isArray(current) && !/^\d+$/.test(segment)) return undefined; // indexes only, not "length"
    if (!Object.hasOwn(current, segment)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(current, segment);
    if (!descriptor || !('value' in descriptor)) return undefined; // skip getters
    current = descriptor.value;
  }
  return typeof current === 'function' ? undefined : current;
};
