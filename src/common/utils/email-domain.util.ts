/**
 * The domain of an e-mail address: the text after the LAST '@', lower-cased,
 * or undefined when there is none. A quoted local part may itself contain
 * '@' (`"a@corp.test@"@evil.test` is valid and delivered to evil.test), so
 * taking the text after the first '@' would let it pass a domain check for
 * corp.test.
 */
export function emailDomain(email: string): string | undefined {
  const at = email.lastIndexOf('@');
  if (at === -1) return undefined;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return domain === '' ? undefined : domain;
}
