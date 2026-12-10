const VERIFY_URL =
  /^https?:\/\/[^/]+\/admin\/realms\/[^/]+\/admin-events\/verify\/?(?:\?[^#]*)?$/;

export function isPiiOnlyInsideAuditHash(instance, responses) {
  if (
    instance.method !== 'GET' ||
    !VERIFY_URL.test(instance.uri) ||
    !/^[0-9]{12,19}$/.test(instance.evidence ?? '') ||
    !Array.isArray(responses)
  )
    return false;

  const matching = responses.filter(
    (response) =>
      response?.pluginId === '10062' &&
      response.method === instance.method &&
      response.uri === instance.uri &&
      response.evidence === instance.evidence &&
      (!instance.id || String(response.id) === String(instance.id)),
  );
  return (
    matching.length > 0 &&
    matching.every(
      (response) => response.status === 200 && response.hashOnly === true,
    )
  );
}
