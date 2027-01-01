import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import * as nodemailer from 'nodemailer';
import { defaultEmailSender, isEmailSender } from './email-sender';
import { UpdateRealmDto } from '../realms/dto/update-realm.dto';

const VALID = [
  'noreply@example.com',
  'Acme <noreply@example.com>',
  '"Acme, Inc." <noreply@example.com>',
  'شركة <noreply@example.com>',
  'noreply@localhost',
  'noreply@10.0.0.5',
  'noreply@my_mail.internal',
  'noreply@münchen.de',
];
const INVALID = [
  'noreply@example.com Acme',
  '"noreply@example.com"',
  'a@example.com <b@example.com>',
  'Acme',
  'noreply',
  'noreply@exa mple.com',
  'noreply@example.com\r\nBcc: other@example.com',
];

/** The envelope sender the installed nodemailer uses for `from`. */
const envelopeSender = async (from: string) =>
  (
    await nodemailer
      .createTransport({ jsonTransport: true })
      .sendMail({ from, to: 'to@example.com', subject: 's', html: 'h' })
  ).envelope.from;

describe('isEmailSender', () => {
  it.each(VALID)('accepts %j, which nodemailer sends from', async (from) => {
    expect(isEmailSender(from)).toBe(true);
    await expect(envelopeSender(from)).resolves.toContain('@');
  });

  it.each(INVALID)('refuses %j, which nodemailer refuses', async (from) => {
    expect(isEmailSender(from)).toBe(false);
    await expect(envelopeSender(from)).rejects.toMatchObject({
      code: 'EENVELOPE',
    });
  });

  it.each(['a@example.com, b@example.com', '<>', '', ' ', null, 5])(
    'refuses %j: not one sender',
    (from) => {
      expect(isEmailSender(from)).toBe(false);
    },
  );
});

describe('defaultEmailSender', () => {
  it.each([
    ['smtp.example.com', 'noreply@smtp.example.com'],
    ['10.0.0.5', 'noreply@10.0.0.5'],
    ['::1', 'noreply@[IPv6:::1]'],
  ])('%s gives a sender nodemailer accepts', async (host, sender) => {
    expect(defaultEmailSender(host)).toBe(sender);
    expect(isEmailSender(sender)).toBe(true);
    await expect(envelopeSender(sender)).resolves.toContain('noreply@');
  });
});

describe('smtpFrom in a realm update', () => {
  const errorsFor = (smtpFrom: unknown) =>
    validate(plainToInstance(UpdateRealmDto, { smtpFrom }));

  it.each([...VALID, '', null, undefined])('accepts %j', async (from) => {
    await expect(errorsFor(from)).resolves.toEqual([]);
  });

  it.each(INVALID)('refuses %j and says what to enter', async (from) => {
    const [error] = await errorsFor(from);
    expect(Object.values(error.constraints ?? {}).join()).toContain(
      'smtpFrom must be one email address',
    );
  });
});
