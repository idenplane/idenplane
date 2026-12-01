/**
 * A short, human description of a session's device from its User-Agent:
 * the browser (or HTTP client) and the operating system, for the account
 * console's list of sessions. Product names are not translated; what is not
 * recognised is null, and the page shows "Unknown device" for it.
 */
export interface DeviceSummary {
  browser: string | null;
  os: string | null;
}

/** Most specific first: Edge and Opera also say "Chrome", Chrome says "Safari". */
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\bFirefox\/|\bFxiOS\//, 'Firefox'],
  [/\bChrome\/|\bCriOS\/|\bChromium\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
  [/^curl\//, 'curl'],
  [/^okhttp\//, 'OkHttp'],
  [/^python-requests\//, 'Python requests'],
  [/\bCFNetwork\//, 'Apple app'],
];

const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/\bWindows\b/, 'Windows'],
  [/\biPhone\b/, 'iOS'],
  [/\biPad\b/, 'iPadOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b|\bMacintosh\b|\bDarwin\//, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/** Long enough for any real User-Agent; a longer one is not worth parsing. */
const MAX_LENGTH = 512;

export function describeUserAgent(
  userAgent: string | null | undefined,
): DeviceSummary {
  if (!userAgent) return { browser: null, os: null };
  const ua = userAgent.slice(0, MAX_LENGTH);
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  const os = SYSTEMS.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  return { browser, os };
}
