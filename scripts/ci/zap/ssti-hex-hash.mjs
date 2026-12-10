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

import { createHash } from 'node:crypto';

/** Runs of hex digits long enough to be a digest (MD5 is 32). */
const HEX_HASH = /[0-9a-f]{32,}/gi;
const PROOF = /^Proof found at \[([^\]\r\n]+)\]\r?\ncontent:\r?\n([\s\S]+)$/;
const UPLOAD = /^\/admin\/realms\/[^/]+\/themes\/assets\/upload\/?$/;
const SERVICE_ACCOUNTS = /^\/admin\/realms\/[^/]+\/service-accounts\/?$/;
const UUID =
  '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const UUID_V4 = new RegExp(`^${UUID}$`);
const ASSET_URL = new RegExp(`^/themes/uploads/(${UUID})/(.*)$`);
const ASSET_FILENAME =
  /^(\d{13})-([0-9a-f]{8})-([a-zA-Z0-9._-]*\.(?:png|jpe?g|gif|svg|webp))$/;

/** The number an evaluated probe would print, or undefined. */
export function expectedResult(attack) {
  const add = /\{\{\s*(\d{1,9})\s*\|\s*add:\s*(\d{1,9})\s*\}\}/.exec(attack);
  if (add) return String(Number(add[1]) + Number(add[2]));
  const mul = /(\d{1,9})\s*\*\s*(\d{1,9})/.exec(attack);
  if (mul) return String(BigInt(mul[1]) * BigInt(mul[2]));
  return undefined;
}

function resultForms(expected) {
  const grouped = expected.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return [expected, grouped, grouped.replaceAll(',', '.')];
}

export function isResultOnlyInsideHexHash(instance) {
  if (instance.evidence) return false;
  const expected = expectedResult(instance.attack ?? '');
  const proof = PROOF.exec(instance.otherinfo ?? '');
  if (!expected || !proof) return false;
  const content = proof[2];
  const withoutHashes = content.replace(HEX_HASH, ' ');
  return (
    content.includes(expected) &&
    !resultForms(expected).some((result) => withoutHashes.includes(result))
  );
}

/** Remove only the generated parts, leaving the caller's filename intact. */
function maskUploadAssets(response, mask) {
  if (typeof response.success !== 'boolean' || !Array.isArray(response.assets))
    return;
  for (const asset of response.assets) {
    if (typeof asset?.filename !== 'string' || typeof asset.url !== 'string')
      continue;
    const filename = ASSET_FILENAME.exec(asset.filename);
    const url = ASSET_URL.exec(asset.url);
    if (!filename || url?.[2] !== asset.filename) continue;
    const [, timestamp, suffix, name] = filename;
    asset.filename = `${mask(timestamp)}-${mask(suffix)}-${name}`;
    asset.url = `/themes/uploads/${mask(url[1])}/${asset.filename}`;
  }
}

export function isResultOnlyInsideGeneratedValue(instance) {
  if (instance.method !== 'POST' || instance.evidence) return false;
  const attack = instance.attack ?? '';
  const expected = expectedResult(attack);
  const proof = PROOF.exec(instance.otherinfo ?? '');
  if (!expected || !proof || !/^zj[^\r\n]+zj$/.test(attack)) return false;
  // The proof is JSON followed immediately by HTTP headers. Accept the
  // POST's own response or the service-account list at the same URL.
  if (proof[1] !== instance.uri) return false;
  const content = proof[2];
  const parts = /^(\{[^\r\n]*\}|\[[^\r\n]*\])([\s\S]*)$/.exec(content);
  if (!parts) return false;
  const [, body, headers] = parts;
  if (!body.includes(JSON.stringify(attack).slice(1, -1))) return false;

  const results = resultForms(expected);
  if (!results.some((result) => content.includes(result))) return false;
  if (results.some((result) => content.includes(`zj${result}zj`))) return false;
  const mask = (value) =>
    attack.includes(value) || instance.uri.includes(value) ? value : ' ';

  try {
    const { pathname, protocol } = new URL(instance.uri);
    const isUpload = UPLOAD.test(pathname);
    if (
      (protocol !== 'http:' && protocol !== 'https:') ||
      (!isUpload && !SERVICE_ACCOUNTS.test(pathname))
    )
      return false;
    const response = JSON.parse(body);
    // Keep the test on the original JSON representation (including escapes).
    if (JSON.stringify(response) !== body) return false;
    if (isUpload) {
      maskUploadAssets(response, mask);
    } else {
      for (const account of Array.isArray(response) ? response : [response]) {
        if (typeof account?.name !== 'string') continue;
        for (const field of ['id', 'realmId']) {
          if (typeof account[field] === 'string' && UUID_V4.test(account[field]))
            account[field] = mask(account[field]);
        }
      }
    }
    // Express derives its weak ETag from the byte length and SHA-1 of the
    // exact body. Recompute it before discounting any base64 digest.
    const digest = createHash('sha1').update(body).digest('base64').slice(0, 27);
    const etag = `W/"${Buffer.byteLength(body).toString(16)}-${digest}"`;
    const remainingHeaders = headers.replace(
      /^etag:[ \t]*(\S+)[ \t]*$/gim,
      (line, value) =>
        value === etag ? line.replace(digest, mask(digest)) : line,
    );
    const remaining = JSON.stringify(response) + remainingHeaders;
    return !results.some((result) => remaining.includes(result));
  } catch {
    return false;
  }
}
