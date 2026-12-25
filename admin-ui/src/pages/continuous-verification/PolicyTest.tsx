import { useEffect, useId, useRef, useState } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { Alert, Button, EmptyState, QueryState } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useQuery } from '@tanstack/react-query';
import {
  listSessionProfiles,
  POLICY_SIGNALS,
  testRiskPolicy,
  type ConditionResult,
  type PolicySignal,
  type PolicyTestInput,
  type PolicyTestTarget,
} from '../../api/continuousVerification';
import { useT } from '../../i18n';
import { SignalLabel } from './PolicyConditions';

function ResultNode({ node }: { node: ConditionResult }) {
  const { t } = useT('continuous-verification');
  return (
    <li className="ms-3 border-s border-line ps-3 py-1">
      {'signal' in node ? (
        <SignalLabel signal={node.signal} />
      ) : node.operator === 'all' ? (
        t('conditions.all')
      ) : (
        t('conditions.any')
      )}
      <span
        className={`ms-3 font-medium ${node.matched ? 'text-success-fg' : 'text-muted'}`}
      >
        {node.matched ? t('test.matched') : t('test.unmatched')}
      </span>
      {'children' in node && (
        <ul>
          {node.children.map((child, i) => (
            <ResultNode key={i} node={child} />
          ))}
        </ul>
      )}
    </li>
  );
}

export default function PolicyTest({
  realm,
  target,
}: {
  realm: string;
  target: PolicyTestTarget | null;
}) {
  const { t } = useT('continuous-verification');
  const id = useId();
  const sessionField = useRef<HTMLInputElement>(null);
  const [useSession, setUseSession] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [signals, setSignals] = useState<PolicySignal[]>([]);
  const sessions = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['policyTestSessions', realm],
    queryFn: () => listSessionProfiles(realm, { max: 200 }),
    enabled: useSession,
    retry: false,
  });
  const test = useActionMutation({
    feedback: 'local',
    mutationFn: (input: PolicyTestInput) => testRiskPolicy(realm, input),
  });
  const input =
    target && (!useSession || sessionId.trim())
      ? {
          ...target,
          ...(useSession ? { sessionId: sessionId.trim() } : { signals }),
        }
      : null;
  // A response for an earlier draft or signal set cannot describe the current inputs.
  const current =
    !!input && JSON.stringify(test.variables) === JSON.stringify(input);
  const result = current ? test.data : undefined;
  const failure =
    current && test.isError && !isAuthInterruption(test.error)
      ? normalizeApiError(test.error, { fallback: t('test.failed') })
      : null;

  useEffect(() => {
    if (test.isError && normalizeApiError(test.error).fieldErrors.sessionId)
      sessionField.current?.focus();
  }, [test.isError, test.error]);

  return (
    <fieldset
      className="min-w-0 space-y-3 rounded-md border border-line bg-sunken p-4 text-sm text-fg"
      onKeyDown={(event) => {
        // Enter in a test control must never submit the surrounding policy editor.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          if (input && !test.isPending && !event.nativeEvent.isComposing)
            test.mutate(input);
        }
      }}
    >
      <legend className="px-1 font-medium">{t('test.title')}</legend>
      <p className="text-subtle">{t('test.hint')}</p>
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={id}
            checked={!useSession}
            onChange={() => setUseSession(false)}
          />
          {t('test.manual')}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={id}
            checked={useSession}
            onChange={() => setUseSession(true)}
          />
          {t('test.session')}
        </label>
      </div>
      {useSession ? (
        <div>
          <label htmlFor={id} className="mb-1 block">
            {t('test.sessionId')}
          </label>
          <input
            id={id}
            ref={sessionField}
            aria-invalid={!!failure?.fieldErrors.sessionId}
            aria-describedby={failure ? id + '-error' : undefined}
            list={`${id}-sessions`}
            value={sessionId}
            dir="ltr"
            autoComplete="off"
            className="w-full max-w-lg rounded-md border border-line-strong bg-surface p-2 focus:ring-2 focus:ring-accent"
            onChange={(event) => setSessionId(event.target.value)}
          />
          <QueryState
            query={sessions}
            loading={t('highRisk.loading')}
            failed={t('test.sessionsFailed')}
            empty={
              !sessions.data?.items.length && (
                <EmptyState title={t('test.noSessions')} />
              )
            }
          >
            <datalist id={`${id}-sessions`}>
              {sessions.data?.items.map((session) => (
                <option key={session.sessionId} value={session.sessionId} />
              ))}
            </datalist>
          </QueryState>
          <p className="mt-1 text-subtle">{t('test.sessionHint')}</p>
        </div>
      ) : (
        <div className="flex flex-wrap gap-4">
          {POLICY_SIGNALS.map((signal) => (
            <label className="flex items-center gap-2" key={signal}>
              <input
                type="checkbox"
                checked={signals.includes(signal)}
                onChange={(event) =>
                  setSignals(
                    event.target.checked
                      ? [...signals, signal]
                      : signals.filter((s) => s !== signal),
                  )
                }
              />
              <SignalLabel signal={signal} />
            </label>
          ))}
        </div>
      )}
      <Button
        variant="secondary"
        disabled={!input}
        onClick={() => input && test.mutate(input)}
        loading={test.isPending}
        loadingLabel={t('test.testing')}
      >
        {t('test.title')}
      </Button>
      {failure && (
        <Alert
          id={id + '-error'}
          title={
            failure.message !== t('test.failed') ? t('test.failed') : undefined
          }
        >
          {failure.message}
        </Alert>
      )}
      <div aria-live="polite">
        {result && (
          <>
            <p className="font-semibold">
              {result.matched ? t('test.yes') : t('test.no')}
            </p>
            {!result.inScope && <p>{t('test.outOfScope')}</p>}
            {result.tree ? (
              <ul>
                <ResultNode node={result.tree} />
              </ul>
            ) : (
              <p>{t('conditions.neverMatches')}</p>
            )}
          </>
        )}
      </div>
    </fieldset>
  );
}
