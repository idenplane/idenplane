import { useEffect, useRef, useState } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { downloadEvents, type EventFilters as Filters } from '../../api/events';
import { Alert, Button, Icons, Input } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useT } from '../../i18n';

const LOGIN_TYPES = [
  'LOGIN',
  'LOGIN_ERROR',
  'LOGOUT',
  'LOGOUT_ERROR',
  'REGISTER',
  'TOKEN_REFRESH',
  'TOKEN_REFRESH_ERROR',
  'CODE_TO_TOKEN',
  'CODE_TO_TOKEN_ERROR',
  'CLIENT_LOGIN',
  'CLIENT_LOGIN_ERROR',
  'FEDERATED_LOGIN',
  'MFA_CHALLENGE',
  'MFA_VERIFY',
  'MFA_VERIFY_ERROR',
  'PASSWORD_RESET',
  'DEVICE_CODE_TO_TOKEN',
  'IMPERSONATION_START',
  'IMPERSONATION_END',
  'AUTHZ_DECISION',
  'AUTHZ_DENIED',
  'UPDATE_EMAIL',
  'SEND_UPDATE_EMAIL',
  'REVOKE_GRANT',
  'FEDERATED_IDENTITY_LINK',
  'REMOVE_FEDERATED_IDENTITY',
  'CLIENT_REGISTER',
  'CLIENT_REGISTER_ERROR',
  'CLIENT_UPDATE',
  'CLIENT_DELETE',
  'TOKEN_EXCHANGE',
  'TOKEN_EXCHANGE_ERROR',
  'UPDATE_CREDENTIAL',
  'REMOVE_CREDENTIAL',
];
const OPERATIONS = ['CREATE', 'UPDATE', 'DELETE', 'PATCH'];
const RESOURCES = [
  'USER',
  'CLIENT',
  'REALM',
  'ROLE',
  'GROUP',
  'SCOPE',
  'IDP',
  'IMPERSONATION',
  'SESSION',
  'SERVICE_ACCOUNT',
  'SAML_SERVICE_PROVIDER',
  'RISK_ASSESSMENT',
  'USER_FEDERATION',
  'AUTHORIZATION_POLICY',
  'ORGANIZATION',
  'CUSTOM_ATTRIBUTE',
  'BRUTE_FORCE',
  'MFA',
  'WEBHOOK',
  'AUTH_FLOW',
  'THEME',
  'PLUGIN',
  'MIGRATION',
  'SCIM_TOKEN',
  'SCIM_ATTRIBUTE_MAPPING',
  'ADMIN_REALM_ASSIGNMENT',
  'ADMIN_MFA',
  'CLIENT_INITIAL_ACCESS',
  'ADMIN_API_KEY',
  'ADMIN_DELEGATION',
];

const SELECT =
  'block mt-1.5 h-[38px] w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg';

interface Props {
  realm: string;
  kind: 'login' | 'admin';
  filters: Filters;
  onChange: (filters: Filters) => void;
  invalidRange: boolean;
}

export default function EventFilters({
  realm,
  kind,
  filters,
  onChange,
  invalidRange,
}: Props) {
  const { t } = useT('events');
  const login = kind === 'login';
  const [format, setFormat] = useState<'json' | 'csv'>('json');
  const [ip, setIp] = useState('');
  const [admin, setAdmin] = useState('');
  const [first, setFirst] = useState('0');
  const [max, setMax] = useState('1000');
  const download = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () =>
      downloadEvents(realm, kind, {
        format,
        eventType: login ? filters.type : filters.operationType,
        userId: login ? filters.userId : admin.trim() || undefined,
        clientId: filters.clientId,
        ipAddress: ip.trim() || undefined,
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
        first: Number(first),
        max: Number(max),
      }),
  });

  function set(field: keyof Filters, value: string) {
    onChange({ ...filters, [field]: value || undefined });
    download.reset();
  }
  const selects = login
    ? ([
        {
          field: 'type',
          id: 'event-type-filter',
          label: t('login.filter.eventType'),
          values: LOGIN_TYPES,
        },
      ] as const)
    : ([
        {
          field: 'operationType',
          id: 'operationType',
          label: t('admin.filter.operation'),
          values: OPERATIONS,
        },
        {
          field: 'resourceType',
          id: 'resourceType',
          label: t('admin.filter.resource'),
          values: RESOURCES,
        },
      ] as const);
  const failure =
    download.isError && !isAuthInterruption(download.error)
      ? normalizeApiError(download.error, {})
      : null;
  const blocked = invalidRange || !!filters.resourceType;
  const controls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (download.isError && !isAuthInterruption(download.error)) {
      controls.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
    }
  }, [download.isError, download.error]);
  const errors = failure?.fieldErrors ?? {};

  return (
    <div
      ref={controls}
      className="space-y-4 rounded-lg border border-line bg-surface p-4 shadow-sm"
    >
      <fieldset
        disabled={download.isPending}
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        {selects.map(({ field, id, label, values }) => (
          <label
            key={field}
            htmlFor={id}
            className="text-sm font-medium text-fg"
          >
            {label}
            <select
              id={id}
              aria-invalid={field !== 'resourceType' && !!errors.eventType}
              aria-describedby={
                field !== 'resourceType' ? 'event-type-error' : undefined
              }
              value={filters[field] ?? ''}
              className={SELECT}
              onChange={(e) => set(field, e.target.value)}
            >
              <option value="">
                {login ? t('login.filter.allTypes') : t('filter.all')}
              </option>
              {values.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            {field !== 'resourceType' && (
              <span id="event-type-error" className="text-xs text-danger">
                {errors.eventType?.join(' ')}
              </span>
            )}
          </label>
        ))}
        {login && (
          <>
            <Input
              label={t('login.table.userId')}
              id="userId"
              error={errors.userId?.join(' ')}
              dir="ltr"
              value={filters.userId ?? ''}
              onChange={(e) => set('userId', e.target.value)}
            />
            <Input
              label={t('login.table.clientId')}
              id="clientId"
              error={errors.clientId?.join(' ')}
              dir="ltr"
              value={filters.clientId ?? ''}
              onChange={(e) => set('clientId', e.target.value)}
            />
          </>
        )}
        <Input
          type="date"
          id="dateFrom"
          error={errors.dateFrom?.join(' ')}
          label={t('filter.from')}
          value={filters.dateFrom?.slice(0, 10) ?? ''}
          max={filters.dateTo?.slice(0, 10)}
          onChange={(e) =>
            set('dateFrom', e.target.value && e.target.value + 'T00:00:00.000Z')
          }
        />
        <Input
          type="date"
          id="dateTo"
          label={t('filter.to')}
          value={filters.dateTo?.slice(0, 10) ?? ''}
          min={filters.dateFrom?.slice(0, 10)}
          error={invalidRange ? t('filter.invalid') : errors.dateTo?.join(' ')}
          onChange={(e) =>
            set('dateTo', e.target.value && e.target.value + 'T23:59:59.999Z')
          }
        />
        {(Object.values(filters).some(Boolean) || ip || admin) && (
          <Button
            className="self-end"
            variant="secondary"
            onClick={() => {
              onChange({});
              setIp('');
              setAdmin('');
              download.reset();
            }}
          >
            {login ? t('login.filter.clear') : t('filter.clear')}
          </Button>
        )}
      </fieldset>
      <details className="border-t border-line pt-3">
        <summary className="cursor-pointer text-sm font-medium text-accent">
          {t('export.title')}
        </summary>
        <form
          className="mt-3 space-y-3"
          onChange={() => download.reset()}
          onSubmit={(e) => {
            e.preventDefault();
            if (!blocked) download.mutate();
          }}
        >
          <p className="text-sm text-muted">
            {filters.resourceType ? t('export.resource') : t('export.scope')}
          </p>
          <fieldset
            className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-3"
            disabled={download.isPending || blocked}
          >
            <Input
              label={t('login.table.ipAddress')}
              dir="ltr"
              value={ip}
              onChange={(e) => setIp(e.target.value)}
              error={errors.ipAddress?.join(' ')}
            />
            {!login && (
              <Input
                label={t('admin.table.adminUserId')}
                dir="ltr"
                value={admin}
                onChange={(e) => setAdmin(e.target.value)}
                error={errors.userId?.join(' ')}
              />
            )}
            <Input
              type="number"
              required
              min={0}
              value={first}
              label={t('export.first')}
              onChange={(e) => setFirst(e.target.value)}
              error={errors.first?.join(' ')}
            />
            <Input
              type="number"
              required
              min={1}
              max={10000}
              value={max}
              label={t('export.max')}
              onChange={(e) => setMax(e.target.value)}
              error={errors.max?.join(' ')}
            />
            <label className="text-sm font-medium text-fg">
              {t('export.format')}
              <select
                className={SELECT}
                value={format}
                aria-invalid={!!errors.format}
                aria-describedby="format-error"
                onChange={(e) =>
                  setFormat(e.target.value === 'csv' ? 'csv' : 'json')
                }
              >
                <option value="json">{t('export.json')}</option>
                <option value="csv">{t('export.csv')}</option>
              </select>
              <span id="format-error" className="text-xs text-danger">
                {errors.format?.join(' ')}
              </span>
            </label>
            <Button
              type="submit"
              icon={Icons.Download}
              disabled={blocked}
              loading={download.isPending}
            >
              {t('export.download')}
            </Button>
          </fieldset>
          {failure && <Alert>{failure.message}</Alert>}
          {download.isSuccess && (
            <p role="status" className="text-sm text-success-fg">
              {t('export.started')}
            </p>
          )}
        </form>
      </details>
    </div>
  );
}
