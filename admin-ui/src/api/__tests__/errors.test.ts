import { describe, expect, it } from 'vitest';
import { resetI18nForTests, setLanguage } from '../../i18n/core';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { isNotFound, normalizeApiError, retryQuery } from '../errors';

const http = (status: number, data: unknown = {}, headers = {}) =>
  ({ response: { status, data, headers } });

describe('normalizeApiError', () => {
  it.each([
    [401, 'unauthorized'], [403, 'forbidden'], [404, 'notFound'], [409, 'conflict'],
    [429, 'rateLimited'], [500, 'server'], [503, 'server'], [418, 'unknown'],
  ])('classifies HTTP %i', (status, kind) => {
    expect(normalizeApiError(http(Number(status)))).toMatchObject({ kind, status, fieldErrors: {} });
  });

  it('keeps multiple validation errors for a field and nested paths', () => {
    const failure = normalizeApiError(http(400, {
      message: ['email must be an email', 'username should not be empty',
        'username must be longer than or equal to 2 characters'],
      errors: [{ path: 'steps[0].id', message: 'Required' }, { field: 'color', message: 'invalid' }],
    }));
    expect(failure.kind).toBe('validation');
    expect(failure.fieldErrors).toEqual({
      email: ['Enter a valid email address.'],
      username: ['This field is required', 'Use at least 2 characters.'],
      'steps[0].id': ['This field is required'],
      color: ['Enter a valid value.'],
    });
  });

  it('handles field maps and the joined password-policy response', () => {
    const result = normalizeApiError(http(400, {
      message: 'Password must be at least 8 characters. Password must contain at least one digit',
      errors: { name: ['Required'], email: 'must be an email' },
    }));
    expect(result.fieldErrors.password).toEqual(['Use at least 8 characters.', 'Include a digit.']);
    expect(result.fieldErrors.name).toEqual(['This field is required']);
    expect(result.fieldErrors.email).toEqual(['Enter a valid email address.']);
  });

  it('accepts structured paths, constraint maps and colon-delimited field messages', () => {
    const result = normalizeApiError(http(400, {
      message: ['username: Required'],
      fieldErrors: { email: ['Invalid email', 'Invalid email'] },
      errors: [
        { path: ['steps', 1, 'name'], message: 'Required' },
        { property: 'firstName', constraints: { matches: 'firstName must not contain HTML tags or angle brackets' } },
      ],
    }));
    expect(result.fieldErrors).toEqual({
      username: ['This field is required'],
      email: ['Enter a valid email address.'],
      'steps.1.name': ['This field is required'],
      firstName: ['Remove HTML tags and angle brackets.'],
    });
  });

  it('recognizes a user conflict without reflecting identifiers', () => {
    const failure = normalizeApiError(http(409, { message: "User 'sensitive' already exists in realm 'test'" }));
    expect(failure.message).toMatch(/username already taken/i);
    expect(failure.message).not.toContain('sensitive');
  });

  it('shows the server reason inline and never in a shared notice', () => {
    const error = http(400, { message: "realm role 'operators' not found" });
    expect(getErrorMessage(error)).toContain('operators');
    expect(normalizeApiError(error).message).not.toContain('operators');
    for (const message of ['untrusted text', 'private value', 'Bearer hidden', '{"error":"hidden"}', 'Error\n at fn']) {
      expect(getErrorMessage({ response: { data: { message } } }, 'Fallback')).toBe('Fallback');
      // Beside the action, the server's own reason is more use than a generic line.
      expect(getErrorMessage(http(400, { message }))).toBe(message);
      expect(normalizeApiError(http(400, { message })).message).toMatch(/check the values/i);
    }
    expect(getErrorMessage(http(502, { message: 'LDAP connection failed' }))).toBe('LDAP connection failed');
    expect(normalizeApiError(http(502, { message: 'LDAP connection failed' })).message).not.toContain('LDAP');
    expect(getErrorMessage(http(500, { message: 'hidden' }), 'Failed to load users')).toBe('Failed to load users');
  });

  it('maps a breached password to the password field', () => {
    const result = normalizeApiError(http(400, { message: 'Password has appeared in a data breach and cannot be used' }));
    expect(result.fieldErrors.password[0]).toContain('Choose another password');
  });

  it('tolerates malformed and circular validation data', () => {
    const errors: unknown[] = [null, { field: 'name', message: 'Required' }];
    errors.push(errors);
    expect(normalizeApiError(http(400, { errors })).fieldErrors.name).toEqual(['This field is required']);
    expect(normalizeApiError({ code: Object.create(null) }).kind).toBe('unknown');
  });

  it.each(['{"message":"private"}', 'Error: private\n    at fn (/src/app.ts:1)',
    'Bearer private', '<pre>private</pre>', 'Request failed with status code 400'])(
    'keeps diagnostics and secrets out of the result (%s)', (message) => {
      for (const error of [new Error(message), http(400, { message }), http(500, { message }), http(409, { message })]) {
        expect(normalizeApiError(error).message).not.toContain(message);
      }
    },
  );

  it('distinguishes transport failures, unknown throws and actual 404s', () => {
    for (const error of [{ isAxiosError: true, request: {} }, { code: 'ERR_NETWORK' },
      { code: 'ECONNABORTED' }, new TypeError('Failed to fetch')]) {
      expect(normalizeApiError(error).kind).toBe('network');
    }
    for (const error of [null, undefined, 3, false, 'oops', {}, { code: 'ERR_CANCELED' }]) {
      expect(normalizeApiError(error).kind).toBe('unknown');
    }
    expect(isNotFound(http(503))).toBe(false);
    expect(isNotFound(new Error('Not found'))).toBe(false);
    expect(isNotFound(http(404))).toBe(true);
  });

  it('parses Retry-After delta seconds and HTTP dates but ignores invalid values', () => {
    const delta = normalizeApiError(http(429, {}, { 'retry-after': '12' }));
    expect(delta.retryAfterSeconds).toBe(12);
    expect(delta.message).toContain('12 seconds');
    expect(normalizeApiError({ status: 429, headers: new Headers({ 'Retry-After': '1' }) }).message)
      .toContain('1 second.');
    const future = new Date(Date.now() + 60_000).toUTCString();
    const date = normalizeApiError(http(429, {}, { 'Retry-After': future }));
    expect(date.retryAfterSeconds).toBeGreaterThan(55);
    expect(normalizeApiError(http(429, {}, { 'Retry-After': '-1' })).retryAfterSeconds).toBeUndefined();
  });

  it('only retries transient loads once and respects Retry-After', () => {
    for (const status of [400, 401, 403, 404, 409, 429]) expect(retryQuery(0, http(status))).toBe(false);
    expect(retryQuery(0, http(503, {}, { 'Retry-After': '90' }))).toBe(false);
    expect(retryQuery(0, http(503))).toBe(true);
    expect(retryQuery(0, { code: 'ERR_NETWORK' })).toBe(true);
    expect(retryQuery(1, http(503))).toBe(false);
  });

  it('translates status and validation messages into Arabic', async () => {
    try {
      await setLanguage('ar');
      expect(normalizeApiError(http(400, { message: 'Invalid code' })).message).toBe('رمز التحقق غير صالح');
      expect(normalizeApiError(http(400, { message: 'Invalid code: check the time on your device and try again' })).message)
        .toContain('تحقّق من الوقت');
      expect(normalizeApiError(http(429, {}, { 'Retry-After': 2 })).message).toContain('ثانيتين');
      expect(normalizeApiError(http(400, { message: ['email must be an email'] })).fieldErrors.email)
        .toEqual(['أدخل عنوان بريد إلكتروني صالحًا.']);
    } finally {
      resetI18nForTests();
    }
  });
});
