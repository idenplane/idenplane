import { getLanguage, translate, type TranslationKey } from '../i18n/core';

export interface ApiError {
  kind: 'validation' | 'unauthorized' | 'forbidden' | 'notFound' | 'conflict'
    | 'rateLimited' | 'server' | 'network' | 'unknown';
  status: number | undefined;
  message: string;
  fieldErrors: Record<string, string[]>;
  retryAfterSeconds: number | undefined;
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

function retryDelay(headers: unknown) {
  const raw = headers instanceof Headers
    ? headers.get('Retry-After')
    : Object.entries(record(headers)).find(([key]) => key.toLowerCase() === 'retry-after')?.[1];
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const value = String(raw).trim();
  if (/^\d+$/.test(value)) return Number.isSafeInteger(+value) ? +value : undefined;
  if (!value.endsWith('GMT')) return undefined;
  const time = Date.parse(value);
  if (Number.isFinite(time)) return Math.max(0, Math.ceil((time - Date.now()) / 1000));
}

const constraints = new Map<string, TranslationKey<'common'>>([
  ['should not be empty', 'errors.required'],
  ['must not be empty', 'errors.required'],
  ['is required', 'errors.required'],
  ['required', 'errors.required'],
  ['must be an email', 'errors.email'],
  ['must be a valid email', 'errors.email'],
  ['must be a valid email address', 'errors.email'],
  ['invalid email', 'errors.email'],
  ['invalid email address', 'errors.email'],
  ['must not contain html tags or angle brackets', 'errors.noHtml'],
  ['must contain at least one uppercase letter', 'errors.uppercase'],
  ['must contain at least one lowercase letter', 'errors.lowercase'],
  ['must contain at least one digit', 'errors.digit'],
  ['must contain at least one special character', 'errors.special'],
  ['has appeared in a data breach and cannot be used', 'errors.breached'],
]);

// Nest sends class-validator sentences, field maps or a list of { path, message }.
// Never interpolate rejected input, even if it looks like an ordinary sentence.
function validationFields(body: Record<string, unknown>) {
  const fields: Record<string, string[]> = Object.create(null);
  const seen = new WeakSet<object>();
  function add(value: unknown, field?: string, depth = 0) {
    if (depth > 8) return;
    if (value && typeof value === 'object') {
      if (seen.has(value)) return;
      seen.add(value);
    }
    if (Array.isArray(value)) {
      value.forEach((item) => add(item, field, depth + 1));
      return;
    }
    if (typeof value !== 'string') {
      const item = record(value);
      const path = item.path ?? item.field ?? item.property ?? field;
      const messages = item.message ?? item.messages ?? Object.values(record(item.constraints));
      if (typeof path === 'string') add(messages, path, depth + 1);
      else if (Array.isArray(path) && path.every((p) => typeof p === 'string' || typeof p === 'number')) {
        add(messages, path.join('.'), depth + 1);
      }
      return;
    }

    const parts = /^([\w.[\]-]{1,128})(?:\s+((?:must|should|is|cannot|has) .+)|:\s*(.+))$/i.exec(value.trim());
    const name = field ?? parts?.[1];
    if (!name || !/^[\w.[\]-]{1,128}$/.test(name)) return;
    const key = name === 'Password' ? 'password' : name;
    const rule = (parts?.[2] ?? parts?.[3] ?? value).trim().toLowerCase().replace(/\.$/, '');
    const length = /^must (?:be longer than or equal to|be at least) (\d{1,5}) characters?$/.exec(rule);
    const message = length
      ? translate('common', 'errors.minLength', { length: length[1] })
      : translate('common', constraints.get(rule) ?? 'errors.invalid');
    const messages = fields[key] ??= [];
    if (!messages.includes(message)) messages.push(message);
  }

  if (typeof body.message === 'string' && body.message.startsWith('Password ')) {
    add(body.message.split('. '));
  } else {
    add(body.message);
  }
  for (const errors of [body.errors, body.fieldErrors]) {
    if (Array.isArray(errors)) add(errors);
    else for (const [path, messages] of Object.entries(record(errors))) add(messages, path);
  }
  return fields;
}

const validationReasons = new Map<string, TranslationKey<'common'>>([
  ['Invalid code', 'errors.invalidCode'],
  ['Invalid code: check the time on your device and try again', 'errors.checkTime'],
  ['Realm does not exist', 'errors.realmMissing'],
  ['Choose at least one realm, or all realms', 'errors.realmRequired'],
  ['The master realm cannot be assigned to a realm-admin', 'errors.masterRealm'],
  ['url must use https', 'errors.https'],
  ['url must be a valid URL', 'errors.url'],
  ['The metadata has no SPSSODescriptor', 'errors.samlMetadata'],
  ['The metadata describes no SAML service provider (no SPSSODescriptor).', 'errors.samlMetadata'],
  ['Invalid realm import: the credentials could not be decrypted: the passphrase is wrong, or the file was modified', 'errors.importPassphrase'],
]);

// Existing inline forms need the offending role or configuration field.
// Only interpolate a recognized path or identifier, never in shared notices.
function inlineValidation(reason: string) {
  const role = /^realm role '([\w.-]{1,64})' not found$/.exec(reason);
  if (role) return translate('common', 'errors.realmRole', { role: role[1] });
  const ip = /^(allowedIpRanges\[\d+\]|allowedIps): not an IPv4 or IPv6 address or CIDR block/.exec(reason);
  if (ip) return translate('common', 'errors.ipRange', { field: ip[1] });
  const attribute = /^attributeStatements: '([\w.-]{1,64})' is neither a user field/.exec(reason);
  if (attribute) return translate('common', 'errors.attribute', { name: attribute[1] });
  const importPath = /^Invalid realm import: ([\w.[\]-]{1,128}): no flow named '([\w.-]{1,64})'/.exec(reason);
  if (importPath) return translate('common', 'errors.importFlow', { path: importPath[1], name: importPath[2] });
}

/**
 * Shared notices use only translated explanations. An inline caller (a form
 * or banner beside the action) also shows the server's own reason when no
 * translation is known: "LDAP connection failed: ..." tells the admin what to
 * fix, and "Check the values you entered" does not.
 */
export function normalizeApiError(error: unknown, inline?: { fallback?: string }): ApiError {
  const fallback = inline?.fallback;
  const source = record(error);
  const response = record(source.response);
  const body = record(response.data ?? source.data ?? error);
  const rawStatus = response.status ?? source.status ?? body.statusCode;
  const status = typeof rawStatus === 'number' ? rawStatus : undefined;
  const retryAfterSeconds = retryDelay(response.headers ?? source.headers);
  const first = Array.isArray(body.message) ? body.message[0] : body.message;
  const reason = typeof first === 'string' ? first.trim() : '';
  const result: ApiError = {
    kind: 'unknown', status, fieldErrors: {}, retryAfterSeconds,
    message: fallback ?? translate('common', 'errors.generic'),
  };
  const serverReason = inline && reason ? reason : undefined;

  switch (status) {
    case 400:
    case 422: {
      const detail = inline && inlineValidation(reason);
      const known = validationReasons.get(reason);
      return {
        ...result,
        kind: 'validation',
        message: detail || (known ? translate('common', known) : serverReason ?? translate('common', 'errors.validation')),
        fieldErrors: validationFields(body),
      };
    }
    case 401:
      return { ...result, kind: 'unauthorized', message: translate('common', 'errors.unauthorized') };
    case 403:
      return { ...result, kind: 'forbidden', message: serverReason ?? translate('layout', 'forbidden.fallback') };
    case 404:
      return { ...result, kind: 'notFound', message: serverReason ?? translate('common', 'errors.notFound') };
    case 409: {
      let key: TranslationKey<'common'> = 'errors.conflict';
      if (/^(Username already (?:taken|exists)|User '.+' already exists in realm '.+')$/i.test(reason)) {
        key = 'errors.usernameTaken';
      } else if (/^Email '.+' is already in use$/i.test(reason)) {
        key = 'errors.emailTaken';
      } else if (/^(Client ID already exists|Client '.+' already exists in realm '.+')$/i.test(reason)) {
        key = 'errors.clientTaken';
      }
      return {
        ...result,
        kind: 'conflict',
        message: key === 'errors.conflict' && serverReason ? serverReason : translate('common', key),
      };
    }
    case 429:
      return { ...result, kind: 'rateLimited', message: retryAfterSeconds === undefined
        ? translate('common', 'errors.rateLimited')
        : translate('common', 'errors.retryAfter', { count: retryAfterSeconds }) };
  }
  if (status && status >= 500 && status < 600) {
    // 502 to 504 report a failed upstream (LDAP, SMTP, a webhook target) with its reason.
    const upstream = status >= 502 && status <= 504 ? serverReason : undefined;
    return { ...result, kind: 'server', message: upstream ?? fallback ?? translate('common', 'errors.server') };
  }
  if (!status && ((typeof source.code === 'string' &&
      ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT', 'ECONNREFUSED'].includes(source.code))
    || (source.isAxiosError && source.request && source.code !== 'ERR_CANCELED')
    || (typeof source.message === 'string' && /^(Network Error|Failed to fetch)$/i.test(source.message)))) {
    return { ...result, kind: 'network', message: translate('common', 'errors.network') };
  }

  if (inline && !status && !source.isAxiosError) {
    // Legacy forms also throw local, already translated Error instances.
    const local = error instanceof Error && !source.response && !source.data;
    const validation = getLanguage() === 'en' &&
      (reason === 'Validation failed' || constraints.has(reason.slice(reason.indexOf(' ') + 1)));
    if ((local || validation) && /^[\p{L} ,.'!?-]{1,140}$/u.test(reason) && reason.includes(' ')
      && !/\b(?:password|passphrase|secret|token|authorization|bearer|key|cookie|stack|at|credential|code|pin)\b/i.test(reason)) {
      result.message = reason;
    }
  }
  return result;
}

export function isNotFound(error: unknown): boolean {
  return normalizeApiError(error).kind === 'notFound';
}

/** One automatic retry for transient loads. Let the admin retry a refusal or rate limit. */
export function retryQuery(failures: number, error: unknown): boolean {
  if (failures > 0) return false;
  const { status, retryAfterSeconds } = normalizeApiError(error);
  return retryAfterSeconds === undefined && (!status || status >= 500);
}
