import { Logger, Module, type INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaModule } from '../prisma/prisma.module.js';
import { CryptoModule } from '../crypto/crypto.module.js';
import { DataKeysService } from './data-keys.service.js';
import {
  MAX_REENCRYPT_BATCH,
  MIN_REENCRYPT_BATCH,
  SecretsAtRestService,
} from './secrets-at-rest.service.js';
import { SecretsReencryptService } from './secrets-reencrypt.service.js';

/**
 * Only what the re-encryption needs: the database, the keys (and the KMS
 * data keys, installed before anything is read), the sweep and the job.
 * Starting it runs the same start-up sweep as the server (key check,
 * legacy plaintext), under the same advisory lock.
 */
@Module({
  imports: [PrismaModule, CryptoModule],
  providers: [DataKeysService, SecretsAtRestService, SecretsReencryptService],
})
export class ReencryptCliModule {}

export const REENCRYPT_USAGE = `Usage: npm run secrets:reencrypt -- [--dry-run] [--batch-size <n>]

Moves every stored secret to the active key (WEBHOOK_SECRET_KEY), as
POST /admin/secrets/reencrypt does, and waits for the end. The job's
progress and result are kept in the database: GET /admin/secrets/reencrypt
on any instance shows them. Run it with the server's environment (in the
server's container), once the new key is active and the old one is still
configured as a previous key.

  --dry-run         only count the values each key holds; write nothing
  --batch-size <n>  rows per transaction for the large tables
                    (${MIN_REENCRYPT_BATCH}-${MAX_REENCRYPT_BATCH}, default 2000)

Exit status: 0 completed, 1 failed, 2 bad arguments, 3 a job is already
running.`;

export type ReencryptCliArgs =
  { help: true } | { help: false; dryRun: boolean; batchSize?: number };

/** The command line, or an error message. */
export function parseReencryptArgs(
  argv: readonly string[],
): ReencryptCliArgs | { error: string } {
  let dryRun = false;
  let batchSize: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--batch-size' || arg.startsWith('--batch-size=')) {
      const value = arg.includes('=') ? arg.split('=')[1] : argv[++i];
      const n = Number(value);
      if (
        !Number.isInteger(n) ||
        n < MIN_REENCRYPT_BATCH ||
        n > MAX_REENCRYPT_BATCH
      ) {
        return {
          error: `--batch-size must be a whole number from ${MIN_REENCRYPT_BATCH} to ${MAX_REENCRYPT_BATCH}`,
        };
      }
      batchSize = n;
    } else {
      return { error: `Unknown argument: ${arg}` };
    }
  }
  return { help: false, dryRun, ...(batchSize ? { batchSize } : {}) };
}

/** Runs the CLI; returns its exit status. */
export async function runReencryptCli(
  argv: readonly string[],
  out: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  createContext: () => Promise<INestApplicationContext> = () =>
    NestFactory.createApplicationContext(ReencryptCliModule, {
      logger: ['log', 'warn', 'error'],
    }),
): Promise<number> {
  const args = parseReencryptArgs(argv);
  if ('error' in args) {
    out(`${args.error}\n\n${REENCRYPT_USAGE}`);
    return 2;
  }
  if (args.help) {
    out(REENCRYPT_USAGE);
    return 0;
  }
  const app = await createContext();
  try {
    const job = app.get(SecretsReencryptService);
    const state = await job.run({
      dryRun: args.dryRun,
      batchSize: args.batchSize,
      startedBy: 'cli',
    });
    out(JSON.stringify(state, null, 2));
    return state.status === 'completed' ? 0 : 1;
  } catch (err) {
    if ((err as { status?: number }).status === 409) {
      new Logger('secrets:reencrypt').error((err as Error).message);
      return 3;
    }
    throw err;
  } finally {
    await app.close();
  }
}
