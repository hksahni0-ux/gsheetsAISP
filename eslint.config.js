import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['apps-script/dist/**', 'node_modules/**', 'coverage/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  {
    files: ['extension/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.webextensions },
    },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  {
    files: ['apps-script/src/client.js', 'apps-script/src/bridge.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.browser, google: 'readonly' } },
  },
  {
    files: ['apps-script/src/server.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { SpreadsheetApp: 'readonly', HtmlService: 'readonly', PropertiesService: 'readonly', UrlFetchApp: 'readonly', ScriptApp: 'readonly', Sheets: 'readonly', Utilities: 'readonly' },
    },
    // Top-level functions are called by Apps Script / google.script.run, not from this file.
    rules: { 'no-unused-vars': 'off' },
  },
  {
    files: ['tests/**/*.js', 'scripts/**/*.mjs', '*.config.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  {
    // e2e specs contain functions that run inside the browser page
    files: ['tests/e2e/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
];
