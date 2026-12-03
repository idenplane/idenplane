import {
  DEFAULT_KMS_CACHE_TTL_SECONDS,
  KmsConfigError,
  kmsConfigFromEnv,
} from './kms-config.js';

describe('kmsConfigFromEnv', () => {
  const aws = {
    SECRETS_KMS_PROVIDER: 'aws-kms',
    SECRETS_KMS_KEY_ID: 'alias/idenplane',
    SECRETS_KMS_AWS_REGION: 'eu-west-1',
  };
  const vault = {
    SECRETS_KMS_PROVIDER: 'vault-transit',
    SECRETS_KMS_KEY_ID: 'idenplane',
    SECRETS_KMS_VAULT_ADDR: 'https://vault.example.com:8200/',
    SECRETS_KMS_VAULT_TOKEN_FILE: '/vault/token',
  };
  const error = (env: NodeJS.ProcessEnv): string => {
    try {
      kmsConfigFromEnv(env);
    } catch (err) {
      expect(err).toBeInstanceOf(KmsConfigError);
      return (err as Error).message;
    }
    throw new Error('expected a KmsConfigError');
  };

  it('is undefined without a provider: the environment key encrypts', () => {
    expect(kmsConfigFromEnv({})).toBeUndefined();
    expect(kmsConfigFromEnv({ SECRETS_KMS_PROVIDER: '' })).toBeUndefined();
  });

  it('refuses KMS settings without a provider (a typo would otherwise go unnoticed)', () => {
    expect(error({ SECRETS_KMS_KEY_ID: 'alias/x' })).toContain(
      'SECRETS_KMS_KEY_ID is set but SECRETS_KMS_PROVIDER is not',
    );
  });

  it('refuses an unknown provider, naming the valid ones', () => {
    expect(error({ SECRETS_KMS_PROVIDER: 'gcp-kms' })).toContain(
      'aws-kms or vault-transit',
    );
  });

  it('reads AWS KMS, with the region from AWS_REGION as a fallback', () => {
    expect(kmsConfigFromEnv(aws)).toEqual({
      provider: 'aws-kms',
      keyId: 'alias/idenplane',
      region: 'eu-west-1',
      cacheTtlMs: DEFAULT_KMS_CACHE_TTL_SECONDS * 1000,
      active: true,
    });
    expect(
      kmsConfigFromEnv({
        SECRETS_KMS_PROVIDER: 'aws-kms',
        SECRETS_KMS_KEY_ID: 'k',
        AWS_REGION: 'us-east-1',
        SECRETS_KMS_AWS_ENDPOINT: 'https://kms.example.com',
        SECRETS_KMS_ACTIVE: 'false',
        SECRETS_KMS_CACHE_TTL_SECONDS: '300',
      }),
    ).toMatchObject({
      region: 'us-east-1',
      endpoint: 'https://kms.example.com',
      active: false,
      cacheTtlMs: 300_000,
    });
  });

  it('lists every problem at once', () => {
    const message = error({
      SECRETS_KMS_PROVIDER: 'aws-kms',
      SECRETS_KMS_CACHE_TTL_SECONDS: '5',
      SECRETS_KMS_ACTIVE: 'yes',
    });
    expect(message).toContain('SECRETS_KMS_KEY_ID');
    expect(message).toContain('SECRETS_KMS_AWS_REGION');
    expect(message).toContain('SECRETS_KMS_CACHE_TTL_SECONDS');
    expect(message).toContain('SECRETS_KMS_ACTIVE');
  });

  it('reads Vault transit, trimming the address', () => {
    expect(kmsConfigFromEnv(vault)).toEqual({
      provider: 'vault-transit',
      keyId: 'idenplane',
      address: 'https://vault.example.com:8200',
      mount: 'transit',
      tokenFile: '/vault/token',
      cacheTtlMs: DEFAULT_KMS_CACHE_TTL_SECONDS * 1000,
      active: true,
    });
    expect(
      kmsConfigFromEnv({
        SECRETS_KMS_PROVIDER: 'vault-transit',
        SECRETS_KMS_KEY_ID: 'k',
        VAULT_ADDR: 'http://127.0.0.1:8200',
        VAULT_TOKEN: 'dev-only',
        VAULT_NAMESPACE: 'team',
        SECRETS_KMS_VAULT_MOUNT: 'kv/transit-idp',
      }),
    ).toMatchObject({
      address: 'http://127.0.0.1:8200',
      token: 'dev-only',
      namespace: 'team',
      mount: 'kv/transit-idp',
    });
  });

  it('refuses Vault without a token, over http in production, or with a bad key name', () => {
    expect(
      error({ ...vault, SECRETS_KMS_VAULT_TOKEN_FILE: undefined }),
    ).toContain('SECRETS_KMS_VAULT_TOKEN');
    expect(
      error({
        ...vault,
        SECRETS_KMS_VAULT_ADDR: 'http://vault.example.com',
        NODE_ENV: 'production',
      }),
    ).toContain('https in production');
    expect(error({ ...vault, SECRETS_KMS_KEY_ID: '../sys' })).toContain(
      'transit key name',
    );
    expect(error({ ...vault, SECRETS_KMS_VAULT_ADDR: 'vault:8200' })).toContain(
      'http(s) URL',
    );
  });
});
