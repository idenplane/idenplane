import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACR_AMR_MAPPER_TYPE,
  AUDIENCE_MAPPER_TYPE,
  DEFAULT_MAPPER_TARGETS,
  MAPPER_TARGET_CONFIG_KEYS,
  PROTOCOL_MAPPER_TYPES,
  REALM_ROLE_MAPPER_TYPE,
  RESERVED_CLAIMS,
  USER_MODEL_ATTRIBUTES,
} from '../scopes/protocol-mapper.executor.js';

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function assertMapperConfig(
  mapperType: string,
  config: Record<string, unknown>,
): void {
  if (!PROTOCOL_MAPPER_TYPES.some((type) => type === mapperType)) {
    throw new BadRequestException('Unsupported mapperType');
  }
  // These mappers have fixed output names and ignore claim.name.
  if (
    mapperType === 'oidc-full-name-mapper' ||
    mapperType === ACR_AMR_MAPPER_TYPE
  ) {
    return;
  }
  if (mapperType === AUDIENCE_MAPPER_TYPE) {
    if (
      !hasText(config['included.client.audience']) &&
      !hasText(config['included.custom.audience'])
    ) {
      throw new BadRequestException(
        "An audience mapper requires config['included.client.audience'] or config['included.custom.audience']",
      );
    }
    return;
  }
  const claim = config['claim.name'];
  if (
    claim !== undefined ||
    mapperType === 'oidc-usermodel-attribute-mapper' ||
    mapperType === 'oidc-hardcoded-claim-mapper' ||
    mapperType === REALM_ROLE_MAPPER_TYPE
  ) {
    if (!hasText(claim)) {
      throw new BadRequestException(
        `${mapperType} requires a non-empty config['claim.name']`,
      );
    }
    if (RESERVED_CLAIMS.has(claim.trim()) || claim.trim() === '__proto__') {
      throw new BadRequestException("config['claim.name'] is reserved");
    }
  }
  switch (mapperType) {
    case 'oidc-usermodel-attribute-mapper':
      if (
        !USER_MODEL_ATTRIBUTES.some((key) => key === config['user.attribute'])
      ) {
        throw new BadRequestException(
          `config['user.attribute'] must be one of ${USER_MODEL_ATTRIBUTES.join(', ')}`,
        );
      }
      break;
    case 'oidc-hardcoded-claim-mapper':
      if (config['claim.value'] == null) {
        throw new BadRequestException("Missing config['claim.value']");
      }
      break;
  }
}

/**
 * A PUT replaces the config except for omitted switches. A new mapper
 * starts with all three switches on, as in the Keycloak admin console.
 */
export function protocolMapperConfig(
  mapperType: string,
  config: Record<string, unknown>,
  stored?: Prisma.JsonValue,
): Prisma.InputJsonObject {
  const targets: Record<string, unknown> = {};
  const previous = stored === undefined ? DEFAULT_MAPPER_TARGETS : stored;
  for (const key of Object.values(MAPPER_TARGET_CONFIG_KEYS)) {
    if (previous && typeof previous === 'object' && key in previous) {
      targets[key] = (previous as Record<string, unknown>)[key];
    }
    if (!(key in config)) continue;
    const value = config[key];
    if (typeof value !== 'boolean' && value !== 'true' && value !== 'false') {
      throw new BadRequestException(`config['${key}'] must be true or false`);
    }
  }
  assertMapperConfig(mapperType, config);
  return { ...targets, ...config } as Prisma.InputJsonObject;
}
