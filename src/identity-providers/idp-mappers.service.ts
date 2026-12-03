import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { IdentityProviderMapper, Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdentityProvidersService } from './identity-providers.service.js';
import { checkIdpMapper, type IdpMapperSettings } from './idp-mappers.js';
import { resolveMapperTarget } from './idp-mapper-targets.js';
import type {
  CreateIdpMapperDto,
  UpdateIdpMapperDto,
} from './dto/idp-mapper.dto.js';

/** The admin API of an identity provider's mappers (see idp-mappers.ts). */
@Injectable()
export class IdpMappersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idps: IdentityProvidersService,
  ) {}

  async list(realm: Realm, alias: string): Promise<IdentityProviderMapper[]> {
    const idp = await this.idps.findByAlias(realm, alias);
    return this.prisma.identityProviderMapper.findMany({
      where: { identityProviderId: idp.id },
      orderBy: { name: 'asc' },
    });
  }

  async get(realm: Realm, alias: string, mapperId: string) {
    const idp = await this.idps.findByAlias(realm, alias);
    return this.find(idp.id, mapperId);
  }

  async create(realm: Realm, alias: string, dto: CreateIdpMapperDto) {
    const idp = await this.idps.findByAlias(realm, alias);
    const data = await this.check(realm, { ...dto });
    try {
      return await this.prisma.identityProviderMapper.create({
        data: { ...data, identityProviderId: idp.id },
      });
    } catch (err) {
      throw this.duplicateName(err, data.name);
    }
  }

  async update(
    realm: Realm,
    alias: string,
    mapperId: string,
    dto: UpdateIdpMapperDto,
  ) {
    const idp = await this.idps.findByAlias(realm, alias);
    const current = await this.find(idp.id, mapperId);
    const pick = <K extends keyof UpdateIdpMapperDto>(key: K) =>
      dto[key] !== undefined ? dto[key] : current[key];
    const data = await this.check(realm, {
      name: pick('name'),
      mapperType: pick('mapperType'),
      syncMode: pick('syncMode'),
      claim: pick('claim'),
      claimValue: pick('claimValue'),
      claimValueRegex: pick('claimValueRegex'),
      target: pick('target'),
      targetClientId: pick('targetClientId'),
    });
    try {
      return await this.prisma.identityProviderMapper.update({
        where: { id: current.id },
        data,
      });
    } catch (err) {
      throw this.duplicateName(err, data.name);
    }
  }

  /**
   * Deletes the mapper. What it gave stays (as in Keycloak): roles, groups
   * and attribute values are no longer taken back by it.
   */
  async remove(realm: Realm, alias: string, mapperId: string) {
    const idp = await this.idps.findByAlias(realm, alias);
    const current = await this.find(idp.id, mapperId);
    await this.prisma.identityProviderMapper.delete({
      where: { id: current.id },
    });
  }

  private async find(identityProviderId: string, mapperId: string) {
    const mapper = await this.prisma.identityProviderMapper.findFirst({
      where: { id: mapperId, identityProviderId },
    });
    if (!mapper) throw new NotFoundException('Mapper not found');
    return mapper;
  }

  /** The settings checked, and their role, group or attribute found. */
  private async check(
    realm: Realm,
    input: Record<string, unknown>,
  ): Promise<IdpMapperSettings> {
    const checked = checkIdpMapper(input);
    if (!checked.ok) throw new BadRequestException(checked.errors);
    const target = await resolveMapperTarget(
      this.prisma,
      realm,
      checked.mapper,
    );
    if (!target.ok) throw new BadRequestException(target.error);
    return checked.mapper;
  }

  private duplicateName(err: unknown, name: string): unknown {
    if ((err as { code?: string }).code === 'P2002') {
      return new ConflictException(`A mapper named '${name}' already exists`);
    }
    return err;
  }
}
