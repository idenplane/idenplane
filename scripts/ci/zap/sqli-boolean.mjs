// ZAP's boolean-based SQL injection check (40018) sends the original request
// again, then the parameter with "AND 1=1"; if that response matches the
// original exactly (after removing the original and attack values from both),
// it sends "AND 1=2", and raises the alert on the "AND 1=1" response when the
// "AND 1=2" one differs. Two things other than SQL have made it fire:
//
// 1. A throttle. Routes with their own limit (realm export: 10 a minute)
//    answer 429 during the active scan, so the original and "AND 1=1" can be
//    the same 429 page and "AND 1=2" a normal answer once the window resets
//    (v0.26.0 release scan, run 47309830124). Such an instance is "not
//    evaluated" when the response it was raised on was a 429. A real
//    injection is raised on a response that matched the unthrottled
//    original, with the data the false condition then removes: never a 429.
//
// 2. A timestamp. Error bodies carry the time of the response
//    ("timestamp":"2026-12-04T12:03:11.415Z"), which normally makes every
//    response differ. With an original value of "1" (the realm import's
//    credentials.version), ZAP removes every "1" from both bodies, so two
//    timestamps such as .201 and .210 become equal and "AND 1=1" matches,
//    while "AND 1=2", sent a few ms later, does not (#2094, run 47327562717:
//    all three were the same validation error). zap_hooks.py sends the
//    "AND 1=1" and "AND 1=2" requests again, twice each, and compares the
//    bodies without ISO-8601 instants and without the attack values. Such an
//    instance is "not evaluated" when all four replies are the same status as
//    the alert's response, not 429, and identical: the false condition
//    changes nothing. A real boolean-based injection is exactly a false
//    condition that changes the response (it removes the data), so its
//    replay differs and keeps the alert open.
//
// Anything that cannot be checked (no recorded response, no replay, another
// detection method) stays open.

const BOOLEAN_BASED =
  /^The page results were successfully manipulated using the boolean conditions /;

function matchingResponses(instance, responses) {
  if (instance.evidence) return [];
  if (!BOOLEAN_BASED.test(instance.otherinfo ?? '')) return [];
  return (Array.isArray(responses) ? responses : []).filter(
    (r) =>
      r.pluginId === '40018' &&
      r.method === instance.method &&
      r.uri === instance.uri &&
      r.param === instance.param &&
      r.attack === instance.attack,
  );
}

export function isRaisedOnThrottledResponse(instance, responses) {
  const matching = matchingResponses(instance, responses);
  return matching.length > 0 && matching.every((r) => r.status === 429);
}

export function isFalseConditionWithoutEffect(instance, responses) {
  const matching = matchingResponses(instance, responses);
  return (
    matching.length > 0 &&
    matching.every(
      (r) =>
        Number.isInteger(r.status) &&
        r.status !== 429 &&
        r.replay?.same === true &&
        Array.isArray(r.replay.statuses) &&
        r.replay.statuses.length === 4 &&
        r.replay.statuses.every((s) => s === r.status),
    )
  );
}
