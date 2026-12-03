import type { Realm } from '@prisma/client';
import type { Request, Response } from 'express';
import { ClientRegistrationController } from './client-registration.controller.js';
import { RegistrationError } from './client-registration-policy.js';

const realm = { id: 'realm-1', name: 'acme' } as Realm;

function fakeResponse() {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    ended: false,
    set(name: string, value: string) {
      res.headers[name] = value;
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
    end() {
      res.ended = true;
      return res;
    },
  };
  return res;
}

describe('ClientRegistrationController', () => {
  const req = {
    headers: { authorization: 'Bearer t' },
    ip: '203.0.113.9',
    socket: { remoteAddress: '203.0.113.9' },
  } as unknown as Request;
  let service: Record<string, jest.Mock>;
  let controller: ClientRegistrationController;

  beforeEach(() => {
    service = {
      register: jest.fn().mockResolvedValue({ client_id: 'c1' }),
      read: jest.fn().mockResolvedValue({ client_id: 'c1' }),
      update: jest.fn().mockResolvedValue({ client_id: 'c1' }),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    controller = new ClientRegistrationController(service as never);
  });

  it('answers a registration with 201, never cached', async () => {
    const res = fakeResponse();
    await controller.register(realm, { a: 1 }, req, res as unknown as Response);
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ client_id: 'c1' });
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(service.register).toHaveBeenCalledWith(
      realm,
      { a: 1 },
      expect.objectContaining({ authorization: 'Bearer t' }),
    );
  });

  it('answers read and update with 200, delete with 204', async () => {
    const read = fakeResponse();
    await controller.read(realm, 'c1', req, read as unknown as Response);
    expect(read.statusCode).toBe(200);
    const update = fakeResponse();
    await controller.update(
      realm,
      'c1',
      {},
      req,
      update as unknown as Response,
    );
    expect(update.statusCode).toBe(200);
    const del = fakeResponse();
    await controller.remove(realm, 'c1', req, del as unknown as Response);
    expect(del.statusCode).toBe(204);
    expect(del.ended).toBe(true);
  });

  it('sends RFC 7591 errors, with a Bearer challenge for a token error', async () => {
    service['register'].mockRejectedValueOnce(
      new RegistrationError('invalid_redirect_uri', 'bad "uri"'),
    );
    const bad = fakeResponse();
    await controller.register(realm, {}, req, bad as unknown as Response);
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toEqual({
      error: 'invalid_redirect_uri',
      error_description: 'bad "uri"',
    });
    expect(bad.headers['WWW-Authenticate']).toBeUndefined();

    service['read'].mockRejectedValueOnce(
      new RegistrationError('invalid_token', 'no "token"', 401),
    );
    const unauth = fakeResponse();
    await controller.read(realm, 'c1', req, unauth as unknown as Response);
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['WWW-Authenticate']).toBe(
      `Bearer error="invalid_token", error_description="no 'token'"`,
    );
  });

  it('lets other errors through', async () => {
    service['remove'].mockRejectedValueOnce(new Error('boom'));
    await expect(
      controller.remove(
        realm,
        'c1',
        req,
        fakeResponse() as unknown as Response,
      ),
    ).rejects.toThrow('boom');
  });
});
