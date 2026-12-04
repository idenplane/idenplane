import type { PrismaService } from '../prisma/prisma.service.js';
import type { FlowValidationContext } from './flow-validator.js';

/**
 * What the validator checks against the realm: which identity providers a
 * `social` step may name (enabled ones only), and which auth-provider
 * plugins a `plugin` step may name (enabled ones only). Loaded by every
 * caller that validates a flow for real use: saving, binding and the
 * binding resolver at login.
 */
export async function loadFlowValidationContext(
  prisma: Pick<PrismaService, 'identityProvider' | 'installedPlugin'>,
  realmId: string,
): Promise<FlowValidationContext> {
  const [providers, plugins] = await Promise.all([
    prisma.identityProvider.findMany({
      where: { realmId, enabled: true },
      select: { alias: true },
    }),
    prisma.installedPlugin.findMany({
      where: { enabled: true, type: 'auth-provider' },
      select: { name: true },
    }),
  ]);
  return {
    identityProviderAliases: new Set(providers.map((p) => p.alias)),
    authProviderPlugins: new Set(plugins.map((p) => p.name)),
  };
}
