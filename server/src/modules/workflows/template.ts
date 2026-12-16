// {{path.to.value}} templating over a whitelisted context. A placeholder is a dotted path and nothing else:
// no calls, no operators, no prototype access. Scanned with indexOf (no regex), so cost is linear in the input.
// Bad or missing placeholders render as '' and add a warning; rendering never throws.
import { z } from 'zod';
import escape from '../../lib/escape.js';
import { parsePath, resolvePath } from './path.ts';

export const TEMPLATE_LIMITS = { maxInput: 10_000, maxOutput: 10_000, maxValue: 2_000, maxPlaceholders: 100 } as const;

export type TemplateWarningCode =
  | 'INVALID_EXPRESSION'
  | 'MISSING_VALUE'
  | 'NOT_SCALAR'
  | 'VALUE_TRUNCATED'
  | 'OUTPUT_TRUNCATED'
  | 'INPUT_TRUNCATED'
  | 'TOO_MANY_PLACEHOLDERS';
export type TemplateWarning = { code: TemplateWarningCode; expression?: string };
export type RenderOptions = { escape?: 'none' | 'slack' };

type Part = { text: string } | { expression: string };

// An unclosed "{{" stays literal text.
const split = (template: string): Part[] => {
  const parts: Part[] = [];
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{{', i);
    const close = open === -1 ? -1 : template.indexOf('}}', open + 2);
    if (close === -1) {
      parts.push({ text: template.slice(i) });
      break;
    }
    if (open > i) parts.push({ text: template.slice(i, open) });
    parts.push({ expression: template.slice(open + 2, close).trim() });
    i = close + 2;
  }
  return parts;
};

const shown = (expression: string) => expression.slice(0, 100);

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

const valueText = (expression: string, context: unknown, warnings: TemplateWarning[]): string => {
  const segments = parsePath(expression);
  if (!segments) {
    warnings.push({ code: 'INVALID_EXPRESSION', expression: shown(expression) });
    return '';
  }
  const value = resolvePath(context, segments);
  if (value === undefined || value === null) {
    warnings.push({ code: 'MISSING_VALUE', expression: shown(expression) });
    return '';
  }
  let text: string;
  if (isScalar(value)) text = String(value);
  else if (Array.isArray(value) && value.every(isScalar)) text = value.map(String).join(', ');
  else {
    warnings.push({ code: 'NOT_SCALAR', expression: shown(expression) });
    return '';
  }
  if (text.length > TEMPLATE_LIMITS.maxValue) {
    warnings.push({ code: 'VALUE_TRUNCATED', expression: shown(expression) });
    text = text.slice(0, TEMPLATE_LIMITS.maxValue);
  }
  return text;
};

export const renderTemplate = (
  template: string,
  context: unknown,
  options: RenderOptions = {},
): { text: string; warnings: TemplateWarning[] } => {
  const warnings: TemplateWarning[] = [];
  let source = typeof template === 'string' ? template : '';
  if (source.length > TEMPLATE_LIMITS.maxInput) {
    warnings.push({ code: 'INPUT_TRUNCATED' });
    source = source.slice(0, TEMPLATE_LIMITS.maxInput);
  }
  let out = '';
  let placeholders = 0;
  for (const part of split(source)) {
    let piece: string;
    if ('text' in part) piece = part.text;
    else if (++placeholders > TEMPLATE_LIMITS.maxPlaceholders) {
      if (placeholders === TEMPLATE_LIMITS.maxPlaceholders + 1) warnings.push({ code: 'TOO_MANY_PLACEHOLDERS' });
      piece = '';
    } else {
      piece = valueText(part.expression, context, warnings);
      // Only substituted values are escaped: the author's own text may use Slack formatting on purpose.
      if (options.escape === 'slack') piece = escape.escapeSlack(piece);
    }
    if (out.length + piece.length > TEMPLATE_LIMITS.maxOutput) {
      out += piece.slice(0, TEMPLATE_LIMITS.maxOutput - out.length);
      warnings.push({ code: 'OUTPUT_TRUNCATED' });
      break;
    }
    out += piece;
  }
  return { text: out, warnings };
};

// Placeholders that are not plain dotted paths; used to reject bad templates when a definition is saved.
export const invalidPlaceholders = (template: string): string[] =>
  split(template).flatMap((part) => ('expression' in part && !parsePath(part.expression) ? [shown(part.expression)] : []));

const placeholderCount = (template: string): number => split(template).filter((part) => 'expression' in part).length;

// Zod string for config fields that accept {{placeholders}}.
export const templateString = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine((s) => placeholderCount(s) <= TEMPLATE_LIMITS.maxPlaceholders, {
      message: `At most ${TEMPLATE_LIMITS.maxPlaceholders} placeholders`,
    })
    .refine((s) => invalidPlaceholders(s).length === 0, {
      message: 'Placeholders must be dotted paths like {{task.title}}',
    })
    .meta({ 'x-template': true }); // tells the builder (catalog JSON Schema) to offer the {{variable}} helper
