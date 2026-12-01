import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  BadGatewayException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { federationSecrets } from './federation-secrets.js';
import { LdapOperationError } from './ldap.client.js';
import {
  BUILTIN_USER_FIELDS,
  DEFAULT_MAPPERS,
  GROUP_MAPPER,
  USER_ATTRIBUTE_MAPPER,
  parseGroupMapperConfig,
} from './ldap-mappers.js';
import {
  LdapSyncService,
  SyncInProgressError,
  createLdapClient,
  type SyncMode,
} from './ldap-sync.service.js';
import { CreateUserFederationDto } from './dto/create-user-federation.dto.js';
import { UpdateUserFederationDto } from './dto/update-user-federation.dto.js';
import {
  CreateFederationMapperDto,
  UpdateFederationMapperDto,
} from './dto/federation-mapper.dto.js';

@Injectable()
export class UserFederationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly ldapSync: LdapSyncService,
  ) {}

  async create(realmName: string, dto: CreateUserFederationDto) {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
    });
    if (!realm) throw new NotFoundException(`Realm '${realmName}' not found`);

    const existing = await this.prisma.userFederation.findUnique({
      where: { realmId_name: { realmId: realm.id, name: dto.name } },
    });
    if (existing)
      throw new ConflictException(`Federation '${dto.name}' already exists`);

    return this.prisma.userFederation.create({
      data: {
        realmId: realm.id,
        name: dto.name,
        providerType: dto.providerType ?? 'ldap',
        enabled: dto.enabled ?? true,
        priority: dto.priority ?? 0,
        connectionUrl: dto.connectionUrl,
        bindDn: dto.bindDn,
        bindCredential: federationSecrets.forCreate(
          this.crypto,
          dto.bindCredential,
        ),
        startTls: dto.startTls ?? false,
        connectionTimeout: dto.connectionTimeout ?? 5000,
        usersDn: dto.usersDn,
        userObjectClass: dto.userObjectClass ?? 'inetOrgPerson',
        usernameLdapAttr: dto.usernameLdapAttr ?? 'uid',
        rdnLdapAttr: dto.rdnLdapAttr ?? 'uid',
        uuidLdapAttr: dto.uuidLdapAttr ?? 'entryUUID',
        searchFilter: dto.searchFilter ?? null,
        syncMode: dto.syncMode ?? 'on_demand',
        syncPeriod: dto.syncPeriod ?? 3600,
        importEnabled: dto.importEnabled ?? true,
        editMode: dto.editMode ?? 'READ_ONLY',
        // New providers disable the users that leave the directory; the
        // column default ("ignore") keeps providers from before 0.21.0 as
        // they were.
        removeMissing: dto.removeMissing ?? 'disable',
        pageSize: dto.pageSize ?? 500,
        // What used to be hard-coded: mail, givenName and sn.
        mappers: { create: DEFAULT_MAPPERS },
      },
      include: { mappers: true },
    });
  }

  async findAll(realmName: string) {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
    });
    if (!realm) throw new NotFoundException(`Realm '${realmName}' not found`);

    return this.prisma.userFederation.findMany({
      where: { realmId: realm.id },
      orderBy: { priority: 'asc' },
    });
  }

  async findById(realmName: string, id: string) {
    const federation = await this.prisma.userFederation.findUnique({
      where: { id },
      // Only the realm's name: the full realm row (settings, encrypted
      // secrets) must never reach the admin API response.
      include: {
        realm: { select: { name: true } },
        mappers: { orderBy: { name: 'asc' } },
      },
    });
    if (!federation || federation.realm.name !== realmName) {
      throw new NotFoundException('User federation not found');
    }
    return federation;
  }

  async update(realmName: string, id: string, dto: UpdateUserFederationDto) {
    const federation = await this.findById(realmName, id);

    return this.prisma.userFederation.update({
      where: { id: federation.id },
      data: {
        name: dto.name,
        providerType: dto.providerType,
        enabled: dto.enabled,
        priority: dto.priority,
        connectionUrl: dto.connectionUrl,
        bindDn: dto.bindDn,
        bindCredential: federationSecrets.forUpdate(
          this.crypto,
          dto.bindCredential,
        ),
        startTls: dto.startTls,
        connectionTimeout: dto.connectionTimeout,
        usersDn: dto.usersDn,
        userObjectClass: dto.userObjectClass,
        usernameLdapAttr: dto.usernameLdapAttr,
        rdnLdapAttr: dto.rdnLdapAttr,
        uuidLdapAttr: dto.uuidLdapAttr,
        searchFilter: dto.searchFilter,
        syncMode: dto.syncMode,
        syncPeriod: dto.syncPeriod,
        importEnabled: dto.importEnabled,
        editMode: dto.editMode,
        removeMissing: dto.removeMissing,
        pageSize: dto.pageSize,
      },
    });
  }

  async remove(realmName: string, id: string) {
    const federation = await this.findById(realmName, id);
    return this.prisma.userFederation.delete({ where: { id: federation.id } });
  }

  async testConnection(realmName: string, id: string) {
    const federation = await this.findById(realmName, id);
    const client = createLdapClient(this.crypto, federation);
    return client.testConnection();
  }

  /**
   * Runs a full or changed-users sync now. A connection, bind or search
   * failure answers 502 with the LDAP error (and is recorded on the
   * provider and in the admin events); it never reports "0 users".
   */
  async syncUsers(
    realmName: string,
    id: string,
    mode: SyncMode = 'full',
    actor: { adminUserId?: string; ipAddress?: string } = {},
  ) {
    const federation = await this.findById(realmName, id);
    if (!federation.importEnabled) {
      throw new BadRequestException(
        'Import is disabled for this provider: enable importEnabled to sync users',
      );
    }
    try {
      return await this.ldapSync.sync(federation, mode, 'manual', actor);
    } catch (err) {
      if (err instanceof SyncInProgressError) {
        throw new ConflictException(err.message);
      }
      if (err instanceof LdapOperationError) {
        throw new BadGatewayException(err.message);
      }
      throw new InternalServerErrorException(
        'LDAP sync failed; see the server log',
      );
    }
  }

  // ─── Mappers ─────────────────────────────────────────────────────────────

  async listMappers(realmName: string, id: string) {
    return (await this.findById(realmName, id)).mappers;
  }

  async createMapper(
    realmName: string,
    id: string,
    dto: CreateFederationMapperDto,
  ) {
    const federation = await this.findById(realmName, id);
    const data = await this.checkMapper(federation.realmId, {
      name: dto.name,
      mapperType: dto.mapperType,
      ldapAttribute: dto.ldapAttribute ?? '',
      userAttribute: dto.userAttribute ?? '',
      config: dto.config ?? {},
    });
    try {
      return await this.prisma.userFederationMapper.create({
        data: { ...data, federationId: federation.id },
      });
    } catch (err) {
      throw this.duplicateName(err, dto.name);
    }
  }

  async updateMapper(
    realmName: string,
    id: string,
    mapperId: string,
    dto: UpdateFederationMapperDto,
  ) {
    const federation = await this.findById(realmName, id);
    const mapper = federation.mappers.find((m) => m.id === mapperId);
    if (!mapper) throw new NotFoundException('Mapper not found');
    const data = await this.checkMapper(federation.realmId, {
      name: dto.name ?? mapper.name,
      mapperType: dto.mapperType ?? mapper.mapperType,
      ldapAttribute: dto.ldapAttribute ?? mapper.ldapAttribute,
      userAttribute: dto.userAttribute ?? mapper.userAttribute,
      config: (dto.config ?? mapper.config ?? {}) as Record<string, unknown>,
    });
    try {
      return await this.prisma.userFederationMapper.update({
        where: { id: mapper.id },
        data,
      });
    } catch (err) {
      throw this.duplicateName(err, data.name);
    }
  }

  async removeMapper(realmName: string, id: string, mapperId: string) {
    const federation = await this.findById(realmName, id);
    const mapper = federation.mappers.find((m) => m.id === mapperId);
    if (!mapper) throw new NotFoundException('Mapper not found');
    return this.prisma.userFederationMapper.delete({
      where: { id: mapper.id },
    });
  }

  private async checkMapper(
    realmId: string,
    m: {
      name: string;
      mapperType: string;
      ldapAttribute: string;
      userAttribute: string;
      config: Record<string, unknown>;
    },
  ) {
    if (m.mapperType === USER_ATTRIBUTE_MAPPER) {
      if (!m.ldapAttribute) {
        throw new BadRequestException(
          'ldapAttribute is required for an attribute mapper',
        );
      }
      if (!m.userAttribute) {
        throw new BadRequestException(
          'userAttribute is required for an attribute mapper',
        );
      }
      if (
        !(BUILTIN_USER_FIELDS as readonly string[]).includes(m.userAttribute)
      ) {
        const custom = await this.prisma.customAttribute.findUnique({
          where: { realmId_name: { realmId, name: m.userAttribute } },
        });
        if (!custom) {
          throw new BadRequestException(
            `userAttribute must be ${BUILTIN_USER_FIELDS.join(', ')} or a custom attribute of the realm; '${m.userAttribute}' is neither`,
          );
        }
      }
      return { ...m, config: m.config as Prisma.InputJsonValue };
    }
    if (m.mapperType === GROUP_MAPPER) {
      const { config, problems } = parseGroupMapperConfig(m);
      if (!config) {
        throw new BadRequestException(
          `Invalid group mapper: ${problems.join('; ')}`,
        );
      }
      return {
        ...m,
        ldapAttribute: config.membershipLdapAttr,
        userAttribute: '',
        config: m.config as Prisma.InputJsonValue,
      };
    }
    throw new BadRequestException(`Unknown mapper type '${m.mapperType}'`);
  }

  private duplicateName(err: unknown, name: string): unknown {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      return new ConflictException(`A mapper named '${name}' already exists`);
    }
    return err;
  }

  /**
   * Called during login to verify LDAP credentials and optionally import the
   * user. A local user of that username is signed in only when it is linked
   * to the provider that verified the password: a directory must not vouch
   * for a local account, or for another provider's.
   */
  async authenticateViaFederation(
    realmId: string,
    username: string,
    password: string,
  ): Promise<{ authenticated: boolean; userId?: string }> {
    const federations = await this.prisma.userFederation.findMany({
      where: { realmId, enabled: true },
      orderBy: { priority: 'asc' },
      include: { mappers: true },
    });

    for (const federation of federations) {
      const client = createLdapClient(this.crypto, federation);
      const authenticated = await client.authenticate(username, password);
      if (!authenticated) continue;

      const user = await this.prisma.user.findUnique({
        where: { realmId_username: { realmId, username } },
      });
      if (user) {
        if (user.federationLink === federation.id) {
          return { authenticated: true, userId: user.id };
        }
        continue;
      }

      if (federation.importEnabled) {
        const ldapUser = await client.searchUser(username);
        if (ldapUser?.uid) {
          if (ldapUser.uid !== username) {
            // The directory matched case-insensitively ("Alice" → "alice").
            const linked = await this.prisma.user.findUnique({
              where: { realmId_username: { realmId, username: ldapUser.uid } },
            });
            if (linked) {
              if (linked.federationLink === federation.id) {
                return { authenticated: true, userId: linked.id };
              }
              continue;
            }
          }
          const created = await this.ldapSync.importUser(federation, ldapUser);
          return { authenticated: true, userId: created.id };
        }
      }
    }

    return { authenticated: false };
  }
}
