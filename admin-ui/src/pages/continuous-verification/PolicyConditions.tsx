import { useId, useLayoutEffect, useRef } from 'react';
import { POLICY_SIGNALS, type PolicySignal } from '../../api/continuousVerification';
import { useT, type TranslationKey } from '../../i18n';

const MAX_DEPTH = 5;
const MAX_NODES = 32;

const signalKeys: Record<PolicySignal, TranslationKey<'continuous-verification'>> = {
  device_posture: 'signal.devicePosture',
  network_context: 'signal.networkContext',
  behavioral_biometrics: 'signal.behavioralBiometrics',
  impossible_travel: 'signal.impossibleTravel',
};

export function SignalLabel({ signal }: { signal: PolicySignal }) {
  const { t } = useT('continuous-verification');
  return t(signalKeys[signal]);
}

export type ConditionDraft =
  | { signal: PolicySignal | '' }
  | { all: ConditionDraft[] }
  | { any: ConditionDraft[] };

function nodeCount(node: ConditionDraft): number {
  if ('signal' in node) return 1;
  const children = 'all' in node ? node.all : node.any;
  return children.reduce((sum, child) => sum + nodeCount(child), 1);
}

interface NodeProps {
  value: ConditionDraft;
  onChange: (value: ConditionDraft) => void;
  onRemove?: () => void;
  path: string;
  depth: number;
  remaining: number;
}

const control = 'min-w-0 max-w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-sm text-fg focus-visible:ring-2 focus-visible:ring-accent';
const button = `${control} hover:bg-hover disabled:opacity-50`;

function ConditionNode({ value, onChange, onRemove, path, depth, remaining }: NodeProps) {
  const { t } = useT('continuous-verification');
  const id = useId();
  const group = useRef<HTMLSelectElement>(null);
  const wrapping = useRef(false);
  useLayoutEffect(() => {
    if (wrapping.current) {
      group.current?.focus();
      wrapping.current = false;
    }
  }, [value]);
  const remove = onRemove && (
    <button type="button" className="text-sm text-danger-fg underline"
      aria-label={t('conditions.removeAt', { path })} onClick={onRemove}>
      {t('conditions.remove')}
    </button>
  );

  if ('signal' in value) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-muted">{t('conditions.signal', { path })}</label>
        <select id={id} required autoFocus={!value.signal} className={control} value={value.signal}
          onChange={(event) => onChange({ signal: event.target.value as PolicySignal })}>
          <option value="" disabled>{t('conditions.choose')}</option>
          {POLICY_SIGNALS.map((signal) => (
            <option key={signal} value={signal}>{t(signalKeys[signal])}</option>
          ))}
        </select>
        {remove}
        {depth === 1 && (
          <button type="button" className={button} onClick={() => {
            wrapping.current = true;
            onChange({ all: [value] });
          }}>
            {t('conditions.wrap')}
          </button>
        )}
      </div>
    );
  }

  const all = 'all' in value;
  const children = all ? value.all : value.any;
  function change(next: ConditionDraft[]) {
    onChange(all ? { all: next } : { any: next });
  }

  return (
    <fieldset className="min-w-0 space-y-3 rounded-md border border-line p-2 sm:p-3">
      <legend className="px-1 text-sm font-medium text-fg">{t('conditions.group', { path })}</legend>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={id} className="sr-only">{t('conditions.match', { path })}</label>
        <select id={id} ref={group} className={control} value={all ? 'all' : 'any'}
          onChange={(event) => onChange(event.target.value === 'all' ? { all: children } : { any: children })}>
          <option value="all">{t('conditions.all')}</option>
          <option value="any">{t('conditions.any')}</option>
        </select>
        {remove}
      </div>
      {children.map((child, index) => (
        <ConditionNode key={index} value={child} path={`${path}.${index + 1}`}
          depth={depth + 1} remaining={remaining}
          onChange={(next) => change(children.map((item, i) => i === index ? next : item))}
          onRemove={() => {
            change(children.filter((_, i) => i !== index));
            group.current?.focus();
          }}
        />
      ))}
      {children.length === 0 && <p className="text-sm text-subtle">{t('conditions.empty')}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={remaining < 1}
          onClick={() => change([...children, { signal: '' }])}>
          {t('conditions.addSignal')}
        </button>
        <button type="button" className={button} disabled={depth + 2 > MAX_DEPTH || remaining < 2}
          onClick={() => change([...children, { any: [{ signal: '' }] }])}>
          {t('conditions.addGroup')}
        </button>
      </div>
    </fieldset>
  );
}

export default function PolicyConditions({ value, onChange }: Pick<NodeProps, 'value' | 'onChange'>) {
  const { t } = useT('continuous-verification');
  return (
    <div className="space-y-2">
      <h3 className="font-medium text-fg">{t('conditions.title')}</h3>
      <p className="text-sm text-subtle">
        {t('conditions.hint', { depth: MAX_DEPTH, nodes: MAX_NODES })}
      </p>
      <ConditionNode value={value} onChange={onChange} path="1" depth={1}
        remaining={MAX_NODES - nodeCount(value)} />
    </div>
  );
}
