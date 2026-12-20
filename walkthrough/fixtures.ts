import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, type APIRequestContext, type BrowserContext, type Page, type Response } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

export const themes = ['idenplane', 'midnight'] as const;
export type Theme = typeof themes[number];
export { password } from './sign-in';
export const suffix = () => randomBytes(5).toString('hex');

export interface Client {
  id: string;
  clientId: string;
  clientSecret?: string;
}
export interface Install {
  origin: string;
  realms: Record<Theme, { name: string; confidential: Client; publicClient: Client; mfaClient: Client }>;
  adminTotp: string;
  adminCode: string;
  adminCookie: Awaited<ReturnType<BrowserContext['cookies']>>[number];
}
export function install(): Install {
  if (!process.env.WALKTHROUGH_SETUP) throw new Error('The fresh install setup did not finish');
  return JSON.parse(process.env.WALKTHROUGH_SETUP) as Install;
}

export function credential(name: string): string {
  const value = process.env[name] ?? loadCredential(name);
  if (!value) throw new Error(`Set ${name} from the generated root .env file`);
  return value;
}

let loadedEnvironment = false;
function loadCredential(name: string) {
  if (!loadedEnvironment) {
    process.loadEnvFile(resolve(__dirname, '../.env'));
    loadedEnvironment = true;
  }
  return process.env[name];
}

export async function admin<T>(
  request: APIRequestContext,
  method: 'POST' | 'PUT' | 'PATCH',
  path: string,
  data: Record<string, unknown>,
): Promise<T> {
  const response = await request.fetch(path, {
    method, data, headers: { 'x-admin-api-key': credential('ADMIN_API_KEY') },
  });
  expect(response.ok(), `The administrator can save the setup at ${path} (HTTP ${response.status()})`).toBe(true);
  return await response.json() as T;
}

export async function consoleMutation(
  page: Page,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  click: () => Promise<void>,
) {
  const [response] = await Promise.all([
    page.waitForResponse((res) => new URL(res.url()).pathname === path && res.request().method() === method),
    click(),
  ]);
  expect(response.ok(), `The console accepts the changes at ${path} (HTTP ${response.status()})`).toBe(true);
  return response;
}

export function totp(secret: string) {
  return new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 });
}

export async function freshCode(otp: TOTP, previous?: string) {
  // Give the browser and server time to submit, and avoid replay of a used code.
  await expect.poll(() => Date.now() % 30_000 < 27_000 && otp.generate() !== previous, {
    timeout: 35_000,
    intervals: [250, 500, 1000],
    message: 'The authenticator shows a fresh code with time to enter it',
  }).toBe(true);
  return otp.generate();
}

export async function signInAdmin(page: Page, enrolledSecret?: string, previousCode?: string) {
  await page.goto('/console/login');
  await page.getByLabel('Username', { exact: true }).fill(credential('ADMIN_USER'));
  await page.getByLabel('Password', { exact: true }).fill(credential('ADMIN_PASSWORD'));
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  if (enrolledSecret) {
    await page.getByLabel('Authenticator code', { exact: true }).fill(await freshCode(totp(enrolledSecret), previousCode));
    await page.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(page, 'The administrator reaches the console dashboard').toHaveURL(/\/console\/?$/);
    return { secret: enrolledSecret, code: previousCode ?? '' };
  }
  await page.getByRole('button', { name: 'Set up an authenticator app', exact: true }).click();
  const secret = (await page.getByTestId('totp-secret').innerText()).replace(/\s/g, '');
  const code = await freshCode(totp(secret));
  await page.getByLabel('Code from the app', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  await page.getByRole('button', { name: 'I have saved them', exact: true }).click();
  await page.getByRole('link', { name: 'Back to the console', exact: true }).click();
  await expect(page, 'The first administrator reaches the console after saving recovery codes').toHaveURL(/\/console\/?$/);
  return { secret, code };
}

export async function callbackListener() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (!['/callback', '/signed-out'].includes(url.pathname)) {
      response.writeHead(404).end();
      return;
    }
    // Return POST fields in the document so the test proves the browser posted
    // them to the listener. For query and fragment the browser reads its URL.
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(`${request.method}\n${Buffer.concat(chunks).toString()}`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())),
  };
}

export interface AuthRequest {
  realm: string;
  redirect: string;
  state: string;
  verifier: string;
  params: URLSearchParams;
}
export function authRequest(realm: string, client: Client, redirect: string, mode = 'query'): AuthRequest {
  const verifier = randomBytes(32).toString('base64url');
  const state = suffix();
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    response_mode: mode,
    scope: 'openid profile email',
    state,
    nonce: suffix(),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'login',
  });
  return { realm, redirect, state, verifier, params };
}

export function html(response: Response | null, screen: string) {
  expect(response?.headers()['content-type'], `The browser receives an HTML document for ${screen}`).toMatch(/^text\/html\b/);
}
