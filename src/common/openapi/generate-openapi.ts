/**
 * Writes docs/docs/api/openapi.yaml from the application's routes, the same
 * document Swagger UI (/api) serves. With --check it writes nothing and exits
 * with 1 when the file is not what the code generates (CI runs this).
 *
 *   npm run openapi:generate          build, then write the file
 *   npm run openapi:check             compare (after a build)
 *
 * The application is created but not started: no database, Redis or port is
 * needed.
 */
import { NestFactory } from '@nestjs/core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { AppModule } from '../../app.module.js';
import {
  API_VERSIONING,
  createOpenApiDocument,
  pathParameterProblems,
} from './openapi-document.js';
import { firstDifferentLine, openApiYaml } from './openapi-yaml.js';

/** dist/common/openapi/ or src/common/openapi/ -> the repository root. */
const OPENAPI_FILE = join(
  __dirname,
  '..',
  '..',
  '..',
  'docs',
  'docs',
  'api',
  'openapi.yaml',
);

async function main(check: boolean): Promise<number> {
  const app = await NestFactory.create(AppModule, {
    logger: false,
    abortOnError: false,
  });
  app.enableVersioning(API_VERSIONING);
  const document = createOpenApiDocument(app);
  await app.close();

  // An operation's path parameters must be exactly the {name}s of its path
  // (OpenAPI requires it, and client generators drop or misname arguments).
  const problems = pathParameterProblems(document);
  if (problems.length) {
    console.error(
      `Path parameters do not match their paths (${problems.length}):\n  ${problems.slice(0, 20).join('\n  ')}`,
    );
    return 1;
  }
  const yaml = openApiYaml(document);

  const file = relative(process.cwd(), OPENAPI_FILE);
  if (!check) {
    writeFileSync(OPENAPI_FILE, yaml);
    console.log(`Wrote ${file}`);
    return 0;
  }
  // A Windows checkout may have turned the line endings into CRLF.
  const current = existsSync(OPENAPI_FILE)
    ? readFileSync(OPENAPI_FILE, 'utf8').replace(/\r\n/g, '\n')
    : '';
  const line = firstDifferentLine(current, yaml);
  if (line === 0) {
    console.log(`${file} is up to date`);
    return 0;
  }
  console.error(
    `${file} is out of date (first difference at line ${line}). Run "npm run openapi:generate" and commit the result.`,
  );
  return 1;
}

main(process.argv.includes('--check')).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
