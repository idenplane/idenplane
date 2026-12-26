import { useActionMutation } from '../../hooks/useActionMutation';
import { useFormFeedback } from '../registration/useFormFeedback';
import { QueryState, Button } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createGroup, getGroups } from '../../api/groups';
import { useT } from '../../i18n';

export default function GroupCreatePage() {
  const { t } = useT('groups');
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    name: '',
    description: '',
    parentId: '',
    requireMfa: false,
  });

  const groupsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['groups', name],
    queryFn: () => getGroups(name!),
    enabled: !!name,
  });
  const { data: groups } = groupsQuery;

  const mutation = useActionMutation({
    success: ['groups', 'create.success'],
    mutationFn: () =>
      createGroup(name!, {
        name: form.name,
        description: form.description || undefined,
        parentId: form.parentId || undefined,
        requireMfa: form.requireMfa,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['groups', name] });
      navigate(`/console/realms/${name}/groups`);
    },
  });

  const feedback = useFormFeedback(mutation.error);
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <QueryState
        query={groupsQuery}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
      >
        <form
          id={feedback.id}
          onSubmit={handleSubmit}
          className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
        >
          <div>
            <label
              htmlFor="field-group-name"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.nameRequired')}
            </label>
            <input
              id="field-group-name"
              type="text"
              required
              {...feedback.field('name')}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="field-group-description"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.description')}
            </label>
            <textarea
              id="field-group-description"
              {...feedback.field('description')}
              value={form.description}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
              }
              rows={3}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="field-group-parentId"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.parent')}
            </label>
            <select
              id="field-group-parentId"
              {...feedback.field('parentId')}
              value={form.parentId}
              onChange={(e) => setForm({ ...form, parentId: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            >
              <option value="">{t('form.noParent')}</option>
              {groups?.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              id="field-group-requireMfa"
              {...feedback.field('requireMfa')}
              checked={form.requireMfa}
              onChange={(e) =>
                setForm({ ...form, requireMfa: e.target.checked })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <span className="text-sm font-medium text-muted">
              {t('form.requireMfa')}
            </span>
          </label>

          {feedback.message}

          <div className="flex justify-end gap-3 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => navigate(`/console/realms/${name}/groups`)}
              className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
            >
              {t('common:actions.cancel')}
            </button>
            <Button type="submit" loading={mutation.isPending}>
              {t('common:actions.create')}
            </Button>
          </div>
        </form>
      </QueryState>
    </div>
  );
}
