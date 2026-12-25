import { useState } from 'react';
import { Button } from '../../components/ui';
import CopyValueButton from './CopyValueButton';
import { readSamlMetadata } from '../../api/identityProviders';
import type { SamlSpEndpoints } from '../../types';
import { useT } from '../../i18n';
import { NAMEID_FORMATS, applyMetadata, type SamlForm } from './samlForm';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useFormFeedback } from './useFormFeedback';

const INPUT =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const LABEL = 'mb-1.5 block text-sm font-medium text-muted';
const CHECKBOX =
  'h-4 w-4 rounded border-line-strong text-accent focus:ring-accent';

interface Props {
  onPendingChange: (pending: boolean) => void;
  feedback: ReturnType<typeof useFormFeedback>;
  realmName: string;
  form: SamlForm;
  onChange: (form: SamlForm) => void;
  /** What to register at the IdP. */
  sp: SamlSpEndpoints;
  /** True before the provider is saved: the SP values are a preview. */
  preview?: boolean;
  disabled?: boolean;
}

function CopyField({
  id,
  label,
  value,
}: {
  id: string;
  label: string;
  value: string;
}) {
  const { t } = useT('identity-providers');
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          readOnly
          value={value}
          dir="ltr"
          className="w-full rounded-md border border-line bg-sunken px-3 py-2 font-mono text-xs text-muted"
        />
        <CopyValueButton
          key={value}
          value={value}
          label={t('saml.copyLabel', { label })}
          failed={t('copyFailed')}
        />
      </div>
    </div>
  );
}

/**
 * The SAML 2.0 settings of an identity provider: what to give the IdP
 * (Idenplane's SP metadata URL, entity ID and ACS URL), an IdP-metadata
 * import box, and the settings themselves.
 */
export default function SamlIdpFields({
  onPendingChange,
  realmName,
  feedback,
  form,
  onChange,
  sp,
  preview,
  disabled,
}: Props) {
  const { t } = useT('identity-providers');
  const [metadataXml, setMetadataXml] = useState('');
  const [metadataUrl, setMetadataUrl] = useState('');
  const set = <K extends keyof SamlForm>(key: K, value: SamlForm[K]) =>
    onChange({ ...form, [key]: value });

  const importMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    mutationFn: () =>
      readSamlMetadata(
        realmName,
        metadataXml.trim() ? { xml: metadataXml } : { url: metadataUrl.trim() },
      ),
    onSuccess: (fields) => onChange(applyMetadata(form, fields)),
  });
  const source = useFormFeedback(importMutation.error, t('saml.import.failed'));

  return (
    <div className="space-y-6">
      {/* What the IdP needs */}
      <div className="space-y-3 rounded-md border border-line bg-sunken/40 p-4">
        <h3 className="text-sm font-semibold text-fg">
          {t('saml.register.title')}
        </h3>
        <p className="text-xs text-subtle">
          {preview ? t('saml.register.previewHint') : t('saml.register.hint')}
        </p>
        <CopyField
          id="saml-sp-metadata"
          label={t('saml.sp.metadataUrl')}
          value={sp.metadataUrl}
        />
        <div className="grid grid-cols-2 gap-4">
          <CopyField
            id="saml-sp-entity"
            label={t('saml.sp.entityId')}
            value={sp.entityId}
          />
          <CopyField
            id="saml-sp-acs"
            label={t('saml.sp.acsUrl')}
            value={sp.acsUrl}
          />
        </div>
        {form.sloUrl.trim() && sp.sloUrl && (
          <CopyField
            id="saml-sp-slo"
            label={t('saml.sp.sloUrl')}
            value={sp.sloUrl}
          />
        )}
      </div>

      {/* Metadata import */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-fg">
          {t('saml.import.title')}
        </h3>
        <div>
          <label htmlFor="saml-metadata-xml" className={LABEL}>
            {t('saml.import.xml')}
          </label>
          <textarea
            {...source.field('xml')}
            id="saml-metadata-xml"
            rows={4}
            value={metadataXml}
            onChange={(e) => setMetadataXml(e.target.value)}
            dir="ltr"
            placeholder={t('saml.import.xmlPlaceholder')}
            className={`${INPUT} font-mono text-xs`}
            disabled={disabled || importMutation.isPending}
          />
          {source.message('xml')}
        </div>
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <label htmlFor="saml-metadata-url" className={LABEL}>
              {t('saml.import.url')}
            </label>
            <input
              {...source.field('url')}
              id="saml-metadata-url"
              type="url"
              value={metadataUrl}
              onChange={(e) => setMetadataUrl(e.target.value)}
              dir="ltr"
              placeholder="https://login.microsoftonline.com/…/federationmetadata.xml"
              className={INPUT}
              disabled={disabled || importMutation.isPending}
            />
            {source.message('url')}
          </div>
          <Button
            variant="secondary"
            loading={importMutation.isPending}
            loadingLabel={t('saml.import.reading')}
            disabled={disabled || (!metadataXml.trim() && !metadataUrl.trim())}
            onClick={() => importMutation.mutate()}
          >
            {t('saml.import.submit')}
          </Button>
        </div>
        {importMutation.isSuccess && (
          <p role="status" className="text-xs text-success-fg">
            {t('saml.import.success')}
          </p>
        )}
        {source.summary}
      </div>

      {/* IdP settings */}
      <div className="space-y-4">
        <h3 className="text-sm font-semibold text-fg">{t('saml.idp.title')}</h3>
        <div>
          <label htmlFor="saml-entityId" className={LABEL}>
            {t('saml.idp.entityId')} *
          </label>
          <input
            {...feedback.field('samlConfig.entityId')}
            id="saml-entityId"
            type="text"
            required
            value={form.entityId}
            onChange={(e) => set('entityId', e.target.value)}
            dir="ltr"
            className={INPUT}
            disabled={disabled}
          />
          {feedback.message('samlConfig.entityId')}
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div className="col-span-2">
            <label htmlFor="saml-ssoUrl" className={LABEL}>
              {t('saml.idp.ssoUrl')} *
            </label>
            <input
              {...feedback.field('samlConfig.ssoUrl')}
              id="saml-ssoUrl"
              type="url"
              required
              value={form.ssoUrl}
              onChange={(e) => set('ssoUrl', e.target.value)}
              dir="ltr"
              className={INPUT}
              disabled={disabled}
            />
            {feedback.message('samlConfig.ssoUrl')}
          </div>
          <div>
            <label htmlFor="saml-ssoBinding" className={LABEL}>
              {t('saml.idp.ssoBinding')}
            </label>
            <select
              {...feedback.field('samlConfig.ssoBinding')}
              id="saml-ssoBinding"
              value={form.ssoBinding}
              onChange={(e) =>
                set('ssoBinding', e.target.value as SamlForm['ssoBinding'])
              }
              className={INPUT}
              disabled={disabled}
            >
              <option value="redirect" translate="no">
                HTTP-Redirect
              </option>
              <option value="post" translate="no">
                HTTP-POST
              </option>
            </select>
            {feedback.message('samlConfig.ssoBinding')}
          </div>
        </div>
        <div>
          <label htmlFor="saml-certificates" className={LABEL}>
            {t('saml.idp.certificates')} *
          </label>
          <textarea
            {...feedback.field('samlConfig.signingCertificates')}
            id="saml-certificates"
            rows={5}
            required
            value={form.certificates}
            onChange={(e) => set('certificates', e.target.value)}
            dir="ltr"
            placeholder={t('saml.idp.certificatesPlaceholder')}
            className={`${INPUT} font-mono text-xs`}
            disabled={disabled}
          />
          {feedback.message('samlConfig.signingCertificates')}
          <p className="mt-1 text-xs text-subtle">
            {t('saml.idp.certificatesHint')}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="saml-nameIdFormat" className={LABEL}>
              {t('saml.idp.nameIdFormat')}
            </label>
            <select
              {...feedback.field('samlConfig.nameIdFormat')}
              id="saml-nameIdFormat"
              value={form.nameIdFormat}
              onChange={(e) => set('nameIdFormat', e.target.value)}
              className={INPUT}
              disabled={disabled}
            >
              {NAMEID_FORMATS.map((f) => (
                <option key={f.value} value={f.value}>
                  {t(f.labelKey)}
                </option>
              ))}
            </select>
            {feedback.message('samlConfig.nameIdFormat')}
          </div>
          <div>
            <label htmlFor="saml-clockSkew" className={LABEL}>
              {t('saml.idp.clockSkew')}
            </label>
            <input
              {...feedback.field('samlConfig.clockSkewSeconds')}
              id="saml-clockSkew"
              type="number"
              min={0}
              max={600}
              value={form.clockSkewSeconds}
              onChange={(e) => set('clockSkewSeconds', e.target.value)}
              className={INPUT}
              disabled={disabled}
            />
            {feedback.message('samlConfig.clockSkewSeconds')}
          </div>
        </div>
        <div>
          <label htmlFor="saml-sloUrl" className={LABEL}>
            {t('saml.idp.sloUrl')}
          </label>
          <input
            {...feedback.field('samlConfig.sloUrl')}
            id="saml-sloUrl"
            type="url"
            value={form.sloUrl}
            onChange={(e) => set('sloUrl', e.target.value)}
            dir="ltr"
            className={INPUT}
            disabled={disabled}
          />
          {feedback.message('samlConfig.sloUrl')}
          <p className="mt-1 text-xs text-subtle">{t('saml.idp.sloUrlHint')}</p>
        </div>
        <div>
          <label htmlFor="saml-sloBinding" className={LABEL}>
            {t('saml.idp.sloBinding')}
          </label>
          <select
            {...feedback.field('samlConfig.sloBinding')}
            id="saml-sloBinding"
            value={form.sloBinding}
            onChange={(e) =>
              set('sloBinding', e.target.value as SamlForm['sloBinding'])
            }
            className={INPUT}
            disabled={disabled}
          >
            <option value="redirect" translate="no">
              HTTP-Redirect
            </option>
            <option value="post" translate="no">
              HTTP-POST
            </option>
          </select>
          {feedback.message('samlConfig.sloBinding')}
        </div>
      </div>

      {/* Signatures */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-fg">
          {t('saml.signatures.title')}
        </h3>
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('samlConfig.wantAssertionsSigned')}
            type="checkbox"
            checked={form.wantAssertionsSigned}
            onChange={(e) => set('wantAssertionsSigned', e.target.checked)}
            className={CHECKBOX}
            disabled={disabled}
          />
          {feedback.message('samlConfig.wantAssertionsSigned')}
          <span className="text-sm text-muted">
            {t('saml.signatures.wantAssertionsSigned')}
          </span>
        </label>
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('samlConfig.wantResponseSigned')}
            type="checkbox"
            checked={form.wantResponseSigned}
            onChange={(e) => set('wantResponseSigned', e.target.checked)}
            className={CHECKBOX}
            disabled={disabled}
          />
          {feedback.message('samlConfig.wantResponseSigned')}
          <span className="text-sm text-muted">
            {t('saml.signatures.wantResponseSigned')}
          </span>
        </label>
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('samlConfig.signAuthnRequests')}
            type="checkbox"
            checked={form.signAuthnRequests}
            onChange={(e) => set('signAuthnRequests', e.target.checked)}
            className={CHECKBOX}
            disabled={disabled}
          />
          {feedback.message('samlConfig.signAuthnRequests')}
          <span className="text-sm text-muted">
            {t('saml.signatures.signAuthnRequests')}
          </span>
        </label>
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('samlConfig.allowSha1')}
            type="checkbox"
            checked={form.allowSha1}
            onChange={(e) => set('allowSha1', e.target.checked)}
            className={CHECKBOX}
            disabled={disabled}
          />
          {feedback.message('samlConfig.allowSha1')}
          <span className="text-sm text-muted">
            {t('saml.signatures.allowSha1')}
          </span>
        </label>
        <p className="text-xs text-subtle">{t('saml.signatures.hint')}</p>
      </div>

      {/* Encryption */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-fg">
          {t('saml.encryption.title')}
        </h3>
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('samlConfig.wantAssertionsEncrypted')}
            type="checkbox"
            checked={form.wantAssertionsEncrypted}
            onChange={(e) => set('wantAssertionsEncrypted', e.target.checked)}
            className={CHECKBOX}
            disabled={disabled}
          />
          {feedback.message('samlConfig.wantAssertionsEncrypted')}
          <span className="text-sm text-muted">
            {t('saml.encryption.wantAssertionsEncrypted')}
          </span>
        </label>
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('samlConfig.allowRsa15KeyTransport')}
            type="checkbox"
            checked={form.allowRsa15KeyTransport}
            onChange={(e) => set('allowRsa15KeyTransport', e.target.checked)}
            className={CHECKBOX}
            disabled={disabled}
          />
          {feedback.message('samlConfig.allowRsa15KeyTransport')}
          <span className="text-sm text-muted">
            {t('saml.encryption.allowRsa15')}
          </span>
        </label>
        <p className="text-xs text-subtle">{t('saml.encryption.hint')}</p>
      </div>

      {/* Mapping */}
      <div className="space-y-4">
        <h3 className="text-sm font-semibold text-fg">
          {t('saml.mapping.title')}
        </h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="saml-subjectAttribute" className={LABEL}>
              {t('saml.mapping.subjectAttribute')}
            </label>
            <input
              {...feedback.field('samlConfig.subjectAttribute')}
              id="saml-subjectAttribute"
              type="text"
              value={form.subjectAttribute}
              onChange={(e) => set('subjectAttribute', e.target.value)}
              placeholder={t('saml.mapping.subjectAttributePlaceholder')}
              dir="ltr"
              className={INPUT}
              disabled={disabled}
            />
            {feedback.message('samlConfig.subjectAttribute')}
            <p className="mt-1 text-xs text-subtle">
              {t('saml.mapping.subjectAttributeHint')}
            </p>
          </div>
          <div>
            <label htmlFor="saml-usernameSource" className={LABEL}>
              {t('saml.mapping.usernameSource')}
            </label>
            <select
              {...feedback.field('samlConfig.usernameSource')}
              id="saml-usernameSource"
              value={form.usernameSource}
              onChange={(e) =>
                set(
                  'usernameSource',
                  e.target.value as SamlForm['usernameSource'],
                )
              }
              className={INPUT}
              disabled={disabled}
            >
              <option value="email">
                {t('saml.mapping.usernameSources.email')}
              </option>
              <option value="nameId" translate="no">
                NameID
              </option>
              <option value="attribute">
                {t('saml.mapping.usernameSources.attribute')}
              </option>
            </select>
            {feedback.message('samlConfig.usernameSource')}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          {(
            [
              [
                'emailAttribute',
                'saml.mapping.emailAttribute',
                'saml.mapping.emailAttributePlaceholder',
              ],
              [
                'firstNameAttribute',
                'saml.mapping.firstNameAttribute',
                'saml.mapping.firstNameAttributePlaceholder',
              ],
              [
                'lastNameAttribute',
                'saml.mapping.lastNameAttribute',
                'saml.mapping.lastNameAttributePlaceholder',
              ],
              [
                'usernameAttribute',
                'saml.mapping.usernameAttribute',
                'saml.mapping.usernameAttributePlaceholder',
              ],
            ] as const
          ).map(([key, labelKey, placeholderKey]) => (
            <div key={key}>
              <label htmlFor={`saml-${key}`} className={LABEL}>
                {t(labelKey)}
              </label>
              <input
                {...feedback.field(
                  `samlConfig.attributes.${key.replace('Attribute', '')}`,
                )}
                id={`saml-${key}`}
                type="text"
                value={form[key]}
                onChange={(e) => set(key, e.target.value)}
                placeholder={t(placeholderKey)}
                dir="ltr"
                className={INPUT}
                disabled={disabled}
              />
              {feedback.message(
                `samlConfig.attributes.${key.replace('Attribute', '')}`,
              )}
            </div>
          ))}
        </div>
        <p className="text-xs text-subtle">{t('saml.mapping.hint')}</p>
      </div>
    </div>
  );
}
