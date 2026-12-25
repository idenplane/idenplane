import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getWebhookEventTypes,
  type WebhookEventType,
} from '../../api/webhooks';
import { EmptyState, Ltr, QueryState } from '../ui';
import { hasTranslation, useT, type TranslationKey } from '../../i18n';

const CATEGORIES: WebhookEventType['category'][] = [
  'login',
  'registration',
  'admin',
  'nhi',
];

/** Whether a subscription entry covers an event type (as the server matches). */
function eventTypeMatches(pattern: string, eventType: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) return eventType.startsWith(pattern.slice(0, -1));
  return pattern === eventType;
}

interface Props {
  realmName: string;
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
}

/**
 * The event types a webhook subscribes to, from the server's list
 * (GET .../webhooks/event-types), so the form never offers a type the
 * server does not send. Offers `*` and a `prefix.*` wildcard per prefix,
 * and keeps entries that are not in the list visible so they can be removed.
 * Each type's description comes from the `webhooks` namespace (`event.<type>`),
 * or is the server's English text for a type the console does not know yet.
 */
export default function WebhookEventTypePicker({
  realmName,
  value,
  onChange,
  disabled,
}: Props) {
  const { t, rich } = useT('webhooks');
  const describe = (e: WebhookEventType) => {
    const key = `event.${e.type}`;
    return hasTranslation('webhooks', key)
      ? t(key as TranslationKey<'webhooks'>)
      : e.description;
  };
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['webhook-event-types', realmName],
    queryFn: () => getWebhookEventTypes(realmName),
    staleTime: Infinity,
  });

  const eventTypes = query.data ?? [];
  const toggle = (entry: string) =>
    onChange(
      value.includes(entry)
        ? value.filter((v) => v !== entry)
        : [...value, entry],
    );

  const prefixes = [...new Set(eventTypes.map((e) => e.type.split('.')[0]))];
  const wildcards = ['*', ...prefixes.map((p) => `${p}.*`)];
  const known = new Set([...eventTypes.map((e) => e.type), ...wildcards]);
  const others = value.filter((v) => !known.has(v));
  const categories = CATEGORIES;

  const checkbox = (entry: string, label: ReactNode, title?: string) => {
    const coveredBy = value.find(
      (p) => p !== entry && p.includes('*') && eventTypeMatches(p, entry),
    );
    return (
      <label key={entry} className="flex items-start gap-2" title={title}>
        <input
          type="checkbox"
          aria-label={entry}
          checked={value.includes(entry) || !!coveredBy}
          disabled={disabled || (!!coveredBy && !value.includes(entry))}
          onChange={() => toggle(entry)}
          className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        <span className="text-sm text-muted">
          {label}
          {coveredBy && !value.includes(entry) && (
            <span className="ms-1 text-xs text-subtle">
              {rich('picker.coveredBy', { pattern: <Ltr>{coveredBy}</Ltr> })}
            </span>
          )}
        </span>
      </label>
    );
  };

  return (
    <QueryState
      query={query}
      loading={t('picker.loading')}
      failed={t('picker.loadFailed')}
      empty={
        !eventTypes.length &&
        !value.length && <EmptyState title={t('picker.empty')} />
      }
    >
      <div className="space-y-4">
        <div>
          <h3 className="mb-2 text-sm font-semibold text-fg">
            {t('picker.wildcards')}
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {wildcards.map((w) =>
              checkbox(
                w,
                <>
                  <code>{w}</code>{' '}
                  {w === '*'
                    ? t('picker.allEvents')
                    : rich('picker.everyPrefix', {
                        prefix: <Ltr>{w.slice(0, -2)}</Ltr>,
                      })}
                </>,
              ),
            )}
          </div>
        </div>

        {categories.map((category) => {
          const types = eventTypes.filter((e) => e.category === category);
          if (types.length === 0) return null;
          return (
            <div key={category}>
              <h3 className="text-sm font-semibold text-fg">
                {t(`category.${category}`)}
              </h3>
              <p className="mb-2 text-xs text-subtle">
                {t(`category.${category}Help`)}
              </p>
              <div className="grid grid-cols-2 gap-2">
                {types.map((e) =>
                  checkbox(e.type, <code>{e.type}</code>, describe(e)),
                )}
              </div>
            </div>
          );
        })}

        {others.length > 0 && (
          <div data-testid="webhook-other-event-types">
            <h3 className="text-sm font-semibold text-fg">
              {t('picker.others')}
            </h3>
            <p className="mb-2 text-xs text-subtle">{t('picker.othersHelp')}</p>
            <div className="grid grid-cols-2 gap-2">
              {others.map((other) =>
                checkbox(
                  other,
                  <>
                    <code>{other}</code>
                    {!eventTypes.some((e) =>
                      eventTypeMatches(other, e.type),
                    ) && (
                      <span className="ms-1 text-xs text-danger-fg">
                        {t('picker.neverSent')}
                      </span>
                    )}
                  </>,
                ),
              )}
            </div>
          </div>
        )}
      </div>
    </QueryState>
  );
}
