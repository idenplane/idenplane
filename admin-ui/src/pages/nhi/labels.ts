import type { TranslationKey } from '../../i18n';
import type {
  NhiCredentialType,
  NhiIdentityType,
  NhiLifecycleStatus,
} from '../../types';

/** The identity types the server accepts, in the order the create page offers them. */
export const NHI_IDENTITY_TYPES: readonly NhiIdentityType[] = [
  'MACHINE_TO_MACHINE',
  'IOT_DEVICE',
  'AI_AGENT',
  'SERVICE',
];

/** Badge text for an identity type (`nhi` namespace keys, translated at render). */
export const identityTypeBadgeKeys: Record<
  NhiIdentityType,
  TranslationKey<'nhi'>
> = {
  IOT_DEVICE: 'identityType.badge.iotDevice',
  AI_AGENT: 'identityType.badge.aiAgent',
  SERVICE: 'identityType.badge.service',
  MACHINE_TO_MACHINE: 'identityType.badge.machineToMachine',
};

/** Option and chart text for an identity type. */
export const identityTypeLabelKeys: Record<
  NhiIdentityType,
  TranslationKey<'nhi'>
> = {
  IOT_DEVICE: 'identityType.label.iotDevice',
  AI_AGENT: 'identityType.label.aiAgent',
  SERVICE: 'identityType.label.service',
  MACHINE_TO_MACHINE: 'identityType.label.machineToMachine',
};

/** Badge text for a lifecycle status. */
export const lifecycleStatusKeys: Record<
  NhiLifecycleStatus,
  TranslationKey<'nhi'>
> = {
  PROVISIONING: 'lifecycle.provisioning',
  ACTIVE: 'lifecycle.active',
  SUSPENDED: 'lifecycle.suspended',
  DECOMMISSIONED: 'lifecycle.decommissioned',
};

/** Badge text for a credential type. */
export const credentialTypeKeys: Record<
  NhiCredentialType,
  TranslationKey<'nhi'>
> = {
  API_KEY: 'credentialType.apiKey',
  CERTIFICATE: 'credentialType.certificate',
  MTLS: 'credentialType.mtls',
  JWT: 'credentialType.jwt',
  OAUTH: 'credentialType.oauth',
};
