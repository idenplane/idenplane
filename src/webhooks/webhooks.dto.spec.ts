import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateWebhookDto, UpdateWebhookDto } from './webhooks.dto.js';

async function errorsOf(
  cls: typeof CreateWebhookDto | typeof UpdateWebhookDto,
  body: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, body));
  return errors.flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('webhook DTO event types', () => {
  const base = { url: 'https://example.com/hook', secret: 'a-signing-secret' };

  it('accepts names, prefix wildcards and *', async () => {
    expect(
      await errorsOf(CreateWebhookDto, {
        ...base,
        eventTypes: ['user.login', 'user.*', 'nhi.credential.*', '*'],
      }),
    ).toEqual([]);
  });

  it('refuses a malformed wildcard on create, update and the events alias', async () => {
    expect(
      await errorsOf(CreateWebhookDto, { ...base, eventTypes: ['user.*.x'] }),
    ).toEqual([
      expect.stringMatching(/'user\.\*\.x' is not a valid event type/),
    ]);
    expect(await errorsOf(UpdateWebhookDto, { eventTypes: ['us*'] })).toEqual([
      expect.stringMatching(/not a valid event type/),
    ]);
    expect(
      await errorsOf(CreateWebhookDto, {
        ...base,
        eventTypes: ['user.login'],
        events: ['**'],
      }),
    ).toEqual([expect.stringMatching(/not a valid event type/)]);
  });

  it('refuses a wildcard that matches nothing', async () => {
    expect(
      await errorsOf(UpdateWebhookDto, { eventTypes: ['user.login', 'usr.*'] }),
    ).toEqual(["eventTypes: 'usr.*' matches no event type"]);
  });
});
