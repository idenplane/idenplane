import addressparser from 'nodemailer/lib/addressparser';
import { keycloakSmtp } from './keycloak-smtp';
import type { KeycloakSmtpServer } from './keycloak-types';

const map = (smtpServer?: KeycloakSmtpServer) =>
  keycloakSmtp({ realm: 'demo', smtpServer });

describe('keycloakSmtp', () => {
  it('sets nothing for a realm without an SMTP host', () => {
    for (const smtp of [undefined, {}, { from: 'noreply@example.com' }]) {
      expect(map(smtp)).toEqual({ settings: {}, warnings: [] });
    }
  });

  it('maps a server with SSL and a sign-in', () => {
    expect(
      map({
        host: 'smtp.example.com',
        port: '2465',
        ssl: 'true',
        from: 'noreply@example.com',
        auth: 'true',
        user: 'mailer',
        password: 'example',
      }),
    ).toEqual({
      settings: {
        smtpHost: 'smtp.example.com',
        smtpPort: 2465,
        smtpSecure: true,
        smtpFrom: 'noreply@example.com',
        smtpUser: 'mailer',
        smtpPassword: 'example',
      },
      warnings: [],
    });
  });

  it("uses the protocol's port when the export has none", () => {
    for (const port of [undefined, '', 'x']) {
      expect(map({ host: 'h', port }).settings.smtpPort).toBe(25);
      expect(map({ host: 'h', port, ssl: 'true' }).settings.smtpPort).toBe(465);
    }
  });

  it('leaves the credentials out when Keycloak does not sign in', () => {
    const { settings, warnings } = map({
      host: 'h',
      auth: 'false',
      user: 'mailer',
      password: 'example',
    });
    expect(settings.smtpUser).toBeUndefined();
    expect(settings.smtpPassword).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it.each(['**********', '${vault.smtp}', undefined])(
    'warns that the password %j is not in the export',
    (password) => {
      const { settings, warnings } = map({
        host: 'h',
        auth: 'true',
        user: 'mailer',
        password,
      });
      expect(settings.smtpUser).toBe('mailer');
      expect(settings.smtpPassword).toBeNull();
      expect(warnings.join()).toContain('SMTP password is not in the export');
    },
  );

  it('warns about token sign-in, reply-to and envelope sender', () => {
    const { settings, warnings } = map({
      host: 'h',
      auth: 'true',
      authType: 'token',
      user: 'mailer',
      replyTo: 'help@example.com',
    });
    expect(settings.smtpUser).toBeUndefined();
    expect(warnings).toEqual([
      expect.stringContaining('OAuth token'),
      expect.stringContaining('reply-to'),
    ]);
  });

  it.each([
    ['Acme', 'Acme'],
    ['Acme, Inc.', 'Acme, Inc.'],
    ['The "Acme" team', 'The "Acme" team'],
    ['back\\slash', 'back\\slash'],
    ['شركة', 'شركة'],
    ['two\r\nlines', 'two lines'],
  ])('keeps the display name %j in the sender', (fromDisplayName, name) => {
    const { smtpFrom } = map({
      host: 'h',
      from: 'noreply@example.com',
      fromDisplayName,
    }).settings;
    expect(addressparser(smtpFrom!)).toEqual([
      { address: 'noreply@example.com', name },
    ]);
  });
});
