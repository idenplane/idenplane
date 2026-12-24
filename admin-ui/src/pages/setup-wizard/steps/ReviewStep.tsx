import { useWizard } from '../../../context/WizardContext';
import { useT } from '../../../i18n';

export default function ReviewStep() {
  const { t } = useT('setup-wizard');
  const { draft } = useWizard();

  return (
    <div>
      <h2 className="text-xl font-semibold text-fg">{t('steps.testAuth.title')}</h2>
      <p className="mt-1 text-sm text-subtle">{t('review.subtitle')}</p>
      <dl className="mt-6 divide-y divide-line text-sm">
        {([
          [t('steps.adminAccount.name'), [draft.adminUsername, draft.adminEmail]],
          [t('realm.name'), [draft.realmName, draft.realmDisplayName]],
          [t('steps.smtp.name'), draft.smtpConfig ? [draft.smtpConfig.host, draft.smtpConfig.from] : [t('sidebar.stepSkipped')]],
          [t('client.clientId'), [draft.clientId, t('review.public')]],
          [t('client.redirectUris'), draft.redirectUris],
        ] as const).map(([label, values]) => (
          <div key={label} className="grid gap-1 py-3 sm:grid-cols-3">
            <dt className="font-medium text-muted">{label}</dt>
            <dd className="break-words text-fg sm:col-span-2">
              {values?.map((value, index) => value && <div key={index}><bdi>{value}</bdi></div>)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
