import { ImportUserCollisions } from './import-user-collisions.js';
import { createEmptyReport } from './migration-report.js';

it.each(['keycloak', 'auth0', 'authentik', 'zitadel'] as const)(
  'summarizes existing usernames in a %s re-import',
  async (source) => {
    const report = createEmptyReport(source, true);
    const collisions = new ImportUserCollisions(
      {
        user: { findFirst: jest.fn().mockResolvedValue({ id: 'existing' }) },
      } as never,
      'realm-id',
      report,
    );
    for (let i = 1; i <= 8; i++) {
      const name = `user-${i}`;
      const conflict = (await collisions.check(name))!;
      collisions.skip(
        name,
        conflict.reason,
        conflict.kind === 'existingUsername',
      );
    }
    expect(report.summary.users.skipped).toBe(8);
    expect(report.warnings).toEqual([
      {
        entity: 'user',
        message:
          "Skipped 8 user record(s) with usernames already in the target realm ('user-1', 'user-2', 'user-3', 'user-4', 'user-5', …).",
      },
    ]);
  },
);
