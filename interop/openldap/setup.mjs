import { groupName, user } from '../apps.mjs';
import { composeFor, waitForCommand } from '../compose.cjs';
import { rotatedPassword, seedFederation } from '../ldap/setup.mjs';

const base = 'dc=interop,dc=test';
const bindDn = `cn=admin,${base}`;
const usersDn = `ou=people,${base}`;
const groupsDn = `ou=groups,${base}`;
const userDn = `uid=${user.username},${usersDn}`;

function ldap(compose, command, args = [], options) {
  // Expand the image's disposable bind password inside the container.
  return compose.exec(['sh', '-ec', 'dn=$1; shift; exec "$0" -x -H ldap://127.0.0.1:3890 -D "$dn" -w "$LDAP_ADMIN_PASSWORD" "$@"',
    command, bindDn, ...args], options);
}

export async function prepare({ app, admin, compose }) {
  compose.up();
  await waitForCommand('the OpenLDAP admin bind', () => ldap(compose, 'ldapwhoami', [], { capture: true, quiet: true }));
  ldap(compose, 'ldapadd', [], { input: `dn: ${usersDn}
objectClass: organizationalUnit
ou: people

dn: ${groupsDn}
objectClass: organizationalUnit
ou: groups

dn: ${userDn}
objectClass: inetOrgPerson
uid: ${user.username}
cn: ${user.firstName} ${user.lastName}
givenName: ${user.firstName}
sn: ${user.lastName}
mail: ${user.email}
userPassword: ${user.password}

dn: cn=${groupName},${groupsDn}
objectClass: groupOfNames
cn: ${groupName}
member: ${userDn}
` });
  return seedFederation(admin, app, {
    connectionUrl: 'ldap://openldap:3890',
    bindDn,
    bindCredential: 'Directory-dummy-42!',
    usersDn,
    userObjectClass: 'inetOrgPerson',
    usernameLdapAttr: 'uid',
    rdnLdapAttr: 'uid',
    uuidLdapAttr: 'entryUUID',
  }, { groupsDn });
}

export function changePassword() {
  ldap(composeFor('openldap'), 'ldappasswd', ['-s', rotatedPassword, userDn]);
}

export function disable() {
  ldap(composeFor('openldap'), 'ldapdelete', [userDn]);
}
