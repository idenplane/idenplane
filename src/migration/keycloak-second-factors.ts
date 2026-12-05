import type {
  KeycloakAuthenticationFlow,
  KeycloakRealmExport,
} from './keycloak-types.js';

/** Keycloak's WebAuthn second factor (the "WebAuthn Authenticator"). */
const WEBAUTHN_2FA = 'webauthn-authenticator';
/** Keycloak's passkey sign-in ("WebAuthn Passwordless Authenticator"). */
const WEBAUTHN_PASSWORDLESS = 'webauthn-authenticator-passwordless';
/** Required action that makes users register a WebAuthn second factor. */
const WEBAUTHN_REGISTER = 'webauthn-register';

/** What a Keycloak realm's second-factor setup becomes. */
export interface KeycloakSecondFactors {
  settings: {
    webAuthnEnabled?: boolean;
    webAuthnMfaEnabled: boolean;
    webAuthnUserVerificationRequired?: boolean;
    emailMfaEnabled: boolean;
  };
  warnings: string[];
}

/**
 * The authenticators of the realm's browser flow (`browserFlow`, Keycloak's
 * `browser` by default) and of the sub-flows it runs, leaving out disabled
 * executions and everything under a disabled sub-flow.
 */
function browserFlowAuthenticators(data: KeycloakRealmExport): Set<string> {
  const flows = new Map<string, KeycloakAuthenticationFlow>(
    (data.authenticationFlows ?? []).map((f) => [f.alias, f]),
  );
  const found = new Set<string>();
  const visited = new Set<string>();
  const walk = (alias: string | undefined) => {
    if (!alias || visited.has(alias)) return;
    visited.add(alias);
    for (const execution of flows.get(alias)?.authenticationExecutions ?? []) {
      if (execution.requirement === 'DISABLED') continue;
      if (execution.authenticatorFlow || execution.flowAlias) {
        walk(execution.flowAlias);
      } else if (execution.authenticator) {
        found.add(execution.authenticator);
      }
    }
  };
  walk(data.browserFlow ?? 'browser');
  return found;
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
  const authenticators = browserFlowAuthenticators(data);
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

  const emailSteps = [...authenticators].filter((id) => /e-?mail/i.test(id));
  if (emailSteps.length > 0) {
    warnings.push(
      `Browser flow step(s) ${emailSteps.map((id) => `'${id}'`).join(', ')} (an email code extension, not part of Keycloak) have no equivalent in the default sign-in: email codes as a second factor stay off (emailMfaEnabled). Turn them on in the realm's security settings; users then turn them on in the account console.`,
    );
  }
  return { settings, warnings };
}
