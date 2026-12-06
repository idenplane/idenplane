import { describe, it, expect } from 'vitest';
import {
  NEW_MAPPER_TARGETS,
  configWithTargets,
  configWithoutTargets,
  describeTargets,
  mapperTargetsOf,
  type ScopeKey,
} from '../mapperTargets';
import { translate } from '../../i18n';

const t = (key: ScopeKey) => translate('client-scopes', key);

describe('mapperTargets', () => {
  it('reads the switches as strings or booleans', () => {
    expect(
      mapperTargetsOf({
        'access.token.claim': 'false',
        'id.token.claim': true,
        'userinfo.token.claim': 'true',
      }),
    ).toEqual({ access: false, id: true, userinfo: true });
  });

  it('reads a mapper stored without switches as access token only, as the server does', () => {
    expect(mapperTargetsOf({ 'claim.name': 'dept' })).toEqual({
      access: true,
      id: false,
      userinfo: false,
    });
    expect(mapperTargetsOf(undefined)).toEqual({ access: true, id: false, userinfo: false });
  });

  it('lets a missing userinfo switch follow the ID token one', () => {
    expect(mapperTargetsOf({ 'id.token.claim': 'true' })).toEqual({
      access: true,
      id: true,
      userinfo: true,
    });
  });

  it('defaults a new mapper to all three', () => {
    expect(NEW_MAPPER_TARGETS).toEqual({ access: true, id: true, userinfo: true });
  });

  it('splits the switches from the rest of the config and puts them back as strings', () => {
    const stored = {
      'claim.name': 'dept',
      'access.token.claim': 'true',
      'id.token.claim': 'false',
      'userinfo.token.claim': 'false',
    };
    expect(configWithoutTargets(stored)).toEqual({ 'claim.name': 'dept' });
    expect(
      configWithTargets({ 'claim.name': 'dept', 'id.token.claim': 'true' }, {
        access: false,
        id: false,
        userinfo: true,
      }),
    ).toEqual({
      'claim.name': 'dept',
      'access.token.claim': 'false',
      'id.token.claim': 'false',
      'userinfo.token.claim': 'true',
    });
  });

  it('describes the targets for the mapper list', () => {
    expect(describeTargets({ access: true, id: true, userinfo: true }, t)).toBe(
      'Access, ID, UserInfo',
    );
    expect(describeTargets({ access: false, id: false, userinfo: false }, t)).toBe('None');
  });
});
