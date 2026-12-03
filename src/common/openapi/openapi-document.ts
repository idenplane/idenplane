import { VersioningType, type INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { APP_VERSION } from '../../versioning/app-version.js';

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

Admin endpoints (\`/admin/...\`) take either:
1. **The admin API key**: the \`x-admin-api-key\` header.
2. **An admin user's access token**: \`Authorization: Bearer <token>\`.

User-facing endpoints take the user's bearer token; the OAuth endpoints authenticate clients as OAuth does.

## Versioning

The admin API is served under \`/admin/...\`. See *Versioning and Support* in the documentation.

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
  return SwaggerModule.createDocument(app, openApiConfig());
}
