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
const CHECKBOX = 'h-4 w-4 rounded border-line-strong text-accent focus:ring-accent';

interface Props {
  realmName: string;
  form: SamlSpForm;
  onChange: (form: SamlSpForm) => void;
}

/**
 * The endpoint, security and IdP-initiated SSO settings of a SAML service
 * provider (shared by the create and detail pages).
 */
export default function SamlSpSettingsFields({ realmName, form, onChange }: Props) {
  const set = <K extends keyof SamlSpForm>(key: K, value: SamlSpForm[K]) =>
    onChange({ ...form, [key]: value });

  const urlName = form.idpInitiatedSsoUrlName.trim();
  const urlNameValid = new RegExp(`^${IDP_INITIATED_URL_NAME_PATTERN}$`).test(urlName);

  return (
    <>
      {/* Endpoints */}
      <div className="space-y-4 border-t border-line pt-4">
        <h2 className="text-lg font-semibold text-fg">Endpoints</h2>

        <div>
          <label htmlFor="field-saml-acsUrl" className={LABEL}>ACS URL *</label>
          <input
            id="field-saml-acsUrl"
            type="url"
            required
            value={form.acsUrl}
            onChange={(e) => set('acsUrl', e.target.value)}
            placeholder="https://sp.example.com/saml/acs"
            className={INPUT}
          />
        </div>

        <div className="grid grid-cols-3 gap-4">
          <div className="col-span-2">
            <label htmlFor="field-saml-sloUrl" className={LABEL}>SLO URL</label>
            <input
              id="field-saml-sloUrl"
              type="url"
              value={form.sloUrl}
              onChange={(e) => set('sloUrl', e.target.value)}
              placeholder="https://sp.example.com/saml/slo"
              className={INPUT}
            />
          </div>
          <div>
            <label htmlFor="field-saml-sloBinding" className={LABEL}>SLO Binding</label>
            <select
              id="field-saml-sloBinding"
              value={form.sloBinding}
              onChange={(e) => set('sloBinding', e.target.value as SamlSpForm['sloBinding'])}
              className={INPUT}
            >
              <option value="redirect">HTTP-Redirect</option>
              <option value="post">HTTP-POST</option>
            </select>
          </div>
        </div>

        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={form.frontchannelLogout}
            onChange={(e) => set('frontchannelLogout', e.target.checked)}
            className={`mt-0.5 ${CHECKBOX}`}
          />
          <span className="text-sm text-muted">
            Front-channel logout
            <span className="block text-xs text-subtle">
              Take part in Single Logout (through the browser) when an SLO URL is set.
            </span>
          </span>
        </label>

        <div>
          <label htmlFor="field-saml-validRedirectUris" className={LABEL}>Valid Redirect URIs</label>
          <textarea
            id="field-saml-validRedirectUris"
            rows={3}
            value={form.validRedirectUris}
            onChange={(e) => set('validRedirectUris', e.target.value)}
            placeholder="https://sp.example.com/*"
            className={INPUT}
          />
          <p className="mt-1 text-xs text-subtle">One per line.</p>
        </div>
      </div>

      {/* Security */}
      <div className="space-y-4 border-t border-line pt-4">
        <h2 className="text-lg font-semibold text-fg">Security</h2>

        <div>
          <label htmlFor="field-saml-certificate" className={LABEL}>Certificate</label>
          <textarea
            id="field-saml-certificate"
            rows={4}
            value={form.certificate}
            onChange={(e) => set('certificate', e.target.value)}
            placeholder="Paste X.509 certificate (PEM format)"
            className={`${INPUT} font-mono`}
          />
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.signAssertions}
              onChange={(e) => set('signAssertions', e.target.checked)}
              className={CHECKBOX}
            />
            <span className="text-sm text-muted">Sign assertions</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.signResponses}
              onChange={(e) => set('signResponses', e.target.checked)}
              className={CHECKBOX}
            />
            <span className="text-sm text-muted">Sign responses</span>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="field-saml-signatureAlgorithm" className={LABEL}>Signature Algorithm</label>
            <select
              id="field-saml-signatureAlgorithm"
              value={form.signatureAlgorithm}
              onChange={(e) =>
                set('signatureAlgorithm', e.target.value as SamlSpForm['signatureAlgorithm'])
              }
              className={INPUT}
            >
              {SIGNATURE_ALGORITHMS.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="field-saml-nameIdFormat" className={LABEL}>Name ID Format</label>
            <select
              id="field-saml-nameIdFormat"
              value={form.nameIdFormat}
              onChange={(e) => set('nameIdFormat', e.target.value)}
              className={INPUT}
            >
              {SP_NAMEID_FORMATS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
              {/* A format from metadata the list does not name. */}
              {!SP_NAMEID_FORMATS.some((f) => f.value === form.nameIdFormat) && (
                <option value={form.nameIdFormat}>{form.nameIdFormat}</option>
              )}
            </select>
          </div>
        </div>
      </div>

      {/* IdP-initiated SSO */}
      <div className="space-y-4 border-t border-line pt-4">
        <div>
          <h2 className="text-lg font-semibold text-fg">IdP-initiated SSO</h2>
          <p className="mt-1 text-xs text-subtle">
            Off by default: an unsolicited response cannot be tied to a request the service
            provider made. Turn it on only for a service provider that needs it.
          </p>
        </div>

        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            id="field-saml-idpInitiatedSsoEnabled"
            checked={form.idpInitiatedSsoEnabled}
            onChange={(e) => set('idpInitiatedSsoEnabled', e.target.checked)}
            className={CHECKBOX}
          />
          <span className="text-sm text-muted">Allow IdP-initiated SSO</span>
        </label>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="field-saml-idpInitiatedSsoUrlName" className={LABEL}>
              IdP-initiated SSO URL Name{form.idpInitiatedSsoEnabled ? ' *' : ''}
            </label>
            <input
              id="field-saml-idpInitiatedSsoUrlName"
              type="text"
              required={form.idpInitiatedSsoEnabled}
              pattern={IDP_INITIATED_URL_NAME_PATTERN}
              maxLength={200}
              value={form.idpInitiatedSsoUrlName}
              onChange={(e) => set('idpInitiatedSsoUrlName', e.target.value)}
              placeholder="my-app"
              className={INPUT}
            />
            <p className="mt-1 text-xs text-subtle">Letters, digits, ".", "_", "~" and "-".</p>
          </div>
          <div>
            <label htmlFor="field-saml-idpInitiatedSsoRelayState" className={LABEL}>Default RelayState</label>
            <input
              id="field-saml-idpInitiatedSsoRelayState"
              type="text"
              maxLength={1024}
              value={form.idpInitiatedSsoRelayState}
              onChange={(e) => set('idpInitiatedSsoRelayState', e.target.value)}
              className={INPUT}
            />
            <p className="mt-1 text-xs text-subtle">Used when the link has no RelayState parameter.</p>
          </div>
        </div>

        {form.idpInitiatedSsoEnabled && urlNameValid && (
          <div>
            <label htmlFor="field-saml-idpInitiatedSsoLink" className={LABEL}>IdP-initiated SSO Link</label>
            <input
              id="field-saml-idpInitiatedSsoLink"
              type="text"
              readOnly
              value={idpInitiatedSsoLink(window.location.origin, realmName, urlName)}
              className="w-full rounded-md border border-line bg-sunken px-3 py-2 font-mono text-xs text-muted"
            />
          </div>
        )}
      </div>
    </>
  );
}
