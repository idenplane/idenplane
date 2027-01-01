/**
 * A secret of a Keycloak export, or null when the export does not hold it:
 * Keycloak masks secrets as "**********" in an admin console export and
 * writes a reference (`${vault.name}`) for one kept in a vault.
 */
export function exportedSecret(
  value: string | null | undefined,
): string | null {
  if (!value || value === '**********' || /^\$\{vault\./.test(value)) {
    return null;
  }
  return value;
}
