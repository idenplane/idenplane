jest.mock('../common/security/safe-http-client.js', () => {
  class SsrfBlockedError extends Error {}
  return { safePost: jest.fn(), resolveSafeHost: jest.fn(), SsrfBlockedError };
});
const mockSend = jest.fn(
  (_buf: Buffer, _port: number, _host: string, cb: (e: Error | null) => void) =>
    cb(null),
);
const mockCreateSocket = jest.fn(() => ({ send: mockSend, close: jest.fn() }));
jest.mock('node:dgram', () => ({
  createSocket: (...a: unknown[]) => (mockCreateSocket as any)(...a),
}));

import { NotFoundException } from '@nestjs/common';
import { AuditStreamsService } from './audit-streams.service.js';
import {
  resolveSafeHost,
  safePost,
  SsrfBlockedError,
} from '../common/security/safe-http-client.js';

const mockSafePost = safePost as unknown as jest.Mock;
const mockResolveSafeHost = resolveSafeHost as unknown as jest.Mock;
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

const realm = { id: 'realm-1', name: 'test' } as Realm;

const baseStream = {
  id: 'stream-1',
  realmId: 'realm-1',
  name: 'My HTTP Stream',
  streamType: 'http',
  enabled: true,
  url: 'https://logs.example.com/ingest',
  httpHeaders: null,
  syslogHost: null,
  syslogPort: null,
  syslogProtocol: 'udp',
  syslogFacility: 16,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('AuditStreamsService', () => {
  let service: AuditStreamsService;
  let prisma: MockPrismaService;

  beforeEach(() => {
    prisma = createMockPrismaService();
    service = new AuditStreamsService(prisma as any);
  });

  // ─── create ───────────────────────────────────────────

  describe('create', () => {
    it('should create an HTTP stream', async () => {
      prisma.auditLogStream.create.mockResolvedValue(baseStream);

      const result = await service.create(realm, {
        name: 'My HTTP Stream',
        streamType: 'http',
        url: 'https://logs.example.com/ingest',
      });

      expect(prisma.auditLogStream.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          name: 'My HTTP Stream',
          streamType: 'http',
          url: 'https://logs.example.com/ingest',
        }),
      });
      expect(result).toEqual(baseStream);
    });

    it('should create a syslog stream with defaults', async () => {
      const syslogStream = {
        ...baseStream,
        streamType: 'syslog',
        url: null,
        syslogHost: 'syslog.corp.com',
        syslogPort: 514,
      };
      prisma.auditLogStream.create.mockResolvedValue(syslogStream);

      await service.create(realm, {
        name: 'Syslog',
        streamType: 'syslog',
        syslogHost: 'syslog.corp.com',
        syslogPort: 514,
      });

      expect(prisma.auditLogStream.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          syslogHost: 'syslog.corp.com',
          syslogPort: 514,
          syslogProtocol: 'udp',
          syslogFacility: 16,
        }),
      });
    });
  });

  // ─── findAll ──────────────────────────────────────────

  describe('findAll', () => {
    it('should return all streams for the realm', async () => {
      prisma.auditLogStream.findMany.mockResolvedValue([baseStream]);

      const result = await service.findAll(realm);

      expect(prisma.auditLogStream.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: { createdAt: 'asc' },
      });
      expect(result).toEqual([baseStream]);
    });
  });

  // ─── findOne ──────────────────────────────────────────

  describe('findOne', () => {
    it('should return a stream when found', async () => {
      prisma.auditLogStream.findFirst.mockResolvedValue(baseStream);

      const result = await service.findOne(realm, 'stream-1');

      expect(prisma.auditLogStream.findFirst).toHaveBeenCalledWith({
        where: { id: 'stream-1', realmId: 'realm-1' },
      });
      expect(result).toEqual(baseStream);
    });

    it('should throw NotFoundException when stream not found', async () => {
      prisma.auditLogStream.findFirst.mockResolvedValue(null);

      await expect(service.findOne(realm, 'missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── update ───────────────────────────────────────────

  describe('update', () => {
    it('should update stream fields', async () => {
      prisma.auditLogStream.findFirst.mockResolvedValue(baseStream);
      const updated = { ...baseStream, enabled: false };
      prisma.auditLogStream.update.mockResolvedValue(updated);

      const result = await service.update(realm, 'stream-1', {
        enabled: false,
      });

      expect(prisma.auditLogStream.update).toHaveBeenCalledWith({
        where: { id: 'stream-1' },
        data: expect.objectContaining({ enabled: false }),
      });
      expect(result).toEqual(updated);
    });

    it('should throw NotFoundException when updating a non-existent stream', async () => {
      prisma.auditLogStream.findFirst.mockResolvedValue(null);

      await expect(
        service.update(realm, 'missing-id', { enabled: false }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── remove ───────────────────────────────────────────

  describe('remove', () => {
    it('should delete the stream', async () => {
      prisma.auditLogStream.findFirst.mockResolvedValue(baseStream);
      prisma.auditLogStream.delete.mockResolvedValue(baseStream);

      await service.remove(realm, 'stream-1');

      expect(prisma.auditLogStream.delete).toHaveBeenCalledWith({
        where: { id: 'stream-1' },
      });
    });

    it('should throw NotFoundException when deleting a non-existent stream', async () => {
      prisma.auditLogStream.findFirst.mockResolvedValue(null);

      await expect(service.remove(realm, 'missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── dispatchToStreams ────────────────────────────────

  describe('dispatchToStreams', () => {
    it('should not throw when no streams are configured', async () => {
      prisma.auditLogStream.findMany.mockResolvedValue([]);

      // dispatchToStreams is fire-and-forget; we call doDispatch-equivalent directly
      // via the internal async path exposed through a brief wait
      service.dispatchToStreams('realm-1', 'user.login', { userId: 'u1' });

      // Allow setImmediate to run
      await new Promise((r) => setImmediate(r));

      expect(prisma.auditLogStream.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', enabled: true },
      });
    });

    it('delivers http-type streams through the SSRF-safe client, never following a redirect', async () => {
      prisma.auditLogStream.findMany.mockResolvedValue([
        { ...baseStream, streamType: 'http', url: 'https://logs.example.com' },
      ]);
      mockSafePost.mockReset().mockResolvedValue({ statusCode: 200, body: '' });

      service.dispatchToStreams('realm-1', 'user.login', { userId: 'u1' });
      await new Promise((r) => setImmediate(r));
      // Give async delivery a chance to complete
      await new Promise((r) => setTimeout(r, 10));

      expect(mockSafePost).toHaveBeenCalledWith(
        'https://logs.example.com',
        expect.any(String),
        expect.objectContaining({ 'Content-Type': 'application/json' }),
        expect.objectContaining({ followRedirects: false }),
      );
    });

    it('logs and swallows a delivery the SSRF policy refuses', async () => {
      prisma.auditLogStream.findMany.mockResolvedValue([
        {
          ...baseStream,
          streamType: 'http',
          url: 'http://169.254.169.254/latest',
        },
      ]);
      mockSafePost
        .mockReset()
        .mockRejectedValue(
          new Error(
            'Delivery blocked: target address is not publicly routable',
          ),
        );
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);

      service.dispatchToStreams('realm-1', 'user.login', { userId: 'u1' });
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setTimeout(r, 10));

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('not publicly routable'),
      );
    });

    describe('syslog streams', () => {
      const syslogStream = (overrides: Record<string, unknown> = {}) => ({
        ...baseStream,
        streamType: 'syslog',
        url: null,
        syslogHost: 'syslog.corp.example.com',
        syslogPort: 5514,
        syslogProtocol: 'udp',
        ...overrides,
      });
      const flush = async () => {
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setTimeout(r, 10));
      };
      beforeEach(() => {
        mockResolveSafeHost.mockReset();
        mockSend.mockClear();
        mockCreateSocket.mockClear();
      });

      it('sends to the address the host policy validated, not the name', async () => {
        prisma.auditLogStream.findMany.mockResolvedValue([syslogStream()]);
        mockResolveSafeHost.mockResolvedValue({
          address: '203.0.114.20',
          family: 4,
        });

        service.dispatchToStreams('realm-1', 'user.login', { userId: 'u1' });
        await flush();

        expect(mockResolveSafeHost).toHaveBeenCalledWith(
          'syslog.corp.example.com',
        );
        expect(mockCreateSocket).toHaveBeenCalledWith('udp4');
        expect(mockSend).toHaveBeenCalledWith(
          expect.any(Buffer),
          5514,
          '203.0.114.20',
          expect.any(Function),
        );
      });

      it('uses an IPv6 socket for an IPv6 address', async () => {
        prisma.auditLogStream.findMany.mockResolvedValue([syslogStream()]);
        mockResolveSafeHost.mockResolvedValue({
          address: '2001:4860::8888',
          family: 6,
        });

        service.dispatchToStreams('realm-1', 'user.login', { userId: 'u1' });
        await flush();

        expect(mockCreateSocket).toHaveBeenCalledWith('udp6');
      });

      it('sends nothing to a host the policy refuses, and says so', async () => {
        prisma.auditLogStream.findMany.mockResolvedValue([
          syslogStream({ syslogHost: '169.254.169.254' }),
        ]);
        mockResolveSafeHost.mockRejectedValue(new SsrfBlockedError('blocked'));
        const warn = jest
          .spyOn((service as any).logger, 'warn')
          .mockImplementation(() => undefined);

        service.dispatchToStreams('realm-1', 'user.login', { userId: 'u1' });
        await flush();

        expect(mockCreateSocket).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('its host is not an allowed address'),
        );
      });

      it('sends nothing when the stream has no host (no localhost fallback)', async () => {
        prisma.auditLogStream.findMany.mockResolvedValue([
          syslogStream({ syslogHost: null }),
        ]);
        const warn = jest
          .spyOn((service as any).logger, 'warn')
          .mockImplementation(() => undefined);

        service.dispatchToStreams('realm-1', 'user.login', { userId: 'u1' });
        await flush();

        expect(mockResolveSafeHost).not.toHaveBeenCalled();
        expect(mockCreateSocket).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('has no host'),
        );
      });
    });
  });
});
