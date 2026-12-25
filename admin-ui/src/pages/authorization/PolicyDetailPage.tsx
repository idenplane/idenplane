import { useState, useEffect, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPolicy,
  updatePolicy,
  deletePolicy,
  testPolicy,
  type PolicyInput,
  type PolicyTestRequest,
  type AuthPolicy,
} from '../../api/authorization';
import ConfirmationReason from '../../components/realms/ConfirmationReason';
import ConfirmDialog from '../../components/ConfirmDialog';
import { isAuthInterruption } from '../../api/client';
import { useActionMutation } from '../../hooks/useActionMutation';
import { Alert, Button, QueryState } from '../../components/ui';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNotify } from '../../hooks/useNotify';
import { useFormSeed } from '../../hooks/useFormSeed';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import PolicyFormFields from './PolicyFormFields';
import {
  policyFormFrom,
  policyInputFrom,
  type PolicyFormErrors,
} from './policyForm';
import { translate, useT } from '../../i18n';

/** A request to start testing from, in the shape the test endpoint takes. */
const TEST_TEMPLATE = JSON.stringify(
  {
    subject: {
      userId: 'user-id',
      roles: ['admin'],
      groups: [],
      attributes: {},
    },
    resource: { type: 'report', id: 'report-1', attributes: {} },
    action: 'read',
    environment: { ip: '203.0.113.7' },
  },
  null,
  2,
);

/** The test request in the box, or what is wrong with it. */
function parseTestRequest(text: string): {
  request?: PolicyTestRequest;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: translate('authorization', 'test.invalidJson') };
  }
  const r = parsed as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || Array.isArray(r))
    return { error: translate('authorization', 'test.notObject') };
  const isObject = (v: unknown) =>
    !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(r['subject']))
    return { error: translate('authorization', 'test.subjectObject') };
  if (!isObject(r['resource']))
    return { error: translate('authorization', 'test.resourceObject') };
  if (typeof r['action'] !== 'string' || r['action'] === '') {
    return { error: translate('authorization', 'test.actionRequired') };
  }
  if (r['environment'] !== undefined && !isObject(r['environment'])) {
    return { error: translate('authorization', 'test.environmentObject') };
  }
  return { request: r as unknown as PolicyTestRequest };
}

export default function PolicyDetailPage() {
  const { t } = useT('authorization');
  const { name, policyId } = useParams<{ name: string; policyId: string }>();
  const query = useQuery({
    queryKey: ['policy', name, policyId],
    queryFn: () => getPolicy(name!, policyId!),
    enabled: !!name && !!policyId,
    meta: { feedback: 'local' },
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {query.data && name && (
        <PolicyDetails key={query.data.id} name={name} policy={query.data} />
      )}
    </QueryState>
  );
}

function PolicyDetails({ name, policy }: { name: string; policy: AuthPolicy }) {
  const policyId = policy.id;
  const canWrite = useCanWriteRealm();
  const { t } = useT('authorization');
  const notify = useNotify();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [showDelete, setShowDelete] = useState(false);
  const [errors, setErrors] = useState<PolicyFormErrors>({});
  const [testInput, setTestInput] = useState(TEST_TEMPLATE);
  const [testInputError, setTestInputError] = useState('');
  const [form, setForm] = useFormSeed(policy, policyFormFrom);

  const updateMutation = useActionMutation({
    success: ['authorization', 'detail.updated'],
    mutationFn: (input: PolicyInput) => updatePolicy(name, policyId, input),
    onSuccess: () => {
      testMutation.reset();
      queryClient.invalidateQueries({ queryKey: ['policy', name, policyId] });
      queryClient.invalidateQueries({ queryKey: ['policies', name] });
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deletePolicy(name, policyId),
    onSuccess: () => {
      notify('success', ['authorization', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['policies', name] });
      navigate(`/console/realms/${name}/authorization-policies`);
    },
  });

  const testMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (request: PolicyTestRequest) =>
      testPolicy(name, policyId, request),
  });
  const testResult = testMutation.data;
  const testFailure =
    testMutation.error && !isAuthInterruption(testMutation.error)
      ? getErrorMessage(testMutation.error, t('test.failed'))
      : null;

  useEffect(() => {
    if (testFailure) document.getElementById('test-context')?.focus();
  }, [testFailure]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    const { input, errors: found } = policyInputFrom(form, true);
    setErrors(found);
    if (input) updateMutation.mutate(input);
    else updateMutation.reset();
  }

  function handleRunTest(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    const { request, error } = parseTestRequest(testInput);
    setTestInputError(error ?? '');
    if (request) testMutation.mutate(request);
    else document.getElementById('test-context')?.focus();
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{policy.name}</h1>
        {canWrite && (
          <button
            onClick={() => setShowDelete(true)}
            disabled={
              deleteMutation.isPending ||
              updateMutation.isPending ||
              testMutation.isPending
            }
            className="rounded-md border border-danger-soft bg-surface px-4 py-2 text-sm font-medium text-danger hover:bg-danger-soft"
          >
            {t('detail.delete')}
          </button>
        )}
      </div>

      {/* Edit form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">
          {t('detail.settings')}
        </h2>

        <PolicyFormFields
          form={form}
          errors={errors}
          failure={updateMutation.error}
          onChange={setForm}
        />

        {updateMutation.isError &&
          !isAuthInterruption(updateMutation.error) && (
            <Alert>
              {getErrorMessage(updateMutation.error, t('detail.updateFailed'))}
            </Alert>
          )}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end">
          <Button
            type="submit"
            disabled={!canWrite || testMutation.isPending}
            loading={updateMutation.isPending}
            loadingLabel={t('detail.saving')}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>

      {/* Test Policy section */}
      <section className="rounded-lg border border-line bg-surface p-6 shadow-sm space-y-4">
        <h2 className="text-lg font-semibold text-fg">{t('test.title')}</h2>
        <p className="text-sm text-subtle">{t('test.intro')}</p>

        <form onSubmit={handleRunTest} className="space-y-4">
          <div>
            <label
              htmlFor="test-context"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('test.request')}
            </label>
            <textarea
              id="test-context"
              rows={6}
              dir="ltr"
              value={testInput}
              disabled={testMutation.isPending}
              aria-invalid={!!(testInputError || testFailure)}
              aria-describedby={
                testInputError || testFailure ? 'test-error' : undefined
              }
              onChange={(e) => {
                setTestInput(e.target.value);
                setTestInputError('');
                testMutation.reset();
              }}
              className={`w-full rounded-md border px-3 py-2 font-mono text-sm shadow-sm focus:ring-1 focus:outline-none ${testInputError ? 'border-danger focus:border-danger focus:ring-danger' : 'border-line-strong focus:border-accent focus:ring-accent'}`}
            />
            {testInputError && (
              <p
                id="test-error"
                role="alert"
                className="mt-1 text-xs text-danger"
              >
                {testInputError}
              </p>
            )}
          </div>

          {testFailure && <Alert id="test-error">{testFailure}</Alert>}
          <Button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            loading={testMutation.isPending}
            loadingLabel={t('test.running')}
          >
            {t('test.run')}
          </Button>
        </form>

        {testResult && (
          <div className="rounded-md bg-sunken border border-line p-4">
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-subtle">
              {t('test.result')}
            </p>
            <p
              role="status"
              data-testid="policy-test-outcome"
              className="mb-2 text-sm text-fg"
            >
              {testResult.matched
                ? t(
                    testResult.effect === 'DENY'
                      ? 'test.matchedDeny'
                      : 'test.matchedAllow',
                  )
                : t('test.notMatched')}
            </p>
            <pre dir="ltr" className="overflow-auto font-mono text-sm text-fg">
              {JSON.stringify(testResult, null, 2)}
            </pre>
          </div>
        )}
      </section>

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={
          <>
            {t('detail.deleteMessage', { name: policy.name })}
            <ConfirmationReason error={deleteMutation.error} />
          </>
        }
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => {
          deleteMutation.reset();
          setShowDelete(false);
        }}
      />
    </div>
  );
}
