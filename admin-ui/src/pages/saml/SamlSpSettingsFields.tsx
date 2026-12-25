import type { useFormFeedback } from '../identity-providers/useFormFeedback';
import { useT } from '../../i18n';
import {
  IDP_INITIATED_URL_NAME_PATTERN,
  SIGNATURE_ALGORITHMS,
  SP_NAMEID_FORMATS,
  idpInitiatedSsoLink,
  type SamlSpForm,
} from './samlSpForm';

const INPUT =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const LABEL = 'mb-1.5 block text-sm font-medium text-muted';
const CHECKBOX =
  'h-4 w-4 rounded border-line-strong text-accent focus:ring-accent';

interface Props {
  feedback: ReturnType<typeof useFormFeedback>;
  realmName: string;
  form: SamlSpForm;
  onChange: (form: SamlSpForm) => void;
}

/**
 * The endpoint, security and IdP-initiated SSO settings of a SAML service
 * provider (shared by the create and detail pages).
 */
export default function SamlSpSettingsFields({
  realmName,
  form,
  onChange,
  feedback,
}: Props) {
  const { t } = useT('saml');
  const set = <K extends keyof SamlSpForm>(key: K, value: SamlSpForm[K]) =>
    onChange({ ...form, [key]: value });

  const urlName = form.idpInitiatedSsoUrlName.trim();
  const urlNameValid = new RegExp(`^${IDP_INITIATED_URL_NAME_PATTERN}$`).test(
    urlName,
  );

  return (
    <>
      {/* Endpoints */}
      <div className="space-y-4 border-t border-line pt-4">
        <h2 className="text-lg font-semibold text-fg">
          {t('settings.endpoints')}
        </h2>

        <div>
          <label htmlFor="field-saml-acsUrl" className={LABEL}>
            {t('settings.acsUrl')}
          </label>
          <input
            {...feedback.field('acsUrl')}
            id="field-saml-acsUrl"
            type="url"
            dir="ltr"
            required
            value={form.acsUrl}
            onChange={(e) => set('acsUrl', e.target.value)}
            placeholder="https://sp.example.com/saml/acs"
            className={INPUT}
          />
          {feedback.message('acsUrl')}
        </div>

        <div className="grid grid-cols-3 gap-4">
          <div className="col-span-2">
            <label htmlFor="field-saml-sloUrl" className={LABEL}>
              {t('settings.sloUrl')}
            </label>
            <input
              {...feedback.field('sloUrl')}
              id="field-saml-sloUrl"
              type="url"
              dir="ltr"
              value={form.sloUrl}
              onChange={(e) => set('sloUrl', e.target.value)}
              placeholder="https://sp.example.com/saml/slo"
              className={INPUT}
            />
            {feedback.message('sloUrl')}
          </div>
          <div>
            <label htmlFor="field-saml-sloBinding" className={LABEL}>
              {t('settings.sloBinding')}
            </label>
            <select
              {...feedback.field('sloBinding')}
              id="field-saml-sloBinding"
              value={form.sloBinding}
              onChange={(e) =>
                set('sloBinding', e.target.value as SamlSpForm['sloBinding'])
              }
              className={INPUT}
            >
              <option value="redirect" translate="no">
                HTTP-Redirect
              </option>
              <option value="post" translate="no">
                HTTP-POST
              </option>
            </select>
            {feedback.message('sloBinding')}
          </div>
        </div>

        <label className="flex items-start gap-2">
          <input
            {...feedback.field('frontchannelLogout')}
            type="checkbox"
            checked={form.frontchannelLogout}
            onChange={(e) => set('frontchannelLogout', e.target.checked)}
            className={`mt-0.5 ${CHECKBOX}`}
          />
          {feedback.message('frontchannelLogout')}
          <span className="text-sm text-muted">
            {t('settings.frontchannelLogout')}
            <span className="block text-xs text-subtle">
              {t('settings.frontchannelLogoutHint')}
            </span>
          </span>
        </label>

        <div>
          <label htmlFor="field-saml-validRedirectUris" className={LABEL}>
            {t('settings.validRedirectUris')}
          </label>
          <textarea
            {...feedback.field('validRedirectUris')}
            id="field-saml-validRedirectUris"
            rows={3}
            dir="ltr"
            value={form.validRedirectUris}
            onChange={(e) => set('validRedirectUris', e.target.value)}
            placeholder="https://sp.example.com/*"
            className={INPUT}
          />
          {feedback.message('validRedirectUris')}
          <p className="mt-1 text-xs text-subtle">{t('settings.onePerLine')}</p>
        </div>
      </div>

      {/* Security */}
      <div className="space-y-4 border-t border-line pt-4">
        <h2 className="text-lg font-semibold text-fg">
          {t('settings.security')}
        </h2>

        <div>
          <label htmlFor="field-saml-certificate" className={LABEL}>
            {t('settings.certificate')}
          </label>
          <textarea
            {...feedback.field('certificate')}
            id="field-saml-certificate"
            rows={4}
            dir="ltr"
            value={form.certificate}
            onChange={(e) => set('certificate', e.target.value)}
            placeholder={t('settings.certificatePlaceholder')}
            className={`${INPUT} font-mono`}
          />
          {feedback.message('certificate')}
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2">
            <input
              {...feedback.field('signAssertions')}
              type="checkbox"
              checked={form.signAssertions}
              onChange={(e) => set('signAssertions', e.target.checked)}
              className={CHECKBOX}
            />
            {feedback.message('signAssertions')}
            <span className="text-sm text-muted">
              {t('settings.signAssertions')}
            </span>
          </label>
          <label className="flex items-center gap-2">
            <input
              {...feedback.field('signResponses')}
              type="checkbox"
              checked={form.signResponses}
              onChange={(e) => set('signResponses', e.target.checked)}
              className={CHECKBOX}
            />
            {feedback.message('signResponses')}
            <span className="text-sm text-muted">
              {t('settings.signResponses')}
            </span>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="field-saml-signatureAlgorithm" className={LABEL}>
              {t('settings.signatureAlgorithm')}
            </label>
            <select
              {...feedback.field('signatureAlgorithm')}
              id="field-saml-signatureAlgorithm"
              value={form.signatureAlgorithm}
              onChange={(e) =>
                set(
                  'signatureAlgorithm',
                  e.target.value as SamlSpForm['signatureAlgorithm'],
                )
              }
              className={INPUT}
            >
              {SIGNATURE_ALGORITHMS.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </select>
            {feedback.message('signatureAlgorithm')}
          </div>
          <div>
            <label htmlFor="field-saml-nameIdFormat" className={LABEL}>
              {t('settings.nameIdFormat')}
            </label>
            <select
              {...feedback.field('nameIdFormat')}
              id="field-saml-nameIdFormat"
              value={form.nameIdFormat}
              onChange={(e) => set('nameIdFormat', e.target.value)}
              className={INPUT}
            >
              {SP_NAMEID_FORMATS.map((f) => (
                <option key={f.value} value={f.value}>
                  {t(f.label)}
                </option>
              ))}
              {/* A format from metadata the list does not name. */}
              {!SP_NAMEID_FORMATS.some(
                (f) => f.value === form.nameIdFormat,
              ) && (
                <option value={form.nameIdFormat}>{form.nameIdFormat}</option>
              )}
            </select>
            {feedback.message('nameIdFormat')}
          </div>
        </div>
      </div>

      {/* IdP-initiated SSO */}
      <div className="space-y-4 border-t border-line pt-4">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('settings.idpInitiated.title')}
          </h2>
          <p className="mt-1 text-xs text-subtle">
            {t('settings.idpInitiated.hint')}
          </p>
        </div>

        <label className="flex items-center gap-2">
          <input
            {...feedback.field('idpInitiatedSsoEnabled')}
            type="checkbox"
            id="field-saml-idpInitiatedSsoEnabled"
            checked={form.idpInitiatedSsoEnabled}
            onChange={(e) => set('idpInitiatedSsoEnabled', e.target.checked)}
            className={CHECKBOX}
          />
          {feedback.message('idpInitiatedSsoEnabled')}
          <span className="text-sm text-muted">
            {t('settings.idpInitiated.allow')}
          </span>
        </label>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="field-saml-idpInitiatedSsoUrlName"
              className={LABEL}
            >
              {t('settings.idpInitiated.urlName')}
              {form.idpInitiatedSsoEnabled ? ' *' : ''}
            </label>
            <input
              {...feedback.field('idpInitiatedSsoUrlName')}
              id="field-saml-idpInitiatedSsoUrlName"
              type="text"
              dir="ltr"
              required={form.idpInitiatedSsoEnabled}
              pattern={IDP_INITIATED_URL_NAME_PATTERN}
              maxLength={200}
              value={form.idpInitiatedSsoUrlName}
              onChange={(e) => set('idpInitiatedSsoUrlName', e.target.value)}
              placeholder="my-app"
              className={INPUT}
            />
            {feedback.message('idpInitiatedSsoUrlName')}
            <p className="mt-1 text-xs text-subtle">
              {t('settings.idpInitiated.urlNameHint')}
            </p>
          </div>
          <div>
            <label
              htmlFor="field-saml-idpInitiatedSsoRelayState"
              className={LABEL}
            >
              {t('settings.idpInitiated.relayState')}
            </label>
            <input
              {...feedback.field('idpInitiatedSsoRelayState')}
              id="field-saml-idpInitiatedSsoRelayState"
              type="text"
              dir="ltr"
              maxLength={1024}
              value={form.idpInitiatedSsoRelayState}
              onChange={(e) => set('idpInitiatedSsoRelayState', e.target.value)}
              className={INPUT}
            />
            {feedback.message('idpInitiatedSsoRelayState')}
            <p className="mt-1 text-xs text-subtle">
              {t('settings.idpInitiated.relayStateHint')}
            </p>
          </div>
        </div>

        {form.idpInitiatedSsoEnabled && urlNameValid && (
          <div>
            <label htmlFor="field-saml-idpInitiatedSsoLink" className={LABEL}>
              {t('settings.idpInitiated.link')}
            </label>
            <input
              id="field-saml-idpInitiatedSsoLink"
              type="text"
              dir="ltr"
              readOnly
              value={idpInitiatedSsoLink(
                window.location.origin,
                realmName,
                urlName,
              )}
              className="w-full rounded-md border border-line bg-sunken px-3 py-2 font-mono text-xs text-muted"
            />
          </div>
        )}
      </div>
    </>
  );
}
