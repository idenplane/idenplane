import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { SessionEventsGateway } from '../src/realtime/session-events.gateway';

/**
 * Requests that offer an HTTP/2 upgrade over plain HTTP, as the JDK HTTP
 * client does on every `http://` request (Spring Boot 4's default client).
 * The main port also serves the session events WebSocket, so it has an
 * `'upgrade'` listener: such requests used to reach it and lose their
 * connection. Found by the Spring Security interop test (IDENP-74).
 */
describe('Upgrade header on ordinary requests (e2e)', () => {
  let ctx: TestContext;
  let seeded: SeededRealm;
  let port: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    seeded = await ctx.seedTestRealm('e2e-http-upgrade');
    // The same wiring main.ts uses.
    ctx.app.get(SessionEventsGateway).attach(ctx.app.getHttpServer());
    await ctx.app.listen(0, '127.0.0.1');
    port = (ctx.app.getHttpServer().address() as AddressInfo).port;
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  /** One request with the JDK client's h2c upgrade offer. */
  function h2cRequest(
    method: string,
    path: string,
    body?: string,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method,
          path,
          agent: false,
          headers: {
            Connection: 'Upgrade, HTTP2-Settings',
            Upgrade: 'h2c',
            'HTTP2-Settings': 'AAEAAEAAAAIAAAABAAMAAABkAAQBAAAAAAUAAEAA',
            ...(body
              ? {
                  'Content-Type': 'application/x-www-form-urlencoded',
                  'Content-Length': Buffer.byteLength(body),
                }
              : {}),
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (text += chunk));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, body: text }),
          );
        },
      );
      req.on('upgrade', () =>
        reject(new Error('the server switched protocols')),
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  it('answers discovery in HTTP/1.1 instead of dropping the connection', async () => {
    const res = await h2cRequest(
      'GET',
      `/realms/${seeded.realm.name}/.well-known/openid-configuration`,
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toHaveProperty('issuer');
  });

  it('reads the body of a token request that offers h2c', async () => {
    const res = await h2cRequest(
      'POST',
      `/realms/${seeded.realm.name}/protocol/openid-connect/token`,
      'grant_type=urn:example:no-such-grant',
    );
    // The form was read: the answer names the grant it carried. A request whose
    // body was lost would be refused for a missing grant_type instead.
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({
      error: 'unsupported_grant_type',
    });
  });

  it('still hands WebSocket upgrades to the session events gateway', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws/events?realm=${seeded.realm.name}&token=not-a-token`,
      );
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
        res.resume();
        ws.terminate();
      });
      ws.once('open', () => reject(new Error('opened without a valid token')));
      ws.once('error', reject);
    });
    expect(status).toBe(401);
  });
});
