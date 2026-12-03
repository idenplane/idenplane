import { BadGatewayException, Injectable } from '@nestjs/common';
import type { UserFederation, UserFederationMapper } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  LdapOperationError,
  type LdapAttributeChange,
  type LdapClientWrapper,
  type LdapUserEntry,
} from './ldap.client.js';
import {
  BUILTIN_USER_FIELDS,
  USER_ATTRIBUTE_MAPPER,
  type BuiltinUserField,
} from './ldap-mappers.js';
import { createLdapClient } from './ldap-sync.service.js';

/** An LDAP write-back failure, as the admin API answers it (502). */
export function ldapWriteFailed(err: unknown): unknown {
  return err instanceof LdapOperationError
    ? new BadGatewayException(`${err.message}; the change was not made`)
    : err;
}

export type WritableFederation = UserFederation & {
  mappers: UserFederationMapper[];
};

/** A user as the write-back needs it. */
export interface FederatedUserRef {
  id: string;
  username: string;
  federationLink: string | null;
  federationExternalId?: string | null;
}

/** Profile values being changed; null (or '') clears one. */
export interface ProfileChanges {
  fields?: Partial<Record<BuiltinUserField, string | null | undefined>>;
  /** Custom attribute values by attribute name. */
  custom?: Record<string, string | null | undefined>;
}

/**
 * Write-back to LDAP for users linked to a WRITABLE provider (Keycloak's
 * "WRITABLE" edit mode). Callers write to LDAP first and commit the local
 * change only when that succeeded: every method throws LdapOperationError
 * when the directory refuses or cannot be reached, so the change is not
 * made at all. Writes are made as the provider's bind DN, and only over
 * ldaps:// or StartTLS.
 *
 * Users of READ_ONLY providers, and local users, are not touched: the
 * methods return false and the caller goes on as before.
 */
@Injectable()
export class LdapWriteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  /** The WRITABLE provider the user is linked to, or null. */
  async writableProvider(user: {
    federationLink: string | null;
  }): Promise<WritableFederation | null> {
    if (!user.federationLink) return null;
    const federation = await this.prisma.userFederation.findUnique({
      where: { id: user.federationLink },
      include: { mappers: true },
    });
    return federation?.editMode === 'WRITABLE' ? federation : null;
  }

  /**
   * Writes the changed profile values that the provider's attribute mappers
   * map (unmapped ones stay local). Returns true if anything was written.
   */
  async writeProfile(
    user: FederatedUserRef,
    changes: ProfileChanges,
  ): Promise<boolean> {
    const federation = await this.writableProvider(user);
    if (!federation) return false;
    const ldapChanges = profileChanges(federation.mappers, changes);
    if (!ldapChanges.length) return false;
    const client = createLdapClient(this.crypto, federation);
    const entry = await this.entryOf(client, user);
    await client.modifyEntry(entry.dn, ldapChanges);
    return true;
  }

  /**
   * Sets the user's password in LDAP. Returns false when the user is not
   * linked to a WRITABLE provider.
   */
  async writePassword(
    user: FederatedUserRef,
    password: string,
  ): Promise<boolean> {
    const federation = await this.writableProvider(user);
    if (!federation) return false;
    const client = createLdapClient(this.crypto, federation);
    const entry = await this.entryOf(client, user);
    await client.setPassword(entry.dn, password);
    return true;
  }

  /**
   * Checks the user's current password with a bind as their entry (a
   * password change asks for it). False on a wrong password or when the
   * directory cannot be reached.
   */
  async verifyPassword(
    user: FederatedUserRef,
    password: string,
  ): Promise<boolean> {
    const federation = await this.writableProvider(user);
    if (!federation || !password) return false;
    const client = createLdapClient(this.crypto, federation);
    try {
      const entry = await this.entryOf(client, user);
      return await client.verifyPassword(entry.dn, password);
    } catch {
      return false;
    }
  }

  /** The user's directory entry: by its stored UUID, else by username. */
  private async entryOf(
    client: LdapClientWrapper,
    user: FederatedUserRef,
  ): Promise<LdapUserEntry> {
    const entry = user.federationExternalId
      ? await client.findUser({ uuid: user.federationExternalId })
      : await client.findUser({ username: user.username });
    if (!entry) {
      throw new LdapOperationError(
        'write',
        `the LDAP entry of user '${user.username}' was not found`,
      );
    }
    return entry;
  }
}

/** The LDAP attributes that the mapped profile changes become. */
export function profileChanges(
  mappers: Array<
    Pick<UserFederationMapper, 'mapperType' | 'ldapAttribute' | 'userAttribute'>
  >,
  changes: ProfileChanges,
): LdapAttributeChange[] {
  const out: LdapAttributeChange[] = [];
  for (const m of mappers) {
    if (m.mapperType !== USER_ATTRIBUTE_MAPPER || !m.ldapAttribute) continue;
    const builtin = (BUILTIN_USER_FIELDS as readonly string[]).includes(
      m.userAttribute,
    );
    const source: Record<string, string | null | undefined> | undefined =
      builtin ? changes.fields : changes.custom;
    if (!source || !(m.userAttribute in source)) continue;
    const value = source[m.userAttribute];
    if (value === undefined) continue;
    out.push({ attribute: m.ldapAttribute, values: value ? [value] : [] });
  }
  return out;
}
