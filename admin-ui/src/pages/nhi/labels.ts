import type { TranslationKey } from '../../i18n';
import type {
  NhiCredentialType,
  NhiIdentityType,
  NhiLifecycleStatus,
} from '../../types';

/** Badge text for an identity type (`nhi` namespace keys, translated at render). */
export const identityTypeBadgeKeys: Record<
  NhiIdentityType,
  TranslationKey<'nhi'>
> = {
  IOT_DEVICE: 'identityType.badge.iotDevice',
  AI_AGENT: 'identityType.badge.aiAgent',
  BOT: 'identityType.badge.bot',
  MACHINE_TO_MACHINE: 'identityType.badge.machineToMachine',
};

/** Option and chart text for an identity type. */
export const identityTypeLabelKeys: Record<
  NhiIdentityType,
  TranslationKey<'nhi'>
> = {
  IOT_DEVICE: 'identityType.label.iotDevice',
  AI_AGENT: 'identityType.label.aiAgent',
  BOT: 'identityType.label.bot',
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
