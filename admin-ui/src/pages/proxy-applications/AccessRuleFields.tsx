import { useT } from '../../i18n';
import type { useFormError } from '../clients/useFormError';

// Sample role and group names, not translated.
const SAMPLE_ROLES = 'admin\ngrafana-proxy:editor';
const SAMPLE_GROUPS = '/engineering\noperators';

interface Props {
  roles: string;
  groups: string;
  onRolesChange: (value: string) => void;
  onGroupsChange: (value: string) => void;
  disabled?: boolean;
  validation: ReturnType<typeof useFormError>['field'];
  fieldClass: string;
  labelClass: string;
  hintClass: string;
}

/**
 * Who may use a proxy application once signed in: the roles and groups
 * `verify` checks. Shared by the create page and the detail page.
 */
export default function AccessRuleFields({
  roles,
  groups,
  onRolesChange,
  onGroupsChange,
  disabled,
  validation,
  fieldClass,
  labelClass,
  hintClass,
}: Props) {
  const { t, rich } = useT('proxy-applications');
  return (
    <>
      <div>
        <label htmlFor="allowed-roles" className={labelClass}>
          {t('access.roles')}
        </label>
        <textarea
          id="allowed-roles"
          {...validation('allowedRoles')}
          value={roles}
          onChange={(e) => onRolesChange(e.target.value)}
          disabled={disabled}
          rows={3}
          placeholder={SAMPLE_ROLES}
          dir="ltr"
          className={`${fieldClass} font-mono`}
        />
        <p className={hintClass}>
          {rich('access.rolesHint', { example: <code>clientId:role</code> })}
        </p>
      </div>

      <div>
        <label htmlFor="allowed-groups" className={labelClass}>
          {t('access.groups')}
        </label>
        <textarea
          id="allowed-groups"
          {...validation('allowedGroups')}
          value={groups}
          onChange={(e) => onGroupsChange(e.target.value)}
          disabled={disabled}
          rows={3}
          placeholder={SAMPLE_GROUPS}
          dir="ltr"
          className={`${fieldClass} font-mono`}
        />
        <p className={hintClass}>
          {rich('access.groupsHint', {
            example: <code>/engineering/backend</code>,
          })}
        </p>
      </div>
    </>
  );
}
