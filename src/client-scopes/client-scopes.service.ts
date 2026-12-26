import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientsService } from '../clients/clients.service.js';
import { CreateClientScopeDto } from './dto/create-client-scope.dto.js';
import { UpdateClientScopeDto } from './dto/update-client-scope.dto.js';
import type {
  CreateProtocolMapperDto,
  UpdateProtocolMapperDto,
} from './dto/protocol-mapper.dto.js';
import { protocolMapperConfig } from './protocol-mapper-config.js';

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
    if (dto.protocol !== undefined && dto.protocol !== 'openid-connect')
      throw new BadRequestException('Only openid-connect is supported');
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
    const previous = await this.findById(realm, scopeId);
    if (
      dto.protocol !== undefined &&
      dto.protocol !== 'openid-connect' &&
      dto.protocol !== previous.protocol
    )
      throw new BadRequestException('Only openid-connect is supported');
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
    data: CreateProtocolMapperDto,
  ) {
    if (data.protocol !== undefined && data.protocol !== 'openid-connect')
      throw new BadRequestException('Only openid-connect is supported');
    const resolvedMapperType = data.mapperType ?? data.protocolMapper;
    if (!resolvedMapperType) {
      throw new BadRequestException(
        'mapperType (or protocolMapper) is required',
      );
    }
    if (data.protocolMapper && data.protocolMapper !== resolvedMapperType) {
      throw new BadRequestException('mapperType and protocolMapper must match');
    }
    const config = protocolMapperConfig(resolvedMapperType, data.config ?? {});
    await this.findById(realm, scopeId);
    return this.prisma.protocolMapper.create({
      data: {
        clientScopeId: scopeId,
        name: data.name,
        mapperType: resolvedMapperType,
        protocol: data.protocol ?? 'openid-connect',
        config,
      },
    });
  }

  async updateMapper(
    realm: Realm,
    scopeId: string,
    mapperId: string,
    data: UpdateProtocolMapperDto,
  ) {
    const existing = await this.requireMapper(realm, scopeId, mapperId);
    if (
      (data.mapperType && data.mapperType !== existing.mapperType) ||
      (data.protocolMapper && data.protocolMapper !== existing.mapperType) ||
      (data.protocol && data.protocol !== existing.protocol)
    ) {
      throw new BadRequestException('Cannot change mapperType or protocol');
    }
    return this.prisma.protocolMapper.update({
      where: { id: mapperId },
      data: {
        name: data.name,
        config: data.config
          ? protocolMapperConfig(
              existing.mapperType,
              data.config,
              existing.config,
            )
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
      select: { id: true, mapperType: true, protocol: true, config: true },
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
