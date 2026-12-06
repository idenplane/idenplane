import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import plugin from '../../../eslint-rules/no-literal-ui-text.js';

// RuleTester registers its own describe/it blocks (vitest globals).
const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const literal = { messageId: 'literal' };

tester.run('no-literal-ui-text', plugin.rules['no-literal-ui-text'], {
  valid: [
    { code: "<p>{t('save')}</p>" },
    { code: '<p>{count}</p>' },
    { code: '<p>404 — · •</p>' },
    { code: '<p>OAuth 2.0 / SAML</p>' },
    { code: '<code>docker compose up -d</code>' },
    { code: '<pre>{`{"a": 1}`}</pre>' },
    { code: '<Ltr>client_id</Ltr>' },
    { code: '<div translate="no"><span>healthy</span></div>' },
    { code: '<input placeholder="https://app.example.com/callback" />' },
    { code: '<input placeholder="user@example.com" />' },
    { code: '<input placeholder="my-client" />' },
    { code: '<input placeholder="given_name" />' },
    { code: '<input className="text-start font-mono" type="text" />' },
    { code: "<Input label={t('fields.name')} hint={ok ? t('a') : t('b')} />" },
    { code: "setError('')" },
    { code: "setError(t('errors.failed'))" },
    { code: "getErrorMessage(err, t('errors.failed'))" },
    { code: "const label = 'Not checked: plain strings outside JSX'" },
    { code: "throw new Error(translate('layout', 'passkey.noneUsed'))" },
    { code: "new Error('E_CODE')" },
  ],
  invalid: [
    { code: '<p>Save</p>', errors: [literal] },
    { code: "<p>{'Save'}</p>", errors: [literal] },
    { code: "<p>{ok ? 'Yes' : t('no')}</p>", errors: [literal] },
    { code: '<p>{`${n} users`}</p>', errors: [literal] },
    { code: '<input placeholder="Search users" />', errors: [literal] },
    { code: '<img alt="Company logo" />', errors: [literal] },
    { code: '<button aria-label={`Delete ${name}`} />', errors: [literal] },
    { code: '<span title="Read only" />', errors: [literal] },
    { code: '<Input label="Client ID" />', errors: [literal] },
    { code: '<ConfirmDialog confirmText="Delete" message="Are you sure?" />', errors: [literal, literal] },
    { code: "setError('Failed to save')", errors: [literal] },
    { code: "setSuccessMessage('Saved')", errors: [literal] },
    { code: "getErrorMessage(err, 'Failed to load')", errors: [literal] },
    { code: "throw new Error('No passkey was used')", errors: [literal] },
    { code: "throw new TypeError(`Bad value ${v}`)", errors: [literal] },
  ],
});
