import { createHash, createPublicKey, generateKeyPair } from 'node:crypto';
import { promisify } from 'node:util';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { CryptoService } from '../../crypto/crypto.service.js';
import { spCertificatePem } from './saml-sp-credentials.js';

const generateKeyPairAsync = promisify(generateKeyPair);

/** RSA modulus of a new SP encryption key. */
export const SP_ENCRYPTION_KEY_BITS = 3072;

/** A provider's SP encryption key pair, decrypted. */
export interface SpEncryptionKey {
  privateKeyPem: string;
  certificatePem: string;
}

/**
 * The SP encryption key pair of a `saml` identity provider (Idenplane as
 * the SP): the IdP encrypts assertions to its certificate, the broker
 * decrypts with its private key.
 *
 * Why one per provider, and not the realm's signing key: the realm's key
 * signs tokens and AuthnRequests, and using one RSA key both to sign and
 * to decrypt what anyone may send it is key reuse across purposes (a
 * decryption oracle on a signing key). A key per provider also keeps each
 * IdP's ciphertexts readable with that provider's key only, and goes away
 * with the provider.
 *
 * The private key is stored encrypted at rest (CryptoService.encrypt, the
 * stored-secrets key; the start-up sweep moves it on a key rotation) and
 * only decrypted here. The certificate is self-signed, made from the key
 * like the SP signing certificate (saml-sp-credentials.ts).
 */
export async function findSpEncryptionKey(
  prisma: PrismaService,
  crypto: CryptoService,
  identityProviderId: string,
): Promise<SpEncryptionKey | null> {
  const row = await prisma.samlBrokerEncryptionKey.findUnique({
    where: { identityProviderId },
  });
  if (!row) return null;
  return {
    privateKeyPem: crypto.decrypt(row.privateKey),
    certificatePem: row.certificate,
  };
}

/** The provider's key pair, made (once, whoever races) when it has none. */
export async function ensureSpEncryptionKey(
  prisma: PrismaService,
  crypto: CryptoService,
  identityProviderId: string,
  realmName: string,
): Promise<SpEncryptionKey> {
  const existing = await findSpEncryptionKey(
    prisma,
    crypto,
    identityProviderId,
  );
  if (existing) return existing;

  const { publicKey, privateKey } = await generateKeyPairAsync('rsa', {
    modulusLength: SP_ENCRYPTION_KEY_BITS,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const spki = createPublicKey(publicKey).export({
    type: 'spki',
    format: 'der',
  });
  const certificatePem = await spCertificatePem(
    {
      kid: `enc-${createHash('sha256').update(spki).digest('hex').slice(0, 32)}`,
      algorithm: 'RS256',
      publicKey,
      privateKey,
      createdAt: new Date(),
    },
    realmName,
  );
  try {
    await prisma.samlBrokerEncryptionKey.create({
      data: {
        identityProviderId,
        privateKey: crypto.encrypt(privateKey),
        certificate: certificatePem,
      },
    });
    return { privateKeyPem: privateKey, certificatePem };
  } catch (err) {
    // Another request made it first (unique identityProviderId): use that.
    if ((err as { code?: string }).code !== 'P2002') throw err;
    const winner = await findSpEncryptionKey(
      prisma,
      crypto,
      identityProviderId,
    );
    if (!winner) throw err;
    return winner;
  }
}
