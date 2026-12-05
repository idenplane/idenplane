import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

/** Longest security-key answer a form may post (an assertion is ~1-2 KB). */
export const MAX_WEBAUTHN_ANSWER_LENGTH = 16 * 1024;

const isText = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0;

/**
 * The credential object of a WebAuthn answer posted as a JSON string in a
 * form field, with its `response` object; null when it is not one.
 */
function parsePublicKeyCredential(value: unknown): {
  id: string;
  rawId: string;
  response: Record<string, unknown>;
} | null {
  if (typeof value !== 'string' || value.length > MAX_WEBAUTHN_ANSWER_LENGTH) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const answer = parsed as Record<string, unknown>;
  const response = answer['response'];
  if (
    !isText(answer['id']) ||
    !isText(answer['rawId']) ||
    answer['type'] !== 'public-key' ||
    !response ||
    typeof response !== 'object' ||
    Array.isArray(response)
  ) {
    return null;
  }
  return {
    id: answer['id'],
    rawId: answer['rawId'],
    response: response as Record<string, unknown>,
  };
}

/**
 * A WebAuthn assertion posted as a JSON string in a form field (the
 * second-factor page posts the security key's answer this way, so the
 * browser follows the redirect that finishes the sign-in). Returns null
 * when the value is not an assertion of the shape the WebAuthn library
 * verifies; the library checks everything else.
 */
export function parseWebAuthnAnswer(
  value: unknown,
): AuthenticationResponseJSON | null {
  const credential = parsePublicKeyCredential(value);
  if (!credential) return null;
  const { response } = credential;
  if (
    !isText(response['clientDataJSON']) ||
    !isText(response['authenticatorData']) ||
    !isText(response['signature'])
  ) {
    return null;
  }
  const userHandle = response['userHandle'];
  return {
    id: credential.id,
    rawId: credential.rawId,
    type: 'public-key',
    response: {
      clientDataJSON: response['clientDataJSON'],
      authenticatorData: response['authenticatorData'],
      signature: response['signature'],
      ...(isText(userHandle) ? { userHandle } : {}),
    },
    clientExtensionResults: {},
  };
}

/**
 * A new passkey's or security key's answer (an attestation) posted as a
 * JSON string in a form field, as the required-MFA enrolment page posts it.
 * Returns null when the value is not of the shape the WebAuthn library
 * verifies; the library checks everything else.
 */
export function parseRegistrationAnswer(
  value: unknown,
): RegistrationResponseJSON | null {
  const credential = parsePublicKeyCredential(value);
  if (!credential) return null;
  const { response } = credential;
  if (
    !isText(response['clientDataJSON']) ||
    !isText(response['attestationObject'])
  ) {
    return null;
  }
  const transports = response['transports'];
  return {
    id: credential.id,
    rawId: credential.rawId,
    type: 'public-key',
    response: {
      clientDataJSON: response['clientDataJSON'],
      attestationObject: response['attestationObject'],
      ...(Array.isArray(transports) && transports.every(isText)
        ? { transports }
        : {}),
    },
    clientExtensionResults: {},
  };
}
