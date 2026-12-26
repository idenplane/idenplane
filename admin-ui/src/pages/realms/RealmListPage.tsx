import { useState, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  getAllRealms,
  hasEncryptedCredentials,
  importRealm,
} from '../../api/realms';
import { MASTER_REALM } from '../../auth/permissions';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import ConfirmationReason from '../../components/realms/ConfirmationReason';
import ConfirmDialog from '../../components/ConfirmDialog';
import {
  SectionHeader,
  Button,
  Card,
  Badge,
  Alert,
  EmptyState,
  Icons,
  Ltr,
  QueryState,
} from '../../components/ui';
import { SuperAdminOnly } from '../../components/PermissionGate';
import ImportPassphraseDialog from '../../components/realms/ImportPassphraseDialog';
import { useT, useFormat } from '../../i18n';

type ImportFile = {
  payload: Record<string, unknown>;
  name: string;
  encrypted: boolean;
  overwrite: boolean;
};

/** The server's code for a wrong credentials passphrase (or a modified file). */
const PASSPHRASE_INVALID = 'credentials_passphrase_invalid';

function errorCode(err: unknown): string | undefined {
  const data = (err as { response?: { data?: { code?: unknown } } })?.response
    ?.data;
  return typeof data?.code === 'string' ? data.code : undefined;
}

export default function RealmListPage() {
  const { t, rich } = useT('realms');
  const format = useFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importStatus, setImportStatus] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    details?: string[];
  } | null>(null);

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['realms'],
    queryFn: getAllRealms,
    staleTime: 60_000,
  });

  const realms = query.data ?? [];
  const [overwrite, setOverwrite] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [pending, setPending] = useState<ImportFile | null>(null);

  function closeImport() {
    setPassphrase('');
    setPending(null);
    setOverwrite(false);
    submit.reset();
  }

  const submit = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: ({ file, phrase }: { file: ImportFile; phrase?: string }) =>
      importRealm(file.payload, {
        overwrite: file.overwrite,
        passphrase: phrase,
      }),
    onSuccess: (result, { file }) => {
      const warnings = Array.isArray(result.warnings)
        ? result.warnings.map(String)
        : [];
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
      if (file.overwrite) {
        // An overwritten realm has a new identity even though its URL is unchanged.
        queryClient.removeQueries({
          type: 'inactive',
          predicate: (q) =>
            q.queryKey[0] !== 'admin-me' && q.queryKey[1] === file.name,
        });
      }
      queryClient.invalidateQueries({ queryKey: ['realms'] });
      closeImport();
    },
    onError: (error, { file }) => {
      if (file.encrypted && errorCode(error) === PASSPHRASE_INVALID) {
        setPassphrase('');
      }
      if (file.overwrite || file.encrypted) return;
      if (!isAuthInterruption(error))
        setImportStatus({
          type: 'error',
          message: normalizeApiError(error, {
            fallback: t('list.import.failed'),
          }).message,
        });
      closeImport();
    },
  });

  const readFile = useActionMutation<ImportFile, File>({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async (file: File) => {
      const payload = JSON.parse(await file.text()) as Record<string, unknown>;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        throw new Error(t('list.import.invalid'));
      const name = (payload.realm as { name?: unknown } | undefined)?.name;
      return {
        payload,
        name: typeof name === 'string' ? name : '',
        encrypted: hasEncryptedCredentials(payload),
        overwrite,
      };
    },
    onSuccess: (file) => {
      if (file.overwrite && (!file.name.trim() || file.name === MASTER_REALM)) {
        setImportStatus({
          type: 'error',
          message: t(
            file.name === MASTER_REALM
              ? 'list.import.master'
              : 'list.import.missingName',
          ),
        });
        setOverwrite(false);
      } else if (file.encrypted || file.overwrite) setPending(file);
      else submit.mutate({ file });
    },
    onError: () => {
      setOverwrite(false);
      setImportStatus({ type: 'error', message: t('list.import.invalid') });
    },
    onSettled: () => {
      readFile.reset();
    },
  });

  const busy = readFile.isPending || submit.isPending;
  const error =
    submit.error && !isAuthInterruption(submit.error) ? submit.error : null;
  const problem = error
    ? normalizeApiError(error, { fallback: t('list.import.failed') }).message
    : null;
  const invalidPhrase = errorCode(error) === PASSPHRASE_INVALID;

  return (
    <div>
      <SectionHeader
        title={t('list.title')}
        hint={t('list.hint')}
        action={
          <SuperAdminOnly>
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                disabled={busy || !!pending}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file || busy || pending) return;
                  setImportStatus(null);
                  readFile.mutate(file);
                }}
                aria-label={t('list.import.fileLabel')}
                className="hidden"
              />
              <label className="flex items-center gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  checked={overwrite}
                  disabled={busy || !!pending}
                  onChange={(event) => {
                    setImportStatus(null);
                    setOverwrite(event.target.checked);
                  }}
                />
                {t('list.import.overwrite')}
              </label>
              <Button
                variant="secondary"
                loading={busy}
                disabled={!!pending}
                onClick={() => fileInputRef.current?.click()}
              >
                {t('list.import.button')}
              </Button>
              <Button
                disabled={busy || !!pending}
                icon={Icons.Plus}
                onClick={() => navigate('/console/realms/create')}
              >
                {t('list.create')}
              </Button>
            </div>
          </SuperAdminOnly>
        }
      />

      {overwrite && !pending && (
        <Alert className="mb-4" variant="warning">
          {t('list.import.warning')}
        </Alert>
      )}

      {pending?.overwrite && (!pending.encrypted || passphrase) ? (
        <ConfirmDialog
          isOpen
          title={t('list.import.confirmTitle')}
          confirmText={t('list.import.confirm')}
          message={
            <>
              {rich('list.import.replace', {
                name: <Ltr className="break-all font-bold">{pending.name}</Ltr>,
              })}{' '}
              {t('list.import.warning')}
              <ConfirmationReason error={error} />
            </>
          }
          onConfirm={() =>
            submit.mutateAsync({
              file: pending,
              phrase: pending.encrypted ? passphrase : undefined,
            })
          }
          onClose={closeImport}
        />
      ) : (
        pending && (
          <ImportPassphraseDialog
            open
            error={
              invalidPhrase ? t('common:errors.importPassphrase') : problem
            }
            busy={busy}
            onSubmit={(phrase) => {
              if (pending.overwrite) {
                submit.reset();
                setPassphrase(phrase);
              } else {
                submit.mutate({ file: pending, phrase });
              }
            }}
            onCancel={closeImport}
          />
        )
      )}

      {importStatus && (
        <Alert
          variant={importStatus.type === 'error' ? 'danger' : importStatus.type}
          role="group"
          className="mb-4"
        >
          <span role={importStatus.type === 'error' ? 'alert' : 'status'}>
            {importStatus.message}
          </span>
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

      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={
          realms.length === 0 && (
            <EmptyState icon={Icons.Realms} title={t('list.empty')} />
          )
        }
      >
        <Card padding="none">
          <table
            className="min-w-full divide-y divide-line"
            aria-label={t('list.title')}
          >
            <thead className="bg-sunken">
              <tr>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.name')}
                </th>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.displayName')}
                </th>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.enabled')}
                </th>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.created')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {realms.map((realm) => (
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
                  aria-label={t('list.viewRealm', {
                    name: realm.displayName || realm.name,
                  })}
                  className="cursor-pointer hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                    {realm.name}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {realm.displayName}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <Badge
                      variant={realm.enabled ? 'success' : 'neutral'}
                      size="sm"
                    >
                      {realm.enabled
                        ? t('common:status.yes')
                        : t('common:status.no')}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(realm.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </QueryState>
    </div>
  );
}
