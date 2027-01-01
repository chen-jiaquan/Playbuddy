import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'docs/**', 'clients/native/**', 'clients/miniprogram/utils/tuoda-core.js'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }]
    }
  },
  {
    files: ['clients/miniprogram/**/*.js'],
    languageOptions: {
      globals: {
        module: 'readonly', require: 'readonly', wx: 'readonly',
        getApp: 'readonly', Page: 'readonly', App: 'readonly',
        console: 'readonly', setTimeout: 'readonly',
        Uint8Array: 'readonly', DataView: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly'
      }
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off'
    }
  }
);
