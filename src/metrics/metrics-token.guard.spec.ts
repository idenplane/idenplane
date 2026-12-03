import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { MetricsTokenGuard } from './metrics-token.guard.js';
import { loadMetricsToken, MetricsTokenConfigError } from './metrics-token.js';

const TOKEN = 'm'.repeat(40);

function context(authorization?: string) {
  const res = { setHeader: jest.fn() };
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: authorization === undefined ? {} : { authorization },
      }),
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;
  return { ctx, res };
}

describe('loadMetricsToken', () => {
  it('is off when unset or blank', () => {
    expect(loadMetricsToken({})).toBeNull();
    expect(loadMetricsToken({ METRICS_TOKEN: '  ' })).toBeNull();
  });

  it('returns the token', () => {
    expect(loadMetricsToken({ METRICS_TOKEN: ` ${TOKEN} ` })).toBe(TOKEN);
  });

  it('refuses a token shorter than 32 characters', () => {
    expect(() => loadMetricsToken({ METRICS_TOKEN: 'short' })).toThrow(
      MetricsTokenConfigError,
    );
  });
});

describe('MetricsTokenGuard', () => {
  const saved = process.env['METRICS_TOKEN'];
  afterEach(() => {
    if (saved === undefined) delete process.env['METRICS_TOKEN'];
    else process.env['METRICS_TOKEN'] = saved;
  });

  const guard = (token?: string) => {
    if (token === undefined) delete process.env['METRICS_TOKEN'];
    else process.env['METRICS_TOKEN'] = token;
    return new MetricsTokenGuard();
  };

  it('answers 404 when METRICS_TOKEN is not set', () => {
    expect(() => guard().canActivate(context(`Bearer ${TOKEN}`).ctx)).toThrow(
      NotFoundException,
    );
  });

  it('answers 404 for a token too short (the server refuses to start)', () => {
    expect(() =>
      guard('short').canActivate(context('Bearer short').ctx),
    ).toThrow(NotFoundException);
  });

  it('lets the right token through', () => {
    expect(guard(TOKEN).canActivate(context(`Bearer ${TOKEN}`).ctx)).toBe(true);
    expect(guard(TOKEN).canActivate(context(`bearer  ${TOKEN} `).ctx)).toBe(
      true,
    );
  });

  it.each([
    undefined,
    '',
    TOKEN,
    `Basic ${TOKEN}`,
    `Bearer ${TOKEN}x`,
    `Bearer ${TOKEN.slice(1)}`,
    `Bearer ${TOKEN} extra`,
  ])('refuses %p with 401 and a Bearer challenge', (header) => {
    const { ctx, res } = context(header);
    expect(() => guard(TOKEN).canActivate(ctx)).toThrow(UnauthorizedException);
    expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', 'Bearer');
  });
});
