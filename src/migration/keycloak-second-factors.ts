import type {
  KeycloakAuthenticationExecution,
  KeycloakAuthenticationFlow,
  KeycloakRealmExport,
} from './keycloak-types.js';

/** Keycloak's WebAuthn second factor (the "WebAuthn Authenticator"). */
const WEBAUTHN_2FA = 'webauthn-authenticator';
/** Keycloak's passkey sign-in ("WebAuthn Passwordless Authenticator"). */
const WEBAUTHN_PASSWORDLESS = 'webauthn-authenticator-passwordless';
/** Required action that makes users register a WebAuthn second factor. */
const WEBAUTHN_REGISTER = 'webauthn-register';
/** Second factors a browser flow can ask for after the password. */
const SECOND_FACTORS = new Set(['auth-otp-form', WEBAUTHN_2FA]);
/** Keycloak's condition "the user has set up this sub-flow's credential". */
const USER_CONFIGURED = 'conditional-user-configured';

/** What a Keycloak realm's second-factor setup becomes. */
export interface KeycloakSecondFactors {
  settings: {
    webAuthnEnabled?: boolean;
    webAuthnMfaEnabled: boolean;
    webAuthnUserVerificationRequired?: boolean;
    emailMfaEnabled: boolean;
    mfaRequired: boolean;
  };
  warnings: string[];
}

/** What the importer reads from the realm's browser flow. */
interface BrowserFlow {
  /** Every authenticator the flow and its sub-flows run. */
  authenticators: Set<string>;
  /** Every password sign-in must pass a second factor. */
  secondFactorRequired: boolean;
  /**
   * The conditions (`conditional-*` authenticators) of the CONDITIONAL
   * sub-flows that ask for a second factor only when they hold.
   */
  secondFactorConditions: Set<string>;
}

const isSubFlow = (e: KeycloakAuthenticationExecution) =>
  !!(e.authenticatorFlow || e.flowAlias);
const isCondition = (e: KeycloakAuthenticationExecution) =>
  !isSubFlow(e) && !!e.authenticator?.startsWith('conditional-');
const isSecondFactor = (e: KeycloakAuthenticationExecution) =>
  !isSubFlow(e) && SECOND_FACTORS.has(e.authenticator ?? '');

/**
 * Reads the realm's browser flow (`browserFlow`, Keycloak's `browser` by
 * default) and the sub-flows it runs, leaving out disabled executions and
 * everything under a disabled sub-flow.
 *
 * Whether a second factor is required follows Keycloak's flow rules: in a
 * flow with REQUIRED or CONDITIONAL steps, its ALTERNATIVE steps are not
 * run; a flow of ALTERNATIVE steps only needs one of them. A CONDITIONAL
 * sub-flow runs only when all its conditions hold (one without conditions
 * always runs), and conditions in any other flow are not evaluated.
 */
function readBrowserFlow(data: KeycloakRealmExport): BrowserFlow {
  const flows = new Map<string, KeycloakAuthenticationFlow>(
    (data.authenticationFlows ?? []).map((f) => [f.alias, f]),
  );
  const enabled = (alias: string | undefined) =>
    (alias ? (flows.get(alias)?.authenticationExecutions ?? []) : []).filter(
      (e) => e.requirement !== 'DISABLED',
    );
  const result: BrowserFlow = {
    authenticators: new Set(),
    secondFactorRequired: false,
    secondFactorConditions: new Set(),
  };
  const visited = new Set<string>();
  /**
   * `runs`: the flow is run at sign-in (it is not an ALTERNATIVE that the
   * REQUIRED steps next to it make Keycloak skip). `conditions`: those of
   * the CONDITIONAL sub-flows on the way to it.
   */
  const walk = (
    alias: string | undefined,
    runs: boolean,
    conditions: string[],
  ) => {
    if (!alias || visited.has(alias)) return;
    visited.add(alias);
    const steps = enabled(alias).filter((e) => !isCondition(e));
    const hasRequired = steps.some(
      (e) => e.requirement === 'REQUIRED' || e.requirement === 'CONDITIONAL',
    );
    const alternatives = steps.filter((e) => e.requirement === 'ALTERNATIVE');
    const requiresSecondFactor =
      steps.some((e) => e.requirement === 'REQUIRED' && isSecondFactor(e)) ||
      (!hasRequired &&
        alternatives.length > 0 &&
        alternatives.every(isSecondFactor));
    if (runs && requiresSecondFactor) {
      if (conditions.length === 0) result.secondFactorRequired = true;
      for (const c of conditions) result.secondFactorConditions.add(c);
    }

    for (const execution of steps) {
      if (isSubFlow(execution)) {
        const subFlowConditions =
          execution.requirement === 'CONDITIONAL'
            ? enabled(execution.flowAlias)
                .filter(isCondition)
                .map((e) => e.authenticator as string)
            : [];
        walk(
          execution.flowAlias,
          runs && !(hasRequired && execution.requirement === 'ALTERNATIVE'),
          [...conditions, ...subFlowConditions],
        );
      } else if (execution.authenticator) {
        result.authenticators.add(execution.authenticator);
      }
    }
  };
  walk(data.browserFlow ?? 'browser', true, []);
  return result;
}

/**
 * Maps the realm's WebAuthn and one-time-code setup to Idenplane's second
 * factors:
 *
 * - The browser flow runs the WebAuthn second factor
 *   (`webauthn-authenticator`), or every new user must register one (the
 *   `webauthn-register` required action as a default action): security
 *   keys are the step after the password there, so passkeys are on and
 *   count as a second factor (`webAuthnEnabled`, `webAuthnMfaEnabled`),
 *   with Keycloak's user verification requirement of that policy
 *   (`webAuthnPolicyUserVerificationRequirement`).
 * - Only the passwordless authenticator: passkeys are on as a sign-in of
 *   their own (with the passwordless policy's user verification), and not
 *   asked for after a password, as in Keycloak.
 * - No WebAuthn: passkeys stay off, and `webAuthnMfaEnabled` is off as in a
 *   realm that existed before it (it is on only for realms created in
 *   Idenplane).
 *
 * A second factor every password sign-in must pass (a REQUIRED
 * `auth-otp-form` or `webauthn-authenticator`, or ALTERNATIVE steps that
 * are all second factors, outside any CONDITIONAL sub-flow with conditions)
 * makes the realm require MFA (`mfaRequired`). Behind a CONDITIONAL
 * sub-flow, such as stock Keycloak's "Browser - Conditional OTP" with
 * `conditional-user-configured` ("only if the user has set up OTP"), only
 * some users are asked, so `mfaRequired` stays off and a warning says so.
 *
 * Stock Keycloak has no email-code second factor (`auth-otp-form` is the
 * authenticator app, always available here), so `emailMfaEnabled` stays
 * off. A browser-flow step of an email-code extension is reported, as are
 * the relying party ID (passkeys are bound to the host they were made on,
 * so the realm uses its own) and the passkeys themselves, which users
 * register again (see keycloakOtp).
 */
export function keycloakSecondFactors(
  data: KeycloakRealmExport,
): KeycloakSecondFactors {
  const flow = readBrowserFlow(data);
  const authenticators = flow.authenticators;
  const registerByDefault = (data.requiredActions ?? []).some(
    (a) =>
      (a.providerId ?? a.alias) === WEBAUTHN_REGISTER &&
      a.enabled !== false &&
      a.defaultAction === true,
  );
  const secondFactor = authenticators.has(WEBAUTHN_2FA) || registerByDefault;
  const passwordless = authenticators.has(WEBAUTHN_PASSWORDLESS);
  const warnings: string[] = [];

  const settings: KeycloakSecondFactors['settings'] = {
    webAuthnMfaEnabled: secondFactor,
    emailMfaEnabled: false,
    mfaRequired: flow.secondFactorRequired,
  };
  if (secondFactor || passwordless) {
    settings.webAuthnEnabled = true;
    const requirement = secondFactor
      ? data.webAuthnPolicyUserVerificationRequirement
      : data.webAuthnPolicyPasswordlessUserVerificationRequirement;
    settings.webAuthnUserVerificationRequired = requirement === 'required';
    const rpId = secondFactor
      ? data.webAuthnPolicyRpId
      : data.webAuthnPolicyPasswordlessRpId;
    if (rpId) {
      warnings.push(
        `The WebAuthn relying party ID '${rpId}' was not carried over: the realm uses its own host (webAuthnRpId), and users register their passkeys and security keys again.`,
      );
    }
    if (secondFactor) {
      warnings.push(
        'The browser flow asks for a WebAuthn security key after the password: passkeys and security keys count as a second factor (webAuthnMfaEnabled). Users register them again in the account console, or on the enrolment page where MFA is required.',
      );
    }
  }

  if (flow.secondFactorRequired) {
    warnings.push(
      'The browser flow requires a second factor after the password: the realm requires MFA (mfaRequired). Users keep their authenticator apps; users without a second factor enrol one at their next sign-in.',
    );
  } else if (flow.secondFactorConditions.size > 0) {
    const conditions = [...flow.secondFactorConditions];
    warnings.push(
      conditions.every((c) => c === USER_CONFIGURED)
        ? `The browser flow asks for a second factor only from users who have set one up (a CONDITIONAL sub-flow with '${USER_CONFIGURED}'), as Idenplane does: the realm does not require MFA (mfaRequired off). Turn mfaRequired on in the realm's security settings to require a second factor from every user.`
        : `The browser flow asks for a second factor only when its condition(s) ${conditions.map((c) => `'${c}'`).join(', ')} hold (a CONDITIONAL sub-flow), which Idenplane has no equivalent of: the realm does not require MFA (mfaRequired off), and users who have set up a second factor are asked for it. Turn mfaRequired on in the realm's security settings, or require MFA in an organization, to ask more users.`,
    );
  }

  const emailSteps = [...authenticators].filter((id) => /e-?mail/i.test(id));
  if (emailSteps.length > 0) {
    warnings.push(
      `Browser flow step(s) ${emailSteps.map((id) => `'${id}'`).join(', ')} (an email code extension, not part of Keycloak) have no equivalent in the default sign-in: email codes as a second factor stay off (emailMfaEnabled). Turn them on in the realm's security settings; users then turn them on in the account console.`,
    );
  }
  return { settings, warnings };
}
