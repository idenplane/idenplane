import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientsService } from '../clients/clients.service.js';
import { CreateClientScopeDto } from './dto/create-client-scope.dto.js';
import { UpdateClientScopeDto } from './dto/update-client-scope.dto.js';
import {
  DEFAULT_MAPPER_TARGETS,
  MAPPER_TARGET_CONFIG_KEYS,
} from '../scopes/protocol-mapper.executor.js';

const TARGET_KEYS: readonly string[] = Object.values(MAPPER_TARGET_CONFIG_KEYS);

/**
 * A target switch is `true` or `false` (as a boolean or, like Keycloak's
 * exports, a string): anything else would silently read as "left out".
 */
function assertMapperTargets(config: Record<string, unknown>): void {
  for (const key of TARGET_KEYS) {
    if (!(key in config)) continue;
    const value = config[key];
    if (![true, false, 'true', 'false'].includes(value as never)) {
      throw new BadRequestException(`config['${key}'] must be true or false`);
    }
  }
}

/** The target switches a stored mapper config has. */
function storedMapperTargets(config: unknown): Record<string, unknown> {
  const stored = (config ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    TARGET_KEYS.filter((key) => key in stored).map((key) => [key, stored[key]]),
  );
}

/** An assignment that already exists is a 409, not a server error. */
async function alreadyAssignedAsConflict<T>(create: Promise<T>): Promise<T> {
  try {
    return await create;
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') {
      throw new ConflictException(
        'The client scope is already assigned to this client',
      );
    }
    throw err;
  }
}

@Injectable()
export class ClientScopesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clientsService: ClientsService,
  ) {}

  async findAll(realm: Realm) {
    return this.prisma.clientScope.findMany({
      where: { realmId: realm.id },
      include: { protocolMappers: true },
      orderBy: { name: 'asc' },
    });
  }

  async findById(realm: Realm, scopeId: string) {
    const scope = await this.prisma.clientScope.findFirst({
      where: { id: scopeId, realmId: realm.id },
      include: { protocolMappers: true },
    });
    if (!scope) {
      throw new NotFoundException(`Client scope '${scopeId}' not found`);
    }
    return scope;
  }

  async create(realm: Realm, dto: CreateClientScopeDto) {
    const existing = await this.prisma.clientScope.findUnique({
      where: { realmId_name: { realmId: realm.id, name: dto.name } },
    });
    if (existing) {
      throw new ConflictException(`Scope '${dto.name}' already exists`);
    }

    return this.prisma.clientScope.create({
      data: {
        realmId: realm.id,
        name: dto.name,
        description: dto.description,
        protocol: dto.protocol ?? 'openid-connect',
      },
      include: { protocolMappers: true },
    });
  }

  async update(realm: Realm, scopeId: string, dto: UpdateClientScopeDto) {
    await this.findById(realm, scopeId);
    return this.prisma.clientScope.update({
      where: { id: scopeId },
      data: {
        description: dto.description,
        protocol: dto.protocol,
      },
      include: { protocolMappers: true },
    });
  }

  async remove(realm: Realm, scopeId: string) {
    const scope = await this.findById(realm, scopeId);
    if (scope.builtIn) {
      throw new ConflictException('Cannot delete built-in scopes');
    }
    await this.prisma.clientScope.delete({ where: { id: scopeId } });
  }

  // Protocol mapper management
  async getMappers(realm: Realm, scopeId: string) {
    // Confirm the scope belongs to this realm before returning its mappers.
    await this.findById(realm, scopeId);
    return this.prisma.protocolMapper.findMany({
      where: { clientScopeId: scopeId },
      orderBy: { name: 'asc' },
    });
  }

  async addMapper(
    realm: Realm,
    scopeId: string,
    data: {
      name: string;
      mapperType?: string;
      protocolMapper?: string;
      protocol?: string;
      config?: Record<string, unknown>;
    },
  ) {
    const resolvedMapperType = data.mapperType ?? data.protocolMapper;
    if (!resolvedMapperType) {
      throw new BadRequestException(
        'mapperType (or protocolMapper) is required',
      );
    }
    const config = data.config ?? {};
    assertMapperTargets(config);
    await this.findById(realm, scopeId);
    return this.prisma.protocolMapper.create({
      data: {
        clientScopeId: scopeId,
        name: data.name,
        mapperType: resolvedMapperType,
        protocol: data.protocol ?? 'openid-connect',
        // A switch left out is on, as the Keycloak admin console creates
        // a mapper: its claims go to the access token, the ID token and
        // UserInfo.
        config: {
          ...DEFAULT_MAPPER_TARGETS,
          ...config,
        } as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async updateMapper(
    realm: Realm,
    scopeId: string,
    mapperId: string,
    data: {
      name?: string;
      config?: Record<string, unknown>;
    },
  ) {
    if (data.config) assertMapperTargets(data.config);
    const existing = await this.requireMapper(realm, scopeId, mapperId);
    return this.prisma.protocolMapper.update({
      where: { id: mapperId },
      data: {
        name: data.name,
        // A new config replaces the old one, except for the target switches
        // it leaves out: those keep their stored values, so editing a claim
        // name does not move the claim to another token.
        config: data.config
          ? ({
              ...storedMapperTargets(existing.config),
              ...data.config,
            } as unknown as Prisma.InputJsonValue)
          : undefined,
      },
    });
  }

  async removeMapper(realm: Realm, scopeId: string, mapperId: string) {
    await this.requireMapper(realm, scopeId, mapperId);
    await this.prisma.protocolMapper.delete({ where: { id: mapperId } });
  }

  /**
   * The mapper must belong to this scope, and the scope to this realm: a
   * mapper id alone could name a mapper of any realm.
   */
  private async requireMapper(realm: Realm, scopeId: string, mapperId: string) {
    const scope = await this.findById(realm, scopeId);
    const mapper = await this.prisma.protocolMapper.findFirst({
      where: { id: mapperId, clientScopeId: scope.id },
      select: { id: true, config: true },
    });
    if (!mapper) {
      throw new NotFoundException(`Protocol mapper '${mapperId}' not found`);
    }
    return mapper;
  }

  // ── Client scope assignments ────────────────────────────────
  // The `:clientId` URL param accepts the human client_id string OR the row
  // UUID — same shape as `/admin/realms/:r/clients/:id` CRUD. Resolve via
  // ClientsService.findByClientId (which handles both) before any FK query,
  // so a caller passing either form gets the same answer instead of 404.

  async getDefaultScopes(realm: Realm, clientIdOrUuid: string) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    return this.prisma.clientDefaultScope.findMany({
      where: { clientId: client.id },
      include: { clientScope: true },
    });
  }

  async assignDefaultScope(
    realm: Realm,
    clientIdOrUuid: string,
    clientScopeId: string,
  ) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    await this.findById(realm, clientScopeId);
    return alreadyAssignedAsConflict(
      this.prisma.clientDefaultScope.create({
        data: { clientId: client.id, clientScopeId },
      }),
    );
  }

  async removeDefaultScope(
    realm: Realm,
    clientIdOrUuid: string,
    clientScopeId: string,
  ) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    await this.prisma.clientDefaultScope.deleteMany({
      where: { clientId: client.id, clientScopeId },
    });
  }

  async getOptionalScopes(realm: Realm, clientIdOrUuid: string) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    return this.prisma.clientOptionalScope.findMany({
      where: { clientId: client.id },
      include: { clientScope: true },
    });
  }

  async assignOptionalScope(
    realm: Realm,
    clientIdOrUuid: string,
    clientScopeId: string,
  ) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    await this.findById(realm, clientScopeId);
    return alreadyAssignedAsConflict(
      this.prisma.clientOptionalScope.create({
        data: { clientId: client.id, clientScopeId },
      }),
    );
  }

  async removeOptionalScope(
    realm: Realm,
    clientIdOrUuid: string,
    clientScopeId: string,
  ) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    await this.prisma.clientOptionalScope.deleteMany({
      where: { clientId: client.id, clientScopeId },
    });
  }
}
