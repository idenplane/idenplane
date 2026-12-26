import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  revokeSession,
  revokeAllUserSessions,
  type SessionInfo,
} from '../../api/sessions';
import { revokeOfflineSession } from '../../api/users';
import type { OfflineSession } from '../../types';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormat, useT } from '../../i18n';
import ConfirmDialog from '../ConfirmDialog';
import { Button } from '../ui';
import { invalidateUserSessions } from './invalidateUserSessions';

interface Props {
  realmName: string;
  userId: string;
  target: SessionInfo | OfflineSession | 'all';
  label?: string;
}

export default function RevokeSessionButton({
  realmName,
  userId,
  target,
  label,
}: Props) {
  const { t } = useT('sessions');
  const format = useFormat();
  const notify = useNotify();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const revoke = useActionMutation({
    feedback: 'local',
    mutationFn: () => {
      if (target === 'all') return revokeAllUserSessions(realmName, userId);
      return 'type' in target
        ? revokeSession(realmName, target.id, target.type)
        : revokeOfflineSession(realmName, userId, target.id);
    },
    onSuccess: () => {
      invalidateUserSessions(cache, realmName, userId);
      notify('success', [
        'sessions',
        target === 'all' ? 'allRevoked' : 'revoked',
      ]);
    },
  });
  const title = target === 'all' ? t('revokeAll') : t('revoke');
  const message =
    target === 'all'
      ? t('confirmAll')
      : 'type' in target
        ? t('confirm', {
            user: target.username,
            date: format.dateTime(target.createdAt),
            type: target.type === 'sso' ? 'SSO' : 'OAuth',
          })
        : t('confirmOffline', { date: format.dateTime(target.createdAt) });
  return (
    <div className="whitespace-normal">
      <Button
        size="sm"
        variant="danger"
        aria-label={label}
        loading={revoke.isPending}
        onClick={() => setOpen(true)}
      >
        {title}
      </Button>
      <div className="text-start">
        <ConfirmDialog
          isOpen={open}
          title={title}
          message={message}
          onClose={() => setOpen(false)}
          onConfirm={() => revoke.mutateAsync()}
        />
      </div>
    </div>
  );
}
