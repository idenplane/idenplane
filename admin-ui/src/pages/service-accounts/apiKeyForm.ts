import type { ApiKey, CreateApiKeyDto, UpdateApiKeyDto } from '../../api/serviceAccounts';
import { parseIpRanges } from './ipRanges';

/** The API key form's fields, as the inputs hold them. */
export interface ApiKeyFormValues {
  name: string;
  /** Comma-separated. */
  scopes: string;
  /** `YYYY-MM-DD` (a date input), or empty for no expiry. */
  expiresAt: string;
  rateLimitPerMinute: string;
  maxRequestsPerDay: string;
  maxRequestsPerMonth: string;
  requireIpRestriction: boolean;
  /** One range per line. */
  allowedIpRanges: string;
}

export const EMPTY_API_KEY_FORM: ApiKeyFormValues = {
  name: '',
  scopes: '',
  expiresAt: '',
  rateLimitPerMinute: '',
  maxRequestsPerDay: '',
  maxRequestsPerMonth: '',
  requireIpRestriction: false,
  allowedIpRanges: '',
};

/** The form for changing `key`: what it has now. */
export function apiKeyFormFrom(key: ApiKey): ApiKeyFormValues {
  const num = (n: number | null) => (n == null ? '' : String(n));
  return {
    name: key.name ?? '',
    scopes: key.scopes.join(', '),
    expiresAt: key.expiresAt ? key.expiresAt.slice(0, 10) : '',
    rateLimitPerMinute: num(key.rateLimitPerMinute),
    maxRequestsPerDay: num(key.maxRequestsPerDay),
    maxRequestsPerMonth: num(key.maxRequestsPerMonth),
    requireIpRestriction: key.requireIpRestriction,
    allowedIpRanges: key.allowedIpRanges.join('\n'),
  };
}

const list = (text: string) =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const count = (text: string) => (text.trim() === '' ? null : Number(text));

/** The body of POST .../api-keys: empty fields are left out. */
export function createApiKeyBody(form: ApiKeyFormValues): CreateApiKeyDto {
  const ranges = parseIpRanges(form.allowedIpRanges).ranges;
  return {
    name: form.name.trim() || undefined,
    scopes: list(form.scopes).length ? list(form.scopes) : undefined,
    expiresAt: form.expiresAt || undefined,
    rateLimitPerMinute: count(form.rateLimitPerMinute) ?? undefined,
    maxRequestsPerDay: count(form.maxRequestsPerDay) ?? undefined,
    maxRequestsPerMonth: count(form.maxRequestsPerMonth) ?? undefined,
    requireIpRestriction: form.requireIpRestriction,
    allowedIpRanges: ranges.length ? ranges : undefined,
  };
}

/**
 * The body of PUT .../api-keys/:keyId: every field, an emptied one as null
 * (cleared). The expiry is sent only when it was changed, since the form
 * holds the date only and would move a key's exact expiry (for example the
 * end of a rotation's grace period) to midnight.
 */
export function updateApiKeyBody(form: ApiKeyFormValues, initial: ApiKeyFormValues): UpdateApiKeyDto {
  return {
    name: form.name.trim() || null,
    scopes: list(form.scopes),
    ...(form.expiresAt !== initial.expiresAt ? { expiresAt: form.expiresAt || null } : {}),
    rateLimitPerMinute: count(form.rateLimitPerMinute),
    maxRequestsPerDay: count(form.maxRequestsPerDay),
    maxRequestsPerMonth: count(form.maxRequestsPerMonth),
    requireIpRestriction: form.requireIpRestriction,
    allowedIpRanges: parseIpRanges(form.allowedIpRanges).ranges,
  };
}
