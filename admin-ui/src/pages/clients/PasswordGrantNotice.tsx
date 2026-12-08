import { Alert } from '../../components/ui';
import { useT } from '../../i18n';

/** Whether a comma-separated grant types field lists the password grant. */
// eslint-disable-next-line react-refresh/only-export-components -- small pure helper, exported for its unit test.
export function listsPasswordGrant(grantTypes: string): boolean {
  return grantTypes
    .split(',')
    .map((g) => g.trim())
    .includes('password');
}

/**
 * Under a client's grant types: the password grant is deprecated and goes
 * away in 1.0. Shown only while the field lists it.
 */
export default function PasswordGrantNotice({ grantTypes }: { grantTypes: string }) {
  const { rich } = useT('clients');
  if (!listsPasswordGrant(grantTypes)) return null;
  return (
    <Alert variant="warning" role="note" className="mt-2" data-testid="password-grant-notice">
      <p>{rich('passwordGrant.removal', { grant: <code>password</code> })}</p>
    </Alert>
  );
}
