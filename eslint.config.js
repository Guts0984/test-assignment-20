import js from '@eslint/js';
import boundaries from 'eslint-plugin-boundaries';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.next/**', '**/generated/**', '**/next-env.d.ts', 'apps/web/public/sw.js'] },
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
    files: ['**/*.module.ts', '**/*.controller.ts', '**/*.gateway.ts', '**/*.adapter.ts', '**/*.lifecycle.ts', '**/worker.module.ts', '**/*.service.ts', '**/*.processor.ts', '**/*.guard.ts', '**/*.interceptor.ts', '**/*.pipe.ts', '**/*.filter.ts', '**/*.dto.ts', '**/common/errors.ts', '**/api-errors.ts', 'apps/web/app/**', '**/*.config.{js,ts}', '**/next.config.*', '**/postcss.config.*', '**/global-setup.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    files: ['scripts/**/*.ts', 'apps/*/test/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // Feature-Sliced Design for the web app: a layer imports only from layers below it, slices of one layer never import
    // each other, and a slice is imported only through its index.ts.
    files: ['apps/web/src/**/*.{ts,tsx}', 'apps/web/app/**/*.{ts,tsx}'],
    plugins: { boundaries, 'react-hooks': reactHooks },
    settings: {
      'import/resolver': { typescript: { project: 'apps/web/tsconfig.json' }, node: true },
      'boundaries/elements': [
        { type: 'routes', pattern: 'apps/web/app/**', mode: 'full' },
        { type: 'app', pattern: 'apps/web/src/app/**', mode: 'full' },
        { type: 'pages', pattern: 'apps/web/src/pages/*', mode: 'folder' },
        { type: 'widgets', pattern: 'apps/web/src/widgets/*', mode: 'folder' },
        { type: 'features', pattern: 'apps/web/src/features/*', mode: 'folder' },
        { type: 'entities', pattern: 'apps/web/src/entities/*', mode: 'folder' },
        { type: 'shared', pattern: 'apps/web/src/shared/**', mode: 'full' },
      ],
      'boundaries/ignore': ['**/*.spec.ts', '**/generated/**'],
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'boundaries/no-unknown': 'off',
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          rules: [
            { from: 'routes', allow: ['pages', 'app'] },
            { from: 'app', allow: ['app', 'pages', 'widgets', 'features', 'entities', 'shared'] },
            { from: 'pages', allow: ['widgets', 'features', 'entities', 'shared'] },
            { from: 'widgets', allow: ['features', 'entities', 'shared'] },
            { from: 'features', allow: ['entities', 'shared'] },
            { from: 'entities', allow: ['shared'] },
            { from: 'shared', allow: ['shared'] },
          ],
        },
      ],
      'boundaries/entry-point': [
        'error',
        {
          default: 'disallow',
          rules: [
            { target: ['pages', 'widgets', 'features', 'entities'], allow: 'index.ts' },
            { target: ['shared', 'app', 'routes'], allow: '**' },
          ],
        },
      ],
    },
  },
);
