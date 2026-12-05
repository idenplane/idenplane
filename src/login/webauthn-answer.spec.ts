import {
  MAX_WEBAUTHN_ANSWER_LENGTH,
  parseRegistrationAnswer,
  parseWebAuthnAnswer,
} from './webauthn-answer.js';

describe('parseWebAuthnAnswer', () => {
  const assertion = {
    id: 'cred-id',
    rawId: 'cred-id',
    type: 'public-key',
    response: {
      clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
      authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2M',
      signature: 'MEUCIQ',
      userHandle: 'dXNlci0x',
    },
    clientExtensionResults: { appid: true },
    authenticatorAttachment: 'cross-platform',
  };

  it('keeps the fields the verifier reads, and only those', () => {
    expect(parseWebAuthnAnswer(JSON.stringify(assertion))).toEqual({
      id: 'cred-id',
      rawId: 'cred-id',
      type: 'public-key',
      response: {
        clientDataJSON: assertion.response.clientDataJSON,
        authenticatorData: assertion.response.authenticatorData,
        signature: 'MEUCIQ',
        userHandle: 'dXNlci0x',
      },
      clientExtensionResults: {},
    });
  });

  it('accepts an answer without a user handle (a security key)', () => {
    const { userHandle: _omit, ...response } = assertion.response;
    const parsed = parseWebAuthnAnswer(
      JSON.stringify({ ...assertion, response }),
    );
    expect(parsed?.response).not.toHaveProperty('userHandle');
  });

  it.each([
    ['not a string', 42],
    ['not JSON', '{nope'],
    ['JSON null', 'null'],
    ['an array', '[]'],
    ['another credential type', JSON.stringify({ ...assertion, type: 'x' })],
    ['no id', JSON.stringify({ ...assertion, id: '' })],
    [
      'no signature',
      JSON.stringify({
        ...assertion,
        response: { ...assertion.response, signature: undefined },
      }),
    ],
    [
      'a registration answer',
      JSON.stringify({
        ...assertion,
        response: { clientDataJSON: 'x', attestationObject: 'y' },
      }),
    ],
    ['too long', 'x'.repeat(MAX_WEBAUTHN_ANSWER_LENGTH + 1)],
  ])('refuses %s', (_label, value) => {
    expect(parseWebAuthnAnswer(value)).toBeNull();
  });
});

describe('parseRegistrationAnswer', () => {
  const attestation = {
    id: 'cred-id',
    rawId: 'cred-id',
    type: 'public-key',
    response: {
      clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0',
      attestationObject: 'o2NmbXRkbm9uZQ',
      transports: ['usb', 'nfc'],
    },
    clientExtensionResults: { credProps: { rk: true } },
  };

  it('keeps the fields the verifier reads, and only those', () => {
    expect(parseRegistrationAnswer(JSON.stringify(attestation))).toEqual({
      id: 'cred-id',
      rawId: 'cred-id',
      type: 'public-key',
      response: {
        clientDataJSON: attestation.response.clientDataJSON,
        attestationObject: attestation.response.attestationObject,
        transports: ['usb', 'nfc'],
      },
      clientExtensionResults: {},
    });
  });

  it('drops transports that are not a list of names', () => {
    const parsed = parseRegistrationAnswer(
      JSON.stringify({
        ...attestation,
        response: { ...attestation.response, transports: [1, 2] },
      }),
    );
    expect(parsed?.response).not.toHaveProperty('transports');
  });

  it.each([
    ['not a string', 42],
    ['not JSON', '{nope'],
    ['JSON null', 'null'],
    ['another credential type', JSON.stringify({ ...attestation, type: 'x' })],
    ['no raw id', JSON.stringify({ ...attestation, rawId: '' })],
    [
      'no attestation object',
      JSON.stringify({
        ...attestation,
        response: { clientDataJSON: 'x' },
      }),
    ],
    [
      'an assertion',
      JSON.stringify({
        ...attestation,
        response: {
          clientDataJSON: 'x',
          authenticatorData: 'y',
          signature: 'z',
        },
      }),
    ],
    ['too long', 'x'.repeat(MAX_WEBAUTHN_ANSWER_LENGTH + 1)],
  ])('refuses %s', (_label, value) => {
    expect(parseRegistrationAnswer(value)).toBeNull();
  });
});
