interface Props {
  roles: string;
  groups: string;
  onRolesChange: (value: string) => void;
  onGroupsChange: (value: string) => void;
  disabled?: boolean;
  field: string;
  label: string;
  hint: string;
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
  field,
  label,
  hint,
}: Props) {
  return (
    <>
      <div>
        <label htmlFor="allowed-roles" className={label}>
          Allowed Roles
        </label>
        <textarea
          id="allowed-roles"
          value={roles}
          onChange={(e) => onRolesChange(e.target.value)}
          disabled={disabled}
          rows={3}
          placeholder={'admin\ngrafana-proxy:editor'}
          className={`${field} font-mono`}
        />
        <p className={hint}>
          One per line: a realm role name, or <code>clientId:role</code> for a
          client role. Roles a user has through a group or a composite role
          count.
        </p>
      </div>

      <div>
        <label htmlFor="allowed-groups" className={label}>
          Allowed Groups
        </label>
        <textarea
          id="allowed-groups"
          value={groups}
          onChange={(e) => onGroupsChange(e.target.value)}
          disabled={disabled}
          rows={3}
          placeholder={'/engineering\noperators'}
          className={`${field} font-mono`}
        />
        <p className={hint}>
          One per line: a group name, or a path such as{' '}
          <code>/engineering/backend</code>. Members of subgroups count. A user
          needs one of the roles or one of the groups; leave both empty to let
          in any signed-in user of the realm.
        </p>
      </div>
    </>
  );
}
