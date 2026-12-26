import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPlugins,
  enablePlugin,
  disablePlugin,
  deletePlugin,
  type Plugin,
} from '../../api/plugins';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Button, EmptyState, Ltr, QueryState } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useT } from '../../i18n';
import PluginConfigForm from './PluginConfigForm';

const actions = {
  enable: { request: enablePlugin, success: 'enable.success' },
  disable: { request: disablePlugin, success: 'disable.success' },
  delete: { request: deletePlugin, success: 'delete.success' },
} as const;
type Action = keyof typeof actions;

function PluginCard({ plugin }: { plugin: Plugin }) {
  const { t, rich } = useT('plugins');
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [action, setAction] = useState<Action | null>(null);
  const [editing, setEditing] = useState(false);

  const change = useActionMutation({
    feedback: 'local',
    mutationFn: async (operation: Action) => {
      await actions[operation].request(plugin.name);
    },
    onSuccess: (_, operation) => {
      notify('success', ['plugins', actions[operation].success]);
      return queryClient.invalidateQueries({
        queryKey: ['plugins'],
        exact: true,
      });
    },
  });

  return (
    <div
      className={`flex min-w-0 flex-col rounded-lg border border-line bg-surface p-6 shadow-sm ${editing ? 'col-span-full' : ''}`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="break-all font-semibold text-fg">
              <Ltr>{plugin.name}</Ltr>
            </h3>
            <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">
              <Ltr>v{plugin.version}</Ltr>
            </span>
          </div>
          <p className="mt-1 text-sm text-subtle">{plugin.description}</p>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-subtle">
            {plugin.author && (
              <span>{t('card.by', { author: plugin.author })}</span>
            )}
            {plugin.homepage && (
              <a
                href={plugin.homepage}
                target="_blank"
                rel="noreferrer"
                className="text-accent hover:text-accent"
              >
                {t('card.homepage')}
              </a>
            )}
          </div>
        </div>

        {/* Toggle */}
        <button
          type="button"
          role="switch"
          aria-checked={plugin.enabled}
          aria-label={t('card.toggle', { name: plugin.name })}
          disabled={editing || change.isPending}
          aria-busy={change.isPending && action !== 'delete'}
          onClick={() => setAction(plugin.enabled ? 'disable' : 'enable')}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:ring-2 focus:ring-accent focus:ring-offset-2 focus:outline-none disabled:opacity-50 aria-busy:animate-pulse ${plugin.enabled ? 'bg-accent' : 'bg-active'}`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-surface shadow transition-transform ${plugin.enabled ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0'}`}
          />
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${plugin.enabled ? 'bg-success-soft text-success-fg' : 'bg-sunken text-subtle'}`}
        >
          {plugin.enabled
            ? t('common:status.enabled')
            : t('common:status.disabled')}
        </span>
        {!editing && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={change.isPending}
              onClick={() => setEditing(true)}
            >
              {t('config.open')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={change.isPending}
              loading={change.isPending && action === 'delete'}
              onClick={() => setAction('delete')}
            >
              {t('common:actions.delete')}
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <PluginConfigForm
          name={plugin.name}
          onClose={() => setEditing(false)}
        />
      )}
      {action && (
        <ConfirmDialog
          isOpen
          title={t(`${action}.title`)}
          message={rich(`${action}.message`, {
            name: <Ltr>{plugin.name}</Ltr>,
          })}
          onConfirm={() => change.mutateAsync(action)}
          onClose={() => setAction(null)}
        />
      )}
    </div>
  );
}

export default function PluginsPage() {
  const { t } = useT('plugins');
  const query = useQuery({
    queryKey: ['plugins'],
    queryFn: getPlugins,
    meta: { feedback: 'local' },
    gcTime: 0,
  });
  const plugins = query.data ?? [];

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
        <p className="mt-1 text-sm text-subtle">{t('subtitle')}</p>
      </div>
      <QueryState
        query={query}
        loading={t('loading')}
        failed={t('loadFailed')}
        empty={plugins.length === 0 && <EmptyState title={t('empty')} />}
      >
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {plugins.map((plugin) => (
            <PluginCard key={plugin.name} plugin={plugin} />
          ))}
        </div>
      </QueryState>
    </div>
  );
}
