import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(js.configs.recommended, tseslint.configs.recommended, {
  ignores: ['node_modules/', 'coverage/'],
}, {
  rules: {
    // Express recognises an error handler by its 4 parameters, so `_next` must stay.
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
  },
});
