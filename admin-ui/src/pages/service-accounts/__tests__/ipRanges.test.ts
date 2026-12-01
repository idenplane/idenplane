import { describe, it, expect } from 'vitest';
import { isIpRange, parseIpRanges } from '../ipRanges';
import {
  apiKeyFormFrom,
  createApiKeyBody,
  updateApiKeyBody,
  EMPTY_API_KEY_FORM,
} from '../apiKeyFormValues';
import type { ApiKey } from '../../../api/serviceAccounts';

describe('isIpRange', () => {
  it.each([
    '10.0.0.1',
    '10.0.0.0/8',
    '0.0.0.0/0',
    '2001:db8::/32',
    '::1',
    '::ffff:10.0.0.1',
    ' 192.168.1.0/24 ',
  ])('accepts %s', (value) => expect(isIpRange(value)).toBe(true));

  it.each([
    'office',
    '10.0.0',
    '256.0.0.1',
    '010.0.0.1',
    '10.0.0.0/33',
    '10.0.0.0/',
    '10.0.0.0/8/8',
    '2001:db8::/129',
    'fe80::1%eth0',
    '*',
  ])('refuses %s', (value) => expect(isIpRange(value)).toBe(false));
});

describe('parseIpRanges', () => {
  it('takes one range per line, trimmed, without blanks or repeats, and lists the invalid ones', () => {
    expect(
      parseIpRanges(' 10.0.0.0/8\n\n2001:db8::/32\n10.0.0.0/8\nlan\n'),
    ).toEqual({
      ranges: ['10.0.0.0/8', '2001:db8::/32', 'lan'],
      invalid: ['lan'],
    });
  });
});

const key: ApiKey = {
  id: 'k1',
  serviceAccountId: 'sa1',
  name: 'prod',
  keyPrefix: 'abcd1234',
  scopes: ['orders:read', 'orders:write'],
  revoked: false,
  revokedAt: null,
  expiresAt: '2027-03-01T10:30:00.000Z',
  lastUsedAt: null,
  requestCount: 0,
  maxRequestsPerDay: 1000,
  maxRequestsPerMonth: null,
  rateLimitPerMinute: 60,
  requireIpRestriction: true,
  allowedIpRanges: ['10.0.0.0/8', '2001:db8::/32'],
  createdAt: '2026-11-01T00:00:00.000Z',
};

describe('API key form round trip', () => {
  it('shows every restriction of a key, and sends them back unchanged', () => {
    const form = apiKeyFormFrom(key);
    expect(form).toEqual({
      name: 'prod',
      scopes: 'orders:read, orders:write',
      expiresAt: '2027-03-01',
      rateLimitPerMinute: '60',
      maxRequestsPerDay: '1000',
      maxRequestsPerMonth: '',
      requireIpRestriction: true,
      allowedIpRanges: '10.0.0.0/8\n2001:db8::/32',
    });
    // The expiry is untouched, so not sent: the date-only field would move
    // it to midnight.
    expect(updateApiKeyBody(form, form)).toEqual({
      name: 'prod',
      scopes: ['orders:read', 'orders:write'],
      rateLimitPerMinute: 60,
      maxRequestsPerDay: 1000,
      maxRequestsPerMonth: null,
      requireIpRestriction: true,
      allowedIpRanges: ['10.0.0.0/8', '2001:db8::/32'],
    });
  });

  it('clears emptied fields with null on update', () => {
    const initial = apiKeyFormFrom(key);
    const body = updateApiKeyBody(
      {
        ...initial,
        name: '',
        expiresAt: '',
        rateLimitPerMinute: '',
        allowedIpRanges: '',
        requireIpRestriction: false,
      },
      initial,
    );
    expect(body).toMatchObject({
      name: null,
      expiresAt: null,
      rateLimitPerMinute: null,
      allowedIpRanges: [],
      requireIpRestriction: false,
    });
  });

  it('leaves empty fields out on create', () => {
    expect(createApiKeyBody(EMPTY_API_KEY_FORM)).toEqual({
      name: undefined,
      scopes: undefined,
      expiresAt: undefined,
      rateLimitPerMinute: undefined,
      maxRequestsPerDay: undefined,
      maxRequestsPerMonth: undefined,
      requireIpRestriction: false,
      allowedIpRanges: undefined,
    });
  });
});
