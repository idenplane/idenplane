import { isDeepStrictEqual } from 'node:util';
import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { registrationFields } from '../registration/registration-fields.js';
import { RESERVED_CLAIMS } from '../scopes/protocol-mapper.executor.js';
import { Prisma } from '@prisma/client';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateCustomAttributeDto } from './dto/create-custom-attribute.dto.js';
import { UpdateCustomAttributeDto } from './dto/update-custom-attribute.dto.js';
import {
  LdapWriteService,
  ldapWriteFailed,
} from '../user-federation/ldap-write.service.js';

import { attributeValueProblem } from './attribute-values.js';
export { attributeValueProblem } from './attribute-values.js';
@Injectable()
export class CustomAttributesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
  ) {}

  // ─── Attribute Definitions ────────────────────────────────────────────

  async createAttribute(realm: Realm, dto: CreateCustomAttributeDto) {
    this.checkClaim(dto.mapToOidcClaim);
    this.validateOptionsForType(dto.type ?? 'text', dto.options);

    try {
      return await this.prisma.customAttribute.create({
        data: {
          realmId: realm.id,
          name: dto.name,
          displayName: dto.displayName,
          type: dto.type ?? 'text',
          required: dto.required ?? false,
          showOnRegistration: dto.showOnRegistration ?? false,
          showOnProfile: dto.showOnProfile ?? true,
          options: dto.options
            ? (dto.options as unknown as Prisma.InputJsonValue)
            : undefined,
          mapToOidcClaim:
            dto.mapToOidcClaim === undefined
              ? undefined
              : dto.mapToOidcClaim?.trim() || null,
          sortOrder: dto.sortOrder ?? 0,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Attribute '${dto.name}' already exists in this realm`,
        );
      }
      throw error;
    }
  }

  async findAllAttributes(realm: Realm) {
    return this.prisma.customAttribute.findMany({
      where: { realmId: realm.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async findAttributeById(realm: Realm, attributeId: string) {
    const attribute = await this.prisma.customAttribute.findFirst({
      where: { id: attributeId, realmId: realm.id },
    });
    if (!attribute) {
      throw new NotFoundException(`Custom attribute not found`);
    }
    return attribute;
  }

  async findAttributeByName(realmId: string, name: string) {
    return this.prisma.customAttribute.findUnique({
      where: { realmId_name: { realmId, name } },
    });
  }

  async updateAttribute(
    realm: Realm,
    attributeId: string,
    dto: UpdateCustomAttributeDto,
  ) {
    const current = await this.findAttributeById(realm, attributeId);
    if (dto.name !== undefined && dto.name !== current.name) {
      throw new BadRequestException('The attribute name is immutable');
    }
    if (dto.mapToOidcClaim !== current.mapToOidcClaim)
      this.checkClaim(dto.mapToOidcClaim);
    // The console posts the whole definition, including [] for a legacy null.
    const type = dto.type ?? current.type;
    const optionsChanged =
      dto.options !== undefined &&
      !isDeepStrictEqual(dto.options ?? [], current.options ?? []);
    if (type !== current.type || optionsChanged)
      this.validateOptionsForType(
        type,
        dto.options === undefined
          ? (current.options as string[] | undefined)
          : dto.options,
      );

    try {
      return await this.prisma.customAttribute.update({
        where: { id: attributeId },
        data: {
          displayName: dto.displayName,
          type: dto.type,
          required: dto.required,
          showOnRegistration: dto.showOnRegistration,
          showOnProfile: dto.showOnProfile,
          options: optionsChanged
            ? (dto.options as unknown as Prisma.InputJsonValue)
            : undefined,
          mapToOidcClaim:
            dto.mapToOidcClaim === undefined
              ? undefined
              : dto.mapToOidcClaim?.trim() || null,
          sortOrder: dto.sortOrder,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(`Attribute name conflict`);
      }
      throw error;
    }
  }

  async removeAttribute(realm: Realm, attributeId: string) {
    await this.findAttributeById(realm, attributeId);
    await this.prisma.customAttribute.delete({ where: { id: attributeId } });
  }

  // ─── User Attribute Values ────────────────────────────────────────────

  async getUserAttributes(realm: Realm, userId: string) {
    await this.assertUserInRealm(realm.id, userId);

    const values = await this.prisma.userAttribute.findMany({
      where: { userId },
      include: { attribute: true },
      orderBy: { attribute: { sortOrder: 'asc' } },
    });

    return values.map((v) => ({
      attributeId: v.attributeId,
      name: v.attribute.name,
      displayName: v.attribute.displayName,
      type: v.attribute.type,
      value: v.value,
    }));
  }

  /**
   * @param options.writeLdap false when the caller has already written the
   *   changed values to LDAP (an identity provider's sign-in does).
   */
  async setUserAttributes(
    realm: Realm,
    userId: string,
    attributes: Record<string, string>,
    options: { writeLdap?: boolean } = {},
  ) {
    await this.assertUserInRealm(realm.id, userId);

    const realmAttributes = await this.findAllAttributes(realm);
    const attrByName = new Map(realmAttributes.map((a) => [a.name, a]));

    // Validate all provided attribute names belong to this realm
    for (const name of Object.keys(attributes)) {
      if (!attrByName.has(name)) {
        throw new BadRequestException(
          `Unknown attribute '${name}' for this realm`,
        );
      }
    }

    // Validate required attributes that are being set have a non-empty value
    for (const [name, attr] of attrByName) {
      if (attr.required && name in attributes && !attributes[name]?.trim()) {
        throw new BadRequestException(
          `Attribute '${attr.displayName}' is required and cannot be empty`,
        );
      }
      // Validate type
      if (name in attributes) {
        this.validateAttributeValue(
          attr.type,
          attributes[name],
          attr.displayName,
          attr.options as string[] | null,
        );
      }
    }

    // A user of a WRITABLE LDAP provider: mapped attributes are written to
    // LDAP first; if LDAP refuses, nothing changes here.
    if (this.ldapWrite && options.writeLdap !== false) {
      const ref = await this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          username: true,
          federationLink: true,
          federationExternalId: true,
        },
      });
      if (ref?.federationLink) {
        try {
          await this.ldapWrite.writeProfile(ref, { custom: attributes });
        } catch (err) {
          throw ldapWriteFailed(err);
        }
      }
    }

    // Upsert all provided attributes
    const ops = Object.entries(attributes).map(([name, value]) => {
      const attr = attrByName.get(name)!;
      return this.prisma.userAttribute.upsert({
        where: { userId_attributeId: { userId, attributeId: attr.id } },
        create: { userId, attributeId: attr.id, value },
        update: { value },
      });
    });

    await this.prisma.$transaction(ops);
    return this.getUserAttributes(realm, userId);
  }

  // ─── Registration Helpers ─────────────────────────────────────────────

  getRegistrationAttributes(realmId: string) {
    return registrationFields(this.prisma, realmId);
  }

  private checkClaim(claim?: string) {
    if (
      claim &&
      (RESERVED_CLAIMS.has(claim.trim()) ||
        [
          '__proto__',
          'constructor',
          'prototype',
          'email_verified',
          'phone_number_verified',
          'realm_access',
          'resource_access',
          'groups',
          'roles',
        ].includes(claim.trim()))
    ) {
      throw new BadRequestException('mapToOidcClaim is reserved');
    }
  }

  // ─── OIDC Claim Resolution ────────────────────────────────────────────

  async getOidcClaimsForUser(userId: string): Promise<Record<string, string>> {
    const values = await this.prisma.userAttribute.findMany({
      where: { userId },
      include: { attribute: true },
    });

    const claims: Record<string, string> = {};
    for (const v of values) {
      if (v.attribute.mapToOidcClaim) {
        claims[v.attribute.mapToOidcClaim] = v.value;
      }
    }
    return claims;
  }

  // ─── Private helpers ──────────────────────────────────────────────────

  private async assertUserInRealm(realmId: string, userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId },
    });
    if (!user) throw new NotFoundException('User not found');
  }

  private validateOptionsForType(type: string, options?: string[]) {
    if (
      (type === 'select' || type === 'multi-select') &&
      (!options || options.length === 0)
    ) {
      throw new BadRequestException(
        `Attribute type '${type}' requires at least one option`,
      );
    }
  }

  private validateAttributeValue(
    type: string,
    value: string,
    displayName: string,
    options: string[] | null,
  ) {
    const problem = attributeValueProblem(type, value, displayName, options);
    if (problem) throw new BadRequestException(problem);
  }
}
