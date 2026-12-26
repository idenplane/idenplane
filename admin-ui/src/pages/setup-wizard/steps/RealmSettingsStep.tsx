import { useState, type FormEvent } from 'react';
import { isAuthInterruption } from '../../../api/client';
import { useWizardFields } from './useWizardFields';
import { useActionMutation } from '../../../hooks/useActionMutation';
import { saveRealmSettings, type RealmSettingsData } from '../../../api/wizard';
import { useWizard } from '../../../context/WizardContext';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import { useT, type TranslationKey } from '../../../i18n';

function validateRealmName(
  name: string,
): TranslationKey<'setup-wizard'> | null {
  if (name.length < 2) {
    return 'realm.error.tooShort';
  }
  if (!/^[a-z]/.test(name)) {
    return 'realm.error.start';
  }
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(name)) {
    return 'realm.error.chars';
  }
  if (name === 'master' || name === 'public') return 'realm.error.reserved';
  return null;
}

export default function RealmSettingsStep() {
  const { t } = useT('setup-wizard');
  const { draft, formRef, next } = useWizard();
  const [form, setForm] = useState<RealmSettingsData>({
    name: draft.realmName ?? '',
    displayName: draft.realmDisplayName ?? '',
  });
  const realmNameError = form.name ? validateRealmName(form.name) : null;

  const mutation = useActionMutation({
    success: ['setup-wizard', 'realm.saved'],
    gcTime: 0,
    mutationKey: ['setup-wizard'],
    mutationFn: saveRealmSettings,
    onSuccess: next,
  });
  const field = useWizardFields(mutation.error);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (form.name && !realmNameError) mutation.mutate(form);
  }

  return (
    <div className="max-w-xl">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-fg">{t('realm.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('realm.subtitle')}</p>
      </div>

      <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label
            htmlFor="realmName"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('realm.name')}
          </label>
          <input
            id="realmName"
            name="name"
            {...field('name')}
            type="text"
            dir="ltr"
            required
            value={form.name}
            onChange={(e) =>
              setForm({ ...form, name: e.target.value.toLowerCase() })
            }
            placeholder={t('realm.namePlaceholder')}
            className={`w-full rounded-md border px-3 py-2 text-sm shadow-sm focus:ring-1 focus:outline-none ${realmNameError ? 'border-danger focus:border-danger focus:ring-danger' : 'border-line-strong focus:border-accent focus:ring-accent'}`}
          />
          {realmNameError ? (
            <p role="alert" className="mt-1 text-xs text-danger">
              {t(realmNameError)}
            </p>
          ) : (
            <p className="mt-1 text-xs text-subtle">{t('realm.nameHint')}</p>
          )}
        </div>

        <div>
          <label
            htmlFor="displayName"
            className="mb-1.5 block text-sm font-medium text-fg"
          >
            {t('realm.displayName')}
          </label>
          <input
            id="displayName"
            name="displayName"
            {...field('displayName')}
            type="text"
            value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.target.value })}
            placeholder={t('realm.displayNamePlaceholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('realm.displayNameHint')}
          </p>
        </div>

        {mutation.isError && !isAuthInterruption(mutation.error) && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {getErrorMessage(mutation.error, t('realm.saveFailed'))}
          </div>
        )}

        <button type="submit" hidden />
      </form>
    </div>
  );
}
