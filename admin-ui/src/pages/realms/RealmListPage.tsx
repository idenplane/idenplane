import { useState, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { getAllRealms, hasEncryptedCredentials, importRealm } from '../../api/realms';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { SectionHeader, Button, Card, Badge, Alert, EmptyState, Icons } from '../../components/ui';
import { SuperAdminOnly } from '../../components/PermissionGate';
import ImportPassphraseDialog from '../../components/realms/ImportPassphraseDialog';
import { useT, useFormat } from '../../i18n';

/** The server's code for a wrong credentials passphrase (or a modified file). */
const PASSPHRASE_INVALID = 'credentials_passphrase_invalid';

function errorCode(err: unknown): string | undefined {
  const data = (err as { response?: { data?: { code?: unknown } } })?.response?.data;
  return typeof data?.code === 'string' ? data.code : undefined;
}

export default function RealmListPage() {
  const { t } = useT('realms');
  const format = useFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importStatus, setImportStatus] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    details?: string[];
  } | null>(null);

  const { data: realms, isLoading, error } = useQuery({
    queryKey: ['realms'],
    queryFn: getAllRealms,
    staleTime: 60_000,
  });

  // A file with encrypted credentials waits here for its passphrase.
  const [pendingImport, setPendingImport] = useState<Record<string, unknown> | null>(null);
  const [passphraseError, setPassphraseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const runImport = async (payload: Record<string, unknown>, passphrase?: string) => {
    setImporting(true);
    try {
      const result = await importRealm(payload, { passphrase });
      // Things to follow up, e.g. secrets that were not in the file.
      const warnings = Array.isArray(result.warnings) ? result.warnings.map(String) : [];
      const name = String(result.realmName ?? '');
      setImportStatus(
        warnings.length
          ? {
              type: 'warning',
              message: t('list.import.warnings', { name }),
              details: warnings,
            }
          : { type: 'success', message: t('list.import.success', { name }) },
      );
      setPendingImport(null);
      queryClient.invalidateQueries({ queryKey: ['realms'] });
    } catch (err: unknown) {
      if (passphrase && errorCode(err) === PASSPHRASE_INVALID) {
        // Let the admin try the passphrase again.
        setPassphraseError(getErrorMessage(err, t('list.import.wrongPassphrase')));
      } else {
        setPendingImport(null);
        setImportStatus({ type: 'error', message: getErrorMessage(err, t('list.import.failed')) });
      }
    } finally {
      setImporting(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      if (hasEncryptedCredentials(payload)) {
        setPassphraseError(null);
        setPendingImport(payload);
      } else {
        await runImport(payload);
      }
    } catch (err: unknown) {
      setImportStatus({ type: 'error', message: getErrorMessage(err, t('list.import.failed')) });
    }
    // Reset file input
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('list.loading')}</div>
      </div>
    );
  }

  if (error) {
    return <Alert variant="danger">{t('list.loadFailed')}</Alert>;
  }

  return (
    <div>
      <SectionHeader
        title={t('list.title')}
        hint={t('list.hint')}
        action={
          <div className="flex items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              onChange={handleImportFile}
              aria-label={t('list.import.fileLabel')}
              className="hidden"
            />
            <SuperAdminOnly>
              <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
                {t('list.import.button')}
              </Button>
              <Button icon={Icons.Plus} onClick={() => navigate('/console/realms/create')}>
                {t('list.create')}
              </Button>
            </SuperAdminOnly>
          </div>
        }
      />

      {pendingImport && (
        <ImportPassphraseDialog
          open
          error={passphraseError}
          busy={importing}
          onSubmit={(passphrase) => runImport(pendingImport, passphrase)}
          onCancel={() => setPendingImport(null)}
        />
      )}

      {importStatus && (
        <Alert
          variant={importStatus.type === 'error' ? 'danger' : importStatus.type}
          aria-live={importStatus.type === 'error' ? 'assertive' : 'polite'}
          aria-atomic="true"
          className="mb-4"
        >
          {importStatus.message}
          {importStatus.details && (
            <ul className="mt-2 list-disc ps-5">
              {importStatus.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          )}
          <button
            onClick={() => setImportStatus(null)}
            aria-label={t('list.dismissLabel')}
            className="ms-2 underline"
          >
            {t('list.dismiss')}
          </button>
        </Alert>
      )}

      <Card padding="none">
        <table className="min-w-full divide-y divide-line" aria-label={t('list.title')}>
          <thead className="bg-sunken">
            <tr>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.name')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.displayName')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.enabled')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.created')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {realms && realms.length > 0 ? (
              realms.map((realm) => (
                <tr
                  key={realm.id}
                  onClick={() => navigate(`/console/realms/${realm.name}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/console/realms/${realm.name}`);
                    }
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={t('list.viewRealm', { name: realm.displayName || realm.name })}
                  className="cursor-pointer hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                    {realm.name}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {realm.displayName}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <Badge variant={realm.enabled ? 'success' : 'neutral'} size="sm">
                      {realm.enabled ? t('common:status.yes') : t('common:status.no')}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(realm.createdAt)}
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={4} className="p-0">
                  <EmptyState icon={Icons.Realms} title={t('list.empty')} />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
