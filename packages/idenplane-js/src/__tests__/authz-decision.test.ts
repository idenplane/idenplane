import { describe, expect, it, vi } from 'vitest';
import {
  AuthorizationDecisionError,
  requestAuthorizationDecision,
  requestAuthorizationDecisions,
  type AuthorizationDecisionConfig,
} from '../server.js';

function reply(status: number, body: unknown) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

const base: Omit<AuthorizationDecisionConfig, 'fetch'> = {
  issuerUrl: 'https://idp.example.com/',
  realm: 'my realm',
  clientId: 'orders api',
  clientSecret: 's+cret',
};

describe('requestAuthorizationDecision', () => {
  it('posts the question with HTTP Basic and returns the decision', async () => {
    const fetchMock = reply(200, { decision: 'PERMIT', policies: ['p1'] });
    const answer = await requestAuthorizationDecision(
      { ...base, fetch: fetchMock },
      'eyJ.token',
      { action: 'approve', resource: { type: 'order', id: '42' } },
    );
    expect(answer).toEqual({ decision: 'PERMIT', policies: ['p1'] });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      'https://idp.example.com/realms/my%20realm/authz/decision',
    );
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    // RFC 6749 §2.3.1: form-encoded before base64.
    expect(atob(headers['Authorization'].slice(6))).toBe('orders+api:s%2Bcret');
    expect(JSON.parse(init.body as string)).toEqual({
      subject_token: 'eyJ.token',
      action: 'approve',
      resource: { type: 'order', id: '42' },
    });
  });

  it('sends a client assertion in the body instead of a secret', async () => {
    const fetchMock = reply(200, { decision: 'DENY', policies: [] });
    await requestAuthorizationDecision(
      {
        issuerUrl: 'https://idp.example.com',
        realm: 'r',
        clientId: 'svc',
        clientAssertion: 'eyJ.assertion',
        fetch: fetchMock,
      },
      'eyJ.token',
      { action: 'read' },
    );
    const init = (
      fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    )[1];
    expect(
      (init.headers as Record<string, string>)['Authorization'],
    ).toBeUndefined();
    expect(JSON.parse(init.body as string)).toMatchObject({
      client_id: 'svc',
      client_assertion: 'eyJ.assertion',
      client_assertion_type:
        'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    });
  });

  it('throws AuthorizationDecisionError with the OAuth error', async () => {
    const fetchMock = reply(400, {
      error: 'invalid_token',
      error_description: 'not active',
    });
    const err = await requestAuthorizationDecision(
      { ...base, fetch: fetchMock },
      'eyJ.token',
      { action: 'read' },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthorizationDecisionError);
    expect((err as AuthorizationDecisionError).status).toBe(400);
    expect((err as AuthorizationDecisionError).error).toBe('invalid_token');
  });

  it('refuses an unexpected answer and missing credentials', async () => {
    await expect(
      requestAuthorizationDecision(
        { ...base, fetch: reply(200, { decision: 'MAYBE' }) },
        't',
        { action: 'read' },
      ),
    ).rejects.toBeInstanceOf(AuthorizationDecisionError);
    await expect(
      requestAuthorizationDecision(
        { issuerUrl: 'https://idp.example.com', realm: 'r', clientId: 'c' },
        't',
        { action: 'read' },
      ),
    ).rejects.toThrow(/clientSecret or clientAssertion/);
  });
});

describe('requestAuthorizationDecisions', () => {
  it('sends a batch and returns the results in order', async () => {
    const fetchMock = reply(200, {
      results: [
        { decision: 'PERMIT', policies: ['a'] },
        { decision: 'NOT_APPLICABLE', policies: [] },
      ],
    });
    const answers = await requestAuthorizationDecisions(
      { ...base, fetch: fetchMock },
      'eyJ.token',
      [{ action: 'read' }, { action: 'delete', resource: { type: 'doc' } }],
    );
    expect(answers.map((a) => a.decision)).toEqual([
      'PERMIT',
      'NOT_APPLICABLE',
    ]);
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string,
    );
    expect(body.requests).toHaveLength(2);
    expect(body.action).toBeUndefined();
  });

  it('asks nothing for no questions and refuses more than 50', async () => {
    const fetchMock = reply(200, {});
    expect(
      await requestAuthorizationDecisions(
        { ...base, fetch: fetchMock },
        't',
        [],
      ),
    ).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(
      requestAuthorizationDecisions(
        { ...base, fetch: fetchMock },
        't',
        Array.from({ length: 51 }, () => ({ action: 'read' })),
      ),
    ).rejects.toThrow(/at most 50/);
  });
});
