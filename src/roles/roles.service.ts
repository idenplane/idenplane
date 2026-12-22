import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Realm, Role } from '@prisma/client';
import type { PageRequest } from '../common/dto/pagination.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientsService } from '../clients/clients.service.js';
import { loadEffectiveRoles, wouldCreateCycle } from './effective-roles.js';
import type { CompositeRolesDto } from './dto/composite-roles.dto.js';

/** Counted with a role list, to tell composite roles apart. */
const COMPOSITE_COUNT = { _count: { select: { composites: true } } } as const;

/** A listed role, with `composite`: whether it contains other roles. */
function withComposite<T extends { _count?: { composites: number } }>(
  role: T,
): Omit<T, '_count'> & { composite: boolean } {
  const { _count, ...rest } = role;
  return { ...rest, composite: (_count?.composites ?? 0) > 0 };
}

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clientsService: ClientsService,
  ) {}

  // ─── Realm Roles ────────────────────────────────────────

  async createRealmRole(
    realm: Realm,
    name: string,
    description?: string,
    requireMfa?: boolean,
  ) {
    const existing = await this.prisma.role.findFirst({
      where: { realmId: realm.id, clientId: null, name },
    });
    if (existing) {
      throw new ConflictException(`Role '${name}' already exists`);
    }

    return this.prisma.role.create({
      data: { realmId: realm.id, name, description, requireMfa },
    });
  }

  async findRealmRoles(realm: Realm, page?: PageRequest) {
    const roles = await this.prisma.role.findMany({
      where: { realmId: realm.id, clientId: null },
      include: COMPOSITE_COUNT,
      orderBy: page ? [{ name: 'asc' }, { id: 'asc' }] : { name: 'asc' },
      ...(page && { skip: page.first, take: page.max }),
    });
    return roles.map(withComposite);
  }

  async findByName(realm: Realm, roleName: string) {
    const role = await this.prisma.role.findFirst({
      where: { realmId: realm.id, clientId: null, name: roleName },
    });
    if (!role) {
      throw new NotFoundException(`Role '${roleName}' not found`);
    }
    return role;
  }

  async updateRealmRole(
    realm: Realm,
    roleName: string,
    data: { name?: string; description?: string; requireMfa?: boolean },
  ) {
    const role = await this.prisma.role.findFirst({
      where: { realmId: realm.id, clientId: null, name: roleName },
    });
    if (!role) {
      throw new NotFoundException(`Role '${roleName}' not found`);
    }

    if (data.name && data.name !== roleName) {
      const existing = await this.prisma.role.findFirst({
        where: { realmId: realm.id, clientId: null, name: data.name },
      });
      if (existing) {
        throw new ConflictException(`Role '${data.name}' already exists`);
      }
    }

    return this.prisma.role.update({
      where: { id: role.id },
      data: {
        ...(data.requireMfa !== undefined && { requireMfa: data.requireMfa }),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && {
          description: data.description,
        }),
      },
    });
  }

  async deleteRealmRole(realm: Realm, roleName: string) {
    const role = await this.prisma.role.findFirst({
      where: { realmId: realm.id, clientId: null, name: roleName },
    });
    if (!role) {
      throw new NotFoundException(`Role '${roleName}' not found`);
    }
    await this.prisma.role.delete({ where: { id: role.id } });
  }

  // ─── Client Roles ──────────────────────────────────────

  // The `:clientId` URL param accepts either the human client_id string or
  // the row UUID — same shape as `/admin/realms/:r/clients/:id` CRUD. Route
  // through ClientsService.findByClientId so both forms work; previously the
  // raw param went into `realmId_clientId` which only matched the string.

  async createClientRole(
    realm: Realm,
    clientIdOrUuid: string,
    name: string,
    description?: string,
  ) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    const existing = await this.prisma.role.findFirst({
      where: { realmId: realm.id, clientId: client.id, name },
    });
    if (existing) {
      throw new ConflictException(
        `Role '${name}' already exists on client '${client.clientId}'`,
      );
    }
    return this.prisma.role.create({
      data: { realmId: realm.id, clientId: client.id, name, description },
    });
  }

  async findClientRoles(
    realm: Realm,
    clientIdOrUuid: string,
    page?: PageRequest,
  ) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    const roles = await this.prisma.role.findMany({
      where: { realmId: realm.id, clientId: client.id },
      include: COMPOSITE_COUNT,
      orderBy: { name: 'asc' },
      ...(page && { skip: page.first, take: page.max }),
    });
    return roles.map(withComposite);
  }

  /** One role of a client, by name. */
  async findClientRoleByName(
    realm: Realm,
    clientIdOrUuid: string,
    roleName: string,
  ) {
    const { role } = await this.clientRole(realm, clientIdOrUuid, roleName);
    return role;
  }

  /** Renames a client role or changes its description. */
  async updateClientRole(
    realm: Realm,
    clientIdOrUuid: string,
    roleName: string,
    data: { name?: string; description?: string },
  ) {
    const { client, role } = await this.clientRole(
      realm,
      clientIdOrUuid,
      roleName,
    );
    if (data.name && data.name !== roleName) {
      const existing = await this.prisma.role.findFirst({
        where: { realmId: realm.id, clientId: client.id, name: data.name },
      });
      if (existing) {
        throw new ConflictException(
          `Role '${data.name}' already exists on client '${client.clientId}'`,
        );
      }
    }
    return this.prisma.role.update({
      where: { id: role.id },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && {
          description: data.description,
        }),
      },
    });
  }

  /** Deletes a client role (and, through the database, its assignments). */
  async deleteClientRole(
    realm: Realm,
    clientIdOrUuid: string,
    roleName: string,
  ) {
    const { role } = await this.clientRole(realm, clientIdOrUuid, roleName);
    await this.prisma.role.delete({ where: { id: role.id } });
  }

  private async clientRole(
    realm: Realm,
    clientIdOrUuid: string,
    roleName: string,
  ) {
    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );
    const role = await this.prisma.role.findFirst({
      where: { realmId: realm.id, clientId: client.id, name: roleName },
    });
    if (!role) {
      throw new NotFoundException(
        `Role '${roleName}' not found on client '${client.clientId}'`,
      );
    }
    return { client, role };
  }

  // ─── Composite Roles ───────────────────────────────────

  /** The roles realm role `roleName` contains directly. */
  async getRealmRoleComposites(realm: Realm, roleName: string) {
    const role = await this.findByName(realm, roleName);
    return this.compositesOf(role);
  }

  /** The roles client role `roleName` contains directly. */
  async getClientRoleComposites(
    realm: Realm,
    clientIdOrUuid: string,
    roleName: string,
  ) {
    const { role } = await this.clientRole(realm, clientIdOrUuid, roleName);
    return this.compositesOf(role);
  }

  /** Adds roles to realm role `roleName`, making it composite. */
  async addRealmRoleComposites(
    realm: Realm,
    roleName: string,
    dto: CompositeRolesDto,
  ) {
    const role = await this.findByName(realm, roleName);
    return this.addComposites(realm, role, dto);
  }

  /** Adds roles to client role `roleName`, making it composite. */
  async addClientRoleComposites(
    realm: Realm,
    clientIdOrUuid: string,
    roleName: string,
    dto: CompositeRolesDto,
  ) {
    const { role } = await this.clientRole(realm, clientIdOrUuid, roleName);
    return this.addComposites(realm, role, dto);
  }

  /** Removes roles from realm role `roleName`. */
  async removeRealmRoleComposites(
    realm: Realm,
    roleName: string,
    dto: CompositeRolesDto,
  ) {
    const role = await this.findByName(realm, roleName);
    await this.removeComposites(realm, role, dto);
  }

  /** Removes roles from client role `roleName`. */
  async removeClientRoleComposites(
    realm: Realm,
    clientIdOrUuid: string,
    roleName: string,
    dto: CompositeRolesDto,
  ) {
    const { role } = await this.clientRole(realm, clientIdOrUuid, roleName);
    await this.removeComposites(realm, role, dto);
  }

  private async compositesOf(role: Role) {
    const links = await this.prisma.roleComposite.findMany({
      where: { parentRoleId: role.id },
      select: {
        childRole: { include: { client: { select: { clientId: true } } } },
      },
    });
    return links
      .map((l) => l.childRole)
      .sort(
        (a, b) =>
          (a.client?.clientId ?? '').localeCompare(b.client?.clientId ?? '') ||
          a.name.localeCompare(b.name),
      );
  }

  /**
   * Makes `parent` contain the roles `dto` names. Refused with 400 when one
   * of them is `parent` itself or already contains it, directly or through
   * other roles: the link would close a cycle.
   */
  private async addComposites(
    realm: Realm,
    parent: Role,
    dto: CompositeRolesDto,
  ) {
    const children = await this.resolveRoleRefs(realm, dto, true);
    if (children.length === 0) {
      throw new BadRequestException('At least one role must be provided');
    }
    if (children.some((c) => c.id === parent.id)) {
      throw new BadRequestException(
        `Role '${parent.name}' cannot contain itself`,
      );
    }
    if (
      await wouldCreateCycle(
        this.prisma,
        parent.id,
        children.map((c) => c.id),
      )
    ) {
      throw new BadRequestException(
        `A role being added already contains '${parent.name}' (directly or through other roles): adding it would create a cycle`,
      );
    }
    await this.prisma.roleComposite.createMany({
      data: children.map((c) => ({
        parentRoleId: parent.id,
        childRoleId: c.id,
      })),
      skipDuplicates: true,
    });
    return this.compositesOf(parent);
  }

  private async removeComposites(
    realm: Realm,
    parent: Role,
    dto: CompositeRolesDto,
  ) {
    const children = await this.resolveRoleRefs(realm, dto, false);
    await this.prisma.roleComposite.deleteMany({
      where: {
        parentRoleId: parent.id,
        childRoleId: { in: children.map((c) => c.id) },
      },
    });
  }

  /**
   * The roles of this realm `dto` names: realm roles by name, client roles
   * by client and name. With `strict`, a name that matches no role is a 404.
   */
  private async resolveRoleRefs(
    realm: Realm,
    dto: CompositeRolesDto,
    strict: boolean,
  ) {
    const found: Array<{
      id: string;
      name: string;
      clientId: string | null;
      client: { clientId: string } | null;
    }> = [];
    const missing: string[] = [];
    const realmNames = [...new Set(dto.realmRoles ?? [])];
    if (realmNames.length > 0) {
      const roles = await this.prisma.role.findMany({
        where: { realmId: realm.id, clientId: null, name: { in: realmNames } },
        select: { id: true, name: true, clientId: true },
      });
      found.push(...roles.map((r) => ({ ...r, client: null })));
      const names = new Set(roles.map((r) => r.name));
      missing.push(...realmNames.filter((n) => !names.has(n)));
    }
    for (const entry of dto.clientRoles ?? []) {
      const client = await this.clientsService.findByClientId(
        realm,
        entry.clientId,
      );
      const wanted = [...new Set(entry.roles)];
      const roles = await this.prisma.role.findMany({
        where: { realmId: realm.id, clientId: client.id, name: { in: wanted } },
        select: { id: true, name: true, clientId: true },
      });
      found.push(
        ...roles.map((r) => ({ ...r, client: { clientId: client.clientId } })),
      );
      const names = new Set(roles.map((r) => r.name));
      missing.push(
        ...wanted
          .filter((n) => !names.has(n))
          .map((n) => `${client.clientId}/${n}`),
      );
    }
    if (strict && missing.length > 0) {
      throw new NotFoundException(`Roles not found: ${missing.join(', ')}`);
    }
    return found;
  }

  // ─── Effective Roles ───────────────────────────────────

  /**
   * Every role user `userId` holds, direct, through groups and through
   * composites: what their tokens carry. Read from the database, not the
   * token cache, so it shows a change at once.
   */
  async getUserEffectiveRoles(
    realm: Realm,
    userId: string,
    page?: PageRequest,
  ) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    let roles = await loadEffectiveRoles(this.prisma, userId);
    if (page) {
      roles.sort((a, b) => {
        const aClientId = a.client?.clientId ?? '';
        const bClientId = b.client?.clientId ?? '';
        if (aClientId !== bClientId) return aClientId < bClientId ? -1 : 1;
        if (a.name === b.name) return 0;
        return a.name < b.name ? -1 : 1;
      });
      roles = roles.slice(page.first, page.first + page.max);
    }
    const realmRoles = roles
      .filter((r) => !r.client)
      .map((r) => r.name)
      .sort();
    const clientRoles: Record<string, string[]> = {};
    for (const r of roles) {
      if (r.client) (clientRoles[r.client.clientId] ??= []).push(r.name);
    }
    for (const names of Object.values(clientRoles)) names.sort();
    return { realmRoles, clientRoles };
  }

  // ─── Role Assignment ───────────────────────────────────

  async assignRealmRoles(realm: Realm, userId: string, roleNames: string[]) {
    const names = roleNames ?? [];
    if (names.length === 0) {
      throw new BadRequestException('At least one role name must be provided');
    }
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const roles = await this.prisma.role.findMany({
      where: { realmId: realm.id, clientId: null, name: { in: names } },
    });

    const foundNames = roles.map((r) => r.name);
    const missing = names.filter((n) => !foundNames.includes(n));
    if (missing.length > 0) {
      throw new NotFoundException(`Roles not found: ${missing.join(', ')}`);
    }

    await this.prisma.userRole.createMany({
      data: roles.map((role) => ({ userId, roleId: role.id })),
      skipDuplicates: true,
    });

    return { assigned: foundNames };
  }

  async getUserRealmRoles(realm: Realm, userId: string) {
    return this.prisma.role.findMany({
      where: {
        realmId: realm.id,
        clientId: null,
        userRoles: { some: { userId } },
      },
      orderBy: { name: 'asc' },
    });
  }

  async removeUserRealmRoles(
    realm: Realm,
    userId: string,
    roleNames: string[],
  ) {
    const names = roleNames ?? [];
    if (names.length === 0) {
      throw new BadRequestException('At least one role name must be provided');
    }
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const roles = await this.prisma.role.findMany({
      where: { realmId: realm.id, clientId: null, name: { in: names } },
    });

    await this.prisma.userRole.deleteMany({
      where: {
        userId,
        roleId: { in: roles.map((r) => r.id) },
      },
    });

    return { removed: names };
  }

  // ─── Client Role Assignment ─────────────────────────────

  async assignClientRoles(
    realm: Realm,
    userId: string,
    clientIdOrUuid: string,
    roleNames: string[],
  ) {
    const names = roleNames ?? [];
    if (names.length === 0) {
      throw new BadRequestException('At least one role name must be provided');
    }

    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
    });
    if (!user) {
      throw new NotFoundException(`User '${userId}' not found`);
    }

    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );

    const roles = await this.prisma.role.findMany({
      where: {
        realmId: realm.id,
        clientId: client.id,
        name: { in: names },
      },
    });

    await this.prisma.userRole.createMany({
      data: roles.map((role) => ({ userId, roleId: role.id })),
      skipDuplicates: true,
    });

    return { assigned: roles.map((r) => r.name) };
  }

  async removeUserClientRoles(
    realm: Realm,
    userId: string,
    clientIdOrUuid: string,
    roleNames: string[],
  ) {
    const names = roleNames ?? [];
    if (names.length === 0) {
      throw new BadRequestException('At least one role name must be provided');
    }

    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );

    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const roles = await this.prisma.role.findMany({
      where: {
        realmId: realm.id,
        clientId: client.id,
        name: { in: names },
      },
    });

    await this.prisma.userRole.deleteMany({
      where: {
        userId,
        roleId: { in: roles.map((r) => r.id) },
      },
    });

    return { removed: names };
  }

  async getUserClientRoles(
    realm: Realm,
    userId: string,
    clientIdOrUuid: string,
  ) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
    });
    if (!user) {
      throw new NotFoundException(`User '${userId}' not found`);
    }

    const client = await this.clientsService.findByClientId(
      realm,
      clientIdOrUuid,
    );

    return this.prisma.role.findMany({
      where: {
        realmId: realm.id,
        clientId: client.id,
        userRoles: { some: { userId } },
      },
      orderBy: { name: 'asc' },
    });
  }
}
