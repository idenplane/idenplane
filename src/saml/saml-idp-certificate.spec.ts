import 'reflect-metadata';
import { X509Certificate as PeculiarCertificate } from '@peculiar/x509';
import {
  createPublicKey,
  generateKeyPairSync,
  X509Certificate,
} from 'node:crypto';
import { createSamlIdpCertificate } from './saml-idp-certificate.js';

it('makes byte-identical, self-signed X.509 certificates for a realm RSA key', async () => {
  const key = {
    ...generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    }),
    kid: 'key-1',
    algorithm: 'RS256',
    createdAt: new Date('2026-12-13T10:20:30.123Z'),
  };
  const first = await createSamlIdpCertificate('example', key);
  const second = await createSamlIdpCertificate('example', key);
  const cert = new X509Certificate(first.raw);
  expect(cert.subject).toBe('CN=example\nO=Idenplane');
  expect(cert.issuer).toBe(cert.subject);
  expect(cert.validFromDate.toISOString()).toBe('2026-12-13T10:20:30.000Z');
  expect(cert.validToDate.toISOString()).toBe('2036-12-13T10:20:30.000Z');
  expect(cert.publicKey.export({ type: 'spki', format: 'pem' })).toBe(
    key.publicKey,
  );
  expect(cert.verify(createPublicKey(key.publicKey))).toBe(true);
  expect(first.raw.equals(second.raw)).toBe(true);
  const parsed = new PeculiarCertificate(Uint8Array.from(cert.raw));
  expect(
    parsed.extensions.map(({ type, critical }) => ({ type, critical })),
  ).toEqual([{ type: '2.5.29.14', critical: false }]);
});
