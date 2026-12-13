import type { Prisma } from '@prisma/client';
import type { MigrationReport, MigrationWarning } from './migration-report.js';

/** Checks both existing accounts and the users already accepted in this export. */
export class ImportUserCollisions {
  private readonly usernames = new Map<string, string | undefined>();
  private readonly emails = new Map<string, string>();
  private existingEmails?: Promise<Map<string, string>>;
  private existingUserWarning?: MigrationWarning;
  private existingUserCount = 0;
  private readonly existingUserSample: string[] = [];

  constructor(
    private readonly db: Pick<Prisma.TransactionClient, 'user'>,
    private readonly realmId: string,
    private readonly report: MigrationReport,
    private readonly emailMatching: 'insensitive' | 'exact' = 'insensitive',
  ) {}

  async check(
    username: string,
    email?: string | null,
  ): Promise<{
    kind: 'username' | 'existingUsername' | 'email';
    reason: string;
    existingId?: string;
  } | null> {
    if (this.usernames.has(username)) {
      return {
        kind: 'username',
        reason: 'duplicate username in the export',
        existingId: this.usernames.get(username),
      };
    }
    const existing = await this.db.user.findFirst({
      where: { realmId: this.realmId, username },
      select: { id: true },
    });
    if (existing) {
      return {
        kind: 'existingUsername',
        reason: 'username already exists in the target realm',
        existingId: existing.id,
      };
    }
    if (email != null) {
      const holder = this.emails.get(this.emailKey(email));
      if (holder !== undefined) {
        return {
          kind: 'email',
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
              users.map((user) => [this.emailKey(user.email!), user.username]),
            ),
        );
      const other = (await this.existingEmails).get(this.emailKey(email));
      if (other !== undefined) {
        return {
          kind: 'email',
          reason: `email already belongs to '${other}' in the target realm`,
        };
      }
    }
    return null;
  }

  private emailKey(email: string): string {
    return this.emailMatching === 'insensitive' ? email.toLowerCase() : email;
  }

  accept(username: string, email?: string | null, id?: string): void {
    this.usernames.set(username, id);
    if (email != null) this.emails.set(this.emailKey(email), username);
  }

  skip(username: string, reason: string, existingUsername = false): void {
    this.report.summary.users.skipped++;
    if (existingUsername) {
      if (!this.existingUserWarning) {
        this.existingUserWarning = { entity: 'user', message: '' };
        this.report.warnings.push(this.existingUserWarning);
      }
      this.existingUserCount++;
      if (this.existingUserSample.length < 5) {
        this.existingUserSample.push(`'${username}'`);
      }
      const names = this.existingUserSample.join(', ');
      const more =
        this.existingUserCount > this.existingUserSample.length ? ', …' : '';
      this.existingUserWarning.message = `Skipped ${this.existingUserCount} user record(s) with usernames already in the target realm (${names}${more}).`;
      return;
    }
    this.report.warnings.push({
      entity: 'user',
      message: `User '${username}' was not imported: ${reason}.`,
    });
  }
}
