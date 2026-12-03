/**
 * `npm run secrets:reencrypt` (node dist/secrets-at-rest/reencrypt-cli.main.js):
 * see reencrypt-cli.ts.
 */
import { runReencryptCli } from './reencrypt-cli.js';

runReencryptCli(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(
      `secrets:reencrypt failed: ${(err as Error).message}\n`,
    );
    process.exit(1);
  },
);
