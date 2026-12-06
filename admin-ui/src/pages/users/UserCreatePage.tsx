import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createUser } from '../../api/users';
import { getErrorMessage } from '../../utils/getErrorMessage';
import PasswordInput from '../../components/PasswordInput';
import { SectionHeader, Card, Input, Switch, Button, Alert, Ltr } from '../../components/ui';
import { useT } from '../../i18n';

export default function UserCreatePage() {
  const { t, rich } = useT('users');
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    username: '',
    email: '',
    firstName: '',
    lastName: '',
    password: '',
    enabled: true,
  });

  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        ...form,
        email: form.email.trim() || undefined,
        firstName: form.firstName.trim() || undefined,
        lastName: form.lastName.trim() || undefined,
      };
      return createUser(name!, payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users', name] });
      navigate(`/console/realms/${name}/users`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  return (
    <div className="mx-auto max-w-2xl">
      <SectionHeader
        title={t('create.title')}
        hint={rich('create.hint', { realm: <Ltr className="font-medium">{name}</Ltr> })}
      />

      <Card padding="lg">
        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="grid grid-cols-2 gap-4">
            <Input
              id="username"
              name="username"
              label={t('fields.username')}
              type="text"
              dir="ltr"
              required
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
            />
            <Input
              id="email"
              name="email"
              label={t('fields.email')}
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Input
              id="firstName"
              name="firstName"
              label={t('fields.firstName')}
              type="text"
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
            />
            <Input
              id="lastName"
              name="lastName"
              label={t('fields.lastName')}
              type="text"
              value={form.lastName}
              onChange={(e) => setForm({ ...form, lastName: e.target.value })}
            />
          </div>

          <div>
            <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-fg">
              {t('fields.password')}
            </label>
            <PasswordInput
              id="password"
              name="password"
              required
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm text-fg outline-none focus:border-accent"
            />
          </div>

          <Switch
            checked={form.enabled}
            onChange={(enabled) => setForm({ ...form, enabled })}
            label={t('common:status.enabled')}
          />

          {mutation.isError && (
            <Alert variant="danger" aria-live="assertive" aria-atomic="true">
              {getErrorMessage(mutation.error, t('create.failed'))}
            </Alert>
          )}

          <div className="flex justify-end gap-3 border-t border-line pt-4">
            <Button
              type="button"
              variant="secondary"
              onClick={() => navigate(`/console/realms/${name}/users`)}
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
