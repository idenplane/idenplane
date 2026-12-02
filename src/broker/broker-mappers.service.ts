import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { IdentityProvider, Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { RolesService } from '../roles/roles.service.js';
import { GroupsService } from '../groups/groups.service.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import {
  checkIdpMapper,
  mappedValue,
  mapperApplies,
  type IdpMapperSettings,
} from '../identity-providers/idp-mappers.js';
import {
  grantTargetId,
  resolveMapperTarget,
  type MapperTarget,
} from '../identity-providers/idp-mapper-targets.js';

interface Planned {
  id: string;
  mapper: IdpMapperSettings;
  target: MapperTarget;
  targetId: string;
}

/**
 * Applies an identity provider's mappers (see idp-mappers.ts) to the user a
 * sign-in through it resolved to. Roles and group memberships go through
 * RolesService and GroupsService, custom attributes through
 * CustomAttributesService, as an admin's would.
 *
 * Each grant a mapper makes is recorded, so a FORCE mapper whose claim no
 * longer matches takes back what it gave, and only that: a role an admin
 * assigned, or another mapper still gives, stays.
 */
@Injectable()
export class BrokerMappersService {
  private readonly logger = new Logger(BrokerMappersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: RolesService,
    private readonly groups: GroupsService,
    private readonly attributes: CustomAttributesService,
  ) {}

  /**
   * @param firstLogin the sign-in that created or linked the account: IMPORT
   *   mappers apply only then.
   */
  async apply(
    idp: Pick<IdentityProvider, 'id' | 'alias' | 'realmId'>,
    claims: Record<string, unknown> | undefined,
    userId: string,
    firstLogin: boolean,
  ): Promise<void> {
    const rows = await this.prisma.identityProviderMapper.findMany({
      where: { identityProviderId: idp.id },
      orderBy: { name: 'asc' },
    });
    if (rows.length === 0) return;
    const realm = await this.prisma.realm.findUnique({
      where: { id: idp.realmId },
    });
    if (!realm) return;

    const planned: Planned[] = [];
    for (const row of rows) {
      const checked = checkIdpMapper({ ...row });
      if (!checked.ok) {
        this.skip(idp, row.name, checked.errors.join('; '));
        continue;
      }
      const mapper = checked.mapper;
      if (mapper.syncMode === 'IMPORT' && !firstLogin) continue;
      const target = await resolveMapperTarget(this.prisma, realm, mapper);
      if (!target.ok) {
        this.skip(idp, mapper.name, target.error);
        continue;
      }
      planned.push({
        id: row.id,
        mapper,
        target: target.target,
        targetId: grantTargetId(target.target),
      });
    }

    // Grants first, then what is taken back: a role another mapper still
    // gives (or now records) is never removed by the one that stops.
    const wanted = new Set<string>();
    const removals: Planned[] = [];
    for (const p of planned) {
      if (p.mapper.mapperType === 'attribute') {
        const value = mappedValue(p.mapper, claims);
        if (value !== undefined) {
          await this.setAttribute(realm, idp, p, userId, value);
        } else if (p.mapper.syncMode === 'FORCE') {
          removals.push(p);
        }
        continue;
      }
      if (mapperApplies(p.mapper, claims)) {
        wanted.add(p.targetId);
        await this.grant(realm, p, userId);
      } else if (p.mapper.syncMode === 'FORCE') {
        removals.push(p);
      }
    }
    for (const p of removals) {
      await this.takeBack(realm, p, userId, wanted);
    }
  }

  private skip(
    idp: Pick<IdentityProvider, 'alias'>,
    mapper: string,
    why: string,
  ): void {
    this.logger.warn(
      `Identity provider '${idp.alias}': mapper '${mapper}' skipped (${why})`,
    );
  }

  /** Gives the role or group, recording the grant when this mapper gave it. */
  private async grant(realm: Realm, p: Planned, userId: string) {
    const target = p.target;
    let has: boolean;
    if (target.kind === 'role') {
      has =
        (await this.prisma.userRole.findFirst({
          where: { userId, roleId: target.roleId },
          select: { id: true },
        })) !== null;
      if (!has) {
        if (target.clientId) {
          await this.roles.assignClientRoles(realm, userId, target.clientId, [
            target.roleName,
          ]);
        } else {
          await this.roles.assignRealmRoles(realm, userId, [target.roleName]);
        }
      }
    } else if (target.kind === 'group') {
      has =
        (await this.prisma.userGroup.findFirst({
          where: { userId, groupId: target.groupId },
          select: { id: true },
        })) !== null;
      if (!has) {
        await this.groups.addUserToGroup(realm, userId, target.groupId);
      }
    } else {
      return;
    }
    // Recorded when this mapper gave it, or when another mapper's grant
    // holds it: then either taking it back leaves it to the other.
    const heldByMapper =
      !has ||
      (await this.prisma.identityProviderMapperGrant.findFirst({
        where: { userId, targetId: p.targetId },
        select: { id: true },
      })) !== null;
    if (heldByMapper) await this.record(p, userId);
  }

  /**
   * Takes back what this mapper gave, unless an admin gave it (no grant of
   * this mapper), or another mapper still gives it.
   */
  private async takeBack(
    realm: Realm,
    p: Planned,
    userId: string,
    wanted: Set<string>,
  ) {
    const mine = await this.prisma.identityProviderMapperGrant.findUnique({
      where: {
        mapperId_userId_targetId: {
          mapperId: p.id,
          userId,
          targetId: p.targetId,
        },
      },
      select: { id: true },
    });
    if (!mine) return;
    await this.prisma.identityProviderMapperGrant.delete({
      where: { id: mine.id },
    });
    if (wanted.has(p.targetId)) return;
    const others = await this.prisma.identityProviderMapperGrant.findFirst({
      where: { userId, targetId: p.targetId },
      select: { id: true },
    });
    if (others) return;

    const target = p.target;
    switch (target.kind) {
      case 'role':
        if (target.clientId) {
          await this.roles.removeUserClientRoles(
            realm,
            userId,
            target.clientId,
            [target.roleName],
          );
        } else {
          await this.roles.removeUserRealmRoles(realm, userId, [
            target.roleName,
          ]);
        }
        return;
      case 'group':
        await this.groups.removeUserFromGroup(realm, userId, target.groupId);
        return;
      case 'profile':
        await this.prisma.user.update({
          where: { id: userId },
          data: { [target.field]: null },
        });
        return;
      case 'attribute':
        await this.prisma.userAttribute.deleteMany({
          where: { userId, attributeId: target.attributeId },
        });
        return;
    }
  }

  private async setAttribute(
    realm: Realm,
    idp: Pick<IdentityProvider, 'alias'>,
    p: Planned,
    userId: string,
    value: string,
  ) {
    const target = p.target;
    if (target.kind === 'profile') {
      await this.prisma.user.update({
        where: { id: userId },
        data: { [target.field]: value },
      });
    } else if (target.kind === 'attribute') {
      try {
        await this.attributes.setUserAttributes(realm, userId, {
          [target.name]: value,
        });
      } catch (err) {
        // A value the attribute's type refuses (not a number, not one of
        // its options): the sign-in goes on without it.
        if (!(err instanceof BadRequestException)) throw err;
        this.skip(idp, p.mapper.name, `value refused: ${err.message}`);
        return;
      }
    } else {
      return;
    }
    await this.record(p, userId);
  }

  private async record(p: Planned, userId: string) {
    await this.prisma.identityProviderMapperGrant.upsert({
      where: {
        mapperId_userId_targetId: {
          mapperId: p.id,
          userId,
          targetId: p.targetId,
        },
      },
      create: { mapperId: p.id, userId, targetId: p.targetId },
      update: {},
    });
  }
}
