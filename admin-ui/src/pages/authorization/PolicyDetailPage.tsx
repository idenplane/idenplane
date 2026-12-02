import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getPolicy,
  updatePolicy,
  deletePolicy,
  testPolicy,
  type PolicyInput,
  type PolicyTestRequest,
  type PolicyTestResult,
} from '../../api/authorization';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import PolicyFormFields from './PolicyFormFields';
import {
  emptyPolicyForm,
  policyFormFrom,
  policyInputFrom,
  type PolicyFormErrors,
} from './policyForm';

/** A request to start testing from, in the shape the test endpoint takes. */
const TEST_TEMPLATE = JSON.stringify(
  {
    subject: { userId: 'user-id', roles: ['admin'], groups: [], attributes: {} },
    resource: { type: 'report', id: 'report-1', attributes: {} },
    action: 'read',
    environment: { ip: '203.0.113.7' },
  },
  null,
  2,
);

/** The test request in the box, or what is wrong with it. */
function parseTestRequest(text: string): { request?: PolicyTestRequest; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: 'Invalid JSON.' };
  }
  const r = parsed as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: 'Must be a JSON object.' };
  const isObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(r['subject'])) return { error: '"subject" must be an object.' };
  if (!isObject(r['resource'])) return { error: '"resource" must be an object.' };
  if (typeof r['action'] !== 'string' || r['action'] === '') {
    return { error: '"action" must be a non-empty string.' };
  }
  if (r['environment'] !== undefined && !isObject(r['environment'])) {
    return { error: '"environment" must be an object.' };
  }
  return { request: r as unknown as PolicyTestRequest };
}

export default function PolicyDetailPage() {
  const canWrite = useCanWriteRealm();
  const { name, policyId } = useParams<{ name: string; policyId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [showDelete, setShowDelete] = useState(false);
  const [errors, setErrors] = useState<PolicyFormErrors>({});
  const [testInput, setTestInput] = useState(TEST_TEMPLATE);
  const [testInputError, setTestInputError] = useState('');
  const [testResult, setTestResult] = useState<PolicyTestResult | null>(null);

  const [form, setForm] = useState(emptyPolicyForm);

  const { data: policy, isLoading } = useQuery({
    queryKey: ['policy', name, policyId],
    queryFn: () => getPolicy(name!, policyId!),
    enabled: !!name && !!policyId,
  });

  const [seededPolicy, setSeededPolicy] = useState(policy);
  if (policy && policy !== seededPolicy) {
    setSeededPolicy(policy);
    setForm(policyFormFrom(policy));
    setErrors({});
  }

  const updateMutation = useMutation({
    mutationFn: (input: PolicyInput) => updatePolicy(name!, policyId!, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['policy', name, policyId] });
      queryClient.invalidateQueries({ queryKey: ['policies', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deletePolicy(name!, policyId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['policies', name] });
      navigate(`/console/realms/${name}/authorization-policies`);
    },
  });

  const testMutation = useMutation({
    mutationFn: (request: PolicyTestRequest) => testPolicy(name!, policyId!, request),
    onSuccess: (result) => setTestResult(result),
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const { input, errors: found } = policyInputFrom(form, true);
    setErrors(found);
    if (input) updateMutation.mutate(input);
  }

  function handleRunTest(e: FormEvent) {
    e.preventDefault();
    const { request, error } = parseTestRequest(testInput);
    setTestInputError(error ?? '');
    if (request) testMutation.mutate(request);
  }

  if (isLoading) {
    return <div className="text-subtle">Loading policy...</div>;
  }

  if (!policy) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">Policy not found.</div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{policy.name}</h1>
        {canWrite && (
          <button
            onClick={() => setShowDelete(true)}
            className="rounded-md border border-danger-soft bg-surface px-4 py-2 text-sm font-medium text-danger hover:bg-danger-soft"
          >
            Delete Policy
          </button>
        )}
      </div>

      {/* Edit form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">Policy Settings</h2>

        <PolicyFormFields form={form} errors={errors} onChange={setForm} />

        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {getErrorMessage(updateMutation.error, 'Failed to update policy.')}
          </div>
        )}

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            Policy updated successfully.
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">Read-only: your admin role can't change this realm.</p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>

      {/* Test Policy section */}
      <section className="rounded-lg border border-line bg-surface p-6 shadow-sm space-y-4">
        <h2 className="text-lg font-semibold text-fg">Test Policy</h2>
        <p className="text-sm text-subtle">
          Test this policy alone against a request: the subject, the resource, the action and,
          optionally, the environment. Other policies are not considered.
        </p>

        <form onSubmit={handleRunTest} className="space-y-4">
          <div>
            <label htmlFor="test-context" className="mb-1.5 block text-sm font-medium text-muted">
              Request (JSON)
            </label>
            <textarea
              id="test-context"
              rows={6}
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              className={`w-full rounded-md border px-3 py-2 font-mono text-sm shadow-sm focus:ring-1 focus:outline-none ${testInputError ? 'border-danger focus:border-danger focus:ring-danger' : 'border-line-strong focus:border-accent focus:ring-accent'}`}
            />
            {testInputError && (
              <p className="mt-1 text-xs text-danger">{testInputError}</p>
            )}
          </div>

          {testMutation.isError && (
            <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {getErrorMessage(testMutation.error, 'Test evaluation failed.')}
            </div>
          )}

          <button
            type="submit"
            disabled={!canWrite || testMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {testMutation.isPending ? 'Running...' : 'Run Test'}
          </button>
        </form>

        {testResult !== null && (
          <div className="rounded-md bg-sunken border border-line p-4">
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-subtle">Result</p>
            <p data-testid="policy-test-outcome" className="mb-2 text-sm text-fg">
              {testResult.matched
                ? `Matched: this policy would ${testResult.effect === 'DENY' ? 'deny' : 'allow'} the request.`
                : 'Not matched: this policy does not apply to the request.'}
            </p>
            <pre className="overflow-auto font-mono text-sm text-fg">
              {JSON.stringify(testResult, null, 2)}
            </pre>
          </div>
        )}
      </section>

      <ConfirmDialog
        isOpen={showDelete}
        title="Delete Policy"
        message={`Are you sure you want to delete the policy "${policy.name}"? This action cannot be undone.`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
