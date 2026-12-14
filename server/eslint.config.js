const js = require('@eslint/js');
const globals = require('globals');

// Lenient start (Chunk 2): likely bugs are errors, style is a warning. Tighten later.
module.exports = [
  { ignores: ['node_modules/', 'public/', 'coverage/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': 'warn',
      'no-useless-escape': 'warn',
      'no-useless-catch': 'warn',
      'no-prototype-builtins': 'warn',
      // Tokens, ids and secrets must come from crypto (C13)
      'no-restricted-properties': ['error', { object: 'Math', property: 'random', message: 'Use crypto.randomBytes / crypto.randomUUID.' }],
    },
  },
  {
    files: ['**/__tests__/**', '**/*.test.js', 'jest.setup.js'],
    languageOptions: { globals: { ...globals.jest } },
  },
];
