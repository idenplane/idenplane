import type { LoggerService } from '@nestjs/common';
import type { RequestHandler } from 'express';

export function warnIfInsecureBaseUrl(
  baseUrl: string | undefined,
  logger: Pick<LoggerService, 'warn'>,
): void {
  if (!baseUrl) return;
  const url = URL.parse(baseUrl);
  if (
    url?.protocol === 'http:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    !url.hostname.endsWith('.localhost')
  ) {
    logger.warn(
      '[SECURITY] BASE_URL uses plain HTTP. Browsers will not keep sign-in cookies. ' +
        'TLS is required for sign-in. Serve Idenplane over HTTPS and set BASE_URL to the public HTTPS URL.',
      'Startup',
    );
  }
}

export function warnOnUntrustedForwardedFor(
  logger: Pick<LoggerService, 'warn'>,
): RequestHandler {
  let warned = false;
  return (req, _res, next) => {
    if (!warned && req.headers['x-forwarded-for'] !== undefined) {
      warned = true;
      logger.warn(
        'X-Forwarded-For received while TRUSTED_PROXIES is unset. Forwarded client addresses are not trusted. ' +
          'Set TRUSTED_PROXIES to the IP addresses or CIDRs of your reverse proxies.',
        'Startup',
      );
    }
    next();
  };
}
