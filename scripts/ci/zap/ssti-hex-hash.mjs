// ZAP's SSTI rule (90035) stores a probe such as zj{{21590|add:17970}}zj and
// then looks for the computed number (39560) in pages it fetches later. A page
// full of SHA-256 hashes (the admin-event chain's prevHash and hash) contains
// almost every five-digit number somewhere, so the number can turn up inside
// a hash without anything having been evaluated (#2080).
//
// Such an instance is "not evaluated" when the alleged result occurs in the
// proof page, and every occurrence lies inside a run of at least 32 hex
// digits (an MD5 or longer digest). An evaluated template prints the number
// between the probe's own markers (zj39560zj); `z` and `j` are not hex
// digits, so a real evaluation is never inside such a run and keeps the alert
// open. Anything that cannot be checked (an unknown probe syntax, evidence in
// the response itself, no proof page) also stays open.

/** Runs of hex digits long enough to be a digest (MD5 is 32). */
const HEX_HASH = /[0-9a-f]{32,}/gi;

/** The number an evaluated probe would print, or undefined. */
export function expectedResult(attack) {
  const add = /\{\{\s*(\d{1,9})\s*\|\s*add:\s*(\d{1,9})\s*\}\}/.exec(attack);
  if (add) return String(Number(add[1]) + Number(add[2]));
  const mul = /(\d{1,9})\s*\*\s*(\d{1,9})/.exec(attack);
  if (mul) return String(BigInt(mul[1]) * BigInt(mul[2]));
  return undefined;
}

export function isResultOnlyInsideHexHash(instance) {
  if (instance.evidence) return false;
  const expected = expectedResult(instance.attack ?? '');
  const proof =
    /^Proof found at \[[^\]\r\n]+\]\r?\ncontent:\r?\n([\s\S]+)$/.exec(
      instance.otherinfo ?? '',
    );
  if (!expected || !proof) return false;
  const content = proof[1];
  return (
    content.includes(expected) &&
    !content.replace(HEX_HASH, ' ').includes(expected)
  );
}
