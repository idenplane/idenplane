import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import Handlebars from 'handlebars';
import { isSafeEmailCss, sanitizeEmailHtml } from './email-html-sanitizer.js';

// Every email template the built-in themes ship, rendered with sample data.
function builtInEmails(): [string, string][] {
  const hbs = Handlebars.create();
  hbs.registerHelper('msg', (key: string) => key);
  hbs.registerHelper('msgArgs', (key: string) => key);
  const themes = join(process.cwd(), 'themes');
  return readdirSync(themes).flatMap((theme) => {
    const dir = join(themes, theme, 'email', 'templates');
    let files: string[];
    try {
      files = readdirSync(dir);
    } catch {
      return [];
    }
    return files
      .filter((f) => f.endsWith('.hbs'))
      .map((f): [string, string] => [
        `${theme}/${f}`,
        hbs.compile(readFileSync(join(dir, f), 'utf-8'))({
          primaryColor: '#2563eb',
          code: '123456',
          acceptUrl: 'https://id.example.com/accept?token=abc',
          magicLinkUrl: 'https://id.example.com/magic?token=abc',
          resetUrl: 'https://id.example.com/reset?token=abc',
          verifyUrl: 'https://id.example.com/verify?token=abc',
          confirmUrl: 'https://id.example.com/confirm?token=abc',
        }),
      ]);
  });
}

describe('sanitizeEmailHtml', () => {
  describe('keeps what HTML email needs', () => {
    it.each([
      ['document structure', '<html lang="en" dir="ltr"><body>x</body></html>'],
      [
        'head with title and meta',
        '<head><title>Hi</title><meta charset="utf-8" /></head>',
      ],
      [
        'viewport meta',
        '<meta name="viewport" content="width=device-width, initial-scale=1" />',
      ],
      [
        'content-type meta',
        '<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />',
      ],
      [
        'style element',
        '<style>@media (max-width:600px){.col{width:100% !important}}</style>',
      ],
      [
        'https image',
        '<img src="https://cdn.example.com/logo.png" alt="Logo" width="120" height="40" border="0" />',
      ],
      ['cid image', '<img src="cid:logo@example" alt="" />'],
      [
        'table layout attributes',
        '<table width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" role="presentation" align="center"><tr><td valign="top" colspan="2" height="20">x</td></tr></table>',
      ],
      ['rtl text', '<p dir="rtl" lang="ar">مرحبا</p>'],
      [
        'center and font',
        '<center><font color="#333333" face="Arial" size="2">x</font></center>',
      ],
      ['aria attributes', '<span aria-hidden="true">x</span>'],
      [
        'https link',
        '<a href="https://example.com/x?a=1&amp;b=2" target="_blank" rel="noopener">x</a>',
      ],
      ['mailto link', '<a href="mailto:help@example.com">help</a>'],
      [
        'inline style with https url',
        '<td style="background-image:url(https://cdn.example.com/bg.png)">x</td>',
      ],
      ['inline style', '<p style="color:#6b7280;font-size:0.875rem">x</p>'],
    ])('%s', (_name, html) => {
      expect(sanitizeEmailHtml(html)).toBe(html);
    });
  });

  describe('strips what can run code or leak', () => {
    it.each([
      ['script element', '<p>a</p><script>alert(1)</script>', '<p>a</p>'],
      [
        'event handler',
        '<img src="https://e.test/x.png" onerror="alert(1)" />',
        '<img src="https://e.test/x.png" />',
      ],
      ['injected img with onerror', '<img src=x onerror=alert(1)>', '<img />'],
      ['javascript: link', '<a href="javascript:alert(1)">x</a>', '<a>x</a>'],
      [
        'entity-encoded javascript: link',
        '<a href="jav&#x61;script:alert(1)">x</a>',
        '<a>x</a>',
      ],
      [
        'data: link',
        '<a href="data:text/html,<script>alert(1)</script>">x</a>',
        '<a>x</a>',
      ],
      ['protocol-relative link', '<a href="//evil.test/x">x</a>', '<a>x</a>'],
      [
        'plain-http image',
        '<img src="http://cdn.example.com/logo.png" alt="Logo" />',
        '<img alt="Logo" />',
      ],
      [
        'relative image',
        '<img src="/logo.png" alt="Logo" />',
        '<img alt="Logo" />',
      ],
      [
        'data: image',
        '<img src="data:image/png;base64,iVBORw0KGgo=" alt="" />',
        '<img alt="" />',
      ],
      ['javascript: image', '<img src="javascript:alert(1)" />', '<img />'],
      [
        'iframe',
        '<iframe src="https://evil.test"></iframe><p>a</p>',
        '<p>a</p>',
      ],
      [
        'object and embed',
        '<object data="https://evil.test/x"></object><embed src="https://evil.test/x" />',
        '',
      ],
      [
        'form and input',
        '<form action="https://evil.test"><input name="password" /></form>',
        '',
      ],
      ['svg', '<svg><script>alert(1)</script><circle r="1"/></svg>', ''],
      ['svg with onload', '<svg onload="alert(1)"></svg>', ''],
      ['math', '<math><mi>x</mi></math>', 'x'],
      [
        'link element',
        '<link rel="stylesheet" href="https://evil.test/x.css" />',
        '',
      ],
      ['base element', '<base href="https://evil.test/" />', ''],
      [
        'meta refresh',
        '<meta http-equiv="refresh" content="0;url=https://evil.test" />',
        '<meta http-equiv content="0;url=https://evil.test" />',
      ],
      [
        'html comment (conditional comment)',
        '<!--[if mso]><p>a</p><![endif]--><p>b</p>',
        '<p>b</p>',
      ],
      [
        'style url(javascript:)',
        '<td style="background:url(javascript:alert(1))">x</td>',
        '<td>x</td>',
      ],
      [
        'style with entity-encoded javascript:',
        '<td style="background:url(&#x6a;avascript:alert(1))">x</td>',
        '<td>x</td>',
      ],
      [
        'style expression()',
        '<p style="width:expression(alert(1))">x</p>',
        '<p>x</p>',
      ],
      [
        'style with escaped expression',
        '<p style="width:exp\\72 ession(alert(1))">x</p>',
        '<p>x</p>',
      ],
      [
        'style with commented expression',
        '<p style="width:expr/**/ession(alert(1))">x</p>',
        '<p>x</p>',
      ],
      [
        'style -moz-binding',
        '<p style="-moz-binding:url(https://evil.test/x.xml#x)">x</p>',
        '<p>x</p>',
      ],
      [
        'style behavior',
        '<p style="behavior:url(https://evil.test/x.htc)">x</p>',
        '<p>x</p>',
      ],
      [
        'style http url (tracking)',
        '<td style="background:url(http://evil.test/t.gif)">x</td>',
        '<td>x</td>',
      ],
      [
        'style element with @import',
        '<style>@import url(https://evil.test/x.css);</style><p>a</p>',
        '<p>a</p>',
      ],
      [
        'style element with javascript: url',
        '<style>body{background:url("javascript:alert(1)")}</style>',
        '',
      ],
      [
        'style element with escaped javascript:',
        '<style>body{background:url(\\6a avascript:alert(1))}</style>',
        '',
      ],
      [
        'style element with expression()',
        '<style>p{width:expression(alert(1))}</style>',
        '',
      ],
      [
        'style element closing early',
        '<style>p{}</style><script>alert(1)</script>',
        '<style>p{}</style>',
      ],
    ])('%s', (_name, html, expected) => {
      expect(sanitizeEmailHtml(html)).toBe(expected);
    });
  });

  it('keeps a doctype as <!DOCTYPE html>', () => {
    expect(
      sanitizeEmailHtml(
        '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN"><html><body>x</body></html>',
      ),
    ).toBe('<!DOCTYPE html><html><body>x</body></html>');
    expect(sanitizeEmailHtml('<p>x</p>')).toBe('<p>x</p>');
  });

  it('keeps a realistic responsive RTL template intact', () => {
    const template = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>إعادة تعيين كلمة المرور</title>
<style>
  body { margin: 0; padding: 0; background-color: #f0f2f5; }
  .container { width: 600px; }
  .button { background: #2563eb; color: #ffffff; border-radius: 6px; }
  @media only screen and (max-width: 620px) {
    .container { width: 100% !important; }
    .stack { display: block !important; width: 100% !important; }
  }
  @font-face { font-family: Brand; src: url(https://cdn.example.com/brand.woff2) format("woff2"); }
</style>
</head>
<body bgcolor="#f0f2f5" dir="rtl">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f0f2f5">
<tr>
<td align="center" valign="top">
<table role="presentation" class="container" width="600" cellpadding="24" cellspacing="0" border="0" bgcolor="#ffffff">
<tr>
<td align="right"><img src="https://cdn.example.com/logo.png" alt="Example" width="120" height="40" border="0" style="display:block" /></td>
</tr>
<tr>
<td class="stack" style="font-family:Brand, Arial, sans-serif;font-size:16px;line-height:24px;color:#111827">
<h1 style="font-size:22px;margin:0 0 12px">إعادة تعيين كلمة المرور</h1>
<p>اضغط على الزر لاختيار كلمة مرور جديدة.</p>
<p><a class="button" href="https://id.example.com/realms/acme/reset-password?token=abc&amp;x=1" target="_blank" style="display:inline-block;padding:10px 20px;text-decoration:none">إعادة التعيين</a></p>
<p style="color:#6b7280;font-size:14px">تواصل معنا: <a href="mailto:help@example.com">help@example.com</a></p>
</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>`;
    expect(sanitizeEmailHtml(template)).toBe(template);
  });
});

describe('isSafeEmailCss', () => {
  it.each([
    ['color:#333;font-size:14px', true],
    ['background:url(https://cdn.example.com/x.png)', true],
    ["background:url('cid:bg')", true],
    ['background:url(http://cdn.example.com/x.png)', false],
    ['background:url(/x.png)', false],
    ['background:url(data:image/png;base64,AAAA)', false],
    ['background:url( "javascript:alert(1)" )', false],
    ['background:URL(JavaScript:alert(1))', false],
    ['width:Expression(alert(1))', false],
    ['background-image:image-set("https://e.test/x.png" 1x)', false],
    ['@import "https://e.test/x.css";', false],
    ['@\\69mport "x.css";', false],
    ['x:1; behavior: url(x.htc)', false],
    ['p::before{content:"</style><script>"}', false],
  ])('%s -> %s', (css, safe) => {
    expect(isSafeEmailCss(css)).toBe(safe);
  });
});

describe('built-in email templates', () => {
  const emails = builtInEmails();

  it('finds them', () => {
    expect(emails.length).toBeGreaterThanOrEqual(10);
  });

  // Up to serialization: Handlebars writes `=` as `&#x3D;`, and the
  // sanitizer drops a style attribute's trailing `;`.
  const normalize = (html: string) =>
    html.replaceAll('&#x3D;', '=').replaceAll(';"', '"');

  it.each(emails)('%s is sent unchanged', (_name, html) => {
    expect(normalize(sanitizeEmailHtml(html))).toBe(normalize(html));
  });
});
