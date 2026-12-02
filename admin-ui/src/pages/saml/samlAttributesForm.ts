import type { SamlAttributeStatements } from '../../types';

/** The SAML provider page's "Attributes" section as form state. */
export interface SamlAttributesForm {
  includeDefaults: boolean;
  rolesEnabled: boolean;
  rolesName: string;
  rolesClientId: string;
  groupsEnabled: boolean;
  groupsName: string;
  groupsFullPath: boolean;
  attributes: {
    name: string;
    source: 'static' | 'user-attribute';
    value: string;
  }[];
}

export function samlAttributesFormFrom(
  value: SamlAttributeStatements | null | undefined,
): SamlAttributesForm {
  const v = value ?? {};
  return {
    includeDefaults: v.includeDefaults !== false,
    rolesEnabled: !!v.roles,
    rolesName: v.roles?.name ?? 'Role',
    rolesClientId: v.roles?.clientId ?? '',
    groupsEnabled: !!v.groups,
    groupsName: v.groups?.name ?? 'groups',
    groupsFullPath: v.groups?.fullPath ?? false,
    attributes: (v.attributes ?? []).map((a) => ({
      name: a.name,
      source: a.source,
      value: a.value,
    })),
  };
}

/**
 * The form as the API takes it. Name formats the form does not edit are
 * kept from `previous`.
 */
export function samlAttributesFromForm(
  form: SamlAttributesForm,
  previous?: SamlAttributeStatements | null,
): SamlAttributeStatements {
  const formatOf = (format: string | undefined) =>
    format && format !== 'basic' ? { nameFormat: format } : {};
  const out: SamlAttributeStatements = {
    includeDefaults: form.includeDefaults,
    roles: form.rolesEnabled
      ? {
          name: form.rolesName.trim(),
          clientId: form.rolesClientId.trim() || null,
          ...formatOf(previous?.roles?.nameFormat),
        }
      : null,
    groups: form.groupsEnabled
      ? {
          name: form.groupsName.trim(),
          fullPath: form.groupsFullPath,
          ...formatOf(previous?.groups?.nameFormat),
        }
      : null,
    attributes: form.attributes
      .filter((a) => a.name.trim() && a.value.trim())
      .map((a) => {
        const before = previous?.attributes?.find(
          (p) => p.name === a.name.trim(),
        );
        return {
          name: a.name.trim(),
          source: a.source,
          value: a.value,
          ...formatOf(before?.nameFormat),
        };
      }),
  };
  return out;
}
