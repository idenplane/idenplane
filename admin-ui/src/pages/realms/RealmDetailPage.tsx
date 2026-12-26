import { Suspense, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRealmByName, deleteRealm } from '../../api/realms';
import ConfirmationReason from '../../components/realms/ConfirmationReason';
import ConfirmDialog from '../../components/ConfirmDialog';
import PageFallback from '../../components/PageFallback';
import { SuperAdminOnly } from '../../components/PermissionGate';
import MagicLinkSettingsForm from '../../components/magic-link/MagicLinkSettingsForm';
import EmailProviderForm from '../../components/email/EmailProviderForm';
import SmsProviderForm from '../../components/sms/SmsProviderForm';
import GeneralSettingsForm from '../../components/realms/GeneralSettingsForm';
import TokenSettingsForm from '../../components/realms/TokenSettingsForm';
import SecuritySettingsForm from '../../components/realms/SecuritySettingsForm';
import EventSettingsForm from '../../components/realms/EventSettingsForm';
import ThemeSettingsForm from '../../components/realms/ThemeSettingsForm';
import LocaleSettingsForm from '../../components/realms/LocaleSettingsForm';
import SigningKeysPanel from '../../components/realms/SigningKeysPanel';
import ClientRegistrationSettingsForm from '../../components/realms/ClientRegistrationSettingsForm';
import RealmExportDialog from '../../components/realms/RealmExportDialog';
import { useT } from '../../i18n';
import { Ltr, QueryState } from '../../components/ui';
import type { Realm } from '../../types';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';

export default function RealmDetailPage() {
  const { t } = useT('realms');
  const { name } = useParams<{ name: string }>();
  const query = useQuery({
    queryKey: ['realm', name],
    queryFn: () => getRealmByName(name!),
    enabled: !!name,
    meta: { feedback: 'local' },
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {query.data && <RealmDetails key={query.data.id} realm={query.data} />}
    </QueryState>
  );
}

function RealmDetails({ realm }: { realm: Realm }) {
  const { t, rich } = useT('realms');
  const notify = useNotify();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [activeTab, setActiveTab] = useState<
    | 'general'
    | 'tokens'
    | 'email'
    | 'sms'
    | 'security'
    | 'events'
    | 'theme'
    | 'magic-link'
    | 'locale'
    | 'keys'
    | 'client-registration'
  >('general');

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteRealm(realm.name),
    onSuccess: () => {
      notify('success', ['realms', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['realms'] });
      navigate('/console/realms');
    },
  });

  const tabs = [
    { key: 'general' as const, label: t('detail.tabs.general') },
    { key: 'tokens' as const, label: t('detail.tabs.tokens') },
    { key: 'email' as const, label: t('detail.tabs.email') },
    { key: 'sms' as const, label: t('detail.tabs.sms') },
    { key: 'security' as const, label: t('detail.tabs.security') },
    { key: 'events' as const, label: t('detail.tabs.events') },
    { key: 'theme' as const, label: t('detail.tabs.theme') },
    { key: 'magic-link' as const, label: t('detail.tabs.magicLink') },
    { key: 'locale' as const, label: t('detail.tabs.locale') },
    { key: 'keys' as const, label: t('detail.tabs.keys') },
    {
      key: 'client-registration' as const,
      label: t('detail.tabs.clientRegistration'),
    },
  ];

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{realm.name}</h1>
          <p className="mt-1 text-sm text-subtle">
            {realm.displayName || t('detail.subtitle')}
          </p>
        </div>
        <SuperAdminOnly>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowExport(true)}
              className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
            >
              {t('detail.export')}
            </button>
            <button
              onClick={() => setShowDelete(true)}
              disabled={deleteMutation.isPending}
              className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
            >
              {t('detail.delete')}
            </button>
          </div>
        </SuperAdminOnly>
      </div>

      {/* Tabs */}
      <div className="mb-6 border-b border-line">
        <nav className="-mb-px flex gap-6">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`border-b-2 py-3 text-sm font-medium ${
                activeTab === tab.key
                  ? 'border-accent text-accent'
                  : 'border-transparent text-subtle hover:border-line-strong hover:text-fg'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* The email, SMS and magic link tabs use their own namespaces, fetched the
          first time the tab shows: only the tab waits, the page stays. */}
      <Suspense fallback={<PageFallback />}>
        {activeTab === 'general' && <GeneralSettingsForm realm={realm} />}
        {activeTab === 'tokens' && <TokenSettingsForm realm={realm} />}
        {activeTab === 'email' && <EmailProviderForm realm={realm} />}
        {activeTab === 'sms' && <SmsProviderForm realm={realm} />}
        {activeTab === 'security' && <SecuritySettingsForm realm={realm} />}
        {activeTab === 'events' && <EventSettingsForm realm={realm} />}
        {activeTab === 'theme' && <ThemeSettingsForm realm={realm} />}
        {activeTab === 'magic-link' && <MagicLinkSettingsForm realm={realm} />}
        {activeTab === 'locale' && <LocaleSettingsForm realm={realm} />}
        {activeTab === 'keys' && <SigningKeysPanel realm={realm} />}
        {activeTab === 'client-registration' && (
          <ClientRegistrationSettingsForm realm={realm} />
        )}
      </Suspense>

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={
          <>
            {rich('detail.deleteMessage', { name: <Ltr>{realm.name}</Ltr> })}
            <ConfirmationReason error={deleteMutation.error} />
          </>
        }
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => {
          deleteMutation.reset();
          setShowDelete(false);
        }}
      />

      <RealmExportDialog
        realmName={realm.name}
        open={showExport}
        onClose={() => setShowExport(false)}
      />
    </div>
  );
}
