import { UnauthorizedException } from '@nestjs/common';
import { FlowStepHandlers } from './flow-step-handlers.service.js';
import type { RuntimeStep } from './flow-graph.js';

const realm = { id: 'realm-1', name: 'acme' } as never;
const alice = {
  id: 'u-alice',
  realmId: 'realm-1',
  username: 'alice',
  email: 'alice@example.com',
  enabled: true,
};
const step: RuntimeStep = {
  id: 'hw',
  type: 'plugin',
  order: 1,
  required: true,
  config: { plugin: 'hardware-token' },
};
const IP = '203.0.113.9';

describe('FlowStepHandlers: plugin (auth-provider) steps', () => {
  let login: {
    findUserById: jest.Mock;
    assertIpNotLocked: jest.Mock;
    assertAccountNotLocked: jest.Mock;
  };
  let plugins: { authenticateWithProvider: jest.Mock };
  let handlers: FlowStepHandlers;

  const build = (withPlugins = true) =>
    new FlowStepHandlers(
      login as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      withPlugins ? (plugins as never) : undefined,
    );

  beforeEach(() => {
    login = {
      findUserById: jest.fn().mockResolvedValue(alice),
      assertIpNotLocked: jest.fn().mockResolvedValue(undefined),
      assertAccountNotLocked: jest.fn(),
    };
    plugins = {
      authenticateWithProvider: jest
        .fn()
        .mockResolvedValue({ success: true, userId: 'u-alice' }),
    };
    handlers = build();
  });

  it('identifies the account the plugin answers with', async () => {
    const out = await handlers.plugin(
      realm,
      step,
      { fields: { code: '123456' } },
      null,
      IP,
    );
    expect(plugins.authenticateWithProvider).toHaveBeenCalledWith(
      'hardware-token',
      { code: '123456' },
      { realmId: 'realm-1', realmName: 'acme', user: null, ipAddress: IP },
    );
    expect(login.findUserById).toHaveBeenCalledWith('u-alice');
    // No RFC 8176 value: what the plugin checks is unknown.
    expect(out).toMatchObject({ kind: 'passed', userId: 'u-alice', amr: [] });
  });

  it('tells the plugin who an earlier step identified, and keeps that user', async () => {
    const out = await handlers.plugin(
      realm,
      step,
      { fields: {} },
      alice as never,
      IP,
    );
    expect(plugins.authenticateWithProvider).toHaveBeenCalledWith(
      'hardware-token',
      {},
      expect.objectContaining({
        user: { id: 'u-alice', username: 'alice', email: 'alice@example.com' },
      }),
    );
    expect(login.findUserById).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: 'passed', userId: 'u-alice' });
  });

  it('ends the sign-in when the plugin answers for someone else', async () => {
    plugins.authenticateWithProvider.mockResolvedValue({
      success: true,
      userId: 'u-mallory',
    });
    expect(
      await handlers.plugin(realm, step, { fields: {} }, alice as never, IP),
    ).toEqual({ kind: 'user_mismatch' });
  });

  it('fails a refusal with the generic answer, and a locked refusal as locked', async () => {
    plugins.authenticateWithProvider.mockResolvedValue({
      success: false,
      error: 'wrong code',
      locked: false,
    });
    expect(
      await handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).toEqual({ kind: 'failed', message: 'Invalid credentials' });

    plugins.authenticateWithProvider.mockResolvedValue({
      success: false,
      locked: true,
    });
    expect(
      await handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).toMatchObject({ kind: 'locked' });
  });

  it('refuses an account of another realm, a missing one and a disabled one', async () => {
    login.findUserById.mockResolvedValue({ ...alice, realmId: 'realm-2' });
    expect(
      await handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).toMatchObject({ kind: 'failed' });

    login.findUserById.mockResolvedValue(null);
    expect(
      await handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).toMatchObject({ kind: 'failed' });

    login.findUserById.mockResolvedValue({ ...alice, enabled: false });
    expect(
      await handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).toEqual({ kind: 'failed', message: 'This account is disabled.' });
  });

  it('refuses a blocked IP before the plugin is called', async () => {
    login.assertIpNotLocked.mockRejectedValue(
      new UnauthorizedException('Invalid credentials'),
    );
    expect(
      await handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).toEqual({ kind: 'failed', message: 'Invalid credentials' });
    expect(plugins.authenticateWithProvider).not.toHaveBeenCalled();
  });

  it('refuses a locked account as locked, once the plugin vouched for it', async () => {
    login.assertAccountNotLocked.mockImplementation(() => {
      throw new UnauthorizedException('Account is temporarily locked');
    });
    expect(
      await handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).toEqual({ kind: 'locked', message: 'Account is temporarily locked' });
  });

  it('fails closed: a plugin error, a missing plugin name or no plugin system throws', async () => {
    plugins.authenticateWithProvider.mockRejectedValue(new Error('boom'));
    await expect(
      handlers.plugin(realm, step, { fields: {} }, null, IP),
    ).rejects.toThrow('boom');

    await expect(
      handlers.plugin(realm, { ...step, config: {} }, { fields: {} }, null, IP),
    ).rejects.toThrow(/auth-provider plugin/);

    await expect(
      build(false).plugin(realm, step, { fields: {} }, null, IP),
    ).rejects.toThrow(/auth-provider plugin/);
  });
});
