import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { LeaderService } from '../../cache/leader.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { safeGet } from '../security/safe-http-client.js';
import { canonicalAddress, MAX_BYTES, parseExitList } from './tor-exit-list.js';

const ONIONOO =
  'https://onionoo.torproject.org/details?type=relay&running=true&flag=Exit&fields=exit_addresses,or_addresses,exit_policy_v6_summary';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const INVALID_SOURCE =
  'Set TOR_EXIT_LIST to none, tor-project, an HTTP or HTTPS URL, or an absolute file path.';
const INVALID_AGE =
  'Set TOR_EXIT_LIST_MAX_AGE_HOURS to an integer from 2 to 168. Using 24 hours.';

function sourceSetting() {
  const source = process.env['TOR_EXIT_LIST']?.trim();
  if (!source || source === 'none') return { kind: 'off' } as const;
  if (isAbsolute(source)) return { kind: 'file', path: source } as const;
  const mirror = source !== 'tor-project';
  if (mirror && (!/^https?:\/\//i.test(source) || !URL.canParse(source))) {
    return { kind: 'invalid' } as const;
  }
  return {
    kind: 'remote',
    url: mirror ? source : ONIONOO,
    mirror,
    hash: createHash('sha256').update(source).digest('hex'),
  } as const;
}

@Injectable()
export class TorExitListService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(TorExitListService.name);
  private readonly source = sourceSetting();
  private readonly maxAge: number;
  private readonly invalidAge: boolean;
  private list?: ReturnType<typeof parseExitList>;
  private fetchedAt?: Date;
  private mtimeMs?: number;
  private retryAt = 0;
  private timer?: NodeJS.Timeout;
  private refreshing = false;
  private failed = false;
  private stale = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly leader: LeaderService,
  ) {
    const hours = process.env['TOR_EXIT_LIST_MAX_AGE_HOURS']?.trim() ?? '24';
    this.invalidAge =
      !/^\d+$/.test(hours) || Number(hours) < 2 || Number(hours) > 168;
    this.maxAge = (this.invalidAge ? 24 : Number(hours)) * HOUR;
    if (this.invalidAge) this.logger.warn(INVALID_AGE);
    if (this.source.kind === 'invalid') this.logger.error(INVALID_SOURCE);
  }

  onApplicationBootstrap(): void {
    if (this.source.kind === 'off' || this.source.kind === 'invalid') return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), MINUTE);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  isTorExit(ip: string): boolean | null {
    if (!this.list || this.isStale()) return null;
    const address = canonicalAddress(ip);
    return address !== null && this.list.addresses.has(address);
  }

  health(): { status: 'pass' | 'warn'; message: string } {
    if (this.source.kind === 'invalid')
      return { status: 'warn', message: INVALID_SOURCE };
    if (this.source.kind === 'off')
      return { status: 'pass', message: 'Tor exit list not configured' };
    if (this.invalidAge) return { status: 'warn', message: INVALID_AGE };
    if (!this.list || this.isStale()) {
      const state = this.list ? 'stale' : 'missing';
      return {
        status: 'warn',
        message: `Tor exit list is ${state}. Check that TOR_EXIT_LIST is reachable and up to date.`,
      };
    }
    const minutes = Math.max(
      0,
      Math.floor((Date.now() - this.list.publishedAt.getTime()) / MINUTE),
    );
    return {
      status: 'pass',
      message: `Tor exit list has ${this.list.addresses.size} addresses, age ${minutes} minutes`,
    };
  }

  private isStale(): boolean {
    const stale =
      !!this.list && Date.now() - this.list.publishedAt.getTime() > this.maxAge;
    if (stale !== this.stale) {
      this.stale = stale;
      if (stale)
        this.logger.warn(
          'Tor exit list is stale. Tor detection is unavailable.',
        );
      else this.logger.log('Tor exit list is current again.');
    }
    return stale;
  }

  private async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      if (this.source.kind === 'file') await this.readFile(this.source.path);
      else await this.syncRemote();
      if (this.retryAt === 0) this.failed = false;
    } catch {
      // Errors from the HTTP client can include credentials in the URL.
      if (!this.failed && !this.isStale())
        this.logger.warn(
          'Could not refresh the Tor exit list. Check TOR_EXIT_LIST and the list format.',
        );
      this.failed = true;
    } finally {
      this.refreshing = false;
      this.isStale();
    }
  }

  private async readFile(path: string): Promise<void> {
    const info = await stat(path);
    if (info.mtimeMs === this.mtimeMs) return;
    if (!info.isFile() || info.size > MAX_BYTES)
      throw new Error('Invalid Tor exit list file');
    // Bound the read even if the file grows after stat. The end is inclusive.
    const data = await buffer(createReadStream(path, { end: MAX_BYTES }));
    const list = parseExitList(data.toString(), info.mtime);
    this.mtimeMs = info.mtimeMs;
    // A stale replacement must not displace a still usable file.
    if (!this.list || Date.now() - list.publishedAt.getTime() <= this.maxAge) {
      this.list = list;
    }
  }

  private async syncRemote(): Promise<void> {
    const source = this.source;
    if (source.kind !== 'remote') return;
    // Avoid transferring the address array when the row has not changed.
    const row = await this.prisma.torExitList.findFirst({
      where: {
        id: 1,
        source: source.hash,
        fetchedAt: this.fetchedAt && { not: this.fetchedAt },
      },
    });
    if (row) {
      this.list = {
        addresses: new Set(row.addresses),
        publishedAt: row.publishedAt,
      };
      this.fetchedAt = row.fetchedAt;
      this.retryAt = 0;
    }
    if (!this.leader.isLeader() || Date.now() < this.retryAt) return;
    if (this.fetchedAt && Date.now() - this.fetchedAt.getTime() < HOUR) return;

    this.retryAt = Date.now() + 15 * MINUTE;
    const response = await safeGet(
      source.url,
      {},
      {
        timeoutMs: 30_000,
        maxBytes: MAX_BYTES,
        allowPrivateTargets: source.mirror,
      },
    );
    // The advisory lock can be lost during the download.
    if (!this.leader.isLeader()) {
      this.retryAt = 0;
      return;
    }
    if (response.statusCode !== 200)
      throw new Error('Tor exit list download failed');
    const fetchedAt = new Date();
    const list = parseExitList(response.body, fetchedAt);
    if (fetchedAt.getTime() - list.publishedAt.getTime() > this.maxAge) {
      if (!this.list) this.list = list;
      throw new Error('Stale Tor exit list');
    }
    const data = {
      source: source.hash,
      addresses: [...list.addresses],
      publishedAt: list.publishedAt,
      fetchedAt,
    };
    await this.prisma.torExitList.upsert({
      where: { id: 1 },
      create: { id: 1, ...data },
      update: data,
      select: { id: true },
    });
    this.list = list;
    this.fetchedAt = fetchedAt;
    this.retryAt = 0;
  }
}
