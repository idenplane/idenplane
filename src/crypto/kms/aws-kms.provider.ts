import type { AwsKmsConfig } from './kms-config.js';
import {
  checkDataKey,
  type GeneratedDataKey,
  type KmsProvider,
} from './kms-provider.js';

/** The AWS SDK's KMS client package, loaded only when AWS KMS is used. */
const AWS_SDK_PACKAGE = '@aws-sdk/client-kms';

/**
 * Binds every data key to this use: KMS refuses to unwrap it with another
 * context, and the context appears in CloudTrail.
 */
export const AWS_ENCRYPTION_CONTEXT = {
  'idenplane:purpose': 'secrets-at-rest',
} as const;

/** The parts of @aws-sdk/client-kms this provider uses. */
export interface AwsKmsClient {
  generateDataKey(input: {
    KeyId: string;
    KeySpec: 'AES_256';
    EncryptionContext: Record<string, string>;
  }): Promise<{ Plaintext?: Uint8Array; CiphertextBlob?: Uint8Array }>;
  decrypt(input: {
    CiphertextBlob: Uint8Array;
    EncryptionContext: Record<string, string>;
  }): Promise<{ Plaintext?: Uint8Array }>;
}

interface AwsSdkModule {
  KMSClient: new (config: { region: string; endpoint?: string }) => {
    send(command: unknown): Promise<unknown>;
  };
  GenerateDataKeyCommand: new (input: unknown) => unknown;
  DecryptCommand: new (input: unknown) => unknown;
}

/**
 * The SDK client, loaded on first use: installs without AWS KMS do not need
 * the package. Credentials come from the SDK's default chain (environment,
 * web identity / IRSA, ECS or EC2 instance roles).
 */
async function sdkClient(config: AwsKmsConfig): Promise<AwsKmsClient> {
  let sdk: AwsSdkModule;
  try {
    // A variable specifier: the compiler and bundlers leave it alone, so
    // the package stays optional.
    const specifier: string = AWS_SDK_PACKAGE;
    sdk = (await import(specifier)) as AwsSdkModule;
  } catch {
    throw new Error(
      `SECRETS_KMS_PROVIDER=aws-kms needs the ${AWS_SDK_PACKAGE} package, which is not installed. The official image includes it; for an install from source, run "npm install ${AWS_SDK_PACKAGE}".`,
    );
  }
  const client = new sdk.KMSClient({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
  });
  return {
    generateDataKey: async (input) =>
      (await client.send(new sdk.GenerateDataKeyCommand(input))) as {
        Plaintext?: Uint8Array;
        CiphertextBlob?: Uint8Array;
      },
    decrypt: async (input) =>
      (await client.send(new sdk.DecryptCommand(input))) as {
        Plaintext?: Uint8Array;
      },
  };
}

/** Data keys from AWS KMS (GenerateDataKey / Decrypt, symmetric keys). */
export class AwsKmsProvider implements KmsProvider {
  readonly name = 'aws-kms' as const;
  readonly keyRef: string;
  private client?: Promise<AwsKmsClient>;

  constructor(
    private readonly config: AwsKmsConfig,
    /** Tests pass a fake; by default the SDK is loaded on first use. */
    private readonly clientFactory: (
      config: AwsKmsConfig,
    ) => Promise<AwsKmsClient> = sdkClient,
  ) {
    this.keyRef = config.keyId;
  }

  private getClient(): Promise<AwsKmsClient> {
    this.client ??= this.clientFactory(this.config).catch((err: unknown) => {
      this.client = undefined;
      throw err;
    });
    return this.client;
  }

  async generateDataKey(): Promise<GeneratedDataKey> {
    const client = await this.getClient();
    const out = await client.generateDataKey({
      KeyId: this.config.keyId,
      KeySpec: 'AES_256',
      EncryptionContext: { ...AWS_ENCRYPTION_CONTEXT },
    });
    if (!out.CiphertextBlob?.length) {
      throw new Error('aws-kms returned no wrapped data key');
    }
    return {
      plaintext: checkDataKey(this.name, out.Plaintext),
      wrapped: Buffer.from(out.CiphertextBlob).toString('base64'),
    };
  }

  async unwrap(wrapped: string): Promise<Buffer> {
    // A symmetric KMS ciphertext names its key: no KeyId needed, so an
    // alias moved to another key since does not matter.
    const client = await this.getClient();
    const out = await client.decrypt({
      CiphertextBlob: Buffer.from(wrapped, 'base64'),
      EncryptionContext: { ...AWS_ENCRYPTION_CONTEXT },
    });
    return checkDataKey(this.name, out.Plaintext);
  }
}
