/**
 * Configuration of envelope encryption with an external KMS, from the
 * environment. Unset SECRETS_KMS_PROVIDER: no KMS, WEBHOOK_SECRET_KEY
 * encrypts (the default). Every problem is reported at start, all at once,
 * as a KmsConfigError naming the variables.
 */

export const KMS_PROVIDERS = ['aws-kms', 'vault-transit'] as const;
export type KmsProviderName = (typeof KMS_PROVIDERS)[number];

/** Default time an unwrapped data key stays in memory: one hour. */
export const DEFAULT_KMS_CACHE_TTL_SECONDS = 3600;
const MIN_KMS_CACHE_TTL_SECONDS = 60;
const MAX_KMS_CACHE_TTL_SECONDS = 7 * 24 * 3600;

interface KmsConfigBase {
  provider: KmsProviderName;
  /** AWS: key id, ARN or alias. Vault: the transit key name. */
  keyId: string;
  /** How long an unwrapped data key may be used, in ms. */
  cacheTtlMs: number;
  /** The data key encrypts (true), or only decrypts (false, a staged rollout). */
  active: boolean;
}

export interface AwsKmsConfig extends KmsConfigBase {
  provider: 'aws-kms';
  region: string;
  /** A VPC endpoint or a local emulator; the SDK's default otherwise. */
  endpoint?: string;
}

export interface VaultTransitConfig extends KmsConfigBase {
  provider: 'vault-transit';
  /** Base URL of Vault, e.g. https://vault.example.com:8200. */
  address: string;
  /** The transit secrets engine's mount path. */
  mount: string;
  namespace?: string;
  /** A token, or a file holding one (re-read on every call). */
  token?: string;
  tokenFile?: string;
}

export type KmsConfig = AwsKmsConfig | VaultTransitConfig;

/** Thrown for a KMS configuration that cannot work. */
export class KmsConfigError extends Error {
  constructor(problems: string[]) {
    super(
      `Invalid KMS configuration for secrets at rest: ${problems.join(' ')} See "Secrets Encryption Keys" in the deployment documentation.`,
    );
    this.name = 'KmsConfigError';
  }
}

/** The variables of this file, for the "set without a provider" check. */
const KMS_VARS = [
  'SECRETS_KMS_KEY_ID',
  'SECRETS_KMS_CACHE_TTL_SECONDS',
  'SECRETS_KMS_ACTIVE',
  'SECRETS_KMS_AWS_REGION',
  'SECRETS_KMS_AWS_ENDPOINT',
  'SECRETS_KMS_VAULT_ADDR',
  'SECRETS_KMS_VAULT_TOKEN',
  'SECRETS_KMS_VAULT_TOKEN_FILE',
  'SECRETS_KMS_VAULT_MOUNT',
  'SECRETS_KMS_VAULT_NAMESPACE',
] as const;

/** Mount paths and key names: letters, digits, `_`, `-`, `.`, and `/` for mounts. */
const VAULT_NAME = /^[A-Za-z0-9_.-]+$/;
const VAULT_MOUNT = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;

/** The KMS configuration, undefined without one; throws KmsConfigError. */
export function kmsConfigFromEnv(
  env: NodeJS.ProcessEnv,
): KmsConfig | undefined {
  const get = (name: string) => env[name]?.trim() || undefined;
  const provider = get('SECRETS_KMS_PROVIDER');
  const problems: string[] = [];

  if (!provider) {
    const stray = KMS_VARS.filter((name) => get(name));
    if (stray.length > 0) {
      throw new KmsConfigError([
        `${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} set but SECRETS_KMS_PROVIDER is not. Set SECRETS_KMS_PROVIDER to ${KMS_PROVIDERS.join(' or ')}, or remove ${stray.length === 1 ? 'it' : 'them'}.`,
      ]);
    }
    return undefined;
  }
  if (!(KMS_PROVIDERS as readonly string[]).includes(provider)) {
    throw new KmsConfigError([
      `SECRETS_KMS_PROVIDER is "${provider}"; it must be ${KMS_PROVIDERS.join(' or ')} (or unset, to encrypt with WEBHOOK_SECRET_KEY).`,
    ]);
  }

  const keyId = get('SECRETS_KMS_KEY_ID');
  if (!keyId) {
    problems.push(
      provider === 'aws-kms'
        ? 'SECRETS_KMS_KEY_ID must name the KMS key (key id, ARN or alias/...).'
        : 'SECRETS_KMS_KEY_ID must name the transit key.',
    );
  }

  let cacheTtlMs = DEFAULT_KMS_CACHE_TTL_SECONDS * 1000;
  const ttl = get('SECRETS_KMS_CACHE_TTL_SECONDS');
  if (ttl !== undefined) {
    const seconds = /^\d+$/.test(ttl) ? Number(ttl) : NaN;
    if (
      !Number.isSafeInteger(seconds) ||
      seconds < MIN_KMS_CACHE_TTL_SECONDS ||
      seconds > MAX_KMS_CACHE_TTL_SECONDS
    ) {
      problems.push(
        `SECRETS_KMS_CACHE_TTL_SECONDS must be a whole number of seconds from ${MIN_KMS_CACHE_TTL_SECONDS} to ${MAX_KMS_CACHE_TTL_SECONDS}.`,
      );
    } else {
      cacheTtlMs = seconds * 1000;
    }
  }

  let active = true;
  const activeVar = get('SECRETS_KMS_ACTIVE');
  if (activeVar !== undefined) {
    if (activeVar !== 'true' && activeVar !== 'false') {
      problems.push('SECRETS_KMS_ACTIVE must be true or false.');
    }
    active = activeVar !== 'false';
  }

  if (provider === 'aws-kms') {
    const region =
      get('SECRETS_KMS_AWS_REGION') ??
      get('AWS_REGION') ??
      get('AWS_DEFAULT_REGION');
    if (!region) {
      problems.push(
        'SECRETS_KMS_AWS_REGION (or AWS_REGION) must name the region of the KMS key.',
      );
    }
    const endpoint = get('SECRETS_KMS_AWS_ENDPOINT');
    if (endpoint !== undefined && !isHttpUrl(endpoint)) {
      problems.push('SECRETS_KMS_AWS_ENDPOINT must be an http(s) URL.');
    }
    if (problems.length > 0) throw new KmsConfigError(problems);
    return {
      provider,
      keyId: keyId!,
      cacheTtlMs,
      active,
      region: region!,
      ...(endpoint ? { endpoint } : {}),
    };
  }

  // vault-transit
  const address = get('SECRETS_KMS_VAULT_ADDR') ?? get('VAULT_ADDR');
  if (!address) {
    problems.push(
      'SECRETS_KMS_VAULT_ADDR (or VAULT_ADDR) must be the URL of Vault.',
    );
  } else if (!isHttpUrl(address)) {
    problems.push('SECRETS_KMS_VAULT_ADDR must be an http(s) URL.');
  } else if (
    new URL(address).protocol === 'http:' &&
    env['NODE_ENV'] === 'production'
  ) {
    problems.push(
      'SECRETS_KMS_VAULT_ADDR must use https in production: data keys travel unwrapped in its answers.',
    );
  }
  const token = get('SECRETS_KMS_VAULT_TOKEN') ?? get('VAULT_TOKEN');
  const tokenFile = get('SECRETS_KMS_VAULT_TOKEN_FILE');
  if (!token && !tokenFile) {
    problems.push(
      'SECRETS_KMS_VAULT_TOKEN (or VAULT_TOKEN) or SECRETS_KMS_VAULT_TOKEN_FILE must give a Vault token allowed to use the transit key.',
    );
  }
  const mount = get('SECRETS_KMS_VAULT_MOUNT') ?? 'transit';
  if (!VAULT_MOUNT.test(mount)) {
    problems.push(
      'SECRETS_KMS_VAULT_MOUNT must be a mount path (letters, digits, "_", "-", ".", "/").',
    );
  }
  if (keyId && !VAULT_NAME.test(keyId)) {
    problems.push(
      'SECRETS_KMS_KEY_ID must be a transit key name (letters, digits, "_", "-", ".").',
    );
  }
  const namespace =
    get('SECRETS_KMS_VAULT_NAMESPACE') ?? get('VAULT_NAMESPACE');
  if (problems.length > 0) throw new KmsConfigError(problems);
  return {
    provider: 'vault-transit',
    keyId: keyId!,
    cacheTtlMs,
    active,
    address: withoutTrailingSlashes(address!),
    mount,
    ...(namespace ? { namespace } : {}),
    ...(token ? { token } : {}),
    ...(tokenFile ? { tokenFile } : {}),
  };
}

function withoutTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charAt(end - 1) === '/') end--;
  return value.slice(0, end);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}
