import { adminRealm, groupName, issuer, realm, saml, user } from '../apps.mjs';
import { composeFor } from '../compose.cjs';

export const samlProtocol = `${issuer}/protocol/saml`;
export const samlAdmin = `/console/realms/${realm}/saml-providers`;
export const testList = `${saml.origin}/simplesaml/module.php/admin/test`;
export const testSource = `${testList}/${saml.authSource}`;
export const metadataUrl = `${saml.origin}/simplesaml/module.php/saml/sp/metadata.php/${saml.authSource}`;

export async function prepare({ admin, compose, waitForHttp }) {
  await admin.admin('POST', '/realms', { name: realm });
  const visitor = await admin.admin('POST', `${adminRealm}/users`, user);
  const group = await admin.admin('POST', `${adminRealm}/groups`, { name: groupName });
  await admin.admin('PUT', `${adminRealm}/users/${visitor.id}/groups/${group.id}`);

  compose.up();
  await waitForHttp(metadataUrl, async (response) => response.ok && (await response.text()).includes('SPSSODescriptor'));
}

export async function configureIdp() {
  const descriptor = await fetch(`${samlProtocol}/descriptor`, { signal: AbortSignal.timeout(5_000) });
  if (!descriptor.ok) throw new Error(`The SP cannot read the IdP descriptor (HTTP ${descriptor.status})`);
  composeFor(saml.name).exec(['php', '-r', `
    $root = dirname(realpath('/tmp/interop-saml/www/simplesaml'));
    require $root . '/src/_autoload.php';
    $entities = \\SimpleSAML\\Metadata\\SAMLParser::parseDescriptorsString(stream_get_contents(STDIN));
    $metadata = [];
    foreach ($entities as $entityId => $entity) {
        $metadata[$entityId] = $entity->getMetadata20IdP();
        $metadata[$entityId]['redirect.validate'] = true;
        // Redirect puts the AuthnRequest on a top-level GET, so the
        // IdP's SameSite=Lax session cookie can accompany the request.
        foreach (['SingleSignOnService', 'SingleLogoutService'] as $service) {
            $metadata[$entityId][$service] = array_values(array_filter(
                $metadata[$entityId][$service],
                fn ($endpoint) => $endpoint['Binding'] === 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect'
            ));
            if (!$metadata[$entityId][$service]) {
                throw new RuntimeException("The IdP descriptor has no Redirect endpoint for $service");
            }
        }
    }
    if (!$metadata || !file_put_contents('/tmp/interop-saml/metadata/saml20-idp-remote.php',
        "<?php\\n" . '$metadata = ' . var_export($metadata, true) . ";\\n")) {
        exit(1);
    }
  `], { input: await descriptor.text() });
}
