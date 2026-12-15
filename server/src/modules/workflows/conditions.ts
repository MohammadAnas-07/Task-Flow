// Condition node logic: a rule ({ field, operator, value }) or an and/or group of them, depth capped.
// Comparisons are typed (strict equality, numbers only for gt/gte/lt/lte); no regex, no code. Never throws.
import { z } from 'zod';
import { parsePath, resolvePath } from './path.ts';

export const OPERATORS = ['equals', 'not_equals', 'contains', 'in', 'gt', 'gte', 'lt', 'lte', 'exists', 'is_empty'] as const;
export type Operator = (typeof OPERATORS)[number];

export const CONDITION_LIMITS = { maxDepth: 4, maxRules: 50, maxGroupSize: 20, maxInValues: 100, maxString: 1000 } as const;

type Scalar = string | number | boolean | null;
export type ConditionRule = { field: string; operator: Operator; value?: Scalar | Scalar[] };
export type ConditionGroup = { op: 'and' | 'or'; conditions: Condition[] };
export type Condition = ConditionRule | ConditionGroup;

const scalar = z.union([z.string().max(CONDITION_LIMITS.maxString), z.number(), z.boolean(), z.null()]);

const rule = z
  .strictObject({
    field: z.string().refine((s) => parsePath(s) !== null, { message: 'Field must be a dotted path like task.priority' }),
    operator: z.enum(OPERATORS),
    value: z.union([scalar, z.array(scalar).max(CONDITION_LIMITS.maxInValues)]).optional(),
  })
  .superRefine((r, ctx) => {
    const { operator, value } = r;
    const fail = (message: string) => ctx.addIssue({ code: 'custom', path: ['value'], message });
    if (operator === 'exists' || operator === 'is_empty') {
      if (value !== undefined) fail(`${operator} takes no value`);
    } else if (operator === 'in') {
      if (!Array.isArray(value)) fail('in needs a list of values');
    } else if (operator === 'gt' || operator === 'gte' || operator === 'lt' || operator === 'lte') {
      if (typeof value !== 'number') fail(`${operator} needs a number`);
    } else if (value === undefined || Array.isArray(value)) {
      fail(`${operator} needs a single value`);
    }
  });

const condition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    rule,
    z.strictObject({
      op: z.enum(['and', 'or']),
      conditions: z.array(condition).min(1).max(CONDITION_LIMITS.maxGroupSize),
    }),
  ]),
);

const isGroup = (c: Condition): c is ConditionGroup => 'op' in c;

// Deepest group nesting (a lone rule = 0) and total rules.
const measure = (c: Condition, depth = 0): { depth: number; rules: number } => {
  if (!isGroup(c)) return { depth, rules: 1 };
  let deepest = depth + 1;
  let rules = 0;
  for (const child of c.conditions) {
    const m = measure(child, depth + 1);
    deepest = Math.max(deepest, m.depth);
    rules += m.rules;
  }
  return { depth: deepest, rules };
};

export const conditionSchema = condition.superRefine((c, ctx) => {
  const { depth, rules } = measure(c);
  if (depth > CONDITION_LIMITS.maxDepth) {
    ctx.addIssue({ code: 'custom', message: `Groups nest deeper than ${CONDITION_LIMITS.maxDepth} levels` });
  }
  if (rules > CONDITION_LIMITS.maxRules) {
    ctx.addIssue({ code: 'custom', message: `More than ${CONDITION_LIMITS.maxRules} rules` });
  }
});

const isScalar = (v: unknown): v is Scalar =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

const compare = (actual: unknown, expected: unknown, test: (a: number, b: number) => boolean): boolean =>
  typeof actual === 'number' &&
  typeof expected === 'number' &&
  Number.isFinite(actual) &&
  Number.isFinite(expected) &&
  test(actual, expected);

const evaluateRule = (r: ConditionRule, context: unknown): boolean => {
  const segments = typeof r.field === 'string' ? parsePath(r.field) : null;
  if (!segments) return false;
  const actual = resolvePath(context, segments);
  // A missing field is false for every operator, not_equals and is_empty included.
  if (actual === undefined) return false;
  const expected = r.value;
  switch (r.operator) {
    case 'exists':
      return actual !== null;
    case 'is_empty':
      return (
        actual === null ||
        actual === '' ||
        (Array.isArray(actual) && actual.length === 0) ||
        (typeof actual === 'object' && !Array.isArray(actual) && Object.keys(actual as object).length === 0)
      );
    case 'equals':
      return isScalar(actual) && isScalar(expected) && actual === expected;
    case 'not_equals':
      return isScalar(actual) && isScalar(expected) && actual !== expected;
    case 'contains':
      if (typeof actual === 'string') return typeof expected === 'string' && actual.includes(expected);
      return Array.isArray(actual) && isScalar(expected) && actual.includes(expected);
    case 'in':
      return Array.isArray(expected) && isScalar(actual) && expected.includes(actual);
    case 'gt':
      return compare(actual, expected, (a, b) => a > b);
    case 'gte':
      return compare(actual, expected, (a, b) => a >= b);
    case 'lt':
      return compare(actual, expected, (a, b) => a < b);
    case 'lte':
      return compare(actual, expected, (a, b) => a <= b);
    default:
      return false;
  }
};

// Expects a config that passed conditionSchema; malformed input still returns false rather than throwing.
export const evaluateCondition = (c: Condition, context: unknown, depth = 0): boolean => {
  if (c === null || typeof c !== 'object') return false;
  if (!isGroup(c)) return evaluateRule(c, context);
  if (depth >= CONDITION_LIMITS.maxDepth || !Array.isArray(c.conditions)) return false;
  if (c.op === 'and') return c.conditions.length > 0 && c.conditions.every((child) => evaluateCondition(child, context, depth + 1));
  if (c.op === 'or') return c.conditions.some((child) => evaluateCondition(child, context, depth + 1));
  return false;
};
