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
      mfaRequired: false,
    });
    expect(warnings).toEqual([
      expect.stringContaining("relying party ID 'sso.example.com'"),
      expect.stringContaining('count as a second factor (webAuthnMfaEnabled)'),
      expect.stringContaining('only from users who have set one up'),
    ]);
  });

  it('follows the flow the realm binds, not the built-in browser flow', () => {
    const data = fixture();
    data.browserFlow = 'browser';
    expect(keycloakSecondFactors(data).settings).toEqual({
      webAuthnMfaEnabled: false,
      emailMfaEnabled: false,
      mfaRequired: false,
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
      mfaRequired: false,
    });
    // The passwordless policy names no relying party ID.
    expect(warnings).toEqual([]);
  });

  it('leaves an authenticator-app-only realm as a realm that existed before, when only users who set up OTP are asked', () => {
    expect(
      keycloakSecondFactors(
        withSecondFactorSteps([
          {
            authenticator: 'conditional-user-configured',
            requirement: 'REQUIRED',
          },
          { authenticator: 'auth-otp-form', requirement: 'REQUIRED' },
        ]),
      ),
    ).toEqual({
      settings: {
        webAuthnMfaEnabled: false,
        emailMfaEnabled: false,
        mfaRequired: false,
      },
      warnings: [
        expect.stringContaining(
          "a CONDITIONAL sub-flow with 'conditional-user-configured'",
        ),
      ],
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
      mfaRequired: false,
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

describe('keycloakSecondFactors: required one-time codes', () => {
  /**
   * A Keycloak 26 export whose browser flow (a copy of `browser`) runs the
   * OTP sub-flow as REQUIRED, so Keycloak skips its condition and asks every
   * user for a one-time code (__fixtures__/keycloak-required-otp.json).
   */
  const requiredOtp = (): KeycloakRealmExport =>
    JSON.parse(
      readFileSync(
        join(__dirname, '__fixtures__', 'keycloak-required-otp.json'),
        'utf8',
      ),
    ) as KeycloakRealmExport;
  const flow = (data: KeycloakRealmExport, alias: string) =>
    data.authenticationFlows?.find(
      (f) => f.alias === alias,
    ) as KeycloakAuthenticationFlow;
  const steps = (data: KeycloakRealmExport, alias: string) =>
    flow(data, alias).authenticationExecutions ?? [];
  const OTP_FLOW = 'browser with required OTP Conditional OTP';
  const FORMS = 'browser with required OTP forms';

  it('requires MFA when the OTP sub-flow is REQUIRED', () => {
    const { settings, warnings } = keycloakSecondFactors(requiredOtp());
    expect(settings).toEqual({
      webAuthnMfaEnabled: false,
      emailMfaEnabled: false,
      mfaRequired: true,
    });
    expect(warnings).toEqual([
      expect.stringContaining('the realm requires MFA (mfaRequired)'),
    ]);
  });

  it('requires MFA for an auth-otp-form step that is REQUIRED after the password', () => {
    const data = requiredOtp();
    flow(data, FORMS).authenticationExecutions = [
      { authenticator: 'auth-username-password-form', requirement: 'REQUIRED' },
      { authenticator: 'auth-otp-form', requirement: 'REQUIRED' },
    ];
    expect(keycloakSecondFactors(data).settings.mfaRequired).toBe(true);
  });

  it('requires MFA for a CONDITIONAL OTP sub-flow without conditions, which always runs', () => {
    const data = requiredOtp();
    steps(data, FORMS)[1].requirement = 'CONDITIONAL';
    steps(data, OTP_FLOW)[0].requirement = 'DISABLED';
    expect(keycloakSecondFactors(data).settings.mfaRequired).toBe(true);
  });

  it('requires MFA when the only alternatives are second factors', () => {
    const data = requiredOtp();
    flow(data, OTP_FLOW).authenticationExecutions = [
      { authenticator: 'auth-otp-form', requirement: 'ALTERNATIVE' },
      { authenticator: 'webauthn-authenticator', requirement: 'ALTERNATIVE' },
    ];
    expect(keycloakSecondFactors(data).settings).toMatchObject({
      webAuthnMfaEnabled: true,
      mfaRequired: true,
    });
  });

  it("keeps MFA optional, with a warning, for stock Keycloak's conditional OTP (conditional-user-configured)", () => {
    const data = requiredOtp();
    data.browserFlow = 'browser';
    const { settings, warnings } = keycloakSecondFactors(data);
    expect(settings.mfaRequired).toBe(false);
    expect(warnings).toEqual([
      expect.stringContaining(
        "only from users who have set one up (a CONDITIONAL sub-flow with 'conditional-user-configured')",
      ),
    ]);
  });

  it('names other conditions of a CONDITIONAL OTP sub-flow', () => {
    const data = requiredOtp();
    steps(data, FORMS)[1].requirement = 'CONDITIONAL';
    steps(data, OTP_FLOW)[0].authenticator = 'conditional-user-role';
    const { settings, warnings } = keycloakSecondFactors(data);
    expect(settings.mfaRequired).toBe(false);
    expect(warnings).toEqual([
      expect.stringContaining("condition(s) 'conditional-user-role' hold"),
    ]);
  });

  it('does not require MFA for an OTP step Keycloak skips or does not need', () => {
    // Disabled.
    let data = requiredOtp();
    steps(data, OTP_FLOW)[1].requirement = 'DISABLED';
    expect(keycloakSecondFactors(data)).toEqual({
      settings: {
        webAuthnMfaEnabled: false,
        emailMfaEnabled: false,
        mfaRequired: false,
      },
      warnings: [],
    });

    // An ALTERNATIVE next to a REQUIRED step is not run.
    data = requiredOtp();
    steps(data, FORMS)[1].requirement = 'ALTERNATIVE';
    expect(keycloakSecondFactors(data).settings.mfaRequired).toBe(false);

    // One alternative of several, the other no second factor.
    data = requiredOtp();
    flow(data, OTP_FLOW).authenticationExecutions = [
      { authenticator: 'auth-otp-form', requirement: 'ALTERNATIVE' },
      {
        authenticator: 'webauthn-authenticator-passwordless',
        requirement: 'ALTERNATIVE',
      },
    ];
    expect(keycloakSecondFactors(data).settings.mfaRequired).toBe(false);
  });
});
