// Structural precheck for untrusted JSON (workflow definitions, webhook bodies), run before Zod parses it.
// Iterative (explicit stack), so very deep input returns a problem instead of overflowing the call stack.
// Zod parsing can assign a "__proto__" key, so prototype keys are rejected here, before any parse.

export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export type InputLimits = { maxDepth: number; maxEntries: number; maxStringLength: number; maxKeyLength: number };

export type InputProblemCode =
  | 'FORBIDDEN_KEY'
  | 'NESTING_TOO_DEEP'
  | 'INPUT_TOO_LARGE'
  | 'STRING_TOO_LONG'
  | 'UNSUPPORTED_VALUE';

export type InputProblem = { code: InputProblemCode; path: string; message: string };

const isPlainContainer = (value: object): boolean => {
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

// Returns the first problem found, or null when the value is plain JSON inside the limits.
export const checkInput = (value: unknown, limits: InputLimits): InputProblem | null => {
  const stack: { value: unknown; depth: number; path: string }[] = [{ value, depth: 0, path: '' }];
  let entries = 0;
  while (stack.length > 0) {
    const item = stack.pop() as { value: unknown; depth: number; path: string };
    const current = item.value;
    const at = item.path || '(root)';
    if (typeof current === 'string') {
      if (current.length > limits.maxStringLength) {
        return { code: 'STRING_TOO_LONG', path: at, message: `Text is longer than ${limits.maxStringLength} characters` };
      }
      continue;
    }
    if (current === null || current === undefined || typeof current === 'boolean') continue;
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) return { code: 'UNSUPPORTED_VALUE', path: at, message: 'Numbers must be finite' };
      continue;
    }
    if (typeof current !== 'object' || !isPlainContainer(current)) {
      return { code: 'UNSUPPORTED_VALUE', path: at, message: 'Only plain JSON values are allowed' };
    }
    if (item.depth >= limits.maxDepth) {
      return { code: 'NESTING_TOO_DEEP', path: at, message: `Nesting is deeper than ${limits.maxDepth} levels` };
    }
    // Count before listing keys, so a huge array is rejected without allocating its key list.
    entries += Array.isArray(current) ? current.length : Object.keys(current).length;
    if (entries > limits.maxEntries) {
      return { code: 'INPUT_TOO_LARGE', path: at, message: `More than ${limits.maxEntries} values in total` };
    }
    for (const key of Object.keys(current)) {
      if (FORBIDDEN_KEYS.has(key)) return { code: 'FORBIDDEN_KEY', path: at, message: `Key "${key}" is not allowed` };
      if (key.length > limits.maxKeyLength) {
        return { code: 'INPUT_TOO_LARGE', path: at, message: `Key is longer than ${limits.maxKeyLength} characters` };
      }
      stack.push({
        value: (current as Record<string, unknown>)[key],
        depth: item.depth + 1,
        path: item.path ? `${item.path}.${key}` : key,
      });
    }
  }
  return null;
};
