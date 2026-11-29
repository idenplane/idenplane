import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { auditStreamSecrets } from './audit-stream-secrets.js';
import {
  CreateAuditStreamDto,
  UpdateAuditStreamDto,
} from './dto/audit-stream.dto.js';
import * as dgram from 'node:dgram';
import * as net from 'node:net';
import {
  resolveSafeHost,
  safePost,
  SsrfBlockedError,
} from '../common/security/safe-http-client.js';

@Injectable()
export class AuditStreamsService {
  private readonly logger = new Logger(AuditStreamsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  // ─── CRUD ──────────────────────────────────────────────

  async create(realm: Realm, dto: CreateAuditStreamDto) {
    return this.prisma.auditLogStream.create({
      data: {
        realmId: realm.id,
        name: dto.name,
        streamType: dto.streamType,
        enabled: dto.enabled ?? true,
        url: dto.url,
        httpHeaders: auditStreamSecrets.forWrite(this.crypto, dto.httpHeaders),
        syslogHost: dto.syslogHost,
        syslogPort: dto.syslogPort,
        syslogProtocol: dto.syslogProtocol ?? 'udp',
        syslogFacility: dto.syslogFacility ?? 16,
      },
    });
  }

  async findAll(realm: Realm) {
    return this.prisma.auditLogStream.findMany({
      where: { realmId: realm.id },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findOne(realm: Realm, id: string) {
    const stream = await this.prisma.auditLogStream.findFirst({
      where: { id, realmId: realm.id },
    });
    if (!stream) {
      throw new NotFoundException(`Audit log stream '${id}' not found`);
    }
    return stream;
  }

  async update(realm: Realm, id: string, dto: UpdateAuditStreamDto) {
    const stored = await this.findOne(realm, id);
    return this.prisma.auditLogStream.update({
      where: { id },
      data: {
        name: dto.name,
        enabled: dto.enabled,
        url: dto.url,
        // The headers sent replace the stored ones; a value sent back as the
        // placeholder keeps the stored value of that header.
        httpHeaders: auditStreamSecrets.forWrite(
          this.crypto,
          dto.httpHeaders,
          stored.httpHeaders,
        ),
        syslogHost: dto.syslogHost,
        syslogPort: dto.syslogPort,
        syslogProtocol: dto.syslogProtocol,
        syslogFacility: dto.syslogFacility,
      },
    });
  }

  async remove(realm: Realm, id: string) {
    await this.findOne(realm, id);
    await this.prisma.auditLogStream.delete({ where: { id } });
  }

  // ─── Dispatch ──────────────────────────────────────────

  /**
   * Dispatch an event to all enabled streams for this realm.
   * Non-blocking; errors are logged and swallowed.
   */
  dispatchToStreams(
    realmId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): void {
    setImmediate(() => {
      this.doDispatch(realmId, eventType, payload).catch((err) => {
        this.logger.warn(
          `Stream dispatch error for realm=${realmId}: ${(err as Error).message}`,
        );
      });
    });
  }

  private async doDispatch(
    realmId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const streams = await this.prisma.auditLogStream.findMany({
      where: { realmId, enabled: true },
    });

    if (streams.length === 0) return;

    const message = JSON.stringify({
      eventType,
      timestamp: new Date().toISOString(),
      realmId,
      ...payload,
    });

    await Promise.allSettled(
      streams.map((stream) => {
        if (stream.streamType === 'http') {
          return this.deliverHttp(stream, message);
        }
        if (stream.streamType === 'syslog') {
          return this.deliverSyslog(stream, message);
        }
        return Promise.resolve();
      }),
    );
  }

  // ─── HTTP delivery ────────────────────────────────────

  private async deliverHttp(
    stream: {
      id: string;
      url: string | null;
      httpHeaders: unknown;
    },
    body: string,
  ): Promise<void> {
    if (!stream.url) {
      this.logger.warn(`HTTP stream ${stream.id} has no URL configured`);
      return;
    }

    const extraHeaders = auditStreamSecrets.headers(this.crypto, stream);

    try {
      // The URL is set by a realm admin: the SSRF-safe client refuses private
      // and metadata addresses (unless WEBHOOK_ALLOW_PRIVATE_TARGETS=true) and
      // pins the validated address. Audit records go to the configured URL
      // only, never to wherever a redirect points (ASVS 5.0 V15.3.2).
      await safePost(
        stream.url,
        body,
        {
          'Content-Type': 'application/json',
          'User-Agent': 'Idenplane-AuditStream/1.0',
          ...extraHeaders,
        },
        { timeoutMs: 10_000, followRedirects: false },
      );
    } catch (err) {
      this.logger.warn(
        `HTTP stream ${stream.id} delivery failed: ${(err as Error).message}`,
      );
    }
  }

  // ─── Syslog delivery ──────────────────────────────────

  /**
   * Sends a syslog-formatted message (RFC 3164 / BSD-style) over UDP or TCP.
   * Priority = facility * 8 + severity (6 = informational).
   */
  private deliverSyslog(
    stream: {
      id: string;
      syslogHost: string | null;
      syslogPort: number | null;
      syslogProtocol: string;
      syslogFacility: number;
    },
    message: string,
  ): Promise<void> {
    const port = stream.syslogPort ?? 514;
    const facility = stream.syslogFacility ?? 16;
    const severity = 6; // informational
    const priority = facility * 8 + severity;

    const ts = new Date().toLocaleString('en-US', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    const packet = `<${priority}>${ts} idenplane audit: ${message}`;
    const buf = Buffer.from(packet, 'utf8');

    return this.sendSyslog(stream, port, buf);
  }

  /**
   * The host is set by a realm admin, so it gets the same outbound-address
   * policy as HTTP streams and webhooks (`resolveSafeHost`): public
   * addresses only unless WEBHOOK_ALLOW_PRIVATE_TARGETS=true, never
   * link-local or cloud-metadata ones. The packet goes to the validated
   * address itself, so a DNS change between the check and the send cannot
   * redirect it.
   */
  private async sendSyslog(
    stream: { id: string; syslogHost: string | null; syslogProtocol: string },
    port: number,
    buf: Buffer,
  ): Promise<void> {
    if (!stream.syslogHost) {
      this.logger.warn(`Syslog stream ${stream.id} has no host; nothing sent`);
      return;
    }
    let target: { address: string; family: 4 | 6 };
    try {
      target = await resolveSafeHost(stream.syslogHost);
    } catch (err) {
      this.logger.warn(
        err instanceof SsrfBlockedError
          ? `Syslog stream ${stream.id} blocked: its host is not an allowed address`
          : `Syslog stream ${stream.id} delivery failed: ${(err as Error).message}`,
      );
      return;
    }
    if (stream.syslogProtocol === 'tcp') {
      return this.deliverSyslogTcp(stream.id, target.address, port, buf);
    }
    return this.deliverSyslogUdp(
      stream.id,
      target.address,
      target.family,
      port,
      buf,
    );
  }

  private deliverSyslogUdp(
    streamId: string,
    host: string,
    family: 4 | 6,
    port: number,
    buf: Buffer,
  ): Promise<void> {
    return new Promise((resolve) => {
      const client = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
      client.send(buf, port, host, (err) => {
        client.close();
        if (err) {
          this.logger.warn(
            `Syslog UDP stream ${streamId} delivery failed: ${err.message}`,
          );
        }
        resolve();
      });
    });
  }

  private deliverSyslogTcp(
    streamId: string,
    host: string,
    port: number,
    buf: Buffer,
  ): Promise<void> {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      const timer = setTimeout(() => {
        socket.destroy();
        this.logger.warn(`Syslog TCP stream ${streamId} timed out`);
        resolve();
      }, 5_000);

      socket.connect(port, host, () => {
        socket.write(buf, () => {
          clearTimeout(timer);
          socket.destroy();
          resolve();
        });
      });

      socket.on('error', (err) => {
        clearTimeout(timer);
        this.logger.warn(
          `Syslog TCP stream ${streamId} delivery failed: ${err.message}`,
        );
        resolve();
      });
    });
  }
}
