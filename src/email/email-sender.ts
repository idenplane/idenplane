import { isIPv6 } from 'node:net';
import { registerDecorator } from 'class-validator';
import addressparser from 'nodemailer/lib/addressparser';

/**
 * True when `value` names exactly one sender the SMTP provider can send from:
 * an address on its own (`noreply@example.com`) or with a display name
 * (`Acme <noreply@example.com>`). It is read with nodemailer's own parser, so
 * a value accepted here is one nodemailer accepts, including hosts without a
 * dot (`noreply@localhost`) and IP address literals.
 */
export function isEmailSender(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const [sender, ...others] = addressparser(value);
  return others.length === 0 && !!sender && !!sender.address;
}

/** The sender of a realm that sets none: `noreply` at its SMTP host. */
export function defaultEmailSender(smtpHost: string): string {
  return `noreply@${isIPv6(smtpHost) ? `[IPv6:${smtpHost}]` : smtpHost}`;
}

/**
 * The property is an {@link isEmailSender} value, or an empty string: no
 * sender of its own, which the SMTP provider replaces with its default.
 */
export function IsEmailSender(): PropertyDecorator {
  return (object: object, propertyName: string | symbol) =>
    registerDecorator({
      name: 'isEmailSender',
      target: object.constructor,
      propertyName: String(propertyName),
      options: {
        message: `${String(propertyName)} must be one email address, with or without a name: noreply@example.com or Acme <noreply@example.com>`,
      },
      validator: {
        validate: (value: unknown) => value === '' || isEmailSender(value),
      },
    });
}
