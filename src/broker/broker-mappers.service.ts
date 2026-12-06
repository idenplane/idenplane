import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import type { CustomAttribute, IdentityProvider, Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { RolesService } from '../roles/roles.service.js';
import { GroupsService } from '../groups/groups.service.js';
import {
  CustomAttributesService,
  attributeValueProblem,
} from '../custom-attributes/custom-attributes.service.js';
import { LdapWriteService } from '../user-federation/ldap-write.service.js';
import { LdapOperationError } from '../user-federation/ldap.client.js';
import { serverText } from '../theme/server-messages.js';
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

const SYNCED_FIELDS = ['email', 'firstName', 'lastName'] as const;
type SyncedField = (typeof SYNCED_FIELDS)[number];

/** The profile values an identity provider's `syncUserProfile` sets. */
export type SyncedProfile = Partial<Record<SyncedField, string>>;

/**
 * A sign-in through an identity provider that changes the profile of a
 * user linked to a WRITABLE LDAP provider, which the directory refused to
 * write: the sign-in fails (502) and nothing changes, as when the
 * directory refuses a brokered user's entry. The user sees `message`.
 */
export class BrokeredProfileNotSavedException extends HttpException {
  constructor(
    message: string = serverText('msgDirectoryUpdateFailed'),
    status: HttpStatus = HttpStatus.BAD_GATEWAY,
  ) {
    super(message, status);
    this.name = 'BrokeredProfileNotSavedException';
  }
}

/**
 * A sign-in through an identity provider whose `syncUserProfile` email
 * belongs to another user of the realm (email is unique per realm): the
 * sign-in fails (409) before anything is written, to a WRITABLE LDAP
 * provider or here. The user sees `message`.
 */
export class BrokeredEmailTakenException extends BrokeredProfileNotSavedException {
  constructor() {
    super(serverText('msgEmailChangeTaken'), HttpStatus.CONFLICT);
    this.name = 'BrokeredEmailTakenException';
  }
}

/** Whether a custom attribute refuses a value (setUserAttributes would). */
function attributeRefuses(
  definition: Pick<
    CustomAttribute,
    'displayName' | 'type' | 'required' | 'options'
  >,
  value: string,
): boolean {
  if (definition.required && !value.trim()) return true;
  return (
    attributeValueProblem(
      definition.type,
      value,
      definition.displayName,
      definition.options as string[] | null,
    ) !== null
  );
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
 *
 * The provider's `syncUserProfile` values are saved here too, so that for
 * a user of a WRITABLE LDAP provider everything the sign-in changes in the
 * profile is written to LDAP first, once.
 */
@Injectable()
export class BrokerMappersService {
  private readonly logger = new Logger(BrokerMappersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: RolesService,
    private readonly groups: GroupsService,
    private readonly attributes: CustomAttributesService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
  ) {}

  /**
   * @param firstLogin the sign-in that created or linked the account: IMPORT
   *   mappers apply only then.
   * @param synced the profile values the provider's `syncUserProfile` sets
   *   at this sign-in (mappers then override them).
   *
   * For a user linked to a WRITABLE LDAP provider, the profile values this
   * sign-in changes (and the provider's attribute mappers map) are written
   * to LDAP first, in one modify; when the directory refuses, nothing
   * changes and BrokeredProfileNotSavedException is thrown.
   * An email another user of the realm has is refused first, before
   * anything is written (BrokeredEmailTakenException).
   */
  async apply(
    idp: Pick<IdentityProvider, 'id' | 'alias' | 'realmId'>,
    claims: Record<string, unknown> | undefined,
    userId: string,
    firstLogin: boolean,
    synced: SyncedProfile = {},
  ): Promise<void> {
    const rows = await this.prisma.identityProviderMapper.findMany({
      where: { identityProviderId: idp.id },
      orderBy: { name: 'asc' },
    });
    const syncing = Object.values(synced).some((v) => v !== undefined);
    if (rows.length === 0 && !syncing) return;
    const realm = await this.prisma.realm.findUnique({
      where: { id: idp.realmId },
    });
    if (!realm) return;
    await this.assertEmailFree(idp, userId, synced.email);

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

    const values = new Map<Planned, string | undefined>();
    for (const p of planned) {
      if (p.mapper.mapperType === 'attribute') {
        values.set(p, mappedValue(p.mapper, claims));
      }
    }
    await this.writeProfileToLdap(idp, userId, planned, values, synced);
    if (syncing) {
      await this.prisma.user.update({ where: { id: userId }, data: synced });
    }

    // Grants first, then what is taken back: a role another mapper still
    // gives (or now records) is never removed by the one that stops.
    const wanted = new Set<string>();
    const removals: Planned[] = [];
    for (const p of planned) {
      if (p.mapper.mapperType === 'attribute') {
        const value = values.get(p);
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

  /**
   * The email `syncUserProfile` sets must not belong to another user of the
   * realm: email is unique per realm, and UsersService refuses an admin's
   * change the same way. Checked before the LDAP write, so a sign-in that
   * would fail here never changes the directory.
   */
  private async assertEmailFree(
    idp: Pick<IdentityProvider, 'alias' | 'realmId'>,
    userId: string,
    email: string | undefined,
  ): Promise<void> {
    if (!email) return;
    const owner = await this.prisma.user.findUnique({
      where: { realmId_email: { realmId: idp.realmId, email } },
      select: { id: true },
    });
    if (owner && owner.id !== userId) {
      this.logger.warn(
        `Identity provider '${idp.alias}': the email it sends for user ${userId} belongs to another user of the realm, so the sign-in failed`,
      );
      throw new BrokeredEmailTakenException();
    }
  }

  /**
   * For a user linked to a WRITABLE LDAP provider: writes to LDAP, before
   * anything changes here, the profile values this sign-in changes. Each
   * target ends as `apply` leaves it: the synced value, then the attribute
   * mappers' values in order (the last one wins), then the removal by a
   * FORCE mapper whose claim is gone of a value only such mappers gave.
   * Values equal to the stored ones are not sent, so a sign-in that changes
   * nothing does not reach the directory; nor are values the custom
   * attribute refuses (`apply` skips them).
   */
  private async writeProfileToLdap(
    idp: Pick<IdentityProvider, 'alias'>,
    userId: string,
    planned: Planned[],
    values: Map<Planned, string | undefined>,
    synced: SyncedProfile,
  ): Promise<void> {
    if (!this.ldapWrite) return;
    const profile = planned.filter(
      (p) => p.target.kind === 'profile' || p.target.kind === 'attribute',
    );
    const fields: Partial<Record<SyncedField, string | null>> = {};
    for (const field of SYNCED_FIELDS) {
      if (synced[field] !== undefined) fields[field] = synced[field];
    }
    if (!profile.length && !Object.keys(fields).length) return;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        email: true,
        firstName: true,
        lastName: true,
        federationLink: true,
        federationExternalId: true,
      },
    });
    if (!user?.federationLink) return;
    if (!(await this.ldapWrite.writableProvider(user))) return;

    const attributeIds = profile.flatMap((p) =>
      p.target.kind === 'attribute' ? [p.target.attributeId] : [],
    );
    const definitions = attributeIds.length
      ? await this.prisma.customAttribute.findMany({
          where: { id: { in: attributeIds } },
          select: {
            id: true,
            displayName: true,
            type: true,
            required: true,
            options: true,
          },
        })
      : [];
    const definitionOf = new Map(definitions.map((d) => [d.id, d]));

    // The value each target ends with (null: removed), by attribute id.
    const custom = new Map<string, { name: string; value: string | null }>();
    const set = new Set<string>();
    const removals: Planned[] = [];
    for (const p of profile) {
      const value = values.get(p);
      if (value === undefined) {
        if (p.mapper.syncMode === 'FORCE') removals.push(p);
        continue;
      }
      if (p.target.kind === 'profile') {
        fields[p.target.field] = value;
      } else if (p.target.kind === 'attribute') {
        const definition = definitionOf.get(p.target.attributeId);
        if (!definition || attributeRefuses(definition, value)) continue;
        custom.set(p.target.attributeId, { name: p.target.name, value });
      }
      set.add(p.targetId);
    }
    // A target is taken back when one of the stopping mappers gave it and
    // no other mapper's grant holds it (see takeBack).
    const stopping = removals.filter((p) => !set.has(p.targetId));
    if (stopping.length) {
      const targetIds = [...new Set(stopping.map((p) => p.targetId))];
      const grants = await this.prisma.identityProviderMapperGrant.findMany({
        where: { userId, targetId: { in: targetIds } },
        select: { mapperId: true, targetId: true },
      });
      for (const targetId of targetIds) {
        const mine = stopping.filter((p) => p.targetId === targetId);
        const ids = new Set(mine.map((p) => p.id));
        const held = grants.filter((g) => g.targetId === targetId);
        if (
          !held.some((g) => ids.has(g.mapperId)) ||
          held.some((g) => !ids.has(g.mapperId))
        ) {
          continue;
        }
        const target = mine[0].target;
        if (target.kind === 'profile') fields[target.field] = null;
        if (target.kind === 'attribute') {
          custom.set(target.attributeId, { name: target.name, value: null });
        }
      }
    }

    const changedFields: Partial<Record<SyncedField, string | null>> = {};
    for (const field of SYNCED_FIELDS) {
      const value = fields[field];
      if (value !== undefined && (user[field] ?? null) !== value) {
        changedFields[field] = value;
      }
    }
    const changedCustom: Record<string, string | null> = {};
    if (custom.size) {
      const stored = await this.prisma.userAttribute.findMany({
        where: { userId, attributeId: { in: [...custom.keys()] } },
        select: { attributeId: true, value: true },
      });
      const current = new Map(stored.map((a) => [a.attributeId, a.value]));
      for (const [attributeId, { name, value }] of custom) {
        if ((current.get(attributeId) ?? null) !== value) {
          changedCustom[name] = value;
        }
      }
    }
    if (
      !Object.keys(changedFields).length &&
      !Object.keys(changedCustom).length
    )
      return;
    try {
      await this.ldapWrite.writeProfile(user, {
        fields: changedFields,
        custom: changedCustom,
      });
    } catch (err) {
      if (!(err instanceof LdapOperationError)) throw err;
      this.logger.warn(
        `Identity provider '${idp.alias}': the profile of user ${userId} was not written to LDAP, so the sign-in failed: ${err.message}`,
      );
      throw new BrokeredProfileNotSavedException();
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
        // Already written to LDAP, if it changed (writeProfileToLdap).
        await this.attributes.setUserAttributes(
          realm,
          userId,
          { [target.name]: value },
          { writeLdap: false },
        );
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
