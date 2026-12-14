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
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
      'no-empty': 'warn',
      'no-useless-escape': 'warn',
      'no-useless-catch': 'warn',
      'no-prototype-builtins': 'warn',
    },
  },
  {
    files: ['**/__tests__/**', '**/*.test.js', 'jest.setup.js'],
    languageOptions: { globals: { ...globals.jest } },
  },
];
