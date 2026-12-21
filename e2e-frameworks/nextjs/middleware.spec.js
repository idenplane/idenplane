import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { clientId, realm } from './setup.js';

// Use the same packed SDK and Next installation that built the quickstart.
const fromApp = createRequire(new URL('../../examples/nextjs-quickstart/package.json', import.meta.url));

test('the Next.js middleware redirects a signed-out browser to sign-in', async ({ page, baseURL }) => {
  const { NextRequest, NextResponse } = fromApp('next/server');
  const { createAuthMiddleware } = fromApp('idenplane-nextjs/middleware');
  const guard = createAuthMiddleware({
    serverUrl: process.env.NEXT_PUBLIC_IDENPLANE_SERVER_URL,
    realm,
    clientId,
    protectedPaths: ['/dashboard'],
    loginPath: `${baseURL}/`,
  });

  // The example uses ProtectedRoute, with no proxy.ts. Serve the middleware's
  // own response on loopback so Chromium follows its redirect to the real app.
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    server.on('request', async (req, res) => {
      try {
        const request = new NextRequest(new URL(req.url, origin), {
          method: req.method,
          headers: req.headers,
        });
        const response = await guard(request, NextResponse);
        res.writeHead(response.status, Object.fromEntries(response.headers)).end();
      } catch (error) {
        console.error('Next.js middleware failed', error);
        res.writeHead(500).end();
      }
    });
    const result = await page.goto(`${origin}/dashboard`);
    const redirect = result.request().redirectedFrom();
    expect(redirect?.url()).toBe(`${origin}/dashboard`);
    expect((await redirect.response()).status()).toBe(307);
    await expect(page).toHaveURL('/?next=%2Fdashboard');
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  } finally {
    server.close();
  }
});
