import express, { type RequestHandler } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const ADMIN_UI_ROOT = join(__dirname, '..', '..', 'admin-ui');

const iconPaths = new Set([
  '/favicon.ico',
  '/favicon.svg',
  '/favicon-32x32.png',
  '/apple-touch-icon.png',
]);

// Docker copies Vite's output to dist/admin-ui. A backend-only development
// build can use the same files directly from Vite's public directory.
const iconRoot = existsSync(ADMIN_UI_ROOT)
  ? ADMIN_UI_ROOT
  : join(__dirname, '..', '..', '..', 'admin-ui', 'public');
const serveIcon = express.static(iconRoot, {
  setHeaders(res) {
    // Override the dynamic response defaults for these embeddable images.
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  },
});

export const serveBrandIcons: RequestHandler = (req, res, next) => {
  if (!iconPaths.has(req.path)) return next();
  serveIcon(req, res, next);
};
