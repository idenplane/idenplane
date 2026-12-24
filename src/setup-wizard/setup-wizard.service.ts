import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { WizardState } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CorsOriginService } from '../cors/cors-origin.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { EmailService } from '../email/email.service.js';
import { EventsService } from '../events/events.service.js';
import { OperationType, ResourceType } from '../events/event-types.js';
import {
  DEFAULT_SCOPES,
  OPTIONAL_SCOPES,
  seedDefaultScopesIn,
} from '../scopes/scope-seed.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';
import type {
  SaveAdminAccountDto,
  SaveRealmSettingsDto,
  SaveSmtpConfigDto,
  SaveClientDto,
  WizardStatusDto,
  WizardCompletionDto,
} from './dto/wizard-state.dto.js';
import { wizardSecrets } from './wizard-secrets.js';
import { SECRET_PLACEHOLDER } from '../realms/secret-placeholder.js';
import { NEW_REALM_SECURITY_DEFAULTS } from '../realms/realm-security-defaults.js';
import { redirectUriListProblem } from '../common/redirect-uri.utils.js';

/** The answer to any wizard write once setup is completed or skipped. */
export const SETUP_COMPLETE_MESSAGE = 'Setup is already complete';

function setupComplete(): ConflictException {
  return new ConflictException(SETUP_COMPLETE_MESSAGE);
}

const WIZARD_STEPS = [
  {
    name: 'Admin Account',
    description: 'Choose the admin account for the new realm',
    required: true,
  },
  {
    name: 'Realm Settings',
    description: 'Name the new realm',
    required: true,
  },
  {
    name: 'SMTP Configuration',
    description: 'Set up email notifications (optional)',
    required: false,
  },
  {
    name: 'Client Application',
    description: 'Configure a public client for Authorization Code with PKCE',
    required: true,
  },
  {
    name: 'SDK Integration',
    description: 'View integration code',
    required: false,
  },
  {
    name: 'Review Setup',
    description: 'Check the saved answers and finish setup',
    required: true,
  },
] as const;

/** The id of the one wizard state row created from now on. */
const WIZARD_STATE_ID = 'wizard';

const EMPTY_ANSWERS = {
  adminUsername: null,
  adminEmail: null,
  adminPasswordHash: null,
  realmName: null,
  realmDisplayName: null,
  smtpConfig: Prisma.DbNull,
  clientId: null,
  clientSecret: null,
  redirectUris: [],
  sdkGenerated: false,
};

/**
 * Completing creates a realm with a signing key, roles, a user and the
 * default scopes in one transaction; give it more than Prisma's 5s default.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };

/** completeUnattended's budget: realm imports, and waiting on another's. */
const UNATTENDED_TX_TIMEOUT_MS = 10 * 60_000;

/**
 * The first-run setup wizard.
 *
 * Every write runs under the wizard state row's lock and is refused with 409
 * once setup is completed or skipped, so the wizard can never be used to
 * create a realm or an admin on an instance that is already set up. Access
 * control (super-admin only) is the controller's job.
 */
@Injectable()
export class SetupWizardService {
  private readonly logger = new Logger(SetupWizardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly jwkService: JwkService,
    private readonly emailService: EmailService,
    private readonly events: EventsService,
    private readonly cors: CorsOriginService,
  ) {}

  /**
   * Startup always seeds master, including on the first run.
   */
  async isFirstRun(): Promise<boolean> {
    return this.firstRunFor(await this.getWizardState());
  }

  private async firstRunFor(state: WizardState): Promise<boolean> {
    if (state.completed || state.skipped) return false;
    const count = await this.prisma.realm.count({
      where: { name: { not: 'master' } },
    });
    return count === 0;
  }

  /**
   * Get wizard status including step information
   */
  async getWizardStatus(): Promise<WizardStatusDto> {
    const wizardState = await this.getWizardState();
    const isFirstRun = await this.firstRunFor(wizardState);

    const steps = WIZARD_STEPS.map((step, index) => ({
      index,
      name: step.name,
      description: step.description,
      completed: index < wizardState.currentStep,
      required: step.required,
    }));

    return {
      isFirstRun,
      wizardCompleted: wizardState.completed,
      wizardSkipped: wizardState.skipped,
      currentStep: wizardState.currentStep,
      totalSteps: WIZARD_STEPS.length,
      steps,
    };
  }

  /**
   * Get or create wizard state
   */
  async getWizardState(): Promise<WizardState> {
    let state = await this.prisma.wizardState.findFirst({
      orderBy: { createdAt: 'desc' },
    });

    if (!state) {
      // A fixed id, so two first requests at once (or two instances) cannot
      // create two states: the second insert conflicts and reads the first.
      try {
        state = await this.prisma.wizardState.create({
          data: {
            id: WIZARD_STATE_ID,
            completed: false,
            skipped: false,
            currentStep: 0,
          },
        });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
        state = await this.prisma.wizardState.findUniqueOrThrow({
          where: { id: WIZARD_STATE_ID },
        });
      }
    }

    return state;
  }

  /** Throws 409 once setup is completed or skipped. */
  private assertOpen(state: WizardState): void {
    if (state.completed || state.skipped) throw setupComplete();
  }

  /**
   * Runs one wizard write in a transaction that holds the state row's lock
   * and has checked, under that lock, that setup is still open. Completing
   * and skipping take the same lock, so a write can never land after or
   * interleave with them: whichever comes second sees the flag and gets 409.
   */
  private async withOpenState<T>(
    write: (tx: Prisma.TransactionClient, state: WizardState) => Promise<T>,
  ): Promise<T> {
    const { id } = await this.getWizardState();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "wizard_states" WHERE "id" = ${id} FOR UPDATE`;
      const state = await tx.wizardState.findUniqueOrThrow({ where: { id } });
      this.assertOpen(state);
      return write(tx, state);
    }, TX_OPTIONS);
  }

  /**
   * Save admin account credentials (Step 1)
   */
  async saveAdminAccount(dto: SaveAdminAccountDto): Promise<WizardState> {
    // Checked first, so a closed wizard answers 409 whatever the input.
    this.assertOpen(await this.getWizardState());
    this.validateAdminAccount(dto);

    const passwordHash = await this.crypto.hashPassword(dto.password);

    return this.withOpenState((tx, state) =>
      tx.wizardState.update({
        where: { id: state.id },
        data: {
          adminUsername: dto.username,
          adminEmail: dto.email,
          adminPasswordHash: passwordHash,
          currentStep: 1,
        },
      }),
    );
  }

  /**
   * Save realm settings (Step 2)
   */
  async saveRealmSettings(dto: SaveRealmSettingsDto): Promise<WizardState> {
    this.assertOpen(await this.getWizardState());
    this.validateRealmSettings(dto);

    return this.withOpenState(async (tx, state) => {
      const existing = await tx.realm.findUnique({
        where: { name: dto.name },
        select: { id: true },
      });
      if (existing) {
        throw new BadRequestException(`Realm '${dto.name}' already exists`);
      }

      return tx.wizardState.update({
        where: { id: state.id },
        data: {
          realmName: dto.name,
          realmDisplayName: dto.displayName ?? null,
          sdkGenerated: false,
          currentStep: 2,
        },
      });
    });
  }

  /**
   * Save SMTP configuration (Step 3)
   */
  async saveSmtpConfig(dto: SaveSmtpConfigDto): Promise<WizardState> {
    this.assertOpen(await this.getWizardState());
    this.validateSmtpConfig(dto);

    return this.withOpenState((tx, state) => {
      // A restored password must never be sent to a different SMTP server.
      if (dto.password === SECRET_PLACEHOLDER) {
        const saved = wizardSecrets.publicState(state).smtpConfig;
        if (
          !saved?.password ||
          dto.host !== saved.host ||
          dto.port !== saved.port ||
          (dto.user ?? '') !== (saved.user ?? '') ||
          (dto.secure ?? false) !== (saved.secure ?? false)
        ) {
          throw new BadRequestException(
            'Re-enter or clear the password for this SMTP connection',
          );
        }
      }
      return tx.wizardState.update({
        where: { id: state.id },
        data: {
          smtpConfig: {
            host: dto.host,
            port: dto.port,
            user: dto.user,
            // Encrypted at rest; completeWizard copies it into the realm as is.
            password: wizardSecrets.smtpPassword(
              this.crypto,
              dto.password,
              state.smtpConfig,
            ),
            from: dto.from,
            secure: dto.secure,
          },
          currentStep: 3,
        },
      });
    });
  }

  /**
   * Skipping this optional step also discards settings saved to test mail.
   */
  async skipSmtp(): Promise<WizardState> {
    return this.withOpenState((tx, state) =>
      tx.wizardState.update({
        where: { id: state.id },
        data: {
          smtpConfig: Prisma.DbNull,
          currentStep: 3,
        },
      }),
    );
  }

  /**
   * Sends a test message to `to` with the saved SMTP settings (Step 3). Only
   * while setup is open: once it is done, the realm-level SMTP test in the
   * admin API takes over. 400 when nothing is saved yet, 502 when the server
   * refused the message or could not be reached (the reason is in `message`,
   * never the server's own reply).
   */
  async testSmtp(to: string): Promise<{ success: true; message: string }> {
    const state = await this.getWizardState();
    this.assertOpen(state);

    const smtpConfig = state.smtpConfig as Record<string, unknown> | null;
    if (!smtpConfig || !smtpConfig['host'] || !smtpConfig['port']) {
      throw new BadRequestException(
        'SMTP is not configured. Please save SMTP config first.',
      );
    }

    await this.emailService.sendSmtpTestMessage(
      {
        host: smtpConfig['host'] as string,
        port: smtpConfig['port'] as number,
        user: (smtpConfig['user'] as string | undefined) || undefined,
        // Stored encrypted by saveSmtpConfig, as Realm.smtpPassword is.
        password:
          this.crypto.decryptSecret(
            smtpConfig['password'] as string | undefined,
          ) ?? undefined,
        from: (smtpConfig['from'] as string | undefined) ?? '',
        secure: smtpConfig['secure'] === true,
      },
      to,
      'Idenplane Email Test',
      '<p>This is a test email from the Idenplane setup wizard. Your SMTP settings work.</p>',
    );

    return { success: true, message: `Test email sent to ${to}` };
  }

  /**
   * Save client application (Step 4)
   */
  async saveClient(dto: SaveClientDto): Promise<WizardState> {
    this.assertOpen(await this.getWizardState());
    this.validateClientConfig(dto);

    return this.withOpenState(async (tx, state) => {
      if (!state.realmName) {
        throw new BadRequestException('Save realm settings before the client');
      }
      return tx.wizardState.update({
        where: { id: state.id },
        data: {
          clientId: dto.clientId,
          clientSecret: null,
          redirectUris: dto.redirectUris,
          sdkGenerated: false,
          currentStep: 4,
        },
      });
    });
  }

  /**
   * Mark SDK step as completed (Step 5)
   */
  async markSdkGenerated(): Promise<WizardState> {
    return this.withOpenState(async (tx, state) => {
      this.assertCompletable(state);
      return tx.wizardState.update({
        where: { id: state.id },
        data: {
          sdkGenerated: true,
          currentStep: 5,
        },
      });
    });
  }

  /**
   * Complete the wizard and finalize the setup.
   *
   * One transaction under the state row's lock: it checks that setup is
   * still open, creates the realm, its roles, admin, scopes and public
   * client, and marks the wizard completed. Two completions at once
   * serialize on the lock; the second sees `completed` and gets 409, and a
   * failure anywhere rolls everything back.
   */
  async completeWizard(
    adminUserId = 'api-key',
    ipAddress?: string,
  ): Promise<WizardCompletionDto> {
    const before = await this.getWizardState();
    this.assertOpen(before);
    this.assertCompletable(before);

    // The slow part happens before the lock is taken.
    const keyPair = await this.jwkService.generateRsaKeyPair();

    let created: { realmId: string; realmName: string; adminUsername: string };
    try {
      created = await this.withOpenState(async (tx, state) => {
        // Checked again under the lock: the answers may have changed.
        const { realmName, adminUsername, adminPasswordHash, clientId } =
          this.assertCompletable(state);

        const smtpConfig = state.smtpConfig as Record<string, unknown> | null;
        const smtpData = smtpConfig
          ? {
              smtpHost: smtpConfig['host'] as string,
              smtpPort: smtpConfig['port'] as number,
              smtpUser: smtpConfig['user'] as string,
              // Already encrypted by saveSmtpConfig; encryptSecret leaves
              // ciphertext as it is and encrypts a password saved before that.
              smtpPassword: this.crypto.encryptSecret(
                smtpConfig['password'] as string | undefined,
              ),
              smtpFrom: smtpConfig['from'] as string,
              smtpSecure: smtpConfig['secure'] as boolean,
            }
          : {};

        const realm = await tx.realm.create({
          data: {
            name: realmName,
            displayName: state.realmDisplayName || realmName,
            enabled: true,
            ...NEW_REALM_SECURITY_DEFAULTS,
            ...smtpData,
            signingKeys: {
              create: signingKeySecrets.createData(this.crypto, keyPair),
            },
          },
        });

        const superAdmin = await tx.role.create({
          data: {
            realmId: realm.id,
            name: 'super-admin',
            description: 'Full access to all realms and settings',
          },
        });
        await tx.role.create({
          data: {
            realmId: realm.id,
            name: 'realm-admin',
            description: 'Manage specific realms',
          },
        });
        await tx.role.create({
          data: {
            realmId: realm.id,
            name: 'view-only',
            description: 'Read-only access',
          },
        });

        const adminUser = await tx.user.create({
          data: {
            realmId: realm.id,
            username: adminUsername,
            email: state.adminEmail,
            enabled: true,
            passwordHash: adminPasswordHash,
            passwordChangedAt: new Date(),
          },
        });
        await tx.userRole.create({
          data: { userId: adminUser.id, roleId: superAdmin.id },
        });

        await seedDefaultScopesIn(tx, realm.id);

        const scopeLinks = (scopes: { name: string }[]) => ({
          create: scopes.map(({ name }) => ({
            clientScope: {
              connect: { realmId_name: { realmId: realm.id, name } },
            },
          })),
        });
        await tx.client.create({
          data: {
            realmId: realm.id,
            clientId,
            name: clientId,
            clientType: 'PUBLIC',
            enabled: true,
            redirectUris: state.redirectUris,
            webOrigins: [
              ...new Set(state.redirectUris.map((uri) => new URL(uri).origin)),
            ],
            grantTypes: ['authorization_code', 'refresh_token'],
            defaultScopes: scopeLinks(DEFAULT_SCOPES),
            optionalScopes: scopeLinks(OPTIONAL_SCOPES),
          },
        });

        await tx.wizardState.update({
          where: { id: state.id },
          data: {
            completed: true,
            currentStep: WIZARD_STEPS.length,
            adminPasswordHash: null,
            clientSecret: null,
            smtpConfig: Prisma.DbNull,
          },
        });

        return { realmId: realm.id, realmName: realm.name, adminUsername };
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException(
          `Realm '${before.realmName}' already exists`,
        );
      }
      throw err;
    }

    // Let the browser use its callback origin immediately, even with CACHE_L1 off.
    await this.cors.preloadCache();

    // The admin event interceptor only covers /admin. Record the committed
    // creation without copying any part of the draft into the audit trail.
    await this.events
      .recordAdminEvent({
        realmId: created.realmId,
        adminUserId,
        ipAddress,
        operationType: OperationType.CREATE,
        resourceType: ResourceType.REALM,
        resourcePath: '/setup-wizard/complete',
      })
      .catch(() => this.logger.warn('Failed to record setup completion'));

    this.logger.log('Wizard completed');

    return {
      success: true,
      realmName: created.realmName,
      adminUsername: created.adminUsername,
      message: `Setup completed successfully. Realm '${created.realmName}' created with admin user '${created.adminUsername}'`,
    };
  }

  /**
   * Completes setup without the wizard, for instance bootstrap
   * (BOOTSTRAP_FILE): one transaction that holds the state row's lock, checks
   * that setup is still open, runs `apply` and marks the wizard completed.
   * Anything `apply` writes and the closed wizard commit together, or not at
   * all. Instances (and the wizard's own writes) that race it serialize on
   * the lock; whichever comes second finds setup complete. Answers a wizard
   * in progress had saved are cleared, as they were never applied.
   *
   * Returns `already-complete`, running nothing, once setup was completed or
   * skipped: bootstrap never touches an instance that is set up.
   */
  async completeUnattended<T>(
    apply: (tx: Prisma.TransactionClient) => Promise<T>,
    summary: { realmName?: string; realmDisplayName?: string },
  ): Promise<
    { status: 'applied'; result: T } | { status: 'already-complete' }
  > {
    const { id } = await this.getWizardState();
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "wizard_states" WHERE "id" = ${id} FOR UPDATE`;
        const state = await tx.wizardState.findUniqueOrThrow({ where: { id } });
        if (state.completed || state.skipped) {
          return { status: 'already-complete' as const };
        }
        const result = await apply(tx);
        await tx.wizardState.update({
          where: { id },
          data: {
            completed: true,
            currentStep: WIZARD_STEPS.length,
            ...EMPTY_ANSWERS,
            realmName: summary.realmName ?? null,
            realmDisplayName: summary.realmDisplayName ?? null,
          },
        });
        return { status: 'applied' as const, result };
      },
      // A second instance waits on the lock while the first imports, so the
      // budget covers a whole import (see RealmImportService).
      { maxWait: 30_000, timeout: UNATTENDED_TX_TIMEOUT_MS },
    );
  }

  /** The answers completing needs, or 400 naming the missing step. */
  private assertCompletable(state: WizardState): {
    realmName: string;
    adminUsername: string;
    adminPasswordHash: string;
    clientId: string;
  } {
    if (!state.adminUsername || !state.adminEmail || !state.adminPasswordHash) {
      throw new BadRequestException(
        'Save the admin account before completing the wizard',
      );
    }
    if (!state.realmName) {
      throw new BadRequestException(
        'Save realm settings before completing the wizard',
      );
    }
    this.validateRealmSettings({ name: state.realmName });
    if (!state.clientId) {
      throw new BadRequestException(
        'Save the client before completing the wizard',
      );
    }
    this.validateClientConfig({
      clientId: state.clientId,
      redirectUris: state.redirectUris,
    });
    return {
      realmName: state.realmName,
      adminUsername: state.adminUsername,
      adminPasswordHash: state.adminPasswordHash,
      clientId: state.clientId,
    };
  }

  /**
   * Skip the wizard (for advanced users). Final, like completing it.
   */
  async skipWizard(): Promise<WizardState> {
    return this.withOpenState((tx, state) =>
      tx.wizardState.update({
        where: { id: state.id },
        data: { ...EMPTY_ANSWERS, skipped: true, currentStep: 0 },
      }),
    );
  }

  /**
   * Clears the answers of a wizard that is still in progress.
   *
   * It only ever touches the wizard's own state row, never realms, users or
   * clients. Once setup is completed or skipped it is refused with 409 like
   * every other write: resetting a finished wizard would reopen it and let
   * it create another realm and admin.
   */
  async resetWizard(): Promise<WizardState> {
    return this.withOpenState((tx, state) =>
      tx.wizardState.update({
        where: { id: state.id },
        data: { ...EMPTY_ANSWERS, currentStep: 0 },
      }),
    );
  }

  private validateAdminAccount(dto: SaveAdminAccountDto): void {
    if (!dto.username || dto.username.trim().length < 3) {
      throw new BadRequestException('Username must be at least 3 characters');
    }
    if (/[<>]/.test(dto.username)) {
      throw new BadRequestException('Username must not contain angle brackets');
    }
    if (!dto.email || !dto.email.includes('@')) {
      throw new BadRequestException('Valid email address is required');
    }
    if (!dto.password || dto.password.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }
    // Basic password strength validation
    const hasUppercase = /[A-Z]/.test(dto.password);
    const hasLowercase = /[a-z]/.test(dto.password);
    const hasDigit = /[0-9]/.test(dto.password);
    if (!hasUppercase || !hasLowercase || !hasDigit) {
      throw new BadRequestException(
        'Password must contain at least one uppercase letter, one lowercase letter, and one digit',
      );
    }
  }

  private validateRealmSettings(dto: SaveRealmSettingsDto): void {
    if (!dto.name || dto.name.length < 2) {
      throw new BadRequestException('Realm name must be at least 2 characters');
    }
    if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(dto.name)) {
      throw new BadRequestException(
        'Realm name must start with a lowercase letter, end with a letter or number and contain only lowercase letters, numbers and hyphens',
      );
    }
    if (dto.name === 'master' || dto.name === 'public') {
      throw new BadRequestException(`Realm name '${dto.name}' is reserved`);
    }
  }

  private validateSmtpConfig(dto: SaveSmtpConfigDto): void {
    if (!dto.host || dto.host.length === 0) {
      throw new BadRequestException('SMTP host is required');
    }
    if (!dto.port || dto.port < 1 || dto.port > 65535) {
      throw new BadRequestException('SMTP port must be between 1 and 65535');
    }
    if (!dto.from || !dto.from.includes('@')) {
      throw new BadRequestException('Valid from email address is required');
    }
  }

  private validateClientConfig(dto: SaveClientDto): void {
    if (!dto.clientId || dto.clientId.trim().length < 3) {
      throw new BadRequestException('Client ID must be at least 3 characters');
    }
    if (!dto.redirectUris || dto.redirectUris.length === 0) {
      throw new BadRequestException('At least one redirect URI is required');
    }
    // Validate redirect URIs format
    for (const uri of dto.redirectUris) {
      const url = URL.parse(uri);
      if (
        !url ||
        !/^https?:\/\/[^\s/\\]+/i.test(uri) ||
        /[\s\\]/.test(uri) ||
        url.username ||
        url.password
      ) {
        throw new BadRequestException(
          'Redirect URIs must be HTTP or HTTPS URLs without credentials',
        );
      }
    }
    // A new client has no reason to start with an insecure wildcard.
    const problem = redirectUriListProblem(
      'redirectUris',
      dto.redirectUris,
      false,
    );
    if (problem) {
      throw new BadRequestException(
        'Redirect URIs must not contain wildcards or fragments',
      );
    }
  }
}
