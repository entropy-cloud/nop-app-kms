import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import unicorn from 'eslint-plugin-unicorn';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const reactHooksLatest = reactHooks.configs.flat['recommended-latest'];
const tsFiles = ['**/*.ts', '**/*.mts', '**/*.cts'];

export default [
  {
    ignores: [
      'node_modules/**',
      'index-data/**',
      'public/**',
      '_tmp/**',
      'web/dist/**',
      'coverage/**',
      '**/*.min.js',
      '*.log',
    ],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
  },

  js.configs.recommended,

  // TypeScript: strict + type-aware. Deviations from upstream strict rules are
  // ratcheted, not weakened: the no-explicit-any family is registered as a
  // machine-checked count in scripts/baselines/any-baseline.json — counts may
  // only go DOWN (gate: scripts/check-any-baseline.mjs).
  ...tseslint.configs.strictTypeChecked.map((config) => ({ ...config, files: tsFiles })),
  {
    files: tsFiles,
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-check': false,
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': true,
          'ts-nocheck': true,
          minimumDescriptionLength: 3,
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', disallowTypeAnnotations: false },
      ],
      // CLI/log template strings: interpolate primitives freely; objects and
      // `unknown` stay forbidden ([object Object] / garbage output). `any` is
      // gated by scripts/check-any-baseline.mjs, not here.
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowNullish: true, allowBoolean: true, allowAny: true },
      ],
      // any-operand `+` is gated by the any ratchet (check-any-baseline.mjs);
      // this rule still catches string/number/boolean mixing.
      '@typescript-eslint/restrict-plus-operands': ['error', { allowAny: true }],
      // `while (true)` / `for (;;)` are idiomatic drain loops, not dead branches.
      '@typescript-eslint/no-unnecessary-condition': [
        'error',
        { allowConstantLoopConditions: 'only-allowed-literals' },
      ],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'max-lines': ['error', { max: 710, skipBlankLines: true, skipComments: true }],
    },
  },
  // tests: diagnostics console allowed, no physical line cap (data-heavy harnesses),
  // non-null assertions allowed (assert against known fixture shapes).
  {
    files: ['tests/**/*.ts'],
    rules: {
      'no-console': 'off',
      'max-lines': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Test fixtures drive stores through the raw SQLite handle instead of consuming
      // the seam. docs/architecture/knowledge-query.md §StorePort adjudicates this slice:
      // lint converges here, seam migration is the recorded successor.
      '@typescript-eslint/no-deprecated': 'off',
    },
  },
  // vecpack.ts is chunk-index export tooling reading the index through the raw handle;
  // the owner doc (§StorePort) adjudicates it as out of this slice's seam migration.
  {
    files: ['vecpack.ts'],
    rules: {
      '@typescript-eslint/no-deprecated': 'off',
    },
  },
  // Single SQLite persistence layer: schema, migrations, FTS/vector CRUD and atomic
  // rebuild share one connection lifecycle. Exemptions stay visible in
  // scripts/check-oversized-code-files.mjs (OVERSIZED_EXEMPTIONS) — keep the lists in sync.
  {
    files: ['src/store.ts'],
    rules: {
      'max-lines': 'off',
    },
  },
  // Documented exemption: HTTP router shares the server route table with its
  // handlers; splitting is deferred. Auditable in scripts/check-oversized-code-files.mjs
  // (OVERSIZED_EXEMPTIONS) — keep the two lists in sync.
  {
    files: ['src/http.ts'],
    rules: {
      'max-lines': 'off',
    },
  },
  // NopAuth + NopKms registry storage and BizModel operations: one SQLite
  // connection/schema lifecycle and one operation namespace per file, matching
  // the design's entity grouping. Exemptions stay visible in
  // scripts/check-oversized-code-files.mjs (keep the lists in sync).
  {
    files: ['src/registry-db.ts', 'src/registry-ops.ts'],
    rules: {
      'max-lines': 'off',
    },
  },

  // knowledge-query-web: React 19 console frontend (JSX, automatic runtime)
  {
    files: ['web/**/*.{js,jsx}'],
    ...reactHooksLatest,
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    settings: {
      react: { version: '19.0', runtime: 'automatic' },
    },
    plugins: {
      ...reactHooksLatest.plugins,
      react,
      'jsx-a11y': jsxA11y,
    },
    rules: {
      ...reactHooksLatest.rules,
      'react/jsx-key': 'error',
      'react/jsx-no-comment-textnodes': 'error',
      'react/jsx-no-duplicate-props': 'error',
      'react/jsx-no-constructed-context-values': 'error',
      'react/jsx-no-script-url': 'error',
      'react/jsx-no-target-blank': 'error',
      'react/jsx-no-undef': 'error',
      'react/jsx-uses-vars': 'error',
      'react/react-in-jsx-scope': 'off',
      'react/button-has-type': 'error',
      'react/no-children-prop': 'error',
      'react/no-danger-with-children': 'error',
      'react/no-deprecated': 'error',
      'react/no-direct-mutation-state': 'error',
      'react/no-find-dom-node': 'error',
      'react/no-is-mounted': 'error',
      'react/no-array-index-key': 'error',
      'react/no-render-return-value': 'error',
      'react/no-string-refs': 'error',
      'react/no-unknown-property': 'error',
      'jsx-a11y/click-events-have-key-events': 'error',
      'jsx-a11y/no-static-element-interactions': 'error',
      'jsx-a11y/no-autofocus': 'error',
      'jsx-a11y/no-redundant-roles': 'error',
      'jsx-a11y/label-has-associated-control': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  // a11y: relax interaction rules in test files
  {
    files: ['web/**/*.test.{js,jsx}', 'web/**/__tests__/**'],
    rules: {
      'jsx-a11y/click-events-have-key-events': 'off',
      'jsx-a11y/no-static-element-interactions': 'off',
      'jsx-a11y/no-autofocus': 'off',
      'jsx-a11y/label-has-associated-control': 'off',
    },
  },
  // plain JS config files (node)
  {
    files: ['**/*.mjs', '**/*.cjs', 'eslint.config.js'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // kebab-case filenames everywhere (reference: nop-chaos-flux unicorn policy)
  {
    files: ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    plugins: { unicorn },
    rules: {
      'unicorn/filename-case': ['error', { case: 'kebabCase' }],
    },
  },

  eslintConfigPrettier,
];
