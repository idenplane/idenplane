import { loadFlowValidationContext } from './flow-validation-context.js';

describe('loadFlowValidationContext', () => {
  it('lists the enabled providers of the realm and the enabled auth-provider plugins', async () => {
    const idpFindMany = jest.fn().mockResolvedValue([{ alias: 'google' }]);
    const pluginFindMany = jest
      .fn()
      .mockResolvedValue([{ name: 'hardware-token' }]);
    const context = await loadFlowValidationContext(
      {
        identityProvider: { findMany: idpFindMany },
        installedPlugin: { findMany: pluginFindMany },
      } as never,
      'realm-1',
    );
    expect(idpFindMany).toHaveBeenCalledWith({
      where: { realmId: 'realm-1', enabled: true },
      select: { alias: true },
    });
    // Only enabled plugins of the auth-provider type may back a step.
    expect(pluginFindMany).toHaveBeenCalledWith({
      where: { enabled: true, type: 'auth-provider' },
      select: { name: true },
    });
    expect([...context.identityProviderAliases]).toEqual(['google']);
    expect([...(context.authProviderPlugins ?? [])]).toEqual([
      'hardware-token',
    ]);
  });
});
