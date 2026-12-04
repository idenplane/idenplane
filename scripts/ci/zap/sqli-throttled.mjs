// ZAP's boolean-based SQL injection check (40018) sends the original request
// again, then the parameter with "AND 1=1"; if that response matches the
// original, it sends "AND 1=2", and raises the alert on the "AND 1=1"
// response when the "AND 1=2" one differs. Routes with their own throttle
// (realm export: 10 a minute) answer 429 while the active scan runs, so the
// original and "AND 1=1" can both be the same 429 page and "AND 1=2" a normal
// answer once the window resets: a difference made by the throttle, not by
// SQL (v0.26.0 release scan, run 47309830124).
//
// Such an instance is "not evaluated" when the response it was raised on
// (recorded by zap_hooks.py, since the JSON report does not carry it) was a
// 429. A real boolean-based injection is raised on a response that matched
// the unthrottled original, with the data the false condition then removes,
// so it is never a 429 and keeps the alert open. Anything that cannot be
// checked (no recorded response, another status, another detection method)
// also stays open.

const BOOLEAN_BASED =
  /^The page results were successfully manipulated using the boolean conditions /;

export function isRaisedOnThrottledResponse(instance, responses) {
  if (instance.evidence) return false;
  if (!BOOLEAN_BASED.test(instance.otherinfo ?? '')) return false;
  const matching = (Array.isArray(responses) ? responses : []).filter(
    (r) =>
      r.pluginId === '40018' &&
      r.method === instance.method &&
      r.uri === instance.uri &&
      r.param === instance.param &&
      r.attack === instance.attack,
  );
  return matching.length > 0 && matching.every((r) => r.status === 429);
}
