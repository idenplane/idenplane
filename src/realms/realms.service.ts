import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { ScopeSeedService } from '../scopes/scope-seed.service.js';
import { ThemeService } from '../theme/theme.service.js';
import { CacheService } from '../cache/cache.service.js';
import { CreateRealmDto } from './dto/create-realm.dto.js';
import { UpdateRealmDto } from './dto/update-realm.dto.js';
import {
  encryptEmailProviderConfig,
  redactEmailProviderConfig,
  encryptSmsProviderConfig,
  redactSmsProviderConfig,
  SECRET_PLACEHOLDER,
} from './realm-secrets.util.js';
import { MASTER_REALM } from './realm.constants.js';
import { NEW_REALM_SECURITY_DEFAULTS as SECURE } from './realm-security-defaults.js';
import { assertRotationSettings } from './signing-key-schedule.js';
import {
  captchaConfigProblem,
  captchaProviderProblem,
  type CaptchaRealmFields,
} from '../captcha/captcha-config.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';
import { signingAlgorithmProblem } from './signing-algorithm-settings.js';

@Injectable()
export class RealmsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwkService: JwkService,
    private readonly scopeSeedService: ScopeSeedService,
    private readonly themeService: ThemeService,
    private readonly cache: CacheService,
    private readonly crypto: CryptoService,
  ) {}

  /**
   * Strip write-only secrets from a realm before it leaves the service: the
   * SMTP password, the CAPTCHA secret keys and the SMS provider credentials come back as
   * SECRET_PLACEHOLDER, which update() in turn treats as "unchanged".
   */
  private redactSecrets(realm: Record<string, unknown> | null) {
    if (!realm) return realm;
    const out: Record<string, unknown> = { ...realm };
    if (out['smtpPassword']) out['smtpPassword'] = SECRET_PLACEHOLDER;
    for (const field of ['recaptchaSecretKey', 'hcaptchaSecretKey']) {
      if (out[field]) out[field] = SECRET_PLACEHOLDER;
    }
    if ('smsProviderConfig' in out) {
      out['smsProviderConfig'] = redactSmsProviderConfig(
        out['smsProviderConfig'],
      );
    }
    if ('emailProviderConfig' in out) {
      out['emailProviderConfig'] = redactEmailProviderConfig(
        out['emailProviderConfig'],
      );
    }
    return out;
  }

  async create(dto: CreateRealmDto) {
    // The hidden-value placeholder (what GET returns for a stored secret)
    // means "keep the stored secret": treat it as not sent.
    const recaptchaSecretKey = withoutPlaceholder(dto.recaptchaSecretKey);
    const hcaptchaSecretKey = withoutPlaceholder(dto.hcaptchaSecretKey);
    const existing = await this.prisma.realm.findUnique({
      where: { name: dto.name },
    });
    if (existing) {
      throw new ConflictException(`Realm '${dto.name}' already exists`);
    }
    assertSmsMfaDeliverable(dto.smsMfaEnabled, dto.smsProvider);
    const captchaProviderFields = {
      captchaProvider: dto.captchaProvider ?? null,
      recaptchaSiteKey: dto.recaptchaSiteKey ?? null,
      recaptchaSecretKey: recaptchaSecretKey ?? null,
      hcaptchaSiteKey: dto.hcaptchaSiteKey ?? null,
      hcaptchaSecretKey: hcaptchaSecretKey ?? null,
      captchaScoreThreshold: dto.captchaScoreThreshold ?? 0.5,
    };
    // Secure by default: a new realm created with a complete CAPTCHA
    // provider gets the sign-in CAPTCHA (shown only after failed sign-ins).
    // Without a provider there is nothing to show, so it stays off.
    const captchaOnLogin =
      dto.captchaOnLogin ??
      captchaProviderProblem(
        captchaProviderFields,
        (key) => process.env[key],
      ) === null;
    assertCaptchaConfigured({
      ...captchaProviderFields,
      captchaEnabled: dto.captchaEnabled ?? false,
      captchaOnLogin,
      captchaOnResetPassword: dto.captchaOnResetPassword ?? false,
    });

    const signingKeyRotation = {
      signingKeyRotationDays:
        dto.signingKeyRotationDays ?? SECURE.signingKeyRotationDays,
      signingKeyPrePublishHours: dto.signingKeyPrePublishHours ?? 24,
      signingKeyRetainDays: dto.signingKeyRetainDays ?? 0,
    };
    assertRotationSettings(signingKeyRotation);

    // Every realm has an RS256 key (SAML, and the default); one of the
    // default algorithm too when that is another.
    const defaultSigningAlg = dto.defaultSigningAlg ?? 'RS256';
    const keyPairs = [await this.jwkService.generateRsaKeyPair()];
    if (defaultSigningAlg !== 'RS256') {
      keyPairs.push(await this.jwkService.generateKeyPair(defaultSigningAlg));
    }

    const realm = await this.prisma.realm.create({
      data: {
        name: dto.name,
        displayName: dto.displayName,
        enabled: dto.enabled,
        accessTokenLifespan: dto.accessTokenLifespan,
        refreshTokenLifespan: dto.refreshTokenLifespan,
        smtpHost: dto.smtpHost,
        smtpPort: dto.smtpPort,
        smtpUser: dto.smtpUser,
        smtpPassword: this.crypto.encryptSecret(dto.smtpPassword),
        smtpFrom: dto.smtpFrom,
        smtpSecure: dto.smtpSecure,
        emailProvider: dto.emailProvider,
        // Cast to Prisma's own JSON input type, not to a bare `object`.
        // A DTO class has no index signature, so it is not assignable to
        // InputJsonObject and the build fails without a cast. The previous
        // `as object | undefined` compiled, but @typescript-eslint's
        // no-unnecessary-type-assertion judged it a no-op widening and
        // `npm run lint --fix` deleted it — breaking the build on a command
        // that is supposed to only check formatting. Naming the real target
        // type states the intent and is not flagged.
        emailProviderConfig: encryptEmailProviderConfig(
          this.crypto,
          dto.emailProviderConfig,
        ) as Prisma.InputJsonValue | undefined,
        passwordMinLength: dto.passwordMinLength,
        passwordRequireUppercase: dto.passwordRequireUppercase,
        passwordRequireLowercase: dto.passwordRequireLowercase,
        passwordRequireDigits: dto.passwordRequireDigits,
        passwordRequireSpecialChars: dto.passwordRequireSpecialChars,
        passwordHistoryCount: dto.passwordHistoryCount,
        passwordMaxAgeDays: dto.passwordMaxAgeDays,
        passwordBreachCheck: dto.passwordBreachCheck,
        passwordBreachMinCount: dto.passwordBreachMinCount,
        // Secure by default: an omitted field gets the documented default
        // (realm-security-defaults.ts), never whatever the column says.
        bruteForceEnabled: dto.bruteForceEnabled ?? SECURE.bruteForceEnabled,
        maxLoginFailures: dto.maxLoginFailures ?? SECURE.maxLoginFailures,
        lockoutDuration: dto.lockoutDuration ?? SECURE.lockoutDuration,
        failureResetTime: dto.failureResetTime ?? SECURE.failureResetTime,
        permanentLockoutAfter:
          dto.permanentLockoutAfter ?? SECURE.permanentLockoutAfter,
        ipLockoutEnabled: dto.ipLockoutEnabled ?? SECURE.ipLockoutEnabled,
        ipLockoutMaxFailures:
          dto.ipLockoutMaxFailures ?? SECURE.ipLockoutMaxFailures,
        ipLockoutWindow: dto.ipLockoutWindow ?? SECURE.ipLockoutWindow,
        ipLockoutDuration: dto.ipLockoutDuration ?? SECURE.ipLockoutDuration,
        registrationAllowed: dto.registrationAllowed,
        requireEmailVerification: dto.requireEmailVerification,
        mfaRequired: dto.mfaRequired,
        offlineTokenLifespan: dto.offlineTokenLifespan,
        eventsEnabled: dto.eventsEnabled ?? SECURE.eventsEnabled,
        eventsExpiration: dto.eventsExpiration,
        adminEventsEnabled: dto.adminEventsEnabled ?? SECURE.adminEventsEnabled,
        loginEventRetentionDays: dto.loginEventRetentionDays,
        adminEventRetentionDays: dto.adminEventRetentionDays,
        deletionGracePeriodDays: dto.deletionGracePeriodDays,
        ...signingKeyRotation,
        defaultSigningAlg,
        // Dynamic client registration: off (the column default) until an
        // admin turns it on.
        clientRegistrationEnabled: dto.clientRegistrationEnabled,
        clientRegistrationOpen: dto.clientRegistrationOpen,
        clientRegistrationGrantTypes: dto.clientRegistrationGrantTypes,
        clientRegistrationRedirectHosts: dto.clientRegistrationRedirectHosts,
        clientRegistrationScopes: dto.clientRegistrationScopes,
        clientRegistrationAuthMethods: dto.clientRegistrationAuthMethods,
        // Pushed authorization requests: not required (the column default)
        // until an admin requires them.
        requirePushedAuthorizationRequests:
          dto.requirePushedAuthorizationRequests,
        parRequestUriLifespan: dto.parRequestUriLifespan,
        // Rate limiting
        rateLimitEnabled: dto.rateLimitEnabled,
        clientRateLimitPerMinute: dto.clientRateLimitPerMinute,
        clientRateLimitPerHour: dto.clientRateLimitPerHour,
        userRateLimitPerMinute: dto.userRateLimitPerMinute,
        userRateLimitPerHour: dto.userRateLimitPerHour,
        ipRateLimitPerMinute: dto.ipRateLimitPerMinute,
        ipRateLimitPerHour: dto.ipRateLimitPerHour,
        // Session management
        maxSessionsPerUser: dto.maxSessionsPerUser,
        ssoSessionIdleTimeout: dto.ssoSessionIdleTimeout,
        ssoSessionMaxLifespanRememberMe: dto.ssoSessionMaxLifespanRememberMe,
        ssoSessionIdleTimeoutRememberMe: dto.ssoSessionIdleTimeoutRememberMe,
        // Theming
        themeName: dto.themeName,
        theme:
          dto.theme !== undefined
            ? (dto.theme as unknown as Prisma.InputJsonValue)
            : undefined,
        loginTheme: dto.loginTheme,
        accountTheme: dto.accountTheme,
        emailTheme: dto.emailTheme,
        // Impersonation
        impersonationEnabled: dto.impersonationEnabled,
        impersonationMaxDuration: dto.impersonationMaxDuration,
        // WebAuthn / passkeys
        webAuthnEnabled: dto.webAuthnEnabled,
        webAuthnRpName: dto.webAuthnRpName,
        webAuthnRpId: dto.webAuthnRpId,
        webAuthnUserVerificationRequired: dto.webAuthnUserVerificationRequired,
        webAuthnMfaEnabled: dto.webAuthnMfaEnabled ?? SECURE.webAuthnMfaEnabled,
        emailMfaEnabled: dto.emailMfaEnabled,
        // SMS provider + OTP
        smsMfaEnabled: dto.smsMfaEnabled,
        smsProvider: dto.smsProvider,
        smsFrom: dto.smsFrom,
        smsProviderConfig: encryptSmsProviderConfig(
          this.crypto,
          dto.smsProviderConfig as Record<string, unknown> | undefined,
          undefined,
        ) as Prisma.InputJsonValue | undefined,
        otpLength: dto.otpLength,
        otpExpirySeconds: dto.otpExpirySeconds,
        smsMaxRequestsPerUser: dto.smsMaxRequestsPerUser,
        smsRateLimitWindow: dto.smsRateLimitWindow,
        // Adaptive authentication
        adaptiveAuthEnabled: dto.adaptiveAuthEnabled,
        riskThresholdStepUp: dto.riskThresholdStepUp,
        riskThresholdBlock: dto.riskThresholdBlock,
        // Magic link / passwordless authentication
        magicLinkEnabled: dto.magicLinkEnabled,
        magicLinkExpirySeconds: dto.magicLinkExpirySeconds,
        magicLinkRateLimitPerEmail: dto.magicLinkRateLimitPerEmail,
        magicLinkRateLimitWindowSeconds: dto.magicLinkRateLimitWindowSeconds,
        magicLinkEmailSubject: dto.magicLinkEmailSubject,
        magicLinkEmailTemplate: dto.magicLinkEmailTemplate,
        emailOtpLoginEnabled: dto.emailOtpLoginEnabled,
        orgAdminPortalEnabled: dto.orgAdminPortalEnabled,
        orgAdminReauthMinutes: dto.orgAdminReauthMinutes,
        // Localisation
        defaultLocale: dto.defaultLocale,
        supportedLocales: dto.supportedLocales,
        // Legal / registration controls
        termsOfServiceUrl: dto.termsOfServiceUrl,
        registrationApprovalRequired: dto.registrationApprovalRequired,
        allowedEmailDomains: dto.allowedEmailDomains,
        privacyPolicyUrl: dto.privacyPolicyUrl,
        // CAPTCHA configuration
        captchaEnabled: dto.captchaEnabled,
        captchaProvider: dto.captchaProvider,
        recaptchaSiteKey: dto.recaptchaSiteKey,
        recaptchaSecretKey: this.crypto.encryptSecret(recaptchaSecretKey),
        hcaptchaSiteKey: dto.hcaptchaSiteKey,
        hcaptchaSecretKey: this.crypto.encryptSecret(hcaptchaSecretKey),
        captchaScoreThreshold: dto.captchaScoreThreshold,
        captchaOnLogin,
        captchaLoginAfterFailures: dto.captchaLoginAfterFailures,
        captchaOnResetPassword: dto.captchaOnResetPassword,
        // SCIM provisioning
        scimEnabled: dto.scimEnabled,
        scimUserAutocreate: dto.scimUserAutocreate,
        scimGroupSyncEnabled: dto.scimGroupSyncEnabled,
        // RFC 8705 certificate client authentication
        mtlsClientAuthEnabled: dto.mtlsClientAuthEnabled,
        mtlsTrustGlobalAnchors: dto.mtlsTrustGlobalAnchors,
        // RFC 9449 §8 DPoP server nonces
        dpopNonceRequired: dto.dpopNonceRequired,
        signingKeys: {
          create: keyPairs.map((keyPair) =>
            signingKeySecrets.createData(this.crypto, keyPair),
          ),
        },
      },
    });

    // Seed default scopes for the new realm
    await this.scopeSeedService.seedDefaultScopes(realm.id);

    return this.redactSecrets(realm) as Realm;
  }

  async findAll() {
    const realms = await this.prisma.realm.findMany({
      orderBy: { createdAt: 'asc' },
    });
    return realms.map((r) => this.redactSecrets(r));
  }

  async findByName(name: string): Promise<Realm> {
    const cached = await this.cache.getCachedRealmByName<Realm | null>(name);
    if (cached) {
      return this.redactSecrets(cached) as Realm;
    }

    const realm = await this.prisma.realm.findUnique({
      where: { name },
    });
    if (!realm) {
      throw new NotFoundException(`Realm '${name}' not found`);
    }

    await Promise.all([
      this.cache.cacheRealmByName(name, realm),
      this.cache.cacheRealmConfig(realm.id, realm),
    ]);

    return this.redactSecrets(realm) as Realm;
  }

  async findByNameRaw(name: string): Promise<Realm> {
    const cached = await this.cache.getCachedRealmByName<Realm | null>(name);
    if (cached) return cached;

    const realm = await this.prisma.realm.findUnique({
      where: { name },
    });
    if (!realm) {
      throw new NotFoundException(`Realm '${name}' not found`);
    }

    await Promise.all([
      this.cache.cacheRealmByName(name, realm),
      this.cache.cacheRealmConfig(realm.id, realm),
    ]);

    return realm;
  }

  async update(name: string, dto: UpdateRealmDto) {
    // The hidden-value placeholder (what GET returns for a stored secret)
    // means "keep the stored secret": treat it as not sent.
    const recaptchaSecretKey = withoutPlaceholder(dto.recaptchaSecretKey);
    const hcaptchaSecretKey = withoutPlaceholder(dto.hcaptchaSecretKey);
    const existing = await this.findByNameRaw(name);
    if (name === MASTER_REALM && dto.enabled === false) {
      throw new BadRequestException(
        'The master realm holds the administrators and cannot be disabled.',
      );
    }
    if (dto.smsMfaEnabled !== undefined || dto.smsProvider !== undefined) {
      assertSmsMfaDeliverable(
        dto.smsMfaEnabled ?? existing.smsMfaEnabled,
        dto.smsProvider ?? existing.smsProvider,
      );
    }
    // Only when the request touches CAPTCHA, so unrelated updates of a realm
    // stored before this check still go through. Omitted fields keep their
    // stored values; an empty string clears a key (as the write below does).
    if (CAPTCHA_FIELDS.some((field) => dto[field] !== undefined)) {
      assertCaptchaConfigured({
        captchaEnabled: dto.captchaEnabled ?? existing.captchaEnabled,
        captchaOnLogin: dto.captchaOnLogin ?? existing.captchaOnLogin,
        captchaOnResetPassword:
          dto.captchaOnResetPassword ?? existing.captchaOnResetPassword,
        captchaProvider:
          dto.captchaProvider !== undefined
            ? dto.captchaProvider
            : existing.captchaProvider,
        recaptchaSiteKey: dto.recaptchaSiteKey ?? existing.recaptchaSiteKey,
        recaptchaSecretKey: recaptchaSecretKey ?? existing.recaptchaSecretKey,
        hcaptchaSiteKey: dto.hcaptchaSiteKey ?? existing.hcaptchaSiteKey,
        hcaptchaSecretKey: hcaptchaSecretKey ?? existing.hcaptchaSecretKey,
        captchaScoreThreshold:
          dto.captchaScoreThreshold ?? existing.captchaScoreThreshold,
      });
    }

    if (
      dto.signingKeyRotationDays !== undefined ||
      dto.signingKeyPrePublishHours !== undefined
    ) {
      assertRotationSettings({
        signingKeyRotationDays:
          dto.signingKeyRotationDays ?? existing.signingKeyRotationDays,
        signingKeyPrePublishHours:
          dto.signingKeyPrePublishHours ?? existing.signingKeyPrePublishHours,
        signingKeyRetainDays:
          dto.signingKeyRetainDays ?? existing.signingKeyRetainDays,
      });
    }

    if (dto.defaultSigningAlg !== undefined) {
      const problem = await signingAlgorithmProblem(
        this.prisma,
        existing.id,
        'defaultSigningAlg',
        dto.defaultSigningAlg,
      );
      if (problem) throw new BadRequestException(problem);
    }

    // Validate theme names against available themes
    const themeFields = [
      dto.loginTheme,
      dto.accountTheme,
      dto.emailTheme,
      dto.themeName,
    ].filter(Boolean);
    if (themeFields.length > 0) {
      const availableNames = this.themeService
        .getAvailableThemes()
        .map((t) => t.name);
      for (const themeName of themeFields) {
        if (!availableNames.includes(themeName!)) {
          throw new BadRequestException(
            `Theme '${themeName}' does not exist. Available themes: ${availableNames.join(', ')}`,
          );
        }
      }
    }

    const data: Record<string, unknown> = {
      displayName: dto.displayName,
      enabled: dto.enabled,
      accessTokenLifespan: dto.accessTokenLifespan,
      refreshTokenLifespan: dto.refreshTokenLifespan,
      smtpHost: dto.smtpHost,
      smtpPort: dto.smtpPort,
      smtpUser: dto.smtpUser,
      smtpFrom: dto.smtpFrom,
      smtpSecure: dto.smtpSecure,
      emailProvider: dto.emailProvider,
      emailProviderConfig: encryptEmailProviderConfig(
        this.crypto,
        dto.emailProviderConfig,
        existing.emailProviderConfig,
      ),
      passwordMinLength: dto.passwordMinLength,
      passwordRequireUppercase: dto.passwordRequireUppercase,
      passwordRequireLowercase: dto.passwordRequireLowercase,
      passwordRequireDigits: dto.passwordRequireDigits,
      passwordRequireSpecialChars: dto.passwordRequireSpecialChars,
      passwordHistoryCount: dto.passwordHistoryCount,
      passwordMaxAgeDays: dto.passwordMaxAgeDays,
      passwordBreachCheck: dto.passwordBreachCheck,
      passwordBreachMinCount: dto.passwordBreachMinCount,
      bruteForceEnabled: dto.bruteForceEnabled,
      maxLoginFailures: dto.maxLoginFailures,
      lockoutDuration: dto.lockoutDuration,
      failureResetTime: dto.failureResetTime,
      permanentLockoutAfter: dto.permanentLockoutAfter,
      ipLockoutEnabled: dto.ipLockoutEnabled,
      ipLockoutMaxFailures: dto.ipLockoutMaxFailures,
      ipLockoutWindow: dto.ipLockoutWindow,
      ipLockoutDuration: dto.ipLockoutDuration,
      registrationAllowed: dto.registrationAllowed,
      requireEmailVerification: dto.requireEmailVerification,
      mfaRequired: dto.mfaRequired,
      offlineTokenLifespan: dto.offlineTokenLifespan,
      eventsEnabled: dto.eventsEnabled,
      eventsExpiration: dto.eventsExpiration,
      adminEventsEnabled: dto.adminEventsEnabled,
      // Rate limiting fields
      rateLimitEnabled: dto.rateLimitEnabled,
      clientRateLimitPerMinute: dto.clientRateLimitPerMinute,
      clientRateLimitPerHour: dto.clientRateLimitPerHour,
      userRateLimitPerMinute: dto.userRateLimitPerMinute,
      userRateLimitPerHour: dto.userRateLimitPerHour,
      ipRateLimitPerMinute: dto.ipRateLimitPerMinute,
      ipRateLimitPerHour: dto.ipRateLimitPerHour,
      // Session management
      maxSessionsPerUser: dto.maxSessionsPerUser,
      ssoSessionIdleTimeout: dto.ssoSessionIdleTimeout,
      ssoSessionMaxLifespanRememberMe: dto.ssoSessionMaxLifespanRememberMe,
      ssoSessionIdleTimeoutRememberMe: dto.ssoSessionIdleTimeoutRememberMe,
      // Theming
      themeName: dto.themeName,
      theme: dto.theme,
      loginTheme: dto.loginTheme,
      accountTheme: dto.accountTheme,
      emailTheme: dto.emailTheme,
      // Impersonation
      impersonationEnabled: dto.impersonationEnabled,
      impersonationMaxDuration: dto.impersonationMaxDuration,
      // WebAuthn / passkeys
      webAuthnEnabled: dto.webAuthnEnabled,
      webAuthnRpName: dto.webAuthnRpName,
      webAuthnRpId: dto.webAuthnRpId,
      webAuthnUserVerificationRequired: dto.webAuthnUserVerificationRequired,
      webAuthnMfaEnabled: dto.webAuthnMfaEnabled,
      emailMfaEnabled: dto.emailMfaEnabled,
      // SMS provider + OTP
      smsMfaEnabled: dto.smsMfaEnabled,
      smsProvider: dto.smsProvider,
      smsFrom: dto.smsFrom,
      smsProviderConfig: encryptSmsProviderConfig(
        this.crypto,
        dto.smsProviderConfig as Record<string, unknown> | undefined,
        existing.smsProviderConfig,
      ),
      otpLength: dto.otpLength,
      otpExpirySeconds: dto.otpExpirySeconds,
      smsMaxRequestsPerUser: dto.smsMaxRequestsPerUser,
      smsRateLimitWindow: dto.smsRateLimitWindow,
      // Adaptive authentication
      adaptiveAuthEnabled: dto.adaptiveAuthEnabled,
      riskThresholdStepUp: dto.riskThresholdStepUp,
      riskThresholdBlock: dto.riskThresholdBlock,
      // Magic link / passwordless authentication
      magicLinkEnabled: dto.magicLinkEnabled,
      magicLinkExpirySeconds: dto.magicLinkExpirySeconds,
      magicLinkRateLimitPerEmail: dto.magicLinkRateLimitPerEmail,
      magicLinkRateLimitWindowSeconds: dto.magicLinkRateLimitWindowSeconds,
      magicLinkEmailSubject: dto.magicLinkEmailSubject,
      magicLinkEmailTemplate: dto.magicLinkEmailTemplate,
      emailOtpLoginEnabled: dto.emailOtpLoginEnabled,
      orgAdminPortalEnabled: dto.orgAdminPortalEnabled,
      orgAdminReauthMinutes: dto.orgAdminReauthMinutes,
      // Localisation
      defaultLocale: dto.defaultLocale,
      supportedLocales: dto.supportedLocales,
      // Legal / registration controls
      termsOfServiceUrl: dto.termsOfServiceUrl,
      registrationApprovalRequired: dto.registrationApprovalRequired,
      allowedEmailDomains: dto.allowedEmailDomains,
      privacyPolicyUrl: dto.privacyPolicyUrl,
      // CAPTCHA configuration
      captchaEnabled: dto.captchaEnabled,
      captchaProvider: dto.captchaProvider,
      recaptchaSiteKey: dto.recaptchaSiteKey,
      recaptchaSecretKey: this.crypto.encryptSecret(recaptchaSecretKey),
      hcaptchaSiteKey: dto.hcaptchaSiteKey,
      hcaptchaSecretKey: this.crypto.encryptSecret(hcaptchaSecretKey),
      captchaScoreThreshold: dto.captchaScoreThreshold,
      captchaOnLogin: dto.captchaOnLogin,
      captchaLoginAfterFailures: dto.captchaLoginAfterFailures,
      captchaOnResetPassword: dto.captchaOnResetPassword,
      // SCIM provisioning
      scimEnabled: dto.scimEnabled,
      scimUserAutocreate: dto.scimUserAutocreate,
      scimGroupSyncEnabled: dto.scimGroupSyncEnabled,
      // Event retention
      loginEventRetentionDays: dto.loginEventRetentionDays,
      adminEventRetentionDays: dto.adminEventRetentionDays,
      // Scheduled signing key rotation
      signingKeyRotationDays: dto.signingKeyRotationDays,
      signingKeyPrePublishHours: dto.signingKeyPrePublishHours,
      signingKeyRetainDays: dto.signingKeyRetainDays,
      defaultSigningAlg: dto.defaultSigningAlg,
      // Dynamic client registration and its policy
      clientRegistrationEnabled: dto.clientRegistrationEnabled,
      clientRegistrationOpen: dto.clientRegistrationOpen,
      clientRegistrationGrantTypes: dto.clientRegistrationGrantTypes,
      clientRegistrationRedirectHosts: dto.clientRegistrationRedirectHosts,
      clientRegistrationScopes: dto.clientRegistrationScopes,
      clientRegistrationAuthMethods: dto.clientRegistrationAuthMethods,
      // Pushed authorization requests (RFC 9126)
      requirePushedAuthorizationRequests:
        dto.requirePushedAuthorizationRequests,
      parRequestUriLifespan: dto.parRequestUriLifespan,
      // User lifecycle
      deletionGracePeriodDays: dto.deletionGracePeriodDays,
      // RFC 8705 certificate client authentication
      mtlsClientAuthEnabled: dto.mtlsClientAuthEnabled,
      mtlsTrustGlobalAnchors: dto.mtlsTrustGlobalAnchors,
      // RFC 9449 §8 DPoP server nonces
      dpopNonceRequired: dto.dpopNonceRequired,
    };

    // Only update password if a real value is provided (not the redacted placeholder)
    if (dto.smtpPassword && dto.smtpPassword !== SECRET_PLACEHOLDER) {
      data.smtpPassword = this.crypto.encryptSecret(dto.smtpPassword);
    }

    const realm = await this.prisma.realm.update({
      where: { name },
      data,
    });

    await this.cache.invalidateRealmCache(existing.id, name);

    return this.redactSecrets(realm);
  }

  async remove(name: string) {
    if (name === MASTER_REALM) {
      // Every administrator signs in through it: deleting it locks them all out.
      throw new BadRequestException(
        'The master realm holds the administrators and cannot be deleted.',
      );
    }
    const existing = await this.findByNameRaw(name);
    await this.cache.invalidateRealmCache(existing.id, name);
    const deleted = await this.prisma.realm.delete({ where: { name } });
    return this.redactSecrets(deleted);
  }
}

/** A secret sent back as the placeholder is "unchanged", i.e. not sent. */
function withoutPlaceholder(value: string | undefined): string | undefined {
  return value === SECRET_PLACEHOLDER ? undefined : value;
}

const CAPTCHA_FIELDS = [
  'captchaEnabled',
  'captchaOnLogin',
  'captchaOnResetPassword',
  'captchaProvider',
  'recaptchaSiteKey',
  'recaptchaSecretKey',
  'hcaptchaSiteKey',
  'hcaptchaSecretKey',
] as const satisfies readonly (keyof UpdateRealmDto)[];

/**
 * CAPTCHA can only be switched on (for registration, sign-in or password
 * reset) with a provider, its site key and a secret (the realm's, or the
 * provider's environment fallback); otherwise every request that needs a
 * CAPTCHA would be refused.
 */
function assertCaptchaConfigured(realm: CaptchaRealmFields): void {
  const problem = captchaConfigProblem(realm, (key) => process.env[key]);
  if (problem) throw new BadRequestException(problem);
}

/**
 * SMS MFA can only be switched on with a provider to deliver the codes;
 * otherwise users could enrol a phone that never receives anything.
 */
function assertSmsMfaDeliverable(
  smsMfaEnabled: boolean | undefined,
  smsProvider: string | undefined | null,
): void {
  if (smsMfaEnabled && (!smsProvider || smsProvider === 'none')) {
    throw new BadRequestException(
      'Choose an SMS provider before turning on SMS multi-factor authentication.',
    );
  }
}
