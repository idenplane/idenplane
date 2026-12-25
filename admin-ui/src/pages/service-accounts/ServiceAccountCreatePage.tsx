import { useParams } from 'react-router';
import { useT } from '../../i18n';
import ServiceAccountForm from './ServiceAccountForm';

export default function ServiceAccountCreatePage() {
  const { t } = useT('service-accounts');
  const { name } = useParams<{ name: string }>();
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('list.create')}</h1>
      <ServiceAccountForm key={name} realm={name!} />
    </div>
  );
}
