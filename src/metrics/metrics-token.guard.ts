import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';
import { loadMetricsToken } from './metrics-token.js';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * METRICS_TOKEN, or null. A token too short has already stopped the server
 * (main.ts); should the guard meet one anyway, the route stays closed.
 */
function configuredToken(): string | null {
  try {
    return loadMetricsToken();
  } catch {
    return null;
  }
}

/**
 * Lets a request through to `GET /metrics` only with
 * `Authorization: Bearer <METRICS_TOKEN>`. Without METRICS_TOKEN the route
 * does not exist (404). The comparison takes the same time whatever the
 * token sent (both sides are hashed first, so even its length does not
 * show).
 */
@Injectable()
export class MetricsTokenGuard implements CanActivate {
  private readonly expected: Buffer | null;

  constructor() {
    const token = configuredToken();
    this.expected = token === null ? null : digest(token);
  }

  canActivate(context: ExecutionContext): boolean {
    if (this.expected === null) throw new NotFoundException();
    const http = context.switchToHttp();
    const header = http.getRequest<Request>().headers?.authorization ?? '';
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
    if (match && timingSafeEqual(digest(match[1]), this.expected)) return true;
    http.getResponse<Response>().setHeader?.('WWW-Authenticate', 'Bearer');
    throw new UnauthorizedException('A valid metrics token is required');
  }
}
