import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { readSamlSpMetadata } from '../../api/samlServiceProviders';
import { useT } from '../../i18n';
import type { SamlSpMetadataFields } from '../../types';
import { getErrorMessage } from '../../utils/getErrorMessage';

const INPUT =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const LABEL = 'mb-1.5 block text-sm font-medium text-muted';

interface Props {
  realmName: string;
  /** Fills the form; nothing is saved until the admin saves. */
  onImport: (fields: SamlSpMetadataFields) => void;
  /** Defaults to the translated "Import SP metadata". */
  title?: string;
  disabled?: boolean;
}

/**
 * A service provider metadata import box: pasted XML or an https URL, read
 * by the server into SP fields (it stores nothing), with its warnings.
 */
export default function SamlSpMetadataImport({
  realmName,
  onImport,
  title,
  disabled,
}: Props) {
  const { t } = useT('saml');
  const [metadataXml, setMetadataXml] = useState('');
  const [metadataUrl, setMetadataUrl] = useState('');

  const importMutation = useMutation({
    mutationFn: () =>
      readSamlSpMetadata(
        realmName,
        metadataXml.trim() ? { xml: metadataXml } : { url: metadataUrl.trim() },
      ),
    onSuccess: (result) => onImport(result.fields),
  });

  // Warnings come from the server and are shown as it sends them.
  const warnings = importMutation.data?.warnings ?? [];

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-fg">{title ?? t('metadata.title')}</h3>
      <div>
        <label htmlFor="saml-sp-metadata-xml" className={LABEL}>
          {t('metadata.xml')}
        </label>
        <textarea
          id="saml-sp-metadata-xml"
          rows={4}
          dir="ltr"
          value={metadataXml}
          onChange={(e) => setMetadataXml(e.target.value)}
          placeholder={t('metadata.xmlPlaceholder')}
          className={`${INPUT} font-mono text-xs`}
          disabled={disabled}
        />
      </div>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label htmlFor="saml-sp-metadata-url" className={LABEL}>
            {t('metadata.url')}
          </label>
          <input
            id="saml-sp-metadata-url"
            type="url"
            dir="ltr"
            value={metadataUrl}
            onChange={(e) => setMetadataUrl(e.target.value)}
            placeholder="https://sp.example.com/saml/metadata"
            className={INPUT}
            disabled={disabled}
          />
        </div>
        <button
          type="button"
          disabled={disabled || importMutation.isPending || (!metadataXml.trim() && !metadataUrl.trim())}
          onClick={() => importMutation.mutate()}
          className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
        >
          {importMutation.isPending ? t('metadata.reading') : t('metadata.import')}
        </button>
      </div>
      {importMutation.isSuccess && (
        <p className="text-xs text-success-fg">{t('metadata.filled')}</p>
      )}
      {importMutation.isSuccess && warnings.length > 0 && (
        <div className="rounded-md bg-warning-soft p-3 text-xs text-warning-fg">
          <p className="font-medium">{t('metadata.checkByHand')}</p>
          <ul className="mt-1 list-disc space-y-0.5 ps-4">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {importMutation.isError && (
        <p role="alert" className="text-xs text-danger-fg">
          {getErrorMessage(importMutation.error, t('metadata.readFailed'))}
        </p>
      )}
    </div>
  );
}
