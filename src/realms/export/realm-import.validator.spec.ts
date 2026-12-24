import { validateV2Import, isRealmSlug } from './realm-import.validator';
import { SECRET_PLACEHOLDER } from '../secret-placeholder';

const PASSWORD_FLOW = [
  { id: 'pw', type: 'password', required: true, order: 1 },
];

function base(): Record<string, any> {
  return {
    version: 2,
    realm: { name: 'acme', browserFlow: 'browser', authFlowsEnabled: true },
    authenticationFlows: [{ name: 'browser', steps: PASSWORD_FLOW }],
    clientScopes: [{ name: 'openid', protocolMappers: [] }],
    clients: [
      {
        clientId: 'web',
        redirectUris: ['https://app.example/cb'],
        webOrigins: [],
        authFlow: 'browser',
        defaultScopes: ['openid'],
        serviceAccount: {
          username: 'service-account-web',
          roles: [{ name: 'admin', clientId: null }],
          groups: [],
        },
      },
    ],
    roles: [{ name: 'admin', clientId: null }],
    groups: [{ name: 'staff', parentName: null, roles: [] }],
  };
}

const paths = (payload: Record<string, unknown>) =>
  validateV2Import(payload).problems.map((p) => p.path);

describe('validateV2Import', () => {
  it('accepts a consistent file', () => {
    expect(validateV2Import(base()).problems).toEqual([]);
  });

  it('requires an imported scope and a resource identifier for API enforcement', () => {
    const payload = base();
    const api = payload['clients'][0];
    api.requireApiScope = true;
    expect(paths(payload)).toEqual(['clients[0].apiScopes']);
    api.apiScopes = ['openid'];
    expect(paths(payload)).toEqual(['clients[0].resourceIdentifier']);
    api.resourceIdentifier = 'https://api.example.com';
    expect(paths(payload)).toEqual([]);
    api.apiScopes = ['missing'];
    expect(paths(payload)).toEqual(['clients[0].apiScopes[0]']);
    payload['clientScopes'].push({ name: '<script>', protocolMappers: [] });
    api.apiScopes = ['<script>'];
    expect(paths(payload)).toEqual(['clients[0].apiScopes[0]']);
  });

  it('checks composite roles: known roles, no cycles', () => {
    const ok = base();
    ok['roles'] = [
      {
        name: 'admin',
        clientId: null,
        composites: [{ name: 'viewer', clientId: null }],
      },
      {
        name: 'viewer',
        clientId: null,
        composites: [{ name: 'read', clientId: 'web' }],
      },
      { name: 'read', clientId: 'web', composites: [] },
    ];
    expect(validateV2Import(ok).problems).toEqual([]);

    const unknown = base();
    unknown['roles'] = [
      {
        name: 'admin',
        clientId: null,
        composites: [{ name: 'ghost', clientId: null }],
      },
    ];
    expect(paths(unknown)).toEqual(['roles[0].composites[0]']);

    const cycle = base();
    cycle['roles'] = [
      {
        name: 'admin',
        clientId: null,
        composites: [{ name: 'viewer', clientId: null }],
      },
      {
        name: 'viewer',
        clientId: null,
        composites: [{ name: 'read', clientId: 'web' }],
      },
      {
        name: 'read',
        clientId: 'web',
        composites: [{ name: 'admin', clientId: null }],
      },
    ];
    expect(paths(cycle)).toEqual([
      'roles[0].composites',
      'roles[1].composites',
      'roles[2].composites',
    ]);

    const self = base();
    self['roles'] = [
      {
        name: 'admin',
        clientId: null,
        composites: [{ name: 'admin', clientId: null }],
      },
    ];
    expect(paths(self)).toEqual(['roles[0].composites']);
  });

  it('checks policy conditions as the policies API does (since 0.11.0)', () => {
    const ok = base();
    ok['policies'] = [
      {
        name: 'internal',
        effect: 'DENY',
        logic: 'AND',
        environmentConditions: [
          {
            field: 'environment.ip',
            operator: 'ipInRange',
            value: '2001:db8::/32',
          },
        ],
      },
    ];
    expect(validateV2Import(ok).problems).toEqual([]);

    const bad = base();
    bad['policies'] = [
      {
        name: 'typo',
        effect: 'deny',
        subjectConditions: [
          { field: 'subject.roles', operator: 'contain', value: 'contractor' },
        ],
      },
    ];
    expect(paths(bad)).toEqual(
      expect.arrayContaining([
        'policies[0].effect',
        'policies[0].subjectConditions[0]',
      ]),
    );
  });

  it('checks redirect URIs as the client API does (exact matching since 0.11.0)', () => {
    // An export from before 0.11.0 has no opt-in: the import grandfathers
    // a wildcard client, so the file is valid.
    const legacy = base();
    legacy['clients'][0].redirectUris = ['https://app.example/*'];
    expect(validateV2Import(legacy).problems).toEqual([]);

    // With the opt-in explicitly off, a wildcard is refused.
    const off = base();
    off['clients'][0].redirectUris = ['https://app.example/*'];
    off['clients'][0].allowInsecureWildcardRedirectUris = false;
    expect(paths(off)).toContain('clients[0].redirectUris');

    const on = base();
    on['clients'][0].postLogoutRedirectUris = ['https://app.example/*'];
    on['clients'][0].allowInsecureWildcardRedirectUris = true;
    expect(validateV2Import(on).problems).toEqual([]);

    // A fragment is never allowed.
    const frag = base();
    frag['clients'][0].redirectUris = ['https://app.example/cb#x'];
    expect(paths(frag)).toContain('clients[0].redirectUris');
  });

  it('reports a reference that does not resolve, with its path', () => {
    const p = base();
    p['clients'][0].authFlow = 'missing';
    p['clients'][0].defaultScopes = ['openid', 'nope'];
    p['groups'][0].roles = [{ name: 'ghost', clientId: 'web' }];
    p['realm'].browserFlow = 'gone';
    expect(paths(p)).toEqual(
      expect.arrayContaining([
        'realm.browserFlow',
        'clients[0].authFlow',
        'clients[0].defaultScopes[1]',
        'groups[0].roles[0]',
      ]),
    );
  });

  it('runs the flow validator on every flow', () => {
    const p = base();
    p['authenticationFlows'][0].steps = [
      { id: 'otp', type: 'totp', required: true, order: 1 },
    ];
    const problems = validateV2Import(p).problems;
    expect(problems[0].path).toMatch(/^authenticationFlows\[0\]\.steps/);
    expect(problems[0].message).toContain('first_step_not_identifying');
  });

  it('checks types, enums, nulls and unknown keys', () => {
    const p = base();
    p['realm'].passwordMinLength = 'eight';
    p['realm'].captchaScoreThreshold = 'high';
    p['realm'].enabled = null;
    p['realm'].colour = 'blue';
    p['clients'][0].clientType = 'SECRET';
    p['clients'][0].redirectUris = 'https://x';
    p['extra'] = true;
    const problems = validateV2Import(p).problems;
    const byPath = new Map(problems.map((x) => [x.path, x.message]));
    expect(byPath.get('realm.passwordMinLength')).toContain('integer');
    expect(byPath.get('realm.captchaScoreThreshold')).toContain('number');
    expect(byPath.get('realm.enabled')).toBe('must not be null');
    expect(byPath.get('realm.colour')).toBe('is not a known field');
    expect(byPath.get('clients[0].clientType')).toContain('CONFIDENTIAL');
    expect(byPath.get('clients[0].redirectUris')).toContain('array');
    expect(byPath.get('extra')).toBe('is not a known section');
  });

  it('accepts the remember-me settings, as integers', () => {
    const p = base();
    p['realm'].ssoSessionMaxLifespanRememberMe = 0;
    p['realm'].ssoSessionIdleTimeoutRememberMe = 86400;
    expect(validateV2Import(p).problems).toEqual([]);

    p['realm'].ssoSessionMaxLifespanRememberMe = '30 days';
    const byPath = new Map(
      validateV2Import(p).problems.map((x) => [x.path, x.message]),
    );
    expect(byPath.get('realm.ssoSessionMaxLifespanRememberMe')).toContain(
      'integer',
    );
  });

  it('checks the signing key rotation settings', () => {
    const p = base();
    p['realm'].signingKeyRotationDays = 30;
    p['realm'].signingKeyPrePublishHours = 48;
    p['realm'].signingKeyRetainDays = 60;
    expect(validateV2Import(p).problems).toEqual([]);

    p['realm'].signingKeyRotationDays = 1;
    p['realm'].signingKeyPrePublishHours = 24;
    p['realm'].signingKeyRetainDays = 5000;
    const byPath = new Map(
      validateV2Import(p).problems.map((x) => [x.path, x.message]),
    );
    expect(byPath.get('realm.signingKeyPrePublishHours')).toContain(
      'shorter than the rotation period',
    );
    expect(byPath.get('realm.signingKeyRetainDays')).toContain(
      'between 0 and 3650',
    );
  });

  it('checks the client registration policy like the realm API', () => {
    const p = base();
    p['realm'].clientRegistrationEnabled = true;
    p['realm'].clientRegistrationGrantTypes = ['authorization_code'];
    p['realm'].clientRegistrationRedirectHosts = ['*.example.com'];
    p['realm'].clientRegistrationAuthMethods = ['private_key_jwt'];
    expect(validateV2Import(p).problems).toEqual([]);

    p['realm'].clientRegistrationGrantTypes = ['password'];
    expect(validateV2Import(p).problems).toEqual([
      { path: 'realm', message: expect.stringContaining('password') },
    ]);
  });

  it('checks token exchange audiences against the clients of the file', () => {
    const p = base();
    p['clients'][0].tokenExchangeAudiences = ['web'];
    expect(validateV2Import(p).problems).toEqual([]);
    p['clients'][0].tokenExchangeAudiences = ['web', 'missing'];
    expect(paths(p)).toEqual(['clients[0].tokenExchangeAudiences[1]']);
  });

  it("checks a client's home URL like the client API", () => {
    const p = base();
    p['clients'][0].baseUrl = 'https://app.example.com/';
    expect(validateV2Import(p).problems).toEqual([]);
    p['clients'][0].baseUrl = null;
    expect(validateV2Import(p).problems).toEqual([]);
    p['clients'][0].baseUrl = 'javascript:alert(1)';
    expect(paths(p)).toEqual(['clients[0].baseUrl']);
  });

  it('requires the fields without a default', () => {
    const p = base();
    delete p['clients'][0].clientId;
    p['identityProviders'] = [{ alias: 'g' }];
    expect(paths(p)).toEqual(
      expect.arrayContaining([
        'clients[0].clientId',
        'identityProviders[0].clientId',
        'identityProviders[0].authorizationUrl',
        'identityProviders[0].tokenUrl',
      ]),
    );
    // A missing secret is fine: exports leave them out by default.
    expect(paths(p)).not.toContain('identityProviders[0].clientSecret');
  });

  it('checks identity provider mappers and SAML attribute statements', () => {
    const p = base();
    p['identityProviders'] = [
      {
        alias: 'entra',
        clientId: 'c',
        authorizationUrl: 'https://login.example/auth',
        tokenUrl: 'https://login.example/token',
        mappers: [
          {
            name: 'eng',
            mapperType: 'role',
            claim: 'groups',
            claimValue: 'eng',
            target: 'admin',
          },
        ],
      },
    ];
    p['samlServiceProviders'] = [
      {
        entityId: 'https://sp.example',
        name: 'SP',
        acsUrl: 'https://sp.example/acs',
        validRedirectUris: [],
        attributeStatements: { roles: { name: 'Role' } },
      },
    ];
    expect(validateV2Import(p).problems).toEqual([]);

    p['identityProviders'][0].mappers.push(
      { name: 'eng', mapperType: 'script', target: 'x', extra: 1 },
      { name: 'attr', mapperType: 'attribute', target: 'department' },
    );
    p['samlServiceProviders'][0].attributeStatements = { roles: 'Role' };
    const problems = validateV2Import(p).problems.map(
      (x) => `${x.path}: ${x.message}`,
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^identityProviders\[0\]\.mappers\[1\]\.extra/),
        expect.stringContaining(
          'identityProviders[0].mappers[1]: mapperType must be one of role, group, attribute',
        ),
        expect.stringContaining(
          'identityProviders[0].mappers[2]: an attribute mapper needs a claim',
        ),
        expect.stringMatching(
          /^identityProviders\[0\]\.mappers\[1\]: .*mapper name/,
        ),
        'samlServiceProviders[0].attributeStatements: attributeStatements.roles must be an object',
      ]),
    );
  });

  it('refuses the hidden-value placeholder as a secret', () => {
    const p = base();
    p['realm'].smtpPassword = SECRET_PLACEHOLDER;
    p['realm'].emailProviderConfig = { resend: { apiKey: SECRET_PLACEHOLDER } };
    expect(paths(p)).toEqual(
      expect.arrayContaining([
        'realm.smtpPassword',
        'realm.emailProviderConfig.resend.apiKey',
      ]),
    );
  });

  it('reports duplicates and group cycles', () => {
    const p = base();
    p['roles'].push({ name: 'admin', clientId: null });
    p['groups'] = [
      { name: 'a', parentName: 'b' },
      { name: 'b', parentName: 'a' },
    ];
    const messages = validateV2Import(p).problems.map((x) => x.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        "duplicate role '/admin'",
        "group 'a' is part of a parent cycle",
      ]),
    );
  });

  it('orders groups parents first', () => {
    const p = base();
    p['groups'] = [
      { name: 'leaf', parentName: 'mid' },
      { name: 'mid', parentName: 'root' },
      { name: 'root', parentName: null },
    ];
    expect(validateV2Import(p).groupOrder).toEqual(['root', 'mid', 'leaf']);
  });

  it('checks client authentication settings like the client API', () => {
    const p = base();
    p['clients'][0].tokenEndpointAuthMethod = 'tls_client_auth';
    expect(validateV2Import(p).problems[0]).toEqual({
      path: 'clients[0].tokenEndpointAuthMethod',
      message: expect.stringContaining('exactly one'),
    });
    p['clients'][0].tlsClientAuthSanIp = 'not-an-ip';
    expect(paths(p)).toContain('clients[0].tlsClientAuthSanIp');
  });

  it('checks private_key_jwt and request signing keys like the client API', () => {
    const p = base();
    p['clients'][0].tokenEndpointAuthMethod = 'private_key_jwt';
    expect(validateV2Import(p).problems[0]).toEqual({
      path: 'clients[0].tokenEndpointAuthMethod',
      message: expect.stringContaining('exactly one of jwks and jwksUri'),
    });
    p['clients'][0].jwksUri = 'http://app.example.com/jwks';
    expect(validateV2Import(p).problems[0]?.message).toMatch(/https/);
    p['clients'][0].jwksUri = 'https://app.example.com/jwks';
    expect(paths(p)).not.toContain('clients[0].tokenEndpointAuthMethod');
    p['clients'][0].tokenEndpointAuthMethod = null;
    expect(validateV2Import(p).problems).toEqual([]);
    p['clients'][0].requireSignedRequestObject = true;
    expect(validateV2Import(p).problems).toEqual([]);
    p['clients'][0].jwksUri = null;
    p['clients'][0].jwks = null;
    expect(validateV2Import(p).problems).toEqual([]);
  });

  it('refuses SMS MFA without a provider', () => {
    const p = base();
    p['realm'].smsMfaEnabled = true;
    expect(paths(p)).toContain('realm.smsMfaEnabled');
  });

  it('refuses a user that collides with a service account', () => {
    const p = base();
    p['users'] = [{ username: 'service-account-web' }];
    expect(paths(p)).toContain('users[0].username');
  });

  it('canonicalises deny-list entries and checks thumbprints', () => {
    const p = base();
    p['tlsRevokedCertificates'] = [
      { issuerDn: 'CN=Bad CA, O=Acme', serialNumber: '00:0A:FF' },
      { x5tS256: 'short' },
      { serialNumber: '01' },
    ];
    const result = validateV2Import(p);
    expect(result.denyList[0]).toEqual(
      expect.objectContaining({ serialNumber: 'aff' }),
    );
    expect(result.problems.map((x) => x.path)).toEqual([
      'tlsRevokedCertificates[1].x5tS256',
      'tlsRevokedCertificates[2]',
      'tlsRevokedCertificates[2]',
    ]);
  });

  it('reports a malformed certificate', () => {
    const p = base();
    p['tlsTrustAnchors'] = [{ certificatePem: 'not a pem' }];
    expect(paths(p)).toEqual(['tlsTrustAnchors[0].certificatePem']);
  });

  it('needs organization members to be exported users', () => {
    const p = base();
    p['organizations'] = [
      { name: 'Org', slug: 'org', members: [{ username: 'bob' }] },
    ];
    expect(paths(p)).toEqual(['organizations[0].members[0].username']);
  });
});

describe('isRealmSlug', () => {
  it.each([
    ['my-app', true],
    ['a1', true],
    ['-app', false],
    ['app-', false],
    ['My-App', false],
    ['a', false],
    ['a/b', false],
  ])('%s → %s', (name, ok) => {
    expect(isRealmSlug(name)).toBe(ok);
  });
});

describe('validateV2Import: client scope names', () => {
  it('skips a scope whose name the admin API would refuse, with a warning that does not repeat it', () => {
    const payload = base();
    payload['clientScopes'].push({
      name: '<script>x</script>',
      protocolMappers: [],
    });
    payload['clients'][0]['optionalScopes'] = ['<script>x</script>'];

    const result = validateV2Import(payload);

    // Not a failed import, and the assignment to it is not a problem.
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([
      'clientScopes[1]: not imported, its name may contain only letters, digits and : . _ - / * (1 to 255 characters); the clients that had it assigned do not get it',
    ]);
    expect(result.warnings.join(' ')).not.toContain('<script>');
  });

  it('still fails an assignment to a scope that is not in the file', () => {
    const payload = base();
    payload['clients'][0]['optionalScopes'] = ['missing'];

    expect(paths(payload)).toContain('clients[0].optionalScopes[0]');
  });
});

describe('validateV2Import: SCIM attribute mappings and user languages', () => {
  it('checks User attribute mappings as the admin API does', () => {
    const p = base();
    p['customAttributes'] = [{ name: 'department', displayName: 'Department' }];
    p['scimAttributeMappings'] = [
      {
        resourceType: 'User',
        scimAttribute: 'title',
        idenplaneAttribute: 'attributes.department',
      },
      {
        resourceType: 'User',
        scimAttribute: 'password',
        idenplaneAttribute: 'firstName',
      },
      {
        resourceType: 'User',
        scimAttribute: 'nickName',
        idenplaneAttribute: 'attributes.missing',
      },
      // Group mappings were never applied: kept as exported.
      {
        resourceType: 'Group',
        scimAttribute: 'displayName',
        idenplaneAttribute: 'anything',
      },
    ];
    expect(paths(p)).toEqual([
      'scimAttributeMappings[1]',
      'scimAttributeMappings[2].idenplaneAttribute',
    ]);
  });

  it('refuses a language Idenplane does not have; leaves out one the realm does not offer', () => {
    const p = base();
    p['realm']['defaultLocale'] = 'en';
    p['realm']['supportedLocales'] = ['en', 'fr'];
    p['users'] = [
      { username: 'a', locale: 'fr', roles: [], groups: [] },
      { username: 'b', locale: 'de', roles: [], groups: [] },
      { username: 'c', locale: 'xx', roles: [], groups: [] },
      { username: 'd', locale: null, roles: [], groups: [] },
    ];
    const checked = validateV2Import(p);
    expect(checked.problems.map((x) => x.path)).toEqual(['users[2].locale']);
    expect(checked.warnings.join('\n')).toContain(
      "1 user(s) had a saved language that is not one of the realm's languages; it was left out",
    );
  });

  it('imports a client listing the password grant (removed in 1.0), with a warning', () => {
    const p = base();
    p['clients'][0]['grantTypes'] = ['authorization_code', 'password'];
    const checked = validateV2Import(p);
    expect(checked.problems).toEqual([]);
    expect(checked.warnings).toContainEqual(
      expect.stringContaining(
        'clients[0].grantTypes: password not imported, the password grant was removed in 1.0',
      ),
    );
  });

  it('says nothing about a client without it', () => {
    const p = base();
    p['clients'][0]['grantTypes'] = ['authorization_code'];
    expect(validateV2Import(p).warnings.join('\n')).not.toContain(
      'password grant',
    );
  });
});
