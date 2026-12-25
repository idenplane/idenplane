import { Button } from '../../../components/ui';
import { useActionMutation } from '../../../hooks/useActionMutation';
import { useWizard } from '../../../context/WizardContext';
import { useT } from '../../../i18n';

export default function SdkIntegrationStep() {
  const { t } = useT('setup-wizard');
  const { draft } = useWizard();

  const config = JSON.stringify(
    {
      url: window.location.origin,
      realm: draft.realmName,
      clientId: draft.clientId,
      redirectUri: draft.redirectUris?.[0],
      storage: 'sessionStorage',
    },
    null,
    2,
  );
  const code = `import { IdenplaneClient } from 'idenplane-sdk';

const auth = new IdenplaneClient(${config});

const signedIn = await auth.init();
const params = new URLSearchParams(window.location.search);
if (params.has('code') || params.has('error')) {
  if (await auth.handleCallback()) window.location.replace('/');
} else if (!signedIn) {
  await auth.login();
}`;

  const copy = useActionMutation({
    networkMode: 'always',
    feedback: 'local',
    mutationFn: () => navigator.clipboard.writeText(code),
  });

  return (
    <div>
      <h2 className="text-xl font-semibold text-fg">{t('sdk.title')}</h2>
      <p className="mt-1 text-sm text-subtle">{t('sdk.subtitle')}</p>
      <div className="mt-6 overflow-hidden rounded-lg border border-line">
        <div className="flex items-center justify-between bg-sunken px-4 py-2">
          <span className="text-sm font-medium text-muted">
            {t('sdk.browser')}
          </span>
          <Button
            size="sm"
            loading={copy.isPending}
            onClick={() => copy.mutate()}
          >
            {t('sdk.copyCode')}
          </Button>
        </div>
        <pre
          dir="ltr"
          className="overflow-x-auto bg-gray-900 px-4 py-3 text-start text-sm text-gray-100"
        >
          <code>{code}</code>
        </pre>
      </div>
      <p className="mt-3 text-sm text-subtle">{t('sdk.storage')}</p>
      {copy.isSuccess && (
        <p role="status" className="mt-4 text-sm text-success-fg">
          {t('sdk.copied')}
        </p>
      )}
      {copy.isError && (
        <p role="alert" className="mt-4 text-sm text-danger-fg">
          {t('sdk.copyFailed')}
        </p>
      )}
    </div>
  );
}
