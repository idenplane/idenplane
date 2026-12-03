import type { KmsConfig } from './kms-config.js';
import type { KmsProvider } from './kms-provider.js';
import { AwsKmsProvider } from './aws-kms.provider.js';
import { VaultTransitProvider } from './vault-transit.provider.js';

/** The provider for a KMS configuration. */
export function createKmsProvider(config: KmsConfig): KmsProvider {
  return config.provider === 'aws-kms'
    ? new AwsKmsProvider(config)
    : new VaultTransitProvider(config);
}
