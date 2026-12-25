import { useEffect, useId, useRef, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { updateRealm } from '../../api/realms';
import { useActionMutation } from '../../hooks/useActionMutation';
import { usePermissions } from '../../hooks/usePermissions';
import { useT } from '../../i18n';
import type { Realm } from '../../types';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { Alert, Button } from '../ui';

const messages = {
  general: ['general.saved', 'general.saveFailed'],
  tokens: ['tokens.saved', 'tokens.saveFailed'],
  events: ['events.saved', 'events.saveFailed'],
  security: ['security.saved', 'security.saveFailed'],
  locale: ['locale.saved', 'locale.saveFailed'],
  theme: ['theme.saved', 'theme.saveFailed'],
  clientRegistration: [
    'clientRegistration.saved',
    'clientRegistration.saveFailed',
  ],
  rotation: ['rotation.saved', 'rotation.saveFailed'],
} as const;

export function useRealmSettings(
  name: string,
  section: keyof typeof messages,
  values: Partial<Realm>,
) {
  const { t } = useT('realms');
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const id = useId();
  const [saved, failed] = messages[section];
  const rotation = section === 'rotation';
  const save = useActionMutation({
    success: [
      'realms',
      rotation && !values.signingKeyRotationDays ? 'rotation.turnedOff' : saved,
    ],
    mutationFn: () => updateRealm(name, values),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', name] });
      queryClient.invalidateQueries({ queryKey: ['realms'] });
      if (rotation) {
        queryClient.invalidateQueries({
          queryKey: ['realm-signing-key-rotation', name],
        });
        queryClient.invalidateQueries({
          queryKey: ['realm-signing-keys', name],
        });
      }
    },
  });

  const error =
    save.error && !isAuthInterruption(save.error) ? save.error : null;
  const fields = error ? normalizeApiError(error).fieldErrors : {};
  useEffect(() => {
    if (error)
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [error]);

  function field(key: keyof Realm) {
    const path = Object.keys(fields).find(
      (path) =>
        path === key ||
        path.startsWith(key + '[') ||
        path.startsWith(key + '.'),
    );
    return path ? { 'aria-invalid': true, 'aria-describedby': id + path } : {};
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (canManageServer) save.mutate();
  }

  const footer = (
    <>
      {error && (
        <Alert>
          {getErrorMessage(error, t(failed))}
          {Object.entries(fields).map(([path, issues]) => (
            <p key={path} id={id + path} className="text-xs">
              {issues.join(' ')}
            </p>
          ))}
        </Alert>
      )}
      {!canManageServer && (
        <p className="text-xs text-subtle">{t('readOnly')}</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <Button
          type="submit"
          disabled={!canManageServer}
          loading={save.isPending}
          loadingLabel={t('saving')}
        >
          {t(rotation ? 'rotation.save' : 'common:actions.saveChanges')}
        </Button>
      </div>
    </>
  );

  return { formProps: { ref: formRef, onSubmit }, field, footer };
}
