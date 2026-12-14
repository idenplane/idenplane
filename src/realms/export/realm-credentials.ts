/**
 * What the encrypted `credentials` section of a realm export holds (see
 * credentials-envelope.ts for the encryption): per user, by username,
 *
 * - `password`: the stored hash as it is (`hash`, any format the server
 *   verifies: Argon2, bcrypt, PBKDF2) with its `algorithm` column and the
 *   time it was set (`changedAt`, for password expiry);
 * - `totp`: the verified authenticator's seed (base32) and parameters;
 * - `emailOtp`: `true` when the user turned on email codes as a second
 *   factor (there is no secret: the codes go to the user's email address).
 *
 * Not carried: passkeys (bound to the host name they were registered on),
 * SMS factors (the user verifies the number again), recovery codes (hashed
 * with this instance's key) and password history.
 */
import { isRecord, type FieldProblem } from './field-codec.js';
import { normalizeBase32 } from '../../mfa/base32.js';

export interface ExportedPassword {
  hash: string;
  algorithm: string;
  changedAt?: string;
  changeRequired?: boolean;
}

export interface ExportedTotp {
  secret: string;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: number;
  period: number;
}

export interface ExportedUserCredentials {
  username: string;
  password?: ExportedPassword;
  totp?: ExportedTotp;
  emailOtp?: true;
}

export interface CredentialsPayload {
  users: ExportedUserCredentials[];
}

const MAX_HASH_LENGTH = 4096;
const MAX_ALGORITHM_LENGTH = 64;
const TOTP_ALGORITHMS = new Set(['SHA1', 'SHA256', 'SHA512']);

/**
 * The decrypted `credentials` section, checked: every user must be one of
 * the file's `users`, at most once, and every value of a shape the server
 * stores. `problems` lists the rest, with paths under `credentials`.
 */
export function readCredentialsPayload(
  payload: unknown,
  usernames: ReadonlySet<string>,
): { users: ExportedUserCredentials[]; problems: FieldProblem[] } {
  const problems: FieldProblem[] = [];
  const users: ExportedUserCredentials[] = [];
  const fail = (path: string, message: string) =>
    problems.push({ path, message });
  if (!isRecord(payload) || !Array.isArray(payload['users'])) {
    fail('credentials', 'must hold a users array');
    return { users, problems };
  }
  const seen = new Set<string>();
  payload['users'].forEach((item: unknown, i: number) => {
    const path = `credentials.users[${i}]`;
    if (!isRecord(item)) {
      fail(path, 'must be an object');
      return;
    }
    for (const key of Object.keys(item)) {
      if (!['username', 'password', 'totp', 'emailOtp'].includes(key)) {
        fail(`${path}.${key}`, 'is not a known field');
      }
    }
    const username = item['username'];
    if (typeof username !== 'string' || !usernames.has(username)) {
      fail(`${path}.username`, 'must be the username of one of the users');
      return;
    }
    if (seen.has(username)) {
      fail(`${path}.username`, 'is listed twice');
      return;
    }
    seen.add(username);
    const out: ExportedUserCredentials = { username };

    const password = item['password'];
    if (password !== undefined) {
      const p = `${path}.password`;
      if (
        !isRecord(password) ||
        typeof password['hash'] !== 'string' ||
        !password['hash'] ||
        password['hash'].length > MAX_HASH_LENGTH ||
        typeof password['algorithm'] !== 'string' ||
        !password['algorithm'] ||
        password['algorithm'].length > MAX_ALGORITHM_LENGTH
      ) {
        fail(p, 'must have a hash and an algorithm');
      } else {
        const changedAt = password['changedAt'];
        const changeRequired = password['changeRequired'];
        if (
          changedAt !== undefined &&
          (typeof changedAt !== 'string' || Number.isNaN(Date.parse(changedAt)))
        ) {
          fail(`${p}.changedAt`, 'must be a date-time');
        } else if (
          changeRequired !== undefined &&
          typeof changeRequired !== 'boolean'
        ) {
          fail(`${p}.changeRequired`, 'must be a boolean');
        } else {
          out.password = {
            hash: password['hash'],
            algorithm: password['algorithm'],
            ...(changedAt ? { changedAt } : {}),
            ...(changeRequired ? { changeRequired } : {}),
          };
        }
      }
    }

    const totp = item['totp'];
    if (totp !== undefined) {
      const p = `${path}.totp`;
      const secret =
        isRecord(totp) && typeof totp['secret'] === 'string'
          ? normalizeBase32(totp['secret'])
          : null;
      if (!isRecord(totp) || !secret) {
        fail(`${p}.secret`, 'must be a base32 seed');
      } else if (
        typeof totp['algorithm'] !== 'string' ||
        !TOTP_ALGORITHMS.has(totp['algorithm'])
      ) {
        fail(`${p}.algorithm`, 'must be SHA1, SHA256 or SHA512');
      } else if (
        !Number.isInteger(totp['digits']) ||
        (totp['digits'] as number) < 6 ||
        (totp['digits'] as number) > 8
      ) {
        fail(`${p}.digits`, 'must be 6 to 8');
      } else if (
        !Number.isInteger(totp['period']) ||
        (totp['period'] as number) < 10 ||
        (totp['period'] as number) > 300
      ) {
        fail(`${p}.period`, 'must be 10 to 300 seconds');
      } else {
        out.totp = {
          secret,
          algorithm: totp['algorithm'] as ExportedTotp['algorithm'],
          digits: totp['digits'] as number,
          period: totp['period'] as number,
        };
      }
    }
    const emailOtp = item['emailOtp'];
    if (emailOtp !== undefined) {
      if (emailOtp !== true) {
        fail(`${path}.emailOtp`, 'must be true when present');
      } else {
        out.emailOtp = true;
      }
    }
    users.push(out);
  });
  return { users, problems };
}
