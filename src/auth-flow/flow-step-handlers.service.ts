import type { UpstreamAuth } from '../broker/upstream-oidc.js';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import type { Realm, User } from '@prisma/client';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import {
  INVALID_CREDENTIALS_MESSAGE,
  LoginService,
} from '../login/login.service.js';
import { SecondFactorVerifier } from '../login/second-factor-verifier.service.js';
import {
  PasskeyUserMismatchError,
  WebAuthnService,
} from '../webauthn/webauthn.service.js';
import {
  MagicLinkService,
  type FlowMagicLink,
} from '../magic-link/magic-link.service.js';
import {
  BrokerService,
  BrokeredUserNotCreatedException,
  FederatedLinkConflictException,
  type ExternalIdentity,
} from '../broker/broker.service.js';
import { BrokeredProfileNotSavedException } from '../broker/broker-mappers.service.js';
import { STEP_AMR, type StepOutcome } from '../authn-core/flow-contracts.js';
import type { RuntimeStep } from './flow-graph.js';
import { EmailOtpService } from './email-otp.service.js';
import { serverText } from '../theme/server-messages.js';
import { PluginManagerService } from '../plugins/plugin-manager.service.js';

/** A password-endpoint submission (password and ldap steps). */
export interface PasswordStepInput {
  username: string;
  password: string;
}

/** A second-factor submission, as the TOTP page posts it. */
export interface TotpStepInput {
  code?: string;
  recoveryCode?: string;
  smsCode?: string;
}

/** A passkey assertion and the browser's challenge handle. */
export interface WebAuthnStepInput {
  response: AuthenticationResponseJSON;
  binding: string | undefined;
}

/** A code typed from the email an `email_otp` step sent. */
export interface EmailOtpStepInput {
  code?: string;
}

/** The token of a sign-in link, as the link carries it. */
export interface MagicLinkStepInput {
  token?: string;
}

/** A broker callback for a `social` step (state already verified). */
export interface SocialStepInput {
  alias: string;
  /** The provider's authorization code; absent when it refused or failed. */
  code?: string;
  /**
   * A SAML provider's answer: the identity its ACS already verified
   * (signature, audience, InResponseTo, replay; see SamlBrokerService).
   * Absent with no code: the provider refused or the user cancelled.
   */
  verified?: ExternalIdentity;
  /** The `flow` part of the signed broker state. */
  flow: { txn: string; step: string; nonce: string };
  /** The PKCE and nonce part of the signed broker state. */
  upstream?: UpstreamAuth;
}

/** The fields an auth-provider plugin's step page posted. */
export interface PluginStepInput {
  fields: Record<string, string>;
}

const LOCKED_MESSAGE = serverText('msgAccountTemporarilyLocked');

/**
 * The credential checks behind each flow step type. They reuse the checks of
 * the built-in login (and so its brute-force accounting) and report a
 * {@link StepOutcome}; what happens next is the runtime's decision.
 */
@Injectable()
export class FlowStepHandlers {
  private readonly logger = new Logger(FlowStepHandlers.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly secondFactorVerifier: SecondFactorVerifier,
    private readonly webAuthnService: WebAuthnService,
    private readonly emailOtps: EmailOtpService,
    private readonly magicLinks: MagicLinkService,
    private readonly broker: BrokerService,
    @Optional() private readonly plugins?: PluginManagerService,
  ) {}

  /**
   * `password` and `ldap` steps. With `pinned` (the user is already
   * identified), any other username is refused *before* the password is
   * checked, so the flow never tests or resets another account's password.
   */
  async password(
    realm: Realm,
    step: RuntimeStep,
    input: PasswordStepInput,
    pinned: User | null,
    ip: string,
  ): Promise<StepOutcome & { user?: User }> {
    const username = (input.username ?? '').trim();
    if (pinned && username !== pinned.username) {
      return { kind: 'user_mismatch' };
    }
    if (!username || !input.password) {
      return { kind: 'failed', message: serverText('msgInvalidCredentials') };
    }

    let user: User;
    try {
      user = await this.loginService.validateCredentials(
        realm,
        username,
        input.password,
        ip,
      );
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        return err.message.startsWith(LOCKED_MESSAGE)
          ? { kind: 'locked', message: err.message }
          : { kind: 'failed', message: serverText('msgInvalidCredentials') };
      }
      throw err;
    }

    if (pinned && user.id !== pinned.id) return { kind: 'user_mismatch' };

    if (step.type === 'ldap') {
      // An LDAP step proves a directory password: a local password does not
      // count, and a configured provider must be the user's own.
      const providerId = step.config?.['federationProviderId'];
      if (
        !user.federationLink ||
        (typeof providerId === 'string' &&
          providerId &&
          user.federationLink !== providerId)
      ) {
        return { kind: 'failed', message: serverText('msgInvalidCredentials') };
      }
    }

    return {
      kind: 'passed',
      userId: user.id,
      amr: [...STEP_AMR[step.type]],
      user,
    };
  }

  /**
   * `totp` steps: an authenticator, texted or recovery code for `userId`,
   * through the same verifier (and per-user rate limit) as the built-in
   * second-factor page. `binding` ties a texted code to this transaction.
   */
  async totp(
    realm: Realm,
    userId: string,
    input: TotpStepInput,
    binding: string,
    ip: string,
    clientId?: string,
  ): Promise<StepOutcome> {
    const result = await this.secondFactorVerifier.verify(
      realm,
      userId,
      {
        code: input.code,
        recoveryCode: input.recoveryCode,
        smsCode: input.smsCode,
      },
      binding,
      ip,
      clientId,
    );
    if (result.ok) {
      return {
        kind: 'passed',
        userId,
        amr: [result.factor === 'sms' ? 'sms' : 'otp'],
        factor: result.factor,
      };
    }
    if (result.reason === 'rate_limited') {
      return {
        kind: 'locked',
        message: serverText('msgTooManyFailedAttemptsLater'),
      };
    }
    return {
      kind: 'failed',
      message: result.tooManyAttempts
        ? serverText('msgTooManyFailedAttemptsLater')
        : serverText('msgInvalidCodeTryAgain'),
    };
  }

  /**
   * `email_otp` steps: a code sent by email to the identified user for this
   * transaction (`binding`), single use, counted before it is compared.
   */
  async emailOtp(
    realm: Realm,
    userId: string,
    input: EmailOtpStepInput,
    binding: string,
  ): Promise<StepOutcome> {
    const result = await this.emailOtps.verify({
      realmId: realm.id,
      userId,
      binding,
      code: input.code,
    });
    if (result.ok) {
      return { kind: 'passed', userId, amr: [...STEP_AMR.email_otp] };
    }
    switch (result.reason) {
      case 'locked':
        return {
          kind: 'locked',
          message: serverText('msgTooManyIncorrectCodesLater'),
        };
      case 'expired':
        return {
          kind: 'failed',
          message: serverText('msgCodeExpiredRequestNew'),
        };
      case 'not_found':
        return {
          kind: 'failed',
          message: serverText('msgRequestCodeFirst'),
        };
      default:
        return {
          kind: 'failed',
          message: serverText('msgInvalidCodeTryAgain'),
        };
    }
  }

  /**
   * `magic_link` steps: the token must be the one the link this
   * transaction sent carries (the caller already checked that this browser
   * holds the transaction), unexpired, and used once. With `pinned`, the
   * link must have gone to that user.
   */
  async magicLink(
    input: MagicLinkStepInput,
    link: FlowMagicLink | null | undefined,
    pinned: User | null,
  ): Promise<StepOutcome> {
    if (!link || !this.magicLinks.matchesFlowLink(input.token, link)) {
      return {
        kind: 'failed',
        message: serverText('msgSignInLinkInvalid'),
      };
    }
    if (pinned && link.userId !== pinned.id) return { kind: 'user_mismatch' };
    if (!(await this.magicLinks.completeFlowLink(link.requestId))) {
      return {
        kind: 'failed',
        message: serverText('msgSignInLinkUsed'),
      };
    }
    return {
      kind: 'passed',
      userId: link.userId,
      amr: [...STEP_AMR.magic_link],
    };
  }

  /**
   * `social` steps: the provider's answer to the redirect this transaction
   * started. Before identification the external account signs in as its
   * linked (or matched, or new) local account, as the built-in federated
   * sign-in does; after it, the external account must already belong to
   * the identified user (or be linked to them through a trusted verified
   * address), and no account is ever created.
   */
  async social(
    realm: Realm,
    step: RuntimeStep,
    input: SocialStepInput,
    pinned: User | null,
  ): Promise<StepOutcome & { user?: User }> {
    const alias = step.config?.['providerAlias'];
    if (typeof alias !== 'string' || alias !== input.alias) {
      return { kind: 'failed', message: serverText('msgProviderSignInFailed') };
    }
    if (input.verified && input.verified.idp.alias !== alias) {
      return { kind: 'failed', message: serverText('msgProviderSignInFailed') };
    }
    if (!input.code && !input.verified) {
      // Cancelled or refused at the provider: the fallback may run.
      return {
        kind: 'failed',
        message: serverText('msgIdpCancelled'),
      };
    }
    let identity: ExternalIdentity;
    try {
      identity =
        input.verified ??
        (await this.broker.fetchExternalIdentity(
          realm,
          alias,
          input.code as string,
          input.upstream,
        ));
    } catch (err) {
      if (
        err instanceof UnauthorizedException ||
        err instanceof BadRequestException ||
        err instanceof NotFoundException
      ) {
        return {
          kind: 'failed',
          message: serverText('msgIdpFailed'),
        };
      }
      throw err;
    }

    if (pinned) {
      let owner: Awaited<ReturnType<BrokerService['belongsToUser']>>;
      try {
        owner = await this.broker.belongsToUser(identity, pinned);
      } catch (err) {
        if (
          err instanceof FederatedLinkConflictException ||
          err instanceof BrokeredProfileNotSavedException
        ) {
          return { kind: 'failed', message: err.message };
        }
        throw err;
      }
      if (owner === 'other_user') return { kind: 'user_mismatch' };
      if (owner === 'not_linked') {
        return {
          kind: 'failed',
          message: serverText('msgIdpNotLinked'),
        };
      }
      return {
        kind: 'passed',
        userId: pinned.id,
        amr: [...STEP_AMR.social],
        user: pinned,
      };
    }

    let user: User;
    try {
      user = await this.broker.resolveFederatedUser(realm, identity);
    } catch (err) {
      if (
        err instanceof UnauthorizedException ||
        err instanceof FederatedLinkConflictException ||
        err instanceof BrokeredUserNotCreatedException ||
        err instanceof BrokeredProfileNotSavedException
      ) {
        // A link-only provider with no matching account, an account
        // already linked to this provider through another external one, a
        // new account whose LDAP entry the directory refused, or a profile
        // change it refused.
        return { kind: 'failed', message: err.message };
      }
      throw err;
    }
    if (!user.enabled) {
      return { kind: 'failed', message: serverText('msgAccountDisabled') };
    }
    return {
      kind: 'passed',
      userId: user.id,
      amr: [...STEP_AMR.social],
      user,
    };
  }

  /**
   * `webauthn` steps: the assertion must answer the challenge bound to this
   * browser, and once the user is identified it must be their own passkey.
   * The brute-force lockouts apply as on a password step: a blocked IP is
   * refused before the assertion is looked at ("Invalid credentials"), a
   * locked account once the passkey is proven (`locked`).
   */
  async webauthn(
    realm: Realm,
    input: WebAuthnStepInput,
    expectedUserId: string | null,
    ip: string,
  ): Promise<StepOutcome & { user?: User }> {
    if (!input.binding) {
      return {
        kind: 'failed',
        message: serverText('msgChallengeExpired'),
      };
    }
    try {
      await this.loginService.assertIpNotLocked(realm, ip);
      const { user } = await this.webAuthnService.verifyAuthentication(
        realm,
        input.response,
        input.binding,
        (candidate) =>
          this.loginService.assertAccountNotLocked(realm, candidate),
        expectedUserId ?? undefined,
      );
      return {
        kind: 'passed',
        userId: user.id,
        amr: [...STEP_AMR.webauthn],
        user,
      };
    } catch (err) {
      if (err instanceof PasskeyUserMismatchError) {
        return { kind: 'user_mismatch' };
      }
      if (err instanceof UnauthorizedException) {
        // A lockout, with the answer a password step gets.
        return err.message.startsWith(LOCKED_MESSAGE)
          ? { kind: 'locked', message: err.message }
          : { kind: 'failed', message: INVALID_CREDENTIALS_MESSAGE };
      }
      if (
        err instanceof BadRequestException &&
        /counter rollback/i.test(err.message)
      ) {
        // A cloned authenticator: never an occasion for a fallback.
        return {
          kind: 'locked',
          message: serverText('msgPasskeyCannotBeUsed'),
        };
      }
      if (
        err instanceof BadRequestException ||
        err instanceof NotFoundException
      ) {
        return { kind: 'failed', message: err.message };
      }
      throw err;
    }
  }

  /**
   * `plugin` steps: the fields the page posted, checked by the enabled
   * auth-provider plugin the step names (see
   * PluginManagerService.authenticateWithProvider, which throws, ending the
   * sign-in, when the plugin is not enabled or misbehaves). The plugin
   * answers with an account id; the account must be in this realm and
   * enabled, and once the user is identified it must be that user. The
   * brute-force lockouts apply as on a passkey step: a blocked IP is
   * refused before the plugin is called, a locked account once the plugin
   * vouched for it.
   */
  async plugin(
    realm: Realm,
    step: RuntimeStep,
    input: PluginStepInput,
    pinned: User | null,
    ip: string,
  ): Promise<StepOutcome & { user?: User }> {
    const name = step.config?.['plugin'];
    if (typeof name !== 'string' || !name || !this.plugins) {
      throw new Error('A plugin step needs an enabled auth-provider plugin');
    }
    try {
      await this.loginService.assertIpNotLocked(realm, ip);
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        return { kind: 'failed', message: INVALID_CREDENTIALS_MESSAGE };
      }
      throw err;
    }

    const result = await this.plugins.authenticateWithProvider(
      name,
      input.fields,
      {
        realmId: realm.id,
        realmName: realm.name,
        user: pinned
          ? { id: pinned.id, username: pinned.username, email: pinned.email }
          : null,
        ipAddress: ip,
      },
    );
    if (!result.success) {
      if (result.error) {
        this.logger.log(
          `Auth-provider plugin '${name}' refused a sign-in: ${result.error}`,
        );
      }
      return result.locked
        ? { kind: 'locked', message: serverText('msgInvalidCredentials') }
        : { kind: 'failed', message: serverText('msgInvalidCredentials') };
    }

    if (pinned && result.userId !== pinned.id) return { kind: 'user_mismatch' };
    const user =
      pinned ?? (await this.loginService.findUserById(result.userId as string));
    if (!user || user.realmId !== realm.id) {
      this.logger.warn(
        `Auth-provider plugin '${name}' answered with an account that is not in realm '${realm.name}'`,
      );
      return { kind: 'failed', message: serverText('msgInvalidCredentials') };
    }
    if (!user.enabled) {
      return { kind: 'failed', message: serverText('msgAccountDisabled') };
    }
    try {
      this.loginService.assertAccountNotLocked(realm, user);
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        return { kind: 'locked', message: err.message };
      }
      throw err;
    }
    return {
      kind: 'passed',
      userId: user.id,
      amr: [...STEP_AMR.plugin],
      user,
    };
  }
}
