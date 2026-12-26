import fs from 'node:fs'
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import i18n from './eslint-rules/no-literal-ui-text.js'
import feedback from './eslint-rules/require-action-mutation.js'

// Areas whose text is not translated yet: one directory per line, sorted;
// lines starting with # are comments. Empty since 0.30.0, so the check
// covers all of src/ (see README.md, "Languages").
const untranslatedAreas = fs
  .readFileSync(new URL('./src/i18n/untranslated-areas.txt', import.meta.url), 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['src/{components,pages}/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
    plugins: { 'idenplane': feedback },
    rules: { 'idenplane/require-action-mutation': 'error' },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    // No hard-coded UI text: every string a user reads goes through t().
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/__tests__/**',
      'src/**/*.test.{ts,tsx}',
      'src/test/**',
      ...untranslatedAreas.map((dir) => `${dir}/**`),
    ],
    plugins: { 'idenplane-i18n': i18n },
    rules: { 'idenplane-i18n/no-literal-ui-text': 'error' },
  },
])
