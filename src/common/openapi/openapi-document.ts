import { VersioningType, type INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { APP_VERSION } from '../../versioning/app-version.js';
import { ADMIN_API_V1_PREFIX } from '../http/admin-api-v1.js';

/**
 * The OpenAPI document of the whole application, one definition for both
 * places it is published: Swagger UI and /api-json on a running server
 * (main.ts), and docs/docs/api/openapi.yaml in the repository
 * (generate-openapi.ts). So the file always says what the server serves.
 */

/** URI versioning, as main.ts enables it: routes under /api/v{N}/... too. */
export const API_VERSIONING = {
  type: VersioningType.URI,
  prefix: 'api/v',
} as const;

const DESCRIPTION = `Idenplane is an open-source identity and access management server implementing OAuth 2.0, OpenID Connect, SAML 2.0 and SCIM 2.0.

## Authentication

Admin endpoints (\`/api/v1/admin/...\`) take either:
1. **The admin API key**: the \`x-admin-api-key\` header.
2. **An admin user's access token**: \`Authorization: Bearer <token>\`.

User-facing endpoints take the user's bearer token; the OAuth endpoints authenticate clients as OAuth does.

## Versioning

The admin API is versioned: \`/api/v1/admin/...\` is its stable path, and this document lists the admin endpoints there. Every one of them is also served, unchanged, at the same path without \`/api/v1\` (\`/admin/...\`), the Keycloak-compatible path that the admin console, the CLI and the SDKs use. The other endpoints (OAuth, OpenID Connect, SAML, SCIM, account and hosted pages) are not versioned. See *Versioning and Support* in the documentation.

## Pagination

List endpoints page in one of a few ways (\`page\`/\`limit\`, \`first\`/\`max\`, \`skip\`/\`take\`, and SCIM's \`startIndex\`/\`count\`); each endpoint's parameters say which. See *Pagination* in the API reference.

## Rate limiting

Every request is throttled, and some endpoints have their own limits. See *Rate Limiting* in the API reference.`;

/** Title, version, licence and security schemes of the document. */
export function openApiConfig(): Omit<OpenAPIObject, 'paths'> {
  const config = new DocumentBuilder()
    .setTitle('Idenplane')
    .setDescription(DESCRIPTION)
    .setVersion(APP_VERSION)
    .setLicense('AGPL-3.0', 'https://www.gnu.org/licenses/agpl-3.0.html')
    .addApiKey(
      { type: 'apiKey', name: 'x-admin-api-key', in: 'header' },
      'admin-api-key',
    )
    .addBearerAuth()
    .build();
  // No contact e-mail: support goes through SUPPORT.md.
  config.info.contact = {
    name: 'Idenplane Project',
    url: 'https://github.com/idenplane/idenplane/blob/main/SUPPORT.md',
  };
  return config;
}

/** The OpenAPI document of `app` (versioning already enabled on it). */
export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  return versionAdminPaths(
    declarePathParameters(SwaggerModule.createDocument(app, openApiConfig())),
  );
}

/** `/admin` and the paths below it. */
const ADMIN_PATH = /^\/admin(?:\/|$)/;

/**
 * Documents the admin API at its versioned path, `/api/v1/admin/...`
 * (common/http/admin-api-v1.ts), once: the same routes answer at
 * `/admin/...`, which the description says, rather than listing every
 * operation twice. Other paths, and the order of all paths, are kept.
 */
export function versionAdminPaths(document: OpenAPIObject): OpenAPIObject {
  document.paths = Object.fromEntries(
    Object.entries(document.paths ?? {}).map(([path, item]) => [
      ADMIN_PATH.test(path) ? `${ADMIN_API_V1_PREFIX}${path}` : path,
      item,
    ]),
  );
  return document;
}

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

/** Descriptions of path parameters that no decorator declares. */
const PATH_PARAMETER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  realmName: 'Realm name',
};

type Parameter = { name?: string; in?: string };

/** The `{name}` placeholders of an OpenAPI path, in order. */
export function pathTemplateParameters(path: string): string[] {
  return [...path.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]);
}

/** Each operation of `document` with its path and method. */
function operations(document: OpenAPIObject) {
  return Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
    HTTP_METHODS.filter((method) => item[method]).map((method) => ({
      path,
      method,
      shared: (item.parameters ?? []) as Parameter[],
      operation: item[method] as { parameters?: Parameter[] },
    })),
  );
}

function declaredInPath(params: Parameter[]): Set<string> {
  return new Set(
    params.filter((p) => p.in === 'path').map((p) => p.name ?? ''),
  );
}

/**
 * Makes each operation's path parameters match its path template, as OpenAPI
 * requires and client generators rely on.
 *
 * Nest documents a path parameter only where a handler reads it with
 * `@Param()` or `@ApiParam()`. A controller prefix such as
 * `admin/realms/:realmName`, read by RealmGuard and `@CurrentRealm()`, left
 * `{realmName}` undeclared in most admin operations: every one that is
 * missing is declared, as a required string, before the operation's other
 * parameters. The other way round, a controller-wide `@ApiParam()` also lands
 * on the controller's routes without that placeholder (`/scim/v2/Schemas`):
 * a path parameter that is not in the path is dropped.
 */
export function declarePathParameters(document: OpenAPIObject): OpenAPIObject {
  for (const { path, shared, operation } of operations(document)) {
    const template = new Set(pathTemplateParameters(path));
    if (operation.parameters) {
      operation.parameters = operation.parameters.filter(
        (p) => p.in !== 'path' || template.has(p.name ?? ''),
      );
    }
    const declared = declaredInPath([
      ...shared,
      ...(operation.parameters ?? []),
    ]);
    const missing = [...template]
      .filter((name) => !declared.has(name))
      .map((name) => ({
        name,
        required: true,
        in: 'path',
        ...(PATH_PARAMETER_DESCRIPTIONS[name]
          ? { description: PATH_PARAMETER_DESCRIPTIONS[name] }
          : {}),
        schema: { type: 'string' },
      }));
    if (missing.length) {
      operation.parameters = [...missing, ...(operation.parameters ?? [])];
    }
  }
  return document;
}

/**
 * Every mismatch between an operation's path template and its declared path
 * parameters, one line each; empty when they all match.
 */
export function pathParameterProblems(document: OpenAPIObject): string[] {
  return operations(document).flatMap(({ path, method, shared, operation }) => {
    const op = `${method.toUpperCase()} ${path}`;
    const template = pathTemplateParameters(path);
    const declared = declaredInPath([
      ...shared,
      ...(operation.parameters ?? []),
    ]);
    return [
      ...template
        .filter((name) => !declared.has(name))
        .map((name) => `${op}: {${name}} is not declared`),
      ...[...declared]
        .filter((name) => !template.includes(name))
        .map((name) => `${op}: declares "${name}", which is not in the path`),
    ];
  });
}
