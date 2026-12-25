import {
  getUserGroups,
  getGroups,
  addUserToGroup,
  removeUserFromGroup,
} from '../../api/groups';
import { useT } from '../../i18n';
import UserAssignments from './UserAssignments';

type UserGroupsSectionProps = { realmName: string; userId: string };

export default function UserGroupsSection({
  realmName,
  userId,
}: UserGroupsSectionProps) {
  const { t } = useT('users');
  return (
    <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-fg">{t('groups.title')}</h2>
      <h3 className="text-sm font-medium text-muted">{t('groups.memberOf')}</h3>
      <UserAssignments
        kind="groups"
        realmName={realmName}
        userId={userId}
        assignedKey={['userGroups', realmName, userId]}
        availableKey={['groups', realmName]}
        getAssigned={() => getUserGroups(realmName, userId)}
        getAvailable={() => getGroups(realmName)}
        add={(id) => addUserToGroup(realmName, userId, id)}
        remove={(id) => removeUserFromGroup(realmName, userId, id)}
      />
    </div>
  );
}
