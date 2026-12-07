import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/gen/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.mts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { require: 'readonly', module: 'writable', process: 'readonly', console: 'readonly', __dirname: 'readonly', setTimeout: 'readonly', globalThis: 'readonly' },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Strict boundary: core must never depend on CAP (or on the SAP AI SDK).
    files: ['packages/core/**/*.ts', 'packages/core/**/*.mts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['@sap/cds', '@sap/cds/*', '@cap-js/*'], message: '@llmtrail/core must not depend on CAP.' },
          { group: ['@sap-ai-sdk/*'], message: '@llmtrail/core uses duck typing; do not import the SAP AI SDK.' },
          { group: ['@llmtrail/cap'], message: 'core cannot import cap.' },
        ],
      }],
    },
  },
)
