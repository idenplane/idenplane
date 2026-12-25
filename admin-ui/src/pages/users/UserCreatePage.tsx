import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createUser } from '../../api/users';
import { normalizeApiError, type ApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import PasswordInput from '../../components/PasswordInput';
import { SectionHeader, Card, Input, Switch, Button, Ltr } from '../../components/ui';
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

  const formRef = useRef<HTMLFormElement>(null);
  const mutation = useActionMutation({
    success: ['users', 'create.success'],
    gcTime: 0,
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

  const errors: ApiError['fieldErrors'] = mutation.isError ? normalizeApiError(mutation.error).fieldErrors : {};
  useEffect(() => {
    if (mutation.isError) formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
  }, [mutation.isError, mutation.error]);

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
        <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
          <div className="grid grid-cols-2 gap-4">
            <Input
              id="username"
              name="username"
              label={t('fields.username')}
              error={errors.username?.join(' ')}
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
              error={errors.email?.join(' ')}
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
              error={errors.firstName?.join(' ')}
              type="text"
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
            />
            <Input
              id="lastName"
              name="lastName"
              label={t('fields.lastName')}
              error={errors.lastName?.join(' ')}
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
              aria-invalid={errors.password ? true : undefined}
              aria-describedby={errors.password ? 'password-error' : undefined}
              required
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm text-fg outline-none focus:border-accent"
            />
            {errors.password && (
              <p id="password-error" className="mt-1 text-xs text-danger">{errors.password.join(' ')}</p>
            )}
          </div>

          <Switch
            checked={form.enabled}
            onChange={(enabled) => setForm({ ...form, enabled })}
            label={t('common:status.enabled')}
          />

          <div className="flex justify-end gap-3 border-t border-line pt-4">
            <Button
              type="button"
              variant="secondary"
              disabled={mutation.isPending}
              onClick={() => navigate(`/console/realms/${name}/users`)}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" loading={mutation.isPending} loadingLabel={t('create.creating')}>
              {t('create.submit')}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
