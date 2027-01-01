import { Logger } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { TorExitList } from '@prisma/client';
import { safeGet } from '../security/safe-http-client.js';
import { MAX_BYTES } from './tor-exit-list.js';
import { TorExitListService } from './tor-exit-list.service.js';

jest.mock('../security/safe-http-client.js', () => ({ safeGet: jest.fn() }));
jest.mock('node:fs/promises', () => ({ stat: jest.fn() }));
jest.mock('node:fs', () => ({
  ...jest.requireActual('node:fs'),
  createReadStream: jest.fn(),
}));

const download = jest.mocked(safeGet);
const advance = (minutes: number) =>
  jest.advanceTimersByTimeAsync(minutes * 60_000);
const response = (body: string) => ({ statusCode: 200, body });
const onionoo = (time: string) =>
  JSON.stringify({
    relays_published: time,
    relays: [{ exit_addresses: ['1.1.1.1'] }],
  });

describe('TorExitListService', () => {
  const env = process.env;
  const isLeader = jest.fn();
  const findFirst = jest.fn();
  const upsert = jest.fn();
  const services: TorExitListService[] = [];
  let row: TorExitList | undefined;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2027-01-01T00:00:00Z'),
      doNotFake: ['nextTick'],
    });
    process.env = { ...env };
    delete process.env['TOR_EXIT_LIST_MAX_AGE_HOURS'];
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    isLeader.mockReturnValue(true);
    row = undefined;
    findFirst.mockImplementation(({ where }) =>
      row &&
      row.source === where.source &&
      row.fetchedAt.getTime() !== where.fetchedAt?.not.getTime()
        ? row
        : null,
    );
    upsert.mockImplementation(({ create }) => {
      row = create;
    });
    download.mockResolvedValue(response('8.8.8.8\n2620:7::a'));
  });

  afterEach(() => {
    for (const service of services.splice(0)) service.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.resetAllMocks();
    process.env = env;
  });

  async function start(source = 'tor-project') {
    process.env['TOR_EXIT_LIST'] = source;
    const service = new TorExitListService(
      { torExitList: { findFirst, upsert } } as never,
      { isLeader } as never,
    );
    services.push(service);
    service.onApplicationBootstrap();
    await advance(0);
    return service;
  }

  it.each([
    'none',
    '',
    'relative.txt',
    'ftp://user:password@mirror',
    'https://',
  ])('does no work for "%s"', async (source) => {
    const service = await start(source);
    const off = !source || source === 'none';
    expect(jest.getTimerCount()).toBe(0);
    await advance(90);
    expect(findFirst).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(service.isTorExit('1.1.1.1')).toBeNull();
    expect(service.health().status).toBe(off ? 'pass' : 'warn');
    expect(error).toHaveBeenCalledTimes(off ? 0 : 1);
    expect(JSON.stringify(error.mock.calls)).not.toContain('password');
  });

  it('shares canonical addresses with followers, refreshing only on a new fetch', async () => {
    const leader = await start();
    expect(download).toHaveBeenCalledWith(
      'https://onionoo.torproject.org/details?type=relay&running=true&flag=Exit&fields=exit_addresses,or_addresses,exit_policy_v6_summary',
      {},
      { timeoutMs: 30_000, maxBytes: MAX_BYTES, allowPrivateTargets: false },
    );
    expect(leader.isTorExit('::ffff:8.8.8.8')).toBe(true);
    expect(leader.isTorExit('0:0:0:0:0:ffff:808:808')).toBe(true);
    expect(leader.isTorExit('2620:0007:0:0:0:0:0:000A')).toBe(true);
    expect(leader.isTorExit('1.1.1.1')).toBe(false);
    expect(leader.isTorExit('bad')).toBe(false);
    leader.onModuleDestroy();
    isLeader.mockReturnValue(false);
    const follower = await start();
    expect(follower.isTorExit('8.8.8.8')).toBe(true);
    await advance(65);
    expect(download).toHaveBeenCalledTimes(1);
    expect(follower.health()).toEqual({
      status: 'pass',
      message: expect.stringMatching(/2 addresses.*65 minutes/),
    });
    row = { ...row!, fetchedAt: new Date(), addresses: ['1.1.1.1'] };
    await advance(1);
    expect(follower.isTorExit('1.1.1.1')).toBe(true);
    expect(follower.isTorExit('8.8.8.8')).toBe(false);
  });

  it('ignores another source and stores and logs no URL credentials', async () => {
    (await start()).onModuleDestroy();
    isLeader.mockReturnValue(false);
    const url = 'http://user:secret@mirror/list';
    const service = await start(url);
    expect(service.health()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('missing'),
    });
    expect(service.isTorExit('8.8.8.8')).toBeNull();
    isLeader.mockReturnValue(true);
    download.mockRejectedValueOnce(new Error(url));
    await advance(16);
    expect(download).toHaveBeenLastCalledWith(
      url,
      {},
      expect.objectContaining({ allowPrivateTargets: true }),
    );
    expect(row?.source).toMatch(/^[a-f0-9]{64}$/);
    expect(
      JSON.stringify([
        upsert.mock.calls,
        findFirst.mock.calls,
        warn.mock.calls,
      ]),
    ).not.toContain('secret');
    expect(service.isTorExit('8.8.8.8')).toBe(true);
  });

  it('does not publish a download if leadership changed while it was running', async () => {
    download.mockImplementationOnce(async () => {
      isLeader.mockReturnValue(false);
      return response('1.1.1.1');
    });
    const service = await start();
    expect(upsert).not.toHaveBeenCalled();
    expect(service.isTorExit('1.1.1.1')).toBeNull();
  });

  it('keeps the last download on errors and retries after 15 minutes', async () => {
    const service = await start();
    download
      .mockResolvedValueOnce({ statusCode: 503, body: '1.1.1.1' })
      .mockResolvedValueOnce(response('bad'))
      .mockResolvedValueOnce(response('1.1.1.1'));
    await advance(59);
    expect(download).toHaveBeenCalledTimes(1);
    await advance(15);
    expect(download).toHaveBeenCalledTimes(2);
    expect(service.isTorExit('8.8.8.8')).toBe(true);
    await advance(15);
    expect(download).toHaveBeenCalledTimes(3);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(service.isTorExit('1.1.1.1')).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('uses publication time even for a new download and logs stale and recovered once', async () => {
    process.env['TOR_EXIT_LIST_MAX_AGE_HOURS'] = '2';
    download.mockResolvedValue(response(onionoo('2026-12-31 21:00:00')));
    const service = await start();
    await advance(20);
    expect(service.isTorExit('1.1.1.1')).toBeNull();
    expect(service.health()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('stale'),
    });
    expect(warn).toHaveBeenCalledTimes(1);
    download.mockResolvedValue(response(onionoo('2027-01-01 00:00:00')));
    await advance(12);
    expect(service.isTorExit('1.1.1.1')).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
    isLeader.mockReturnValue(false);
    await advance(88);
    expect(service.isTorExit('1.1.1.1')).toBe(true);
    jest.setSystemTime(Date.now() + 1);
    expect(service.isTorExit('1.1.1.1')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it.each(['1', '169', '3.5', '2h'])(
    'warns once and uses 24 hours for %s',
    async (value) => {
      process.env['TOR_EXIT_LIST_MAX_AGE_HOURS'] = value;
      const service = await start();
      expect(service.health().status).toBe('warn');
      jest.setSystemTime(Date.now() + 24 * 3_600_000);
      expect(service.isTorExit('8.8.8.8')).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      jest.setSystemTime(Date.now() + 1);
      expect(service.isTorExit('8.8.8.8')).toBeNull();
    },
  );

  it('reads a local file only on mtime changes and keeps the previous set on failure', async () => {
    const file = (mtimeMs: number, body: string) => {
      (stat as jest.Mock).mockResolvedValue({
        mtimeMs,
        mtime: new Date(mtimeMs),
        size: body.length,
        isFile: () => true,
      });
      (createReadStream as jest.Mock).mockImplementation(() =>
        Readable.from([Buffer.from(body)]),
      );
    };
    file(Date.now() - 25 * 3_600_000, '8.8.8.8');
    const service = await start('/data/exits');
    expect(service.isTorExit('8.8.8.8')).toBeNull();
    await advance(2);
    expect(createReadStream).toHaveBeenCalledTimes(1);
    file(Date.now(), '8.8.8.8');
    await advance(1);
    expect(service.isTorExit('8.8.8.8')).toBe(true);
    file(Date.now(), '');
    await advance(1);
    expect(service.isTorExit('8.8.8.8')).toBe(true);
    file(Date.now(), onionoo('2026-12-30 23:00:00'));
    await advance(1);
    expect(service.isTorExit('8.8.8.8')).toBe(true);
    file(Date.now(), onionoo('2026-12-31 23:00:00'));
    await advance(1);
    expect(service.isTorExit('1.1.1.1')).toBe(true);
    expect(service.health().message).toContain('66 minutes');
    expect(findFirst).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });
});
