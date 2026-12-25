import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  createServiceAccount,
  updateServiceAccount,
  type ServiceAccount,
} from '../../api/serviceAccounts';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Alert, Button, Input } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';
import { useFormFailure } from './useFormFailure';

export default function ServiceAccountForm({
  realm,
  account,
}: {
  realm: string;
  account?: ServiceAccount;
}) {
  const { t } = useT('service-accounts');
  const canWrite = useCanWriteRealm(realm);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const notify = useNotify();
  const [name, setName] = useState(account?.name ?? '');
  const [description, setDescription] = useState(account?.description ?? '');
  const [enabled, setEnabled] = useState(account?.enabled ?? true);
  const [disable, setDisable] = useState(false);
  const list = `/console/realms/${encodeURIComponent(realm)}/service-accounts`;
  const save = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      account
        ? updateServiceAccount(realm, account.id, {
            name,
            description: description || null,
            enabled,
          })
        : createServiceAccount(realm, {
            name,
            description: description || undefined,
          }),
    onSuccess: (result) => {
      notify('success', [
        'service-accounts',
        account ? 'detail.updated' : 'create.success',
      ]);
      queryClient.invalidateQueries({ queryKey: ['service-accounts', realm] });
      if (account)
        queryClient.invalidateQueries({
          queryKey: ['service-account', realm, account.id],
        });
      else navigate(`${list}/${result.id}`);
    },
  });
  const { formRef, fieldError, failure } = useFormFailure(
    disable ? null : save.error,
  );
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || disable) return;
    if (account?.enabled && !enabled) setDisable(true);
    else save.mutate();
  }

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <fieldset disabled={!canWrite || save.isPending} className="space-y-4">
        <Input
          id="field-sa-name"
          label={t('create.name')}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={fieldError('name')}
        />
        <Input
          id="field-sa-description"
          label={t('create.description')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          error={fieldError('description')}
        />
        {account ? (
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-muted">
              <input
                id="field-sa-enabled"
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                aria-invalid={!!fieldError('enabled')}
                aria-describedby="sa-enabled-error"
              />
              {t('common:status.enabled')}
            </label>
            <span id="sa-enabled-error" className="text-xs text-danger">
              {fieldError('enabled')}
            </span>
          </div>
        ) : (
          <p className="text-sm text-subtle">{t('create.hint')}</p>
        )}
      </fieldset>
      {failure && <Alert>{failure.message}</Alert>}
      {!canWrite && (
        <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
      )}
      <div className="flex justify-end gap-3 border-t border-line pt-4">
        {!account && (
          <Button
            variant="secondary"
            onClick={() => navigate(list)}
            disabled={save.isPending}
          >
            {t('common:actions.cancel')}
          </Button>
        )}
        <Button
          type="submit"
          loading={save.isPending}
          loadingLabel={t(account ? 'detail.saving' : 'create.creating')}
          disabled={!canWrite}
        >
          {t(account ? 'common:actions.saveChanges' : 'common:actions.create')}
        </Button>
      </div>
      <ConfirmDialog
        isOpen={disable}
        title={t('detail.disable')}
        message={t('detail.disableMessage')}
        onConfirm={() => save.mutateAsync()}
        onClose={() => setDisable(false)}
      />
    </form>
  );
}
