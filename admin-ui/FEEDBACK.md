# Admin action feedback

See `src/pages/users` for a form, a confirmation, a sensitive result and list and detail loads. The application and the test renderer mount `NotificationProvider` above the routes.

## Ordinary writes

Before

```tsx
const save = useMutation({ mutationFn: create, onSuccess: goToList });
<Button onClick={() => save.mutate()}>{t('create.submit')}</Button>
```

After

```tsx
const save = useActionMutation({
  mutationFn: create,
  success: ['users', 'create.success'],
  onSuccess: goToList,
});
<Button loading={save.isPending} onClick={() => save.mutate()}>
  {t('create.submit')}
</Button>
```

- Import `useActionMutation` from `hooks/useActionMutation`. Keep invalidation and navigation in `onSuccess`. Supply a static translation key without placeholders or markup. Add both English and Arabic.
- Use `mutate()` for event handlers. Return `mutateAsync()` when something awaits and handles the rejection. Both share one in-flight request per hook, including keyboard and form submissions. For independent row actions, put the hook in the row.
- Leave the button text stable. Optional `loadingLabel={t('create.creating')}` gives the busy button a different accessible name.
- The provider shows a notice for every failure of a `useActionMutation` call. A raw `useMutation` on a page not yet moved keeps its own messages and gets no notice, so nothing is shown twice. A 403 is announced for every request, as before.
- Success survives navigation. For manual notices call `const notify = useNotify()` from `hooks/useNotify`, then `notify('success', ['users', 'detail.deleted'])`. Levels are `success`, `info`, `warning` and `error`. Never send values from a request, response or exception.

## Local results

Use `feedback: 'local'` in place of `success` to take responsibility for both outcomes. A raw TanStack mutation requires `meta: { feedback: 'local' }` for this exemption. The lint rule warns about all other raw calls in pages and components.

- Forms own field details. Use `normalizeApiError(error).fieldErrors` from `api/errors`, keyed by field path with an array of messages. Preserve entered values, associate errors with their inputs and focus the first invalid field. Keep the default notice for the summary unless the form already provides one.
- For confirmation use a local mutation and `onConfirm={() => remove.mutateAsync()}`. Supply `onClose` to close on success or cancel. The dialog locks during the request and displays the translated rejection inside. Send a success notice in `onSuccess` if appropriate.
- Keep one-time secrets, impersonation tokens, MFA and step-up, clipboard and file operations, unsaved changes, long-running jobs, bulk or partial results, and queued or failed business outcomes local. Show the real outcome even when HTTP succeeded. Clear sensitive results on dismissal. Use `gcTime: 0` for sensitive mutations.
- Use the normaliser's `message` for an inline failure. It also returns `kind`, `status`, `fieldErrors` and `retryAfterSeconds`. Skip local feedback for `isAuthInterruption(error)` from `api/client`. Session renewal, login redirects and MFA already have owners.

## Reads

Pass the query result to `QueryState` from `components/ui`. Set `meta: { feedback: 'local' }` on the query to keep a 403 inline. Render the data as children. Supply translated `loading` and `failed` labels and one of the following.

- Lists use `empty={rows.length === 0 && <EmptyState title={t('list.empty')} />}`.
- Details use `notFound={t('detail.notFound')}` for a real 404. The same check is available as `isNotFound(error)` from `api/errors`.

Failed loads offer retry. A transient refresh failure keeps the existing form mounted. A 401, 403 or 404 hides stale data.

Test with delayed requests, duplicate submits, navigation, failures and retry. Check that secrets never enter live announcements.
