import { apps } from '../apps.mjs';
import { directorySignIn } from '../ldap/flow';
import { changePassword, disable } from './setup.mjs';

test('OpenLDAP signs in with live directory credentials and maps the directory profile', ({ browser }) =>
  directorySignIn(browser, apps.openldap, changePassword, disable));
import { test } from '@playwright/test';
