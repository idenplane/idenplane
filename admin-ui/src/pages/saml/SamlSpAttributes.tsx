import type { useFormFeedback } from '../identity-providers/useFormFeedback';
import { useT } from '../../i18n';
import type { SamlAttributesForm } from './samlAttributesForm';

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const labelClass = 'mb-1.5 block text-sm font-medium text-muted';
const checkboxClass =
  'h-4 w-4 rounded border-line-strong text-accent focus:ring-accent';

/** The "Attributes" section of a SAML service provider: what assertions carry. */
export default function SamlSpAttributes({
  form,
  onChange,
  feedback,
}: {
  feedback: ReturnType<typeof useFormFeedback>;
  form: SamlAttributesForm;
  onChange: (form: SamlAttributesForm) => void;
}) {
  const { t } = useT('saml');
  const set = <K extends keyof SamlAttributesForm>(
    key: K,
    value: SamlAttributesForm[K],
  ) => onChange({ ...form, [key]: value });
  const setAttribute = (
    i: number,
    patch: Partial<SamlAttributesForm['attributes'][number]>,
  ) =>
    set(
      'attributes',
      form.attributes.map((a, j) => (j === i ? { ...a, ...patch } : a)),
    );

  return (
    <div className="space-y-4 border-t border-line pt-4">
      <div>
        <h2 className="text-lg font-semibold text-fg">
          {t('attributes.title')}
        </h2>
        <p className="mt-1 text-xs text-subtle">{t('attributes.hint')}</p>
      </div>

      <label className="flex items-center gap-2">
        <input
          {...feedback.field('attributeStatements.includeDefaults')}
          type="checkbox"
          checked={form.includeDefaults}
          onChange={(e) => set('includeDefaults', e.target.checked)}
          className={checkboxClass}
        />
        {feedback.message('attributeStatements.includeDefaults')}
        <span className="text-sm text-muted">
          {t('attributes.includeDefaults')}
        </span>
      </label>

      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('attributeStatements.roles')}
            type="checkbox"
            checked={form.rolesEnabled}
            onChange={(e) => set('rolesEnabled', e.target.checked)}
            className={checkboxClass}
          />
          {feedback.message('attributeStatements.roles')}
          <span className="text-sm text-muted">
            {t('attributes.sendRoles')}
          </span>
        </label>
        {form.rolesEnabled && (
          <div className="grid grid-cols-1 gap-4 ps-6 sm:grid-cols-2">
            <div>
              <label htmlFor="field-saml-roles-name" className={labelClass}>
                {t('attributes.rolesName')}
              </label>
              <input
                {...feedback.field('attributeStatements.roles.name')}
                id="field-saml-roles-name"
                required
                dir="ltr"
                value={form.rolesName}
                onChange={(e) => set('rolesName', e.target.value)}
                className={inputClass}
              />
              {feedback.message('attributeStatements.roles.name')}
            </div>
            <div>
              <label htmlFor="field-saml-roles-client" className={labelClass}>
                {t('attributes.rolesClient')}
              </label>
              <input
                {...feedback.field('attributeStatements.roles.clientId')}
                id="field-saml-roles-client"
                dir="ltr"
                value={form.rolesClientId}
                onChange={(e) => set('rolesClientId', e.target.value)}
                placeholder={t('attributes.rolesClientPlaceholder')}
                className={inputClass}
              />
              {feedback.message('attributeStatements.roles.clientId')}
            </div>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <input
            {...feedback.field('attributeStatements.groups')}
            type="checkbox"
            checked={form.groupsEnabled}
            onChange={(e) => set('groupsEnabled', e.target.checked)}
            className={checkboxClass}
          />
          {feedback.message('attributeStatements.groups')}
          <span className="text-sm text-muted">
            {t('attributes.sendGroups')}
          </span>
        </label>
        {form.groupsEnabled && (
          <div className="grid grid-cols-1 gap-4 ps-6 sm:grid-cols-2">
            <div>
              <label htmlFor="field-saml-groups-name" className={labelClass}>
                {t('attributes.groupsName')}
              </label>
              <input
                {...feedback.field('attributeStatements.groups.name')}
                id="field-saml-groups-name"
                required
                dir="ltr"
                value={form.groupsName}
                onChange={(e) => set('groupsName', e.target.value)}
                className={inputClass}
              />
              {feedback.message('attributeStatements.groups.name')}
            </div>
            <label className="flex items-end gap-2 pb-2">
              <input
                {...feedback.field('attributeStatements.groups.fullPath')}
                type="checkbox"
                checked={form.groupsFullPath}
                onChange={(e) => set('groupsFullPath', e.target.checked)}
                className={checkboxClass}
              />
              {feedback.message('attributeStatements.groups.fullPath')}
              <span className="text-sm text-muted">
                {t('attributes.fullPath')}
              </span>
            </label>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-fg">
          {t('attributes.other')}
        </h3>
        {form.attributes.map((a, i) => (
          <div
            key={i}
            className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_10rem_1fr_auto]"
          >
            <div>
              <label
                htmlFor={`field-saml-attr-name-${i}`}
                className={labelClass}
              >
                {t('attributes.name')}
              </label>
              <input
                {...feedback.field(`attributeStatements.attributes.${i}.name`)}
                id={`field-saml-attr-name-${i}`}
                dir="ltr"
                value={a.name}
                onChange={(e) => setAttribute(i, { name: e.target.value })}
                className={inputClass}
              />
              {feedback.message(`attributeStatements.attributes.${i}.name`)}
            </div>
            <div>
              <label
                htmlFor={`field-saml-attr-source-${i}`}
                className={labelClass}
              >
                {t('attributes.source')}
              </label>
              <select
                {...feedback.field(
                  `attributeStatements.attributes.${i}.source`,
                )}
                id={`field-saml-attr-source-${i}`}
                value={a.source}
                onChange={(e) =>
                  setAttribute(i, {
                    source: e.target.value as 'static' | 'user-attribute',
                  })
                }
                className={inputClass}
              >
                <option value="user-attribute">
                  {t('attributes.sourceUserAttribute')}
                </option>
                <option value="static">{t('attributes.sourceStatic')}</option>
              </select>
              {feedback.message(`attributeStatements.attributes.${i}.source`)}
            </div>
            <div>
              <label
                htmlFor={`field-saml-attr-value-${i}`}
                className={labelClass}
              >
                {a.source === 'static'
                  ? t('attributes.value')
                  : t('attributes.userAttribute')}
              </label>
              <input
                {...feedback.field(`attributeStatements.attributes.${i}.value`)}
                id={`field-saml-attr-value-${i}`}
                dir={a.source === 'static' ? undefined : 'ltr'}
                value={a.value}
                onChange={(e) => setAttribute(i, { value: e.target.value })}
                placeholder={
                  a.source === 'static' ? '' : t('attributes.valuePlaceholder')
                }
                className={inputClass}
              />
              {feedback.message(`attributeStatements.attributes.${i}.value`)}
            </div>
            <button
              type="button"
              onClick={() =>
                set(
                  'attributes',
                  form.attributes.filter((_, j) => j !== i),
                )
              }
              aria-label={t('attributes.removeLabel', {
                name: a.name || String(i + 1),
              })}
              className="rounded-md px-2 py-2 text-xs font-medium text-danger-fg hover:underline"
            >
              {t('common:actions.remove')}
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            set('attributes', [
              ...form.attributes,
              { name: '', source: 'user-attribute', value: '' },
            ])
          }
          className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
        >
          {t('attributes.add')}
        </button>
      </div>
    </div>
  );
}
