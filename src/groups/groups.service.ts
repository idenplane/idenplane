import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import type { PageRequest } from '../common/dto/pagination.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateGroupDto } from './dto/create-group.dto.js';
import type { UpdateGroupDto } from './dto/update-group.dto.js';
import {
  LdapWriteService,
  ldapWriteFailed,
  type FederatedUserRef,
  type LdapUndo,
} from '../user-federation/ldap-write.service.js';

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
  ) {}

  async create(realm: Realm, dto: CreateGroupDto) {
    const existing = await this.prisma.group.findFirst({
      where: { realmId: realm.id, name: dto.name },
    });
    if (existing) {
      throw new ConflictException(`Group "${dto.name}" already exists`);
    }

    if (dto.parentId) {
      const parent = await this.prisma.group.findFirst({
        where: { id: dto.parentId, realmId: realm.id },
      });
      if (!parent) {
        throw new NotFoundException('Parent group not found');
      }
    }

    return this.prisma.group.create({
      data: {
        realmId: realm.id,
        name: dto.name,
        description: dto.description,
        parentId: dto.parentId,
        requireMfa: dto.requireMfa,
      },
    });
  }

  async findAll(realm: Realm, page?: PageRequest) {
    return this.prisma.group.findMany({
      where: { realmId: realm.id },
      include: {
        _count: { select: { userGroups: true } },
      },
      orderBy: page ? [{ name: 'asc' }, { id: 'asc' }] : { name: 'asc' },
      ...(page && { skip: page.first, take: page.max }),
    });
  }

  async findById(realm: Realm, groupId: string) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, realmId: realm.id },
      include: {
        children: { orderBy: { name: 'asc' } },
        _count: { select: { userGroups: true, groupRoles: true } },
      },
    });
    if (!group) throw new NotFoundException('Group not found');
    return group;
  }

  async update(realm: Realm, groupId: string, dto: UpdateGroupDto) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, realmId: realm.id },
    });
    if (!group) throw new NotFoundException('Group not found');

    if (dto.parentId === groupId) {
      throw new ConflictException('A group cannot be its own parent');
    }
    // A parent id alone could name a group of any realm, whose roles the
    // members would then inherit.
    if (dto.parentId) {
      const parent = await this.prisma.group.findFirst({
        where: { id: dto.parentId, realmId: realm.id },
        select: { id: true },
      });
      if (!parent) throw new NotFoundException('Parent group not found');
    }

    return this.prisma.group.update({
      where: { id: groupId },
      data: {
        name: dto.name,
        description: dto.description,
        parentId: dto.parentId,
        requireMfa: dto.requireMfa,
      },
    });
  }

  async delete(realm: Realm, groupId: string) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, realmId: realm.id },
    });
    if (!group) throw new NotFoundException('Group not found');

    await this.prisma.group.delete({ where: { id: groupId } });
  }

  // ─── Membership ──────────────────────────────

  async getMembers(realm: Realm, groupId: string, page?: PageRequest) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, realmId: realm.id },
    });
    if (!group) throw new NotFoundException('Group not found');

    const memberships = await this.prisma.userGroup.findMany({
      where: { groupId },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            email: true,
            emailVerified: true,
            firstName: true,
            lastName: true,
            enabled: true,
            createdAt: true,
          },
        },
      },
      orderBy: { user: { username: 'asc' } },
      ...(page && { skip: page.first, take: page.max }),
    });

    return memberships.map((m) => m.user);
  }

  async addUserToGroup(realm: Realm, userId: string, groupId: string) {
    const [user, group] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: userId, realmId: realm.id } }),
      this.prisma.group.findFirst({
        where: { id: groupId, realmId: realm.id },
      }),
    ]);
    if (!user) throw new NotFoundException('User not found');
    if (!group) throw new NotFoundException('Group not found');

    // A user of a WRITABLE LDAP provider, in a group a group mapper reads:
    // the membership is written to LDAP first (else the next sync would
    // take it away); if LDAP refuses, nothing changes here.
    const ldap = await this.writeMembership(user, group.name, 'add');
    try {
      await this.prisma.userGroup.upsert({
        where: { userId_groupId: { userId, groupId } },
        create: { userId, groupId },
        update: {},
      });
    } catch (err) {
      await ldap?.undo();
      throw err;
    }
  }

  async removeUserFromGroup(realm: Realm, userId: string, groupId: string) {
    // Both ids must be of this realm: either could name another realm's.
    const membership = await this.prisma.userGroup.findFirst({
      where: {
        userId,
        groupId,
        user: { realmId: realm.id },
        group: { realmId: realm.id },
      },
      select: {
        id: true,
        user: {
          select: {
            id: true,
            username: true,
            federationLink: true,
            federationExternalId: true,
          },
        },
        group: { select: { name: true } },
      },
    });
    if (!membership) return;
    const ldap = await this.writeMembership(
      membership.user,
      membership.group.name,
      'remove',
    );
    try {
      await this.prisma.userGroup.deleteMany({
        where: { id: membership.id },
      });
    } catch (err) {
      await ldap?.undo();
      throw err;
    }
  }

  /** The LDAP write-back of a membership change (WRITABLE providers). */
  private async writeMembership(
    user: FederatedUserRef,
    groupName: string,
    operation: 'add' | 'remove',
  ): Promise<LdapUndo | null> {
    if (!user.federationLink || !this.ldapWrite) return null;
    try {
      return await this.ldapWrite.writeGroupMembership(
        user,
        groupName,
        operation,
      );
    } catch (err) {
      throw ldapWriteFailed(err);
    }
  }

  async getUserGroups(realm: Realm, userId: string, page?: PageRequest) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
    });
    if (!user) throw new NotFoundException('User not found');

    const memberships = await this.prisma.userGroup.findMany({
      where: { userId },
      include: { group: true },
      orderBy: page
        ? [{ group: { name: 'asc' } }, { id: 'asc' }]
        : { group: { name: 'asc' } },
      ...(page && { skip: page.first, take: page.max }),
    });

    return memberships.map((m) => m.group);
  }

  // ─── Group Role Mappings ─────────────────────

  async getGroupRoles(realm: Realm, groupId: string) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, realmId: realm.id },
    });
    if (!group) throw new NotFoundException('Group not found');

    // Realm roles only; client roles are under role-mappings/clients/:clientId.
    const mappings = await this.prisma.groupRole.findMany({
      where: { groupId, role: { clientId: null } },
      include: { role: true },
      orderBy: { role: { name: 'asc' } },
    });

    return mappings.map((m) => m.role);
  }

  async assignRolesToGroup(realm: Realm, groupId: string, roleNames: string[]) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, realmId: realm.id },
    });
    if (!group) throw new NotFoundException('Group not found');

    const roles = await this.prisma.role.findMany({
      where: { realmId: realm.id, clientId: null, name: { in: roleNames } },
    });

    const foundNames = roles.map((r) => r.name);
    const missing = roleNames.filter((n) => !foundNames.includes(n));
    if (missing.length > 0) {
      throw new NotFoundException(`Roles not found: ${missing.join(', ')}`);
    }

    await this.prisma.groupRole.createMany({
      data: roles.map((role) => ({ groupId, roleId: role.id })),
      skipDuplicates: true,
    });

    return { assigned: foundNames };
  }

  async removeRolesFromGroup(
    realm: Realm,
    groupId: string,
    roleNames: string[],
  ) {
    const roles = await this.prisma.role.findMany({
      where: { realmId: realm.id, clientId: null, name: { in: roleNames } },
    });

    const roleIds = roles.map((r) => r.id);

    await this.prisma.groupRole.deleteMany({
      where: { groupId, roleId: { in: roleIds } },
    });
  }

  // ─── Group Client Role Mappings ──────────────

  /** The roles of client `clientIdOrUuid` assigned to the group. */
  async getGroupClientRoles(
    realm: Realm,
    groupId: string,
    clientIdOrUuid: string,
  ) {
    await this.findGroup(realm, groupId);
    const client = await this.findClient(realm, clientIdOrUuid);
    const mappings = await this.prisma.groupRole.findMany({
      where: { groupId, role: { clientId: client.id } },
      include: { role: true },
      orderBy: { role: { name: 'asc' } },
    });
    return mappings.map((m) => m.role);
  }

  /** Assigns roles of client `clientIdOrUuid` to the group. */
  async assignClientRolesToGroup(
    realm: Realm,
    groupId: string,
    clientIdOrUuid: string,
    roleNames: string[],
  ) {
    if (roleNames.length === 0) {
      throw new BadRequestException('At least one role name must be provided');
    }
    await this.findGroup(realm, groupId);
    const client = await this.findClient(realm, clientIdOrUuid);
    const roles = await this.prisma.role.findMany({
      where: {
        realmId: realm.id,
        clientId: client.id,
        name: { in: roleNames },
      },
    });
    const foundNames = roles.map((r) => r.name);
    const missing = roleNames.filter((n) => !foundNames.includes(n));
    if (missing.length > 0) {
      throw new NotFoundException(
        `Roles not found on client '${client.clientId}': ${missing.join(', ')}`,
      );
    }
    await this.prisma.groupRole.createMany({
      data: roles.map((role) => ({ groupId, roleId: role.id })),
      skipDuplicates: true,
    });
    return { assigned: foundNames };
  }

  /** Removes roles of client `clientIdOrUuid` from the group. */
  async removeClientRolesFromGroup(
    realm: Realm,
    groupId: string,
    clientIdOrUuid: string,
    roleNames: string[],
  ) {
    await this.findGroup(realm, groupId);
    const client = await this.findClient(realm, clientIdOrUuid);
    const roles = await this.prisma.role.findMany({
      where: {
        realmId: realm.id,
        clientId: client.id,
        name: { in: roleNames },
      },
      select: { id: true },
    });
    await this.prisma.groupRole.deleteMany({
      where: { groupId, roleId: { in: roles.map((r) => r.id) } },
    });
  }

  private async findGroup(realm: Realm, groupId: string) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, realmId: realm.id },
    });
    if (!group) throw new NotFoundException('Group not found');
    return group;
  }

  /**
   * A client of the realm, by its client_id or else its database id (like
   * ClientsService.findByClientId).
   */
  private async findClient(realm: Realm, clientIdOrUuid: string) {
    const select = { id: true, clientId: true } as const;
    const client =
      (await this.prisma.client.findFirst({
        where: { realmId: realm.id, clientId: clientIdOrUuid },
        select,
      })) ??
      (await this.prisma.client.findFirst({
        where: { realmId: realm.id, id: clientIdOrUuid },
        select,
      }));
    if (!client) {
      throw new NotFoundException(`Client '${clientIdOrUuid}' not found`);
    }
    return client;
  }
}
