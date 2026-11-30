import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.next/**', '**/generated/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { varsIgnorePattern: '^_', argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': true, 'ts-expect-error': 'allow-with-description' }],
      'no-console': 'error',
      'no-restricted-syntax': [
        'error',
        { selector: 'ClassDeclaration', message: 'Classes are only for NestJS constructs (see CLAUDE.md, Paradigm).' },
        { selector: 'ThisExpression', message: 'No `this` outside NestJS constructs.' },
        { selector: 'ExportDefaultDeclaration', message: 'Named exports only.' },
      ],
    },
  },
  {
    files: ['**/*.module.ts', '**/*.controller.ts', '**/*.gateway.ts', '**/*.adapter.ts', '**/*.lifecycle.ts', '**/worker.module.ts', '**/*.service.ts', '**/*.processor.ts', '**/*.guard.ts', '**/*.interceptor.ts', '**/*.pipe.ts', '**/*.filter.ts', '**/*.dto.ts', '**/common/errors.ts', '**/api-errors.ts', 'apps/web/app/**', '**/*.config.{js,ts}', '**/next.config.*', '**/global-setup.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    files: ['scripts/**/*.ts', 'apps/*/test/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
);
