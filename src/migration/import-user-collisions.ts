import type { Prisma } from '@prisma/client';
import type { MigrationReport } from './migration-report.js';

/** Checks both existing accounts and the users already accepted in this export. */
export class ImportUserCollisions {
  private readonly usernames = new Set<string>();
  private readonly emails = new Map<string, string>();
  private existingEmails?: Promise<Map<string, string>>;

  constructor(
    private readonly db: Pick<Prisma.TransactionClient, 'user'>,
    private readonly realmId: string,
    private readonly report: MigrationReport,
  ) {}

  async check(
    username: string,
    email?: string | null,
  ): Promise<{
    reason: string;
    existingId?: string;
  } | null> {
    if (this.usernames.has(username))
      return { reason: 'duplicate username in the export' };
    const existing = await this.db.user.findFirst({
      where: { realmId: this.realmId, username },
      select: { id: true },
    });
    if (existing) {
      return {
        reason: 'username already exists in the target realm',
        existingId: existing.id,
      };
    }
    if (email != null) {
      const holder = this.emails.get(email.toLowerCase());
      if (holder !== undefined) {
        return {
          reason: `duplicate email in the export (already assigned to '${holder}')`,
        };
      }
      // Read the realm's addresses once. Case-insensitive SQL patterns can
      // treat legal address characters such as "_" and "%" as wildcards.
      this.existingEmails ??= this.db.user
        .findMany({
          where: { realmId: this.realmId, email: { not: null } },
          select: { username: true, email: true },
        })
        .then(
          (users) =>
            new Map(
              users.map((user) => [user.email!.toLowerCase(), user.username]),
            ),
        );
      const other = (await this.existingEmails).get(email.toLowerCase());
      if (other !== undefined) {
        return {
          reason: `email already belongs to '${other}' in the target realm`,
        };
      }
    }
    return null;
  }

  accept(username: string, email?: string | null): void {
    this.usernames.add(username);
    if (email != null) this.emails.set(email.toLowerCase(), username);
  }

  skip(username: string, reason: string): void {
    this.report.summary.users.skipped++;
    this.report.warnings.push({
      entity: 'user',
      message: `User '${username}' was not imported: ${reason}.`,
    });
  }
}
