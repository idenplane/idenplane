import { HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';

const HTML = 'text/html; charset=utf-8';

/**
 * A person opening an address in a browser. Browsers mark that request with
 * Sec-Fetch-Mode: navigate and prefer HTML. Scripts, health checks, SDKs and
 * API tools send neither, and keep the JSON answer they had before.
 */
export function isBrowserNavigation(req: Request): boolean {
  return (
    req.headers['sec-fetch-mode'] === 'navigate' &&
    /(?:^|,)\s*text\/html\s*(?:[;,]|$)/i.test(req.headers.accept ?? '') &&
    req.accepts('application/json; charset=utf-8', HTML) === HTML
  );
}

const copy = {
  en: {
    title: 'Page not found',
    detail:
      'Check the address or return to the application that sent you here.',
    link: 'Open the admin console',
  },
  ar: {
    title: 'الصفحة غير موجودة',
    detail: 'تحقّق من العنوان أو ارجع إلى التطبيق الذي أحالك إلى هنا.',
    link: 'فتح لوحة الإدارة',
  },
};

/** No realm or theme is known here. Only fixed text goes into the page. */
export function sendNotFoundPage(
  req: Request,
  res: Response,
  showConsole: boolean,
): void {
  const lang = req.acceptsLanguages('en', 'ar') === 'ar' ? 'ar' : 'en';
  const { title, detail, link } = copy[lang];
  res.vary('Accept-Language');
  res.setHeader('Content-Language', lang);
  res.setHeader('Cache-Control', 'no-store');
  res.status(HttpStatus.NOT_FOUND).type('html').send(`<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · Idenplane</title>
  <style>
    :root { color-scheme: light dark; --bg: #f0f2f5; --card: #fff; --text: #1a1a2e; --muted: #4b5563; --accent: #2563eb }
    @media (prefers-color-scheme: dark) {
      :root { --bg: #0c0a1a; --card: #1a1929; --text: #e2e8f0; --muted: #b3bfd1; --accent: #67e8f9 }
    }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--text); font: 1rem/1.6 system-ui, sans-serif }
    main { max-width: 23rem; margin: 1rem; padding: 2.5rem 1.5rem; border-radius: 8px; background: var(--card); text-align: center; box-shadow: 0 2px 8px #0002 }
    strong { display: flex; align-items: center; justify-content: center; gap: .5rem; font-size: 1.25rem }
    span { display: block; margin-top: 1.5rem; color: var(--accent); font: 700 3rem/1 system-ui, sans-serif }
    h1 { font-size: 1.5rem; margin: .5rem 0 }
    p { color: var(--muted); margin: 0 }
    a { display: inline-block; margin-top: 1.5rem; color: var(--accent); font-weight: 600; text-underline-offset: .2em }
  </style>
</head>
<body>
  <main>
    <strong dir="ltr">
      <svg aria-hidden="true" width="32" height="32" viewBox="0 0 256 256">
        <rect width="256" height="256" rx="36" fill="#0a0a0a"/>
        <path d="M88 72H64V184H88 M168 72H192V184H168" stroke="white" stroke-width="14" stroke-linecap="square" fill="none"/>
        <rect x="100" y="120" width="56" height="16" rx="3" fill="#10b981"/>
      </svg>
      Idenplane
    </strong>
    <span>404</span>
    <h1>${title}</h1>
    <p>${detail}</p>
    ${showConsole ? `<a href="/console/">${link}</a>` : ''}
  </main>
</body>
</html>`);
}
