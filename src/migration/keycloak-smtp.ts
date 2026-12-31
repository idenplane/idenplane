import type { Prisma } from '@prisma/client';
import { keycloakExportedSecret } from './keycloak-masked-secret.js';
import type { KeycloakRealmExport } from './keycloak-types.js';

/** The realm columns a Keycloak `smtpServer` sets. */
export type KeycloakSmtpSettings = Pick<
  Prisma.RealmCreateInput,
  | 'smtpHost'
  | 'smtpPort'
  | 'smtpFrom'
  | 'smtpUser'
  | 'smtpPassword'
  | 'smtpSecure'
>;

/**
 * Keycloak's `smtpServer` as the realm's SMTP settings, with what could not
 * be carried over in the warnings. `smtpPassword` is plaintext: the importer
 * encrypts it. A realm without an SMTP host gets no settings.
 *
 * Without a port Keycloak uses the protocol's own (25, or 465 with SSL), and
 * it signs in to the server only with `auth` on.
 */
export function keycloakSmtp(data: KeycloakRealmExport): {
  settings: KeycloakSmtpSettings;
  warnings: string[];
} {
  const smtp = data.smtpServer;
  const warnings: string[] = [];
  if (!smtp?.host) return { settings: {}, warnings };

  const secure = smtp.ssl === 'true';
  const settings: KeycloakSmtpSettings = {
    smtpHost: smtp.host,
    smtpPort: Number.parseInt(smtp.port ?? '', 10) || (secure ? 465 : 25),
    smtpSecure: secure,
    smtpFrom: sender(smtp.from, smtp.fromDisplayName),
  };

  if (smtp.auth === 'true' && smtp.authType === 'token') {
    warnings.push(
      'The SMTP server signs in with an OAuth token, which Idenplane does not support: set a username and password in the realm email settings',
    );
  } else if (smtp.auth === 'true') {
    settings.smtpUser = smtp.user || null;
    settings.smtpPassword = keycloakExportedSecret(smtp.password);
    if (!settings.smtpPassword) {
      warnings.push(
        'The SMTP password is not in the export (masked or in a vault): set it in the realm email settings, or the realm cannot send email',
      );
    }
  }
  if (smtp.replyTo || smtp.envelopeFrom) {
    warnings.push(
      'The SMTP reply-to and envelope sender addresses were not imported: Idenplane has no such settings',
    );
  }
  return { settings, warnings };
}

/** `from` with its display name, as one `"Name" <address>` sender. */
function sender(from?: string, displayName?: string): string | null {
  const address = from?.trim();
  if (!address) return null;
  const name = displayName?.replace(/\s+/g, ' ').trim();
  return name ? `"${name.replace(/["\\]/g, '\\$&')}" <${address}>` : address;
}
