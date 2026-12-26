import { ForbiddenException, Injectable } from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';
import { serverText } from '../../theme/server-messages.js';

export class HostedCsrfException extends ForbiddenException {
  constructor(
    readonly retryUrl: string,
    readonly cookieName: string,
    readonly cookiePath: string,
  ) {
    super('Invalid or missing CSRF token');
  }
}

/** Double-submit CSRF protection for realm-scoped hosted forms. */
@Injectable()
export class CsrfService {
  generateToken(): string {
    return randomBytes(32).toString('hex');
  }

  cookieName(realmName: string): string {
    return `XSRF-TOKEN-${realmName}`;
  }

  private isToken(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  }

  formToken(realmName: string, req: Request, res: Response): string {
    const name = this.cookieName(realmName);
    const cookie: unknown = req.cookies?.[name];
    if (this.isToken(cookie)) return cookie;

    return this.refreshFormToken(realmName, req, res);
  }

  refreshFormToken(realmName: string, req: Request, res: Response): string {
    const name = this.cookieName(realmName);
    const token = this.generateToken();
    (req.cookies ??= {})[name] = token;
    res.cookie(name, token, {
      httpOnly: true,
      secure: true,
      // A top-level GET from an application or email must keep the same token.
      sameSite: 'lax',
      path: `/realms/${realmName}`,
    });
    return token;
  }

  validate(bodyToken: unknown, cookieToken: unknown): boolean {
    return (
      this.isToken(bodyToken) &&
      this.isToken(cookieToken) &&
      timingSafeEqual(Buffer.from(bodyToken), Buffer.from(cookieToken))
    );
  }

  assertValid(
    realmName: string,
    body: object | undefined,
    req: Request,
    retry?: string,
    fields: Record<string, string> = {},
  ): void {
    const name = this.cookieName(realmName);
    if (
      this.validate(
        (body as Record<string, unknown> | undefined)?.['_csrf'],
        req.cookies?.[name],
      )
    )
      return;

    const mediaType = req.headers?.['content-type']
      ?.split(';')[0]
      .trim()
      .toLowerCase();
    if (
      retry !== undefined &&
      (mediaType === 'application/x-www-form-urlencoded' ||
        mediaType === 'multipart/form-data')
    ) {
      const path = `/realms/${realmName}`;
      const params = new URLSearchParams(fields);
      params.set('error', serverText('msgFormExpired'));
      // The retry clears the cookie even when it was present but stale.
      // Express resolves the protocol using the configured trusted proxies.
      if (
        retry === '/login' &&
        req.protocol === 'http' &&
        req.cookies?.[name] === undefined
      ) {
        params.set('missing_cookie', '1');
      }
      throw new HostedCsrfException(`${path}${retry}?${params}`, name, path);
    }
    throw new ForbiddenException('Invalid or missing CSRF token');
  }
}
