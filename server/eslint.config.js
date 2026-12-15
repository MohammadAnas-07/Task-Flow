const js = require('@eslint/js');
const globals = require('globals');
const tseslint = require('typescript-eslint');

// Lenient start (Chunk 2): likely bugs are errors, style is a warning. Tighten later.
module.exports = [
  { ignores: ['node_modules/', 'public/', 'coverage/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended.map((c) => ({ ...c, files: ['**/*.ts'] })),
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    // Shared by JS and the new TS modules (src/modules/**/*.ts, ESM).
    files: ['**/*.js', '**/*.ts'],
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': 'error',
      // Server logs go through lib/logger (redaction, request IDs, Sentry), never console (O7).
      'no-console': 'error',
      'no-useless-escape': 'warn',
      'no-useless-catch': 'warn',
      'no-prototype-builtins': 'warn',
      // Tokens, ids and secrets must come from crypto (C13)
      'no-restricted-properties': ['error', { object: 'Math', property: 'random', message: 'Use crypto.randomBytes / crypto.randomUUID.' }],
      // No code from strings (C17); workflow logic also has a grep test (workflowLogic.test.js).
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      // SQL only through the Prisma query builder (B1); raw SQL needs a reviewed, tagged-template exception.
      'no-restricted-syntax': ['error', {
        selector: 'MemberExpression[property.name=/^\\$(queryRaw|executeRaw)(Unsafe)?$/]',
        message: 'Raw SQL is banned; use the Prisma query builder.',
      }],
    },
  },
  {
    files: ['**/__tests__/**', '**/*.test.js', 'jest.setup.js'],
    languageOptions: { globals: { ...globals.jest } },
  },
];
