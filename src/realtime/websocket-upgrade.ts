import type { IncomingMessage } from 'node:http';

/**
 * Whether a request asks to switch to the WebSocket protocol (RFC 6455
 * §4.1: `Upgrade: websocket`, compared case-insensitively, possibly listed
 * among other protocols).
 */
export function isWebSocketUpgrade(req: IncomingMessage): boolean {
  const upgrade = req.headers.upgrade;
  if (typeof upgrade !== 'string') return false;
  return upgrade
    .split(',')
    .some((protocol) => protocol.trim().toLowerCase() === 'websocket');
}

/**
 * Sends only WebSocket upgrades to a server's `'upgrade'` listeners; every
 * other request carrying an `Upgrade` header is served as an ordinary HTTP
 * request.
 *
 * Without this, Node hands any request with an `Upgrade` header to the
 * `'upgrade'` listeners as soon as one is registered, and they close the
 * connection for anything that is not their WebSocket. The JDK HTTP client
 * (Spring's default since Boot 4) sends `Upgrade: h2c` on every request to an
 * `http://` URL, so a Java application calling the token, UserInfo or JWKS
 * endpoint over plain HTTP got no response at all. A server may ignore an
 * upgrade it does not support and answer in HTTP/1.1 (RFC 9110 §7.8).
 */
export function upgradeOnlyWebSockets(server: object): void {
  (
    server as { shouldUpgradeCallback?: (req: IncomingMessage) => boolean }
  ).shouldUpgradeCallback = isWebSocketUpgrade;
}
