import 'reflect-metadata';
import { createHash, webcrypto, X509Certificate } from 'node:crypto';
import {
  SubjectKeyIdentifierExtension,
  X509CertificateGenerator,
} from '@peculiar/x509';
import type { RealmSigningKey } from '@prisma/client';

type SigningKey = Pick<
  RealmSigningKey,
  'kid' | 'algorithm' | 'publicKey' | 'privateKey' | 'createdAt'
>;

const RSA_SHA256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const certificates = new Map<string, Promise<X509Certificate>>();

/** Builds an X.509 v3 certificate for the RSA key used by the SAML IdP. */
export async function createSamlIdpCertificate(
  realmId: string,
  key: SigningKey,
): Promise<X509Certificate> {
  if (key.algorithm !== 'RS256')
    throw new Error('SAML IdP requires an RSA signing key');
  const der = (pem: string) =>
    Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  const spki = der(key.publicKey);
  const [privateKey, publicKey] = await Promise.all([
    webcrypto.subtle.importKey(
      'pkcs8',
      der(key.privateKey),
      RSA_SHA256,
      false,
      ['sign'],
    ),
    webcrypto.subtle.importKey('spki', spki, RSA_SHA256, true, ['verify']),
  ]);
  const serial = createHash('sha256').update(key.kid).digest().subarray(0, 16);
  serial[0] = (serial[0] & 0x7f) | 1;
  const notBefore = new Date(Math.floor(key.createdAt.getTime() / 1000) * 1000);
  const notAfter = new Date(notBefore);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + 10);
  const certificate = await X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: serial.toString('hex'),
      name: [{ CN: [realmId] }, { O: ['Idenplane'] }],
      notBefore,
      notAfter,
      signingAlgorithm: RSA_SHA256,
      keys: { privateKey, publicKey } as CryptoKeyPair,
      extensions: [
        await SubjectKeyIdentifierExtension.create(
          spki,
          false,
          webcrypto as unknown as Crypto,
        ),
      ],
    },
    webcrypto as unknown as Crypto,
  );
  return new X509Certificate(Buffer.from(certificate.rawData));
}

export function samlIdpCertificate(
  realmId: string,
  key: SigningKey,
): Promise<X509Certificate> {
  const cacheKey = JSON.stringify([
    realmId,
    key.kid,
    key.createdAt,
    key.publicKey,
  ]);
  let pending = certificates.get(cacheKey);
  if (!pending) {
    if (certificates.size >= 256)
      certificates.delete(certificates.keys().next().value!);
    pending = createSamlIdpCertificate(realmId, key);
    certificates.set(cacheKey, pending);
    void pending.catch(() => {
      if (certificates.get(cacheKey) === pending) certificates.delete(cacheKey);
    });
  }
  return pending;
}
