import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

/** Longest security-key answer a form may post (an assertion is ~1-2 KB). */
export const MAX_WEBAUTHN_ANSWER_LENGTH = 16 * 1024;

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
  const response = answer['response'] as Record<string, unknown> | undefined;
  const isText = (v: unknown) => typeof v === 'string' && v.length > 0;
  if (
    !isText(answer['id']) ||
    !isText(answer['rawId']) ||
    answer['type'] !== 'public-key' ||
    !response ||
    typeof response !== 'object' ||
    !isText(response['clientDataJSON']) ||
    !isText(response['authenticatorData']) ||
    !isText(response['signature'])
  ) {
    return null;
  }
  const userHandle = response['userHandle'];
  return {
    id: answer['id'] as string,
    rawId: answer['rawId'] as string,
    type: 'public-key',
    response: {
      clientDataJSON: response['clientDataJSON'] as string,
      authenticatorData: response['authenticatorData'] as string,
      signature: response['signature'] as string,
      ...(isText(userHandle) ? { userHandle: userHandle as string } : {}),
    },
    clientExtensionResults: {},
  };
}
