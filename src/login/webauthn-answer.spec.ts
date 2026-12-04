import {
  MAX_WEBAUTHN_ANSWER_LENGTH,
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
