import { keyIdOf } from '../key-ring.js';
import {
  AWS_ENCRYPTION_CONTEXT,
  AwsKmsProvider,
  type AwsKmsClient,
} from './aws-kms.provider.js';
import type { AwsKmsConfig } from './kms-config.js';

const config: AwsKmsConfig = {
  provider: 'aws-kms',
  keyId: 'alias/idenplane',
  region: 'eu-west-1',
  cacheTtlMs: 3_600_000,
  active: true,
};

/** A KMS that "wraps" by xoring with a byte, and records every call. */
function fakeKms() {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const wrap = (b: Uint8Array) => Buffer.from(b.map((x) => x ^ 0x5a));
  const client: AwsKmsClient = {
    generateDataKey: jest.fn(async (input) => {
      calls.push(['GenerateDataKey', input]);
      const plaintext = Buffer.alloc(32, 7);
      return { Plaintext: plaintext, CiphertextBlob: wrap(plaintext) };
    }),
    decrypt: jest.fn(async (input) => {
      calls.push(['Decrypt', input]);
      return { Plaintext: wrap(input.CiphertextBlob) };
    }),
  };
  return { client, calls };
}

describe('AwsKmsProvider', () => {
  it('generates a 256-bit data key bound to the encryption context, and unwraps it', async () => {
    const kms = fakeKms();
    const factory = jest.fn(async () => kms.client);
    const provider = new AwsKmsProvider(config, factory);

    const generated = await provider.generateDataKey();
    expect(generated.plaintext).toEqual(Buffer.alloc(32, 7));
    expect(generated.wrapped).not.toContain(
      Buffer.alloc(32, 7).toString('base64'),
    );
    const unwrapped = await provider.unwrap(generated.wrapped);
    expect(keyIdOf(unwrapped)).toBe(keyIdOf(generated.plaintext));

    expect(kms.calls).toEqual([
      [
        'GenerateDataKey',
        {
          KeyId: 'alias/idenplane',
          KeySpec: 'AES_256',
          EncryptionContext: AWS_ENCRYPTION_CONTEXT,
        },
      ],
      [
        'Decrypt',
        expect.objectContaining({ EncryptionContext: AWS_ENCRYPTION_CONTEXT }),
      ],
    ]);
    // The client is made once and reused.
    expect(factory).toHaveBeenCalledTimes(1);
    expect(provider.keyRef).toBe('alias/idenplane');
  });

  it('refuses a data key of the wrong size', async () => {
    const provider = new AwsKmsProvider(config, async () => ({
      generateDataKey: async () => ({
        Plaintext: Buffer.alloc(16),
        CiphertextBlob: Buffer.alloc(8),
      }),
      decrypt: async () => ({ Plaintext: undefined }),
    }));
    await expect(provider.generateDataKey()).rejects.toThrow(/16 bytes/);
    await expect(provider.unwrap('AAAA')).rejects.toThrow(/0 bytes/);
  });

  it('reports a missing SDK clearly, and tries again on the next call', async () => {
    const factory = jest
      .fn(
        async (_config: AwsKmsConfig): Promise<AwsKmsClient> =>
          fakeKms().client,
      )
      .mockRejectedValueOnce(
        new Error('needs the @aws-sdk/client-kms package'),
      );
    const provider = new AwsKmsProvider(config, factory);
    await expect(provider.generateDataKey()).rejects.toThrow(
      '@aws-sdk/client-kms',
    );
    await expect(provider.generateDataKey()).resolves.toBeDefined();
  });
});
