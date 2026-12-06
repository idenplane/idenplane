import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getWebhookEventTypes, type WebhookEventType } from '../../api/webhooks';

const CATEGORY_LABELS: Record<WebhookEventType['category'], string> = {
  login: 'Login events',
  registration: 'Registration events',
  admin: 'Admin changes',
  nhi: 'Non-human identities',
};

const CATEGORY_HELP: Record<WebhookEventType['category'], string> = {
  login: "Sent while the realm's login events are on.",
  registration: 'Sent by the registration API.',
  admin: "Sent while the realm's admin events are on.",
  nhi: 'Sent by the credential rotation policies.',
};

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
 */
export default function WebhookEventTypePicker({ realmName, value, onChange, disabled }: Props) {
  const { data: eventTypes, isLoading, isError } = useQuery({
    queryKey: ['webhook-event-types', realmName],
    queryFn: () => getWebhookEventTypes(realmName),
    staleTime: Infinity,
  });

  if (isLoading) return <div className="text-sm text-subtle">Loading event types...</div>;
  if (isError || !eventTypes) {
    return <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">Failed to load the event types.</div>;
  }

  const toggle = (entry: string) =>
    onChange(value.includes(entry) ? value.filter((t) => t !== entry) : [...value, entry]);

  const prefixes = [...new Set(eventTypes.map((e) => e.type.split('.')[0]))];
  const wildcards = ['*', ...prefixes.map((p) => `${p}.*`)];
  const known = new Set([...eventTypes.map((e) => e.type), ...wildcards]);
  const others = value.filter((t) => !known.has(t));
  const categories = Object.keys(CATEGORY_LABELS) as WebhookEventType['category'][];

  const checkbox = (entry: string, label: ReactNode, title?: string) => {
    const coveredBy = value.find((p) => p !== entry && p.includes('*') && eventTypeMatches(p, entry));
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
            <span className="ms-1 text-xs text-subtle">(in {coveredBy})</span>
          )}
        </span>
      </label>
    );
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-fg">Wildcards</h3>
        <div className="grid grid-cols-2 gap-2">
          {wildcards.map((w) =>
            checkbox(
              w,
              <>
                <code>{w}</code> {w === '*' ? '(all events, including future ones)' : `(every ${w.slice(0, -2)} event)`}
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
            <h3 className="text-sm font-semibold text-fg">{CATEGORY_LABELS[category]}</h3>
            <p className="mb-2 text-xs text-subtle">{CATEGORY_HELP[category]}</p>
            <div className="grid grid-cols-2 gap-2">
              {types.map((e) => checkbox(e.type, <code>{e.type}</code>, e.description))}
            </div>
          </div>
        );
      })}

      {others.length > 0 && (
        <div data-testid="webhook-other-event-types">
          <h3 className="text-sm font-semibold text-fg">Other subscriptions</h3>
          <p className="mb-2 text-xs text-subtle">
            Saved earlier or through the API. One marked "never sent" matches no event type the server sends: uncheck
            it to remove it.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {others.map((t) =>
              checkbox(
                t,
                <>
                  <code>{t}</code>
                  {!eventTypes.some((e) => eventTypeMatches(t, e.type)) && (
                    <span className="ms-1 text-xs text-danger-fg">(never sent)</span>
                  )}
                </>,
              ),
            )}
          </div>
        </div>
      )}
    </div>
  );
}
