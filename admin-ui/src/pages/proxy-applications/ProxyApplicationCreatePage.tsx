import { useNavigate, useParams } from 'react-router';
import { useT } from '../../i18n';
import ProxyApplicationForm from './ProxyApplicationForm';

export default function ProxyApplicationCreatePage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const { t } = useT('proxy-applications');
  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>
        <p className="mt-1 text-sm text-subtle">{t('create.subtitle')}</p>
      </div>
      {name && (
        <ProxyApplicationForm
          key={name}
          name={name}
          onClose={() =>
            navigate('/console/realms/' + name + '/proxy-applications')
          }
        />
      )}
    </div>
  );
}
