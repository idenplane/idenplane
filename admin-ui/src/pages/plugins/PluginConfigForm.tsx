import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import {
  getPluginConfig,
  replacePluginConfig,
  type PluginConfig,
} from '../../api/plugins';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Button, Ltr, QueryState } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useT } from '../../i18n';

const MAX_CONFIG_BYTES = 16 * 1024;

export default function PluginConfigForm({
  name,
  onClose,
}: {
  name: string;
  onClose: () => void;
}) {
  const { t, rich } = useT('plugins');
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState<string>();
  const [replacement, setReplacement] = useState<PluginConfig>();
  const query = useQuery({
    queryKey: ['plugins', name, 'config'],
    queryFn: () => getPluginConfig(name),
    meta: { feedback: 'local' },
    gcTime: 0,
  });
  const save = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (config: PluginConfig) => replacePluginConfig(name, config),
    onSuccess: () => {
      notify('success', ['plugins', 'config.success']);
      void queryClient.invalidateQueries({
        queryKey: ['plugins'],
        exact: true,
      });
      onClose();
    },
  });

  const value = draft ?? JSON.stringify(query.data, null, 2);
  const failure =
    save.isError && !isAuthInterruption(save.error)
      ? normalizeApiError(save.error, {})
      : undefined;
  const error = invalid ?? failure?.fieldErrors.config?.[0] ?? failure?.message;
  useEffect(() => {
    if (error && !replacement) input.current?.focus();
  }, [error, replacement]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (replacement || save.isPending) return;
    let config: unknown;
    try {
      config = JSON.parse(value);
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        setInvalid(t('config.invalid'));
        return;
      }
      if (
        new TextEncoder().encode(JSON.stringify(config)).length >
        MAX_CONFIG_BYTES
      ) {
        setInvalid(t('config.tooLarge'));
        return;
      }
    } catch {
      setInvalid(t('config.invalid'));
      return;
    }
    setReplacement(config as PluginConfig);
  }

  return (
    <form
      onSubmit={submit}
      className="mt-4 space-y-3 border-t border-line pt-4"
    >
      <QueryState
        query={query}
        loading={t('config.loading')}
        failed={t('config.loadFailed')}
        notFound={t('config.notFound')}
      >
        <label htmlFor={id} className="block text-sm font-medium text-fg">
          {t('config.label')}
        </label>
        <div id={`${id}-hint`} className="space-y-1 text-sm text-subtle">
          <p>{t('config.hint')}</p>
          <p className="text-warning-fg">{t('config.warning')}</p>
        </div>
        <textarea
          ref={input}
          id={id}
          dir="ltr"
          rows={10}
          spellCheck={false}
          autoComplete="off"
          className="w-full rounded-md border border-line-strong bg-canvas p-3 font-mono text-sm text-fg focus:ring-2 focus:ring-accent"
          value={value}
          disabled={save.isPending}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(undefined);
            if (save.isError) save.reset();
          }}
        />
        {error && (
          <p id={`${id}-error`} className="text-sm text-danger-fg">
            {error}
          </p>
        )}
        {replacement && (
          <ConfirmDialog
            isOpen
            title={t('config.replace')}
            message={rich('config.confirm', { name: <Ltr>{name}</Ltr> })}
            confirmText={t('config.replace')}
            onConfirm={() => save.mutateAsync(replacement)}
            onClose={() => setReplacement(undefined)}
          />
        )}
        <Button type="submit" className="me-2" loading={save.isPending}>
          {t('config.replace')}
        </Button>
      </QueryState>
      <Button variant="secondary" disabled={save.isPending} onClick={onClose}>
        {t('common:actions.cancel')}
      </Button>
    </form>
  );
}
