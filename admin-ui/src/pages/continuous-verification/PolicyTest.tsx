import { useId, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  listSessionProfiles, POLICY_SIGNALS, testRiskPolicy,
  type ConditionResult, type PolicySignal, type PolicyTestInput, type PolicyTestTarget,
} from '../../api/continuousVerification';
import { useT } from '../../i18n';
import { SignalLabel } from './PolicyConditions';

function ResultNode({ node }: { node: ConditionResult }) {
  const { t } = useT('continuous-verification');
  return (
    <li className="ms-3 border-s border-line ps-3 py-1">
      {'signal' in node
        ? <SignalLabel signal={node.signal} />
        : node.operator === 'all' ? t('conditions.all') : t('conditions.any')}
      <span className={`ms-3 font-medium ${node.matched ? 'text-success-fg' : 'text-muted'}`}>
        {node.matched ? t('test.matched') : t('test.unmatched')}
      </span>
      {'children' in node && (
        <ul>{node.children.map((child, i) => <ResultNode key={i} node={child} />)}</ul>
      )}
    </li>
  );
}

export default function PolicyTest({ realm, target }: { realm: string; target: PolicyTestTarget | null }) {
  const { t } = useT('continuous-verification');
  const id = useId();
  const [useSession, setUseSession] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [signals, setSignals] = useState<PolicySignal[]>([]);
  const { data: sessions, isError: sessionsFailed } = useQuery({
    queryKey: ['policyTestSessions', realm],
    queryFn: () => listSessionProfiles(realm, { max: 200 }),
    enabled: useSession,
    retry: false,
  });
  const test = useMutation({
    mutationFn: (input: PolicyTestInput) => testRiskPolicy(realm, input),
  });
  const input = target && (!useSession || sessionId.trim())
    ? { ...target, ...(useSession ? { sessionId: sessionId.trim() } : { signals }) }
    : null;
  // A response for an earlier draft or signal set cannot describe the current inputs.
  const current = !!input && JSON.stringify(test.variables) === JSON.stringify(input);
  const result = current ? test.data : undefined;

  return (
    <fieldset
      className="min-w-0 space-y-3 rounded-md border border-line bg-sunken p-4 text-sm text-fg"
      onKeyDown={(event) => {
        // Enter in a test control must never submit the surrounding policy editor.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          if (input && !test.isPending && !event.nativeEvent.isComposing) test.mutate(input);
        }
      }}
    >
      <legend className="px-1 font-medium">{t('test.title')}</legend>
      <p className="text-subtle">{t('test.hint')}</p>
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2">
          <input type="radio" name={id} checked={!useSession} onChange={() => setUseSession(false)} />
          {t('test.manual')}
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name={id} checked={useSession} onChange={() => setUseSession(true)} />
          {t('test.session')}
        </label>
      </div>
      {useSession ? (
        <div>
          <label htmlFor={id} className="mb-1 block">{t('test.sessionId')}</label>
          <input id={id} list={`${id}-sessions`} value={sessionId} dir="ltr" autoComplete="off"
            className="w-full max-w-lg rounded-md border border-line-strong bg-surface p-2 focus:ring-2 focus:ring-accent"
            onChange={(event) => setSessionId(event.target.value)} />
          <datalist id={`${id}-sessions`}>
            {sessions?.items.map((session) => <option key={session.sessionId} value={session.sessionId} />)}
          </datalist>
          <p className="mt-1 text-subtle">{t('test.sessionHint')}</p>
          {sessionsFailed && <p role="alert" className="mt-1 text-warning-fg">{t('test.sessionsFailed')}</p>}
        </div>
      ) : (
        <div className="flex flex-wrap gap-4">
          {POLICY_SIGNALS.map((signal) => (
            <label className="flex items-center gap-2" key={signal}>
              <input type="checkbox" checked={signals.includes(signal)}
                onChange={(event) => setSignals(event.target.checked
                  ? [...signals, signal] : signals.filter((s) => s !== signal))} />
              <SignalLabel signal={signal} />
            </label>
          ))}
        </div>
      )}
      <button type="button" disabled={!input || test.isPending} onClick={() => input && test.mutate(input)}
        className="rounded-md border border-line-strong bg-surface px-3 py-2 font-medium text-fg hover:bg-hover disabled:opacity-50">
        {test.isPending ? t('test.testing') : t('test.title')}
      </button>
      {current && test.isError && <p role="alert" className="text-danger-fg">{t('test.failed')}</p>}
      <div aria-live="polite">
        {result && (
          <>
            <p className="font-semibold">{result.matched ? t('test.yes') : t('test.no')}</p>
            {!result.inScope && <p>{t('test.outOfScope')}</p>}
            {result.tree ? <ul><ResultNode node={result.tree} /></ul> : <p>{t('conditions.neverMatches')}</p>}
          </>
        )}
      </div>
    </fieldset>
  );
}
