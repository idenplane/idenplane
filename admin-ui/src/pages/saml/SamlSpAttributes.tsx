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
}: {
  form: SamlAttributesForm;
  onChange: (form: SamlAttributesForm) => void;
}) {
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
        <h2 className="text-lg font-semibold text-fg">Attributes</h2>
        <p className="mt-1 text-xs text-subtle">
          What the assertion carries besides the Name ID: the user&apos;s roles
          and groups for the application to authorize with, and other
          attributes.
        </p>
      </div>

      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.includeDefaults}
          onChange={(e) => set('includeDefaults', e.target.checked)}
          className={checkboxClass}
        />
        <span className="text-sm text-muted">
          Send email, firstName, lastName, username and uid
        </span>
      </label>

      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.rolesEnabled}
            onChange={(e) => set('rolesEnabled', e.target.checked)}
            className={checkboxClass}
          />
          <span className="text-sm text-muted">Send the user&apos;s roles</span>
        </label>
        {form.rolesEnabled && (
          <div className="grid grid-cols-1 gap-4 ps-6 sm:grid-cols-2">
            <div>
              <label htmlFor="field-saml-roles-name" className={labelClass}>
                Roles Attribute Name *
              </label>
              <input
                id="field-saml-roles-name"
                required
                value={form.rolesName}
                onChange={(e) => set('rolesName', e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="field-saml-roles-client" className={labelClass}>
                Also the Roles of Client
              </label>
              <input
                id="field-saml-roles-client"
                value={form.rolesClientId}
                onChange={(e) => set('rolesClientId', e.target.value)}
                placeholder="Empty: realm roles only"
                className={inputClass}
              />
            </div>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.groupsEnabled}
            onChange={(e) => set('groupsEnabled', e.target.checked)}
            className={checkboxClass}
          />
          <span className="text-sm text-muted">
            Send the user&apos;s groups
          </span>
        </label>
        {form.groupsEnabled && (
          <div className="grid grid-cols-1 gap-4 ps-6 sm:grid-cols-2">
            <div>
              <label htmlFor="field-saml-groups-name" className={labelClass}>
                Groups Attribute Name *
              </label>
              <input
                id="field-saml-groups-name"
                required
                value={form.groupsName}
                onChange={(e) => set('groupsName', e.target.value)}
                className={inputClass}
              />
            </div>
            <label className="flex items-end gap-2 pb-2">
              <input
                type="checkbox"
                checked={form.groupsFullPath}
                onChange={(e) => set('groupsFullPath', e.target.checked)}
                className={checkboxClass}
              />
              <span className="text-sm text-muted">
                Full path (/parent/child)
              </span>
            </label>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-fg">Other Attributes</h3>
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
                Name
              </label>
              <input
                id={`field-saml-attr-name-${i}`}
                value={a.name}
                onChange={(e) => setAttribute(i, { name: e.target.value })}
                className={inputClass}
              />
            </div>
            <div>
              <label
                htmlFor={`field-saml-attr-source-${i}`}
                className={labelClass}
              >
                Source
              </label>
              <select
                id={`field-saml-attr-source-${i}`}
                value={a.source}
                onChange={(e) =>
                  setAttribute(i, {
                    source: e.target.value as 'static' | 'user-attribute',
                  })
                }
                className={inputClass}
              >
                <option value="user-attribute">User attribute</option>
                <option value="static">Fixed value</option>
              </select>
            </div>
            <div>
              <label
                htmlFor={`field-saml-attr-value-${i}`}
                className={labelClass}
              >
                {a.source === 'static' ? 'Value' : 'User Attribute'}
              </label>
              <input
                id={`field-saml-attr-value-${i}`}
                value={a.value}
                onChange={(e) => setAttribute(i, { value: e.target.value })}
                placeholder={
                  a.source === 'static' ? '' : 'email, id or a custom attribute'
                }
                className={inputClass}
              />
            </div>
            <button
              type="button"
              onClick={() =>
                set(
                  'attributes',
                  form.attributes.filter((_, j) => j !== i),
                )
              }
              aria-label={`Remove attribute ${a.name || i + 1}`}
              className="rounded-md px-2 py-2 text-xs font-medium text-danger-fg hover:underline"
            >
              Remove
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
          Add Attribute
        </button>
      </div>
    </div>
  );
}
