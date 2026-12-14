import { expect, test } from '@playwright/test';
import { apps, groupName, user } from '../apps.mjs';
import { signInToRelyingParty } from '../rp/flow';
import { roleName } from './setup.mjs';

test('the imported Keycloak user and confidential client sign in with Keycloak stopped', async ({ page }) => {
  const claims = await signInToRelyingParty(page, apps.keycloak, user.username, user.password);
  expect(claims, 'The relying party shows the imported visitor’s email and names').toMatchObject({
    email: user.email,
    given_name: user.firstName,
    family_name: user.lastName,
  });
  expect(JSON.parse(await page.locator('#realm-roles').innerText()),
    'The access token carries the realm role assigned through the visitor’s imported group').toContain(roleName);
  expect(claims.groups, 'The ID token shows the visitor’s group through the imported client’s default scope')
    .toEqual([groupName]);
});
