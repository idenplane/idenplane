import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keycloakSecondFactors } from './keycloak-second-factors.js';
import type {
  KeycloakAuthenticationFlow,
  KeycloakRealmExport,
} from './keycloak-types.js';

/**
 * A Keycloak 26 export whose browser flow (a copy of `browser`) offers the
 * authenticator app or a WebAuthn security key after the password, with an
 * email-code extension step that is disabled
 * (__fixtures__/keycloak-webauthn-2fa.json).
 */
const fixture = (): KeycloakRealmExport =>
  JSON.parse(
    readFileSync(
      join(__dirname, '__fixtures__', 'keycloak-webauthn-2fa.json'),
      'utf8',
    ),
  ) as KeycloakRealmExport;

/** The fixture's flows with the second-factor sub-flow's steps replaced. */
const withSecondFactorSteps = (
  steps: { authenticator: string; requirement: string }[],
): KeycloakRealmExport => {
  const data = fixture();
  const flow = data.authenticationFlows?.find(
    (f) => f.alias === 'browser with security key second factor',
  ) as KeycloakAuthenticationFlow;
  flow.authenticationExecutions = steps;
  return data;
};

describe('keycloakSecondFactors', () => {
  it('turns on passkeys as a second factor when the browser flow asks for a security key', () => {
    const { settings, warnings } = keycloakSecondFactors(fixture());
    expect(settings).toEqual({
      webAuthnEnabled: true,
      webAuthnMfaEnabled: true,
      webAuthnUserVerificationRequired: true,
      emailMfaEnabled: false,
    });
    expect(warnings).toEqual([
      expect.stringContaining("relying party ID 'sso.example.com'"),
      expect.stringContaining('count as a second factor (webAuthnMfaEnabled)'),
    ]);
  });

  it('follows the flow the realm binds, not the built-in browser flow', () => {
    const data = fixture();
    data.browserFlow = 'browser';
    expect(keycloakSecondFactors(data).settings).toEqual({
      webAuthnMfaEnabled: false,
      emailMfaEnabled: false,
    });
  });

  it('ignores a disabled security key step and a disabled sub-flow', () => {
    expect(
      keycloakSecondFactors(
        withSecondFactorSteps([
          { authenticator: 'webauthn-authenticator', requirement: 'DISABLED' },
        ]),
      ).settings.webAuthnMfaEnabled,
    ).toBe(false);

    const data = fixture();
    const forms = data.authenticationFlows?.find(
      (f) => f.alias === 'browser with security key forms',
    ) as KeycloakAuthenticationFlow;
    (forms.authenticationExecutions ?? [])[1].requirement = 'DISABLED';
    expect(keycloakSecondFactors(data).settings.webAuthnMfaEnabled).toBe(false);
  });

  it('counts a security key every new user must register (webauthn-register default action)', () => {
    const data = withSecondFactorSteps([
      { authenticator: 'auth-otp-form', requirement: 'REQUIRED' },
    ]);
    const action = data.requiredActions?.find(
      (a) => a.alias === 'webauthn-register',
    );
    expect(keycloakSecondFactors(data).settings.webAuthnMfaEnabled).toBe(false);
    (action as { defaultAction?: boolean }).defaultAction = true;
    expect(keycloakSecondFactors(data).settings).toMatchObject({
      webAuthnEnabled: true,
      webAuthnMfaEnabled: true,
    });
  });

  it('turns on passkey sign-in, but not as a second factor, for the passwordless authenticator', () => {
    const { settings, warnings } = keycloakSecondFactors(
      withSecondFactorSteps([
        {
          authenticator: 'webauthn-authenticator-passwordless',
          requirement: 'ALTERNATIVE',
        },
      ]),
    );
    expect(settings).toEqual({
      webAuthnEnabled: true,
      webAuthnMfaEnabled: false,
      webAuthnUserVerificationRequired: false,
      emailMfaEnabled: false,
    });
    // The passwordless policy names no relying party ID.
    expect(warnings).toEqual([]);
  });

  it('leaves an authenticator-app-only realm as a realm that existed before', () => {
    expect(
      keycloakSecondFactors(
        withSecondFactorSteps([
          { authenticator: 'auth-otp-form', requirement: 'REQUIRED' },
        ]),
      ),
    ).toEqual({
      settings: { webAuthnMfaEnabled: false, emailMfaEnabled: false },
      warnings: [],
    });
  });

  it('reports an email-code extension step, and keeps email codes off', () => {
    const { settings, warnings } = keycloakSecondFactors(
      withSecondFactorSteps([
        { authenticator: 'auth-otp-form', requirement: 'ALTERNATIVE' },
        { authenticator: 'email-authenticator', requirement: 'ALTERNATIVE' },
      ]),
    );
    expect(settings.emailMfaEnabled).toBe(false);
    expect(warnings).toEqual([
      expect.stringContaining("'email-authenticator'"),
    ]);
  });

  it('handles an export without flows, and a flow that loops', () => {
    expect(keycloakSecondFactors({ realm: 'bare' }).settings).toEqual({
      webAuthnMfaEnabled: false,
      emailMfaEnabled: false,
    });
    const looping: KeycloakRealmExport = {
      realm: 'loop',
      authenticationFlows: [
        {
          alias: 'browser',
          authenticationExecutions: [
            { authenticatorFlow: true, flowAlias: 'browser' },
            {
              authenticator: 'webauthn-authenticator',
              requirement: 'REQUIRED',
            },
          ],
        },
      ],
    };
    expect(keycloakSecondFactors(looping).settings.webAuthnMfaEnabled).toBe(
      true,
    );
  });
});
