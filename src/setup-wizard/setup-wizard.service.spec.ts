jest.mock('../crypto/jwk.service.js', () => ({ JwkService: jest.fn() }));
jest.mock('../events/events.service.js', () => ({ EventsService: jest.fn() }));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, type WizardState } from '@prisma/client';
import { SECRET_PLACEHOLDER } from '../realms/secret-placeholder.js';
import { SetupWizardController } from './setup-wizard.controller.js';
import {
  SETUP_COMPLETE_MESSAGE,
  SetupWizardService,
} from './setup-wizard.service.js';

function row(overrides: Partial<WizardState> = {}): WizardState {
  return {
    id: 'wizard',
    completed: false,
    skipped: false,
    currentStep: 0,
    adminUsername: null,
    adminEmail: null,
    adminPasswordHash: null,
    realmName: null,
    realmDisplayName: null,
    smtpConfig: null,
    clientId: null,
    clientSecret: null,
    redirectUris: [],
    sdkGenerated: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as WizardState;
}

/**
 * A Prisma stand-in. `outside` is the state row as a read outside the
 * transaction sees it, `locked` as the read under the row lock sees it, so a
 * test can model another request completing the wizard in between.
 */
function createPrisma(initial: WizardState) {
  const db = { outside: initial, locked: initial };
  const prisma = {
    wizardState: {
      findFirst: jest.fn(async () => db.outside),
      findUniqueOrThrow: jest.fn(async () => db.locked),
      create: jest.fn(),
      update: jest.fn(async ({ data }: { data: Partial<WizardState> }) => {
        db.locked = { ...db.locked, ...data } as WizardState;
        db.outside = db.locked;
        return db.locked;
      }),
      deleteMany: jest.fn(),
    },
    realm: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: { name: string } }) => ({
        id: 'realm-1',
        name: data.name,
      })),
      count: jest.fn(async (args?: { where: { name: { not: string } } }) =>
        args?.where.name.not === 'master' ? 0 : 1,
      ),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    role: { create: jest.fn(async () => ({ id: 'role-1' })) },
    user: {
      create: jest.fn(async () => ({ id: 'user-1' })),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    userRole: { create: jest.fn(async () => ({})) },
    client: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async () => ({})),
    },
    clientScope: {
      findUnique: jest.fn(async () => ({ id: 'scope' })),
      create: jest.fn(),
    },
    $queryRaw: jest.fn(async () => [{ id: 'wizard' }]),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma),
  );
  return { prisma, db };
}

const ADMIN = {
  username: 'owner',
  email: 'o@example.com',
  password: 'Passw0rdOk',
};
const REALM = { name: 'acme', displayName: 'Acme' };
const SMTP = { host: 'smtp.example.com', port: 587, from: 'no@example.com' };
const CLIENT = { clientId: 'my-app', redirectUris: ['https://app.example/cb'] };

describe('SetupWizardService', () => {
  let crypto: Record<string, jest.Mock>;
  let jwk: { generateRsaKeyPair: jest.Mock };
  let email: { sendSmtpTestMessage: jest.Mock };

  const build = (state: WizardState) => {
    const { prisma, db } = createPrisma(state);
    const events = { recordAdminEvent: jest.fn(async () => undefined) };
    const cors = { preloadCache: jest.fn(async () => undefined) };
    const service = new SetupWizardService(
      prisma as never,
      crypto as never,
      jwk as never,
      email as never,
      events as never,
      cors as never,
    );
    return { service, prisma, db, events, cors };
  };

  beforeEach(() => {
    crypto = {
      hashPassword: jest.fn(async () => 'argon-hash'),
      hashSecret: jest.fn(async () => 'secret-hash'),
      generateSecret: jest.fn(() => 'plain-secret'),
      encryptSecret: jest.fn((v?: string) =>
        v && !v.startsWith('enc:') ? `enc:${v}` : v,
      ),
      encrypt: jest.fn((v: string) => `enc:${v}`),
      decryptSecret: jest.fn((v?: string) =>
        v?.startsWith('enc:') ? v.slice(4) : v,
      ),
    };
    email = { sendSmtpTestMessage: jest.fn(async () => undefined) };
    jwk = {
      generateRsaKeyPair: jest.fn(async () => ({
        kid: 'kid',
        publicKeyPem: 'pub',
        privateKeyPem: 'priv',
      })),
    };
  });

  const writes: Array<[string, (s: SetupWizardService) => Promise<unknown>]> = [
    ['saveAdminAccount', (s) => s.saveAdminAccount(ADMIN)],
    ['saveRealmSettings', (s) => s.saveRealmSettings(REALM)],
    ['saveSmtpConfig', (s) => s.saveSmtpConfig(SMTP)],
    ['skipSmtp', (s) => s.skipSmtp()],
    ['testSmtp', (s) => s.testSmtp('admin@example.com')],
    ['saveClient', (s) => s.saveClient(CLIENT)],
    ['markSdkGenerated', (s) => s.markSdkGenerated()],
    ['completeWizard', (s) => s.completeWizard()],
    ['skipWizard', (s) => s.skipWizard()],
    ['resetWizard', (s) => s.resetWizard()],
  ];

  const ready = row({
    adminUsername: 'owner',
    adminEmail: 'o@example.com',
    adminPasswordHash: 'argon-hash',
    realmName: 'acme',
    smtpConfig: { host: 'h', port: 25, password: 'enc:pw' },
    ...CLIENT,
    currentStep: 4,
  });

  describe('first run', () => {
    it('ignores the master realm seeded at startup in both checks', async () => {
      const { service } = build(row());
      expect(await service.isFirstRun()).toBe(true);
      expect((await service.getWizardStatus()).isFirstRun).toBe(true);
    });

    it('counts any other realm', async () => {
      const { service, prisma } = build(row());
      prisma.realm.count.mockResolvedValue(1);
      expect(await service.isFirstRun()).toBe(false);
      expect((await service.getWizardStatus()).isFirstRun).toBe(false);
    });
  });

  it('saves the whole draft before provisioning, then permanently closes every write', async () => {
    const { service, prisma, db, events, cors } = build(row());
    const wizard = new SetupWizardController(service);
    await wizard.saveAdminAccount(ADMIN);
    await wizard.saveRealmSettings(REALM);
    await wizard.saveSmtpConfig({ ...SMTP, password: 'mail-password' });
    const saved = await wizard.saveClient(CLIENT);
    expect(saved).toMatchObject({ ...CLIENT, currentStep: 4 });
    expect(saved).not.toHaveProperty('clientSecret');
    expect(saved).not.toHaveProperty('adminPasswordHash');
    expect(JSON.stringify(saved)).not.toContain('mail-password');
    await wizard.markSdkGenerated();
    expect(await wizard.getState()).toMatchObject({
      ...CLIENT,
      realmName: REALM.name,
      adminUsername: ADMIN.username,
      sdkGenerated: true,
      currentStep: 5,
    });
    expect(prisma.realm.create).not.toHaveBeenCalled();
    expect(prisma.client.create).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(crypto.generateSecret).not.toHaveBeenCalled();
    expect(cors.preloadCache).not.toHaveBeenCalled();

    const result = await wizard.completeWizard({
      adminUser: { userId: 'master-user' },
      ip: '127.0.0.1',
    } as never);
    expect(result).toMatchObject({
      success: true,
      realmName: REALM.name,
      adminUsername: ADMIN.username,
    });
    expect(events.recordAdminEvent).toHaveBeenCalledWith({
      realmId: 'realm-1',
      adminUserId: 'master-user',
      ipAddress: '127.0.0.1',
      operationType: 'CREATE',
      resourceType: 'REALM',
      resourcePath: '/setup-wizard/complete',
    });
    expect(db.locked).toMatchObject({
      completed: true,
      adminPasswordHash: null,
      smtpConfig: Prisma.DbNull,
    });
    expect(cors.preloadCache).toHaveBeenCalledTimes(1);
    expect(prisma.userRole.create).toHaveBeenCalledWith({
      data: { userId: 'user-1', roleId: 'role-1' },
    });
    expect(await service.isFirstRun()).toBe(false);
    for (const [, call] of writes) {
      await expect(call(service)).rejects.toBeInstanceOf(ConflictException);
    }
    expect(prisma.realm.create).toHaveBeenCalledTimes(1);
    expect(prisma.client.create).toHaveBeenCalledTimes(1);
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
    expect(email.sendSmtpTestMessage).not.toHaveBeenCalled();
  });

  describe.each([
    ['completed', row({ ...ready, completed: true })],
    ['skipped', row({ ...ready, skipped: true })],
  ])('once setup is %s', (_label, closed) => {
    it('is never first run, even with only master left', async () => {
      const { service } = build(closed);
      expect(await service.isFirstRun()).toBe(false);
      expect((await service.getWizardStatus()).isFirstRun).toBe(false);
    });

    it.each(writes)(
      '%s answers 409 and writes nothing',
      async (_name, call) => {
        const { service, prisma } = build(closed);

        const err = await call(service).catch((e: unknown) => e);

        expect(err).toBeInstanceOf(ConflictException);
        expect((err as ConflictException).message).toBe(SETUP_COMPLETE_MESSAGE);
        expect(prisma.wizardState.update).not.toHaveBeenCalled();
        expect(prisma.wizardState.deleteMany).not.toHaveBeenCalled();
        expect(prisma.realm.create).not.toHaveBeenCalled();
        expect(prisma.user.create).not.toHaveBeenCalled();
        expect(prisma.client.create).not.toHaveBeenCalled();
      },
    );

    it('answers 409 before validating the input', async () => {
      const { service } = build(closed);
      await expect(
        service.saveAdminAccount({ username: '', email: '', password: '' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('when another request completes the wizard first', () => {
    it.each(writes.filter(([name]) => name !== 'testSmtp'))(
      '%s re-checks under the row lock and answers 409',
      async (_name, call) => {
        const { service, prisma, db } = build(ready);
        db.outside = ready;
        db.locked = row({ ...ready, completed: true });

        await expect(call(service)).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.$queryRaw).toHaveBeenCalled();
        expect(prisma.wizardState.update).not.toHaveBeenCalled();
        expect(prisma.realm.create).not.toHaveBeenCalled();
        expect(prisma.user.create).not.toHaveBeenCalled();
        expect(prisma.client.create).not.toHaveBeenCalled();
      },
    );
  });

  it.each(['   ', '<owner>'])(
    'refuses an invalid username (%s)',
    async (username) => {
      const { service, prisma } = build(row());
      await expect(
        service.saveAdminAccount({ ...ADMIN, username }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
    },
  );

  it.each(['public', 'master', 'my-realm-'])(
    'refuses a reserved or invalid realm name (%s)',
    async (name) => {
      const { service, prisma } = build(row());
      await expect(service.saveRealmSettings({ name })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
    },
  );

  it('resumes at the next step after editing an earlier answer and keeps later answers', async () => {
    const { service } = build(
      row({ ...ready, sdkGenerated: true, currentStep: 5 }),
    );
    await service.saveRealmSettings({ name: 'other' });
    expect(await service.getWizardState()).toMatchObject({
      ...CLIENT,
      realmName: 'other',
      currentStep: 2,
      sdkGenerated: false,
    });
    await service.skipSmtp();
    expect((await service.getWizardStatus()).currentStep).toBe(3);
  });

  describe('SMTP', () => {
    it('preserves a redacted password on the same connection only', async () => {
      const { service, db } = build(ready);
      const controller = new SetupWizardController(service);
      const saved = await controller.saveSmtpConfig({
        ...SMTP,
        password: 'mail-password',
      });
      expect(saved.smtpConfig?.password).toBe(SECRET_PLACEHOLDER);
      const edit = {
        ...SMTP,
        password: SECRET_PLACEHOLDER,
        from: 'new@example.com',
      };
      await controller.saveSmtpConfig(edit);
      expect(db.locked.smtpConfig).toMatchObject({
        password: 'enc:mail-password',
      });
      for (const change of [
        { host: 'other.example.com' },
        { port: 25 },
        { secure: true },
        { user: 'another' },
      ]) {
        await expect(
          controller.saveSmtpConfig({ ...edit, ...change }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(db.locked.smtpConfig).toMatchObject({ ...SMTP, from: edit.from });
      await service.skipSmtp();
      await expect(controller.saveSmtpConfig(edit)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('discards saved SMTP settings and persists progress when skipping only email', async () => {
      const { service, db } = build(row({ ...ready, currentStep: 2 }));
      await service.skipSmtp();
      expect(db.locked).toMatchObject({
        currentStep: 3,
        smtpConfig: Prisma.DbNull,
        skipped: false,
        realmName: REALM.name,
      });
    });

    it('sends a test email to the given address with the saved settings and the decrypted password', async () => {
      const { service } = build(
        row({
          smtpConfig: {
            host: 'smtp.example.com',
            port: 465,
            user: 'mailer',
            password: 'enc:pw',
            from: 'no@example.com',
            secure: true,
          },
        }),
      );

      await expect(service.testSmtp('admin@example.com')).resolves.toEqual({
        success: true,
        message: 'Test email sent to admin@example.com',
      });
      expect(email.sendSmtpTestMessage).toHaveBeenCalledWith(
        {
          host: 'smtp.example.com',
          port: 465,
          user: 'mailer',
          password: 'pw',
          from: 'no@example.com',
          secure: true,
        },
        'admin@example.com',
        expect.any(String),
        expect.any(String),
      );
    });

    it('is a 400 and sends nothing before SMTP settings are saved', async () => {
      const { service } = build(row());

      await expect(
        service.testSmtp('admin@example.com'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(email.sendSmtpTestMessage).not.toHaveBeenCalled();
    });

    it('passes a delivery failure through', async () => {
      const { service } = build(
        row({ smtpConfig: { host: 'smtp.example.com', port: 587 } }),
      );
      const failure = new Error('502 from the email service');
      email.sendSmtpTestMessage.mockRejectedValue(failure);

      await expect(service.testSmtp('admin@example.com')).rejects.toBe(failure);
    });
  });

  describe('completeWizard', () => {
    it('registers a public browser client with the new realm and exact origins', async () => {
      const redirectUris = [
        ...CLIENT.redirectUris,
        'https://app.example/other',
        'http://localhost:5173/callback',
      ];
      const { service, prisma } = build(row({ ...ready, redirectUris }));
      await service.completeWizard();
      expect(prisma.client.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          clientId: CLIENT.clientId,
          clientType: 'PUBLIC',
          redirectUris,
          grantTypes: ['authorization_code', 'refresh_token'],
          webOrigins: ['https://app.example', 'http://localhost:5173'],
          defaultScopes: expect.anything(),
        }),
      });
      expect(crypto.generateSecret).not.toHaveBeenCalled();
      expect(
        prisma.wizardState.update.mock.invocationCallOrder[0],
      ).toBeGreaterThan(prisma.client.create.mock.invocationCallOrder[0]);
    });

    it('requires a valid client even if the draft changes while waiting for the lock', async () => {
      const { service, db, prisma } = build(ready);
      db.locked = row({ ...ready, clientId: null });
      await expect(service.completeWizard()).rejects.toBeInstanceOf(
        BadRequestException,
      );
      db.locked = row({ ...ready, redirectUris: ['https://app.example/*'] });
      await expect(service.completeWizard()).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.realm.create).not.toHaveBeenCalled();
    });

    it('leaves setup open if the client insert fails', async () => {
      const { service, db, prisma, events, cors } = build(ready);
      prisma.client.create.mockRejectedValue(new Error('failed insert'));
      await expect(service.completeWizard()).rejects.toThrow('failed insert');
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
      expect(events.recordAdminEvent).not.toHaveBeenCalled();
      expect(cors.preloadCache).not.toHaveBeenCalled();
      expect(db.locked.completed).toBe(false);
    });

    it('creates the realm and admin and marks the wizard completed in one locked transaction', async () => {
      const { service, prisma, db } = build(ready);

      await expect(service.completeWizard()).resolves.toMatchObject({
        success: true,
      });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      const [lockSql] = prisma.$queryRaw.mock.calls[0] as unknown as [
        TemplateStringsArray,
      ];
      expect(lockSql.join('?')).toMatch(/FOR UPDATE/);
      expect(prisma.realm.create).toHaveBeenCalledTimes(1);
      // The wizard's realm is a new realm: brute-force protection on.
      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            bruteForceEnabled: true,
            maxLoginFailures: 10,
            permanentLockoutAfter: 0,
          }),
        }),
      );
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            username: 'owner',
            passwordHash: 'argon-hash',
          }),
        }),
      );
      expect(db.locked.completed).toBe(true);
      // The completion flag is written after everything it vouches for.
      const flagOrder = prisma.wizardState.update.mock.invocationCallOrder[0];
      expect(flagOrder).toBeGreaterThan(
        prisma.user.create.mock.invocationCallOrder[0],
      );
    });

    it('a second completion answers 409', async () => {
      const { service, prisma } = build(ready);
      await service.completeWizard();
      await expect(service.completeWizard()).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.realm.create).toHaveBeenCalledTimes(1);
    });

    it('maps a realm-name conflict to 409', async () => {
      const { service, prisma } = build(ready);
      prisma.realm.create.mockRejectedValue(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      await expect(service.completeWizard()).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('needs the admin account and the realm', async () => {
      const { service } = build(row());
      await expect(service.completeWizard()).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('resetWizard', () => {
    it('permanently closes and discards an abandoned draft on skip', async () => {
      const { service, db, prisma } = build(ready);
      await service.skipWizard();
      expect(db.locked).toMatchObject({
        skipped: true,
        currentStep: 0,
        adminPasswordHash: null,
        smtpConfig: Prisma.DbNull,
        clientId: null,
      });
      await expect(service.resetWizard()).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.realm.create).not.toHaveBeenCalled();
    });

    it('clears only the wizard row of an open wizard', async () => {
      const { service, prisma, db } = build(ready);

      await service.resetWizard();

      expect(db.locked).toMatchObject({
        completed: false,
        skipped: false,
        currentStep: 0,
        adminUsername: null,
        adminPasswordHash: null,
        realmName: null,
      });
      expect(prisma.wizardState.deleteMany).not.toHaveBeenCalled();
      expect(prisma.realm.delete).not.toHaveBeenCalled();
      expect(prisma.realm.deleteMany).not.toHaveBeenCalled();
      expect(prisma.user.delete).not.toHaveBeenCalled();
      expect(prisma.user.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('saveClient', () => {
    it('cannot skip missing answers by marking SDK integration done', async () => {
      const { service, prisma } = build(row());
      await expect(service.markSdkGenerated()).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
    });

    it('requires the realm answer and rejects existing realms at the realm step', async () => {
      const { service, prisma } = build(row());
      await expect(service.saveClient(CLIENT)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      prisma.realm.findUnique.mockResolvedValue({ id: 'existing' } as never);
      await expect(service.saveRealmSettings(REALM)).rejects.toThrow(
        'already exists',
      );
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
    });

    it('never issues a secret or writes a client into an existing realm', async () => {
      const { service, prisma } = build(ready);
      prisma.realm.findUnique.mockResolvedValue({ id: 'existing' } as never);
      const saved = await new SetupWizardController(service).saveClient(CLIENT);
      expect(saved).not.toHaveProperty('clientSecret');
      expect(prisma.client.create).not.toHaveBeenCalled();
      expect(crypto.generateSecret).not.toHaveBeenCalled();
    });

    it.each([
      'https://app.example/*',
      'https://app.example/a#b',
      'ftp://app.example',
      'https://user:pass@app.example/cb',
      'https:app.example',
      'https://app.example/call back',
    ])('refuses unsafe callbacks (%s)', async (uri) => {
      const { service, prisma } = build(ready);
      await expect(
        service.saveClient({ ...CLIENT, redirectUris: [uri] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
    });
  });

  describe('completeUnattended (instance bootstrap)', () => {
    it('runs apply under the row lock and closes the wizard in the same transaction', async () => {
      const { service, prisma, db } = build(
        row({ currentStep: 2, adminUsername: 'half', adminPasswordHash: 'h' }),
      );
      const apply = jest.fn(async () => 'done');

      const out = await service.completeUnattended(apply, {
        realmName: 'acme',
        realmDisplayName: 'Acme',
      });

      expect(out).toEqual({ status: 'applied', result: 'done' });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw).toHaveBeenCalled();
      expect(apply).toHaveBeenCalledWith(prisma);
      expect(db.locked).toMatchObject({
        completed: true,
        currentStep: 6,
        realmName: 'acme',
        realmDisplayName: 'Acme',
        // Unapplied answers of a wizard in progress are not kept.
        adminUsername: null,
        adminPasswordHash: null,
      });
    });

    it.each([
      ['completed', { completed: true }],
      ['skipped', { skipped: true }],
    ])('runs nothing once setup is %s', async (_label, closed) => {
      const { service, prisma } = build(row(closed));
      const apply = jest.fn();

      const out = await service.completeUnattended(apply, {});

      expect(out).toEqual({ status: 'already-complete' });
      expect(apply).not.toHaveBeenCalled();
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
    });

    it('checks under the lock: a wizard closed in between wins', async () => {
      const { service, db } = build(row());
      db.locked = row({ completed: true });
      const apply = jest.fn();

      await expect(service.completeUnattended(apply, {})).resolves.toEqual({
        status: 'already-complete',
      });
      expect(apply).not.toHaveBeenCalled();
    });

    it('leaves the wizard open when apply fails', async () => {
      const { service, prisma, db } = build(row());
      const apply = jest.fn(async () => {
        throw new Error('import failed');
      });

      await expect(service.completeUnattended(apply, {})).rejects.toThrow(
        'import failed',
      );
      expect(prisma.wizardState.update).not.toHaveBeenCalled();
      expect(db.locked.completed).toBe(false);
    });
  });
});
