import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCustomAttributes,
  getUserAttributes,
  updateUserAttributes,
  type CustomAttribute,
  type UserAttribute,
} from '../../api/customAttributes';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';
import { Alert, Button, Card, EmptyState, Input, QueryState } from '../ui';

type Props = { realmName: string; userId: string };

export default function UserAttributesSection({ realmName, userId }: Props) {
  const { t } = useT('users');
  const definitions = useQuery({
    queryKey: ['custom-attributes', realmName],
    queryFn: () => getCustomAttributes(realmName),
    meta: { feedback: 'local' },
  });
  const values = useQuery({
    queryKey: ['userAttributes', realmName, userId],
    queryFn: () => getUserAttributes(realmName, userId),
    enabled: !!definitions.data?.length,
    meta: { feedback: 'local' },
  });

  return (
    <Card>
      <h2 className="mb-4 text-lg font-semibold text-fg">
        {t('attributes.title')}
      </h2>
      <QueryState
        query={definitions}
        loading={t('attributes.loading')}
        failed={t('attributes.definitionsFailed')}
        empty={
          !definitions.data?.length && (
            <EmptyState title={t('attributes.empty')} />
          )
        }
      >
        <QueryState
          query={values}
          loading={t('attributes.loading')}
          failed={t('attributes.loadFailed')}
          notFound={t('detail.notFound')}
        >
          {definitions.data && values.data && (
            <AttributeForm
              realmName={realmName}
              userId={userId}
              definitions={definitions.data}
              values={values.data}
            />
          )}
        </QueryState>
      </QueryState>
    </Card>
  );
}

function displayValue(type: CustomAttribute['type'], value: string) {
  if (type !== 'boolean') return value;
  if (['true', '1', 'yes'].includes(value.toLowerCase())) return 'true';
  if (['false', '0', 'no'].includes(value.toLowerCase())) return 'false';
  return value;
}

function AttributeForm({
  realmName,
  userId,
  definitions,
  values,
}: Props & {
  definitions: CustomAttribute[];
  values: UserAttribute[];
}) {
  const { t } = useT('users');
  const canWrite = useCanWriteRealm(realmName);
  const cache = useQueryClient();
  const notify = useNotify();
  const form = useRef<HTMLFormElement>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const stored = new Map(values.map((row) => [row.attributeId, row.value]));
  const fields = definitions.map((def) => {
    const saved = displayValue(def.type, stored.get(def.id) ?? '');
    const value = edits[def.id] ?? saved;
    return { ...def, saved, value };
  });
  const changed = fields.filter((field) => field.value !== field.saved);

  const save = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateUserAttributes(
        realmName,
        userId,
        Object.fromEntries(changed.map(({ name, value }) => [name, value])),
      ),
    onSuccess: (updated) => {
      cache.setQueryData(['userAttributes', realmName, userId], updated);
      cache.invalidateQueries({ queryKey: ['users', realmName] });
      setEdits({});
      notify('success', ['users', 'attributes.saved']);
    },
  });
  const failure =
    save.isError && !isAuthInterruption(save.error)
      ? normalizeApiError(save.error, {})
      : null;
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [invalid, save.error]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canWrite || !changed.length || save.isPending) return;
    const errors: Record<string, string> = {};
    for (const { id, type, required, value, saved } of fields) {
      if (!value.trim() && (required || (type === 'multi-select' && saved))) {
        errors[id] = t('common:errors.required');
      } else if (type === 'text' && /[<>]/.test(value) && value !== saved) {
        errors[id] = t('common:errors.noHtml');
      }
    }
    setInvalid(errors);
    if (!Object.keys(errors).length) save.mutate();
  }

  return (
    <form ref={form} onSubmit={submit} className="space-y-4">
      <fieldset
        disabled={!canWrite || save.isPending}
        className="grid gap-4 sm:grid-cols-2"
      >
        {fields.map(
          ({
            id,
            name,
            displayName,
            type,
            options,
            required,
            value,
            saved,
          }) => {
            const fieldId = 'user-attribute-' + id;
            const errors = failure?.fieldErrors;
            const error =
              invalid[id] ??
              (
                errors?.['attributes.' + name] ??
                (errors && Object.hasOwn(errors, name)
                  ? errors[name]
                  : undefined)
              )?.join(' ');
            const label = required
              ? t('attributes.required', { label: displayName })
              : displayName;
            function change(next: string) {
              setEdits({ ...edits, [id]: next });
              if (invalid[id]) setInvalid({});
              if (save.isError) save.reset();
            }
            if (type === 'text' || type === 'number') {
              return (
                <Input
                  key={id}
                  id={fieldId}
                  label={label}
                  type={type}
                  step={type === 'number' ? 'any' : undefined}
                  value={value}
                  aria-required={required}
                  onChange={(e) => change(e.target.value)}
                  error={error}
                />
              );
            }
            const multiple = type === 'multi-select';
            const choices =
              type === 'boolean' ? ['true', 'false'] : (options ?? []);
            const selected =
              multiple && value
                ? value.split(',').map((part) => part.trim())
                : [value];
            // A removed option stays visible until the admin replaces it.
            const previous = selected.filter(
              (item) => item && !choices.includes(item),
            );
            return (
              <div key={id} className="space-y-1.5">
                <label
                  className="block text-sm font-medium text-fg"
                  htmlFor={fieldId}
                >
                  {label}
                </label>
                <select
                  className="w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
                  id={fieldId}
                  multiple={multiple}
                  value={multiple ? selected : value}
                  aria-required={required || !!saved}
                  aria-invalid={!!error}
                  aria-describedby={error ? fieldId + '-error' : undefined}
                  onChange={(e) =>
                    change(
                      multiple
                        ? Array.from(e.target.selectedOptions)
                            .filter((o) => !o.disabled)
                            .map((o) => o.value)
                            .join(',')
                        : e.target.value,
                    )
                  }
                >
                  {!multiple && (
                    <option value="" disabled={required || !!saved}>
                      {t('common:status.none')}
                    </option>
                  )}
                  {previous.map((item) => (
                    <option key={item} disabled value={item}>
                      {item}
                    </option>
                  ))}
                  {choices.map((item) => (
                    <option key={item} value={item}>
                      {type === 'boolean'
                        ? item === 'true'
                          ? t('common:status.yes')
                          : t('common:status.no')
                        : item}
                    </option>
                  ))}
                </select>
                {error && (
                  <p className="text-sm text-danger-fg" id={fieldId + '-error'}>
                    {error}
                  </p>
                )}
              </div>
            );
          },
        )}
      </fieldset>
      {failure && <Alert>{failure.message}</Alert>}
      {canWrite && (
        <div className="flex justify-end">
          <Button
            type="submit"
            disabled={!changed.length}
            loading={save.isPending}
          >
            {t('attributes.save')}
          </Button>
        </div>
      )}
    </form>
  );
}
