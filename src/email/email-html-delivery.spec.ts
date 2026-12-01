// A themed email end to end: the theme's template rendered by
// ThemeEmailService, then sent by EmailService through SMTP (nodemailer
// mocked), so the body checked is the one a mail server would get.

jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

const mockSendMail = jest.fn().mockResolvedValue({ messageId: 'test-id' });
jest.mock('nodemailer', () => ({
  createTransport: jest.fn().mockReturnValue({ sendMail: mockSendMail }),
}));

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { EmailService } from './email.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';

// A custom theme's reset-password template: a full responsive document
// that greets the user by name, once escaped ({{ }}) and once, carelessly,
// unescaped ({{{ }}}).
const RESET_TEMPLATE = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<style>
  .container { width: 600px; }
  @media only screen and (max-width: 620px) { .container { width: 100% !important; } }
</style>
</head>
<body bgcolor="#f0f2f5">
<table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0">
<tr><td><img src="https://cdn.example.com/logo.png" alt="Logo" width="120" border="0" /></td></tr>
<tr><td style="color:{{primaryColor}}">
<p class="escaped">{{displayName}}</p>
<p class="raw">{{{displayName}}}</p>
<p><a href="{{resetUrl}}">Reset</a></p>
</td></tr>
</table>
</body>
</html>`;

describe('themed email delivery', () => {
  let dir: string;
  let prisma: MockPrismaService;
  let emailService: EmailService;
  let themeEmail: ThemeEmailService;

  beforeEach(() => {
    jest.clearAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'email-html-'));
    const templatePath = join(dir, 'reset-password.hbs');
    writeFileSync(templatePath, RESET_TEMPLATE);

    prisma = createMockPrismaService();
    prisma.realm.findUnique.mockResolvedValue({
      emailProvider: 'smtp',
      emailProviderConfig: null,
      smtpHost: 'smtp.example.com',
      smtpPort: 465,
      smtpUser: null,
      smtpPassword: null,
      smtpFrom: 'admin@example.com',
      smtpSecure: true,
    });
    emailService = new EmailService(prisma as any, new CryptoService());
    themeEmail = new ThemeEmailService(
      {
        getRealmThemeName: () => 'custom',
        resolveColors: () => ({ primaryColor: '#2563eb' }),
      } as any,
      { resolve: () => templatePath } as any,
      { getMessages: () => ({}) } as any,
    );
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function sendReset(displayName: string): Promise<string> {
    const html = themeEmail.renderEmail(
      { name: 'acme', displayName: 'Acme' } as any,
      'reset-password',
      {
        displayName,
        resetUrl: 'https://id.example.com/realms/acme/reset-password?token=abc',
      },
    );
    await emailService.sendEmail('acme', 'user@example.com', 'Reset', html);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    return (mockSendMail.mock.calls[0][0] as { html: string }).html;
  }

  it('keeps the theme document, its <style>, layout and logo', async () => {
    const sent = await sendReset('Layla');

    expect(sent.startsWith('<!DOCTYPE html>\n<html lang="ar" dir="rtl">')).toBe(
      true,
    );
    expect(sent).toContain(
      '@media only screen and (max-width: 620px) { .container { width: 100% !important; } }',
    );
    expect(sent).toContain(
      '<table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0">',
    );
    expect(sent).toContain(
      '<img src="https://cdn.example.com/logo.png" alt="Logo" width="120" border="0" />',
    );
    expect(sent).toContain('<body bgcolor="#f0f2f5">');
    expect(sent).toContain('<td style="color:#2563eb">');
    expect(sent).toContain(
      '<a href="https://id.example.com/realms/acme/reset-password?token=abc">Reset</a>',
    );
  });

  it('neutralizes markup in a user display name, escaped or not', async () => {
    const sent = await sendReset(
      '<img src=x onerror=alert(1)><script>alert(2)</script><style>*{background:url(javascript:alert(3))}</style>',
    );

    // {{ }}: Handlebars escapes it, so it is text.
    expect(sent).toContain(
      '<p class="escaped">&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(2)&lt;/script&gt;',
    );
    // {{{ }}}: the sink sanitizer removes the handler, the script and the
    // unsafe stylesheet, and the image without an https source loads nothing.
    expect(sent).toContain('<p class="raw"><img /></p>');
    expect(sent).not.toMatch(/<[^>]*\son\w+=|<script|<style[^<]*javascript/i);
  });
});
