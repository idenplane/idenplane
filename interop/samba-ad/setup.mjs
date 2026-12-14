import { groupName, user } from '../apps.mjs';
import { composeFor, waitForCommand } from '../compose.cjs';
import { rotatedPassword, seedFederation } from '../ldap/setup.mjs';

const base = 'DC=interop,DC=test';
const directoryOu = 'OU=Interop';
const caPath = '/tmp/interop-samba-ca.pem';

export async function prepare({ app, admin, compose }) {
  compose.up();
  const ca = await waitForCommand('the Samba DC to generate its LDAPS CA', () =>
    compose.exec(['sh', '-ec', `
      private_dir=$(testparm -s --parameter-name='private dir' 2>/dev/null)
      ca_file=$(testparm -s --parameter-name='tls cafile' 2>/dev/null)
      case "$ca_file" in
        /*) cat "$ca_file" ;;
        *) cat "$private_dir/$ca_file" ;;
      esac
    `], { capture: true, quiet: true }));
  // Idenplane verifies LDAP certificates. Install only the disposable CA
  // before restarting Node, which reads NODE_EXTRA_CA_CERTS at startup.
  compose.run(['exec', '-T', '--user', '0', 'app', 'sh', '-ec', `cat > "${caPath}"; chmod 644 "${caPath}"`], { input: ca });
  compose.run(['restart', 'app']);
  await admin.waitReady(90_000);

  compose.exec(['samba-tool', 'ou', 'create', `${directoryOu},${base}`]);
  compose.exec(['samba-tool', 'user', 'add', user.username, user.password,
    `--given-name=${user.firstName}`, `--surname=${user.lastName}`, `--mail-address=${user.email}`,
    `--userou=${directoryOu}`]);
  compose.exec(['samba-tool', 'group', 'add', groupName, `--groupou=${directoryOu}`]);
  compose.exec(['samba-tool', 'group', 'addmembers', groupName, user.username]);

  return seedFederation(admin, app, {
    connectionUrl: 'ldaps://dc.interop.test:636',
    bindDn: `CN=Administrator,CN=Users,${base}`,
    bindCredential: 'Directory-dummy-42!',
    usersDn: `${directoryOu},${base}`,
    userObjectClass: 'user',
    usernameLdapAttr: 'sAMAccountName',
    rdnLdapAttr: 'cn',
    uuidLdapAttr: 'objectGUID',
  }, {
    groupsDn: `${directoryOu},${base}`,
    groupObjectClass: 'group',
  });
}

export function changePassword() {
  composeFor('samba-ad').exec(['samba-tool', 'user', 'setpassword', user.username, `--newpassword=${rotatedPassword}`]);
}

export function disable() {
  composeFor('samba-ad').exec(['samba-tool', 'user', 'disable', user.username]);
}
