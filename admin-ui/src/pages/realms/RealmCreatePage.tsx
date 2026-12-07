import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createRealm } from '../../api/realms';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { SectionHeader, Card, Input, Switch, Button, Alert } from '../../components/ui';
import { useT } from '../../i18n';

export default function RealmCreatePage() {
  const { t } = useT('realms');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    name: '',
    displayName: '',
    enabled: true,
    accessTokenLifespan: 300,
    refreshTokenLifespan: 1800,
  });

  const mutation = useMutation({
    mutationFn: () => createRealm(form),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realms'] });
      navigate('/console/realms');
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  return (
    <div className="mx-auto max-w-2xl">
      <SectionHeader title={t('create.title')} hint={t('create.hint')} />

      <Card padding="lg">
        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <Input
              id="realmName"
              name="name"
              label={t('create.name')}
              type="text"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={t('create.namePlaceholder')}
              hint={t('create.nameHint')}
              dir="ltr"
            />
          </div>

          <Input
            id="displayName"
            name="displayName"
            label={t('create.displayName')}
            type="text"
            value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.target.value })}
            placeholder={t('create.displayNamePlaceholder')}
          />

          <div className="grid grid-cols-2 gap-4">
            <Input
              id="accessTokenLifespan"
              name="accessTokenLifespan"
              label={t('create.accessTokenLifespan')}
              type="number"
              min={1}
              value={form.accessTokenLifespan}
              onChange={(e) =>
                setForm({ ...form, accessTokenLifespan: Number(e.target.value) })
              }
            />
            <Input
              id="refreshTokenLifespan"
              name="refreshTokenLifespan"
              label={t('create.refreshTokenLifespan')}
              type="number"
              min={1}
              value={form.refreshTokenLifespan}
              onChange={(e) =>
                setForm({ ...form, refreshTokenLifespan: Number(e.target.value) })
              }
            />
          </div>

          <Switch
            checked={form.enabled}
            onChange={(enabled) => setForm({ ...form, enabled })}
            label={t('common:status.enabled')}
          />

          {mutation.isError && (
            <Alert variant="danger">
              {getErrorMessage(mutation.error, t('create.failed'))}
            </Alert>
          )}

          <div className="flex justify-end gap-3 border-t border-line pt-4">
            <Button
              type="button"
              variant="secondary"
              onClick={() => navigate('/console/realms')}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? t('create.creating') : t('create.submit')}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
