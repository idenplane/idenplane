import {
  ConflictException,
  type INestApplicationContext,
} from '@nestjs/common';
import {
  REENCRYPT_USAGE,
  parseReencryptArgs,
  runReencryptCli,
} from './reencrypt-cli.js';
import { SecretsReencryptService } from './secrets-reencrypt.service.js';

describe('secrets:reencrypt CLI', () => {
  describe('parseReencryptArgs', () => {
    it('reads --dry-run and --batch-size (both spellings)', () => {
      expect(parseReencryptArgs([])).toEqual({ help: false, dryRun: false });
      expect(parseReencryptArgs(['--dry-run', '--batch-size', '500'])).toEqual({
        help: false,
        dryRun: true,
        batchSize: 500,
      });
      expect(parseReencryptArgs(['--batch-size=20'])).toEqual({
        help: false,
        dryRun: false,
        batchSize: 20,
      });
      expect(parseReencryptArgs(['-h'])).toEqual({ help: true });
    });

    it('refuses an unknown argument or a batch size out of bounds', () => {
      expect(parseReencryptArgs(['--force'])).toEqual({
        error: 'Unknown argument: --force',
      });
      for (const n of ['5', '20000', '1.5', 'x']) {
        expect(parseReencryptArgs(['--batch-size', n])).toHaveProperty('error');
      }
      expect(parseReencryptArgs(['--batch-size'])).toHaveProperty('error');
    });
  });

  describe('runReencryptCli', () => {
    function context(run: jest.Mock) {
      const close = jest.fn().mockResolvedValue(undefined);
      const app = {
        get: jest.fn((type: unknown) =>
          type === SecretsReencryptService ? { run } : undefined,
        ),
        close,
      } as unknown as INestApplicationContext;
      return { app, close, create: () => Promise.resolve(app) };
    }

    it('runs the job to its end and prints its state', async () => {
      const run = jest
        .fn()
        .mockResolvedValue({ status: 'completed', dryRun: true });
      const { create, close } = context(run);
      const lines: string[] = [];
      const code = await runReencryptCli(
        ['--dry-run'],
        (l) => lines.push(l),
        create,
      );
      expect(code).toBe(0);
      expect(run).toHaveBeenCalledWith({
        dryRun: true,
        batchSize: undefined,
        startedBy: 'cli',
      });
      expect(JSON.parse(lines[0])).toEqual({
        status: 'completed',
        dryRun: true,
      });
      expect(close).toHaveBeenCalled();
    });

    it('exits 1 when the job failed, 3 when one is already running', async () => {
      const failed = context(
        jest.fn().mockResolvedValue({ status: 'failed', error: 'x' }),
      );
      expect(await runReencryptCli([], () => {}, failed.create)).toBe(1);
      const busy = context(
        jest.fn().mockRejectedValue(new ConflictException('running')),
      );
      expect(await runReencryptCli([], () => {}, busy.create)).toBe(3);
      expect(busy.close).toHaveBeenCalled();
    });

    it('prints the usage without connecting to anything', async () => {
      const create = jest.fn();
      const lines: string[] = [];
      expect(
        await runReencryptCli(['--help'], (l) => lines.push(l), create),
      ).toBe(0);
      expect(lines[0]).toBe(REENCRYPT_USAGE);
      expect(await runReencryptCli(['--nope'], () => {}, create)).toBe(2);
      expect(create).not.toHaveBeenCalled();
    });
  });
});
