import {
  mappedValues,
  parseMappingSource,
  parseMappingTarget,
  resolveScimPath,
  scimMappingProblems,
  takeExtensionOperations,
  type ActiveScimMapping,
} from './scim-attribute-mappings.js';
import { ScimException } from './scim-errors.js';
import type { NormalizedScimPatchOperation } from './types/scim.types.js';

const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const ACME = 'urn:ietf:params:scim:schemas:extension:acme:2.0:User';

function mapping(scimAttribute: string, target: string): ActiveScimMapping {
  const source = parseMappingSource(scimAttribute);
  if (!source.ok) throw new Error(source.error);
  return {
    id: scimAttribute,
    scimAttribute,
    source: source.source,
    target: parseMappingTarget(target)!,
  };
}

const value = (path: string, resource: Record<string, unknown>) => {
  const source = parseMappingSource(path);
  if (!source.ok) throw new Error(source.error);
  return resolveScimPath(resource, source.source);
};

describe('SCIM attribute mappings', () => {
  describe('scimMappingProblems', () => {
    it('accepts User mappings to user fields and custom attributes', () => {
      for (const target of [
        'firstName',
        'lastName',
        'email',
        'locale',
        'attributes.department',
      ]) {
        expect(
          scimMappingProblems({
            resourceType: 'User',
            scimAttribute: `${ENTERPRISE}:department`,
            idenplaneAttribute: target,
            direction: 'bidirectional',
          }),
        ).toEqual([]);
      }
    });

    it.each([
      [{ resourceType: 'Group' }, 'resourceType must be User'],
      [{ direction: 'sideways' }, 'direction must be one of'],
      [{ enabled: 'yes' }, 'enabled must be a boolean'],
      [{ scimAttribute: '' }, 'scimAttribute is required'],
      [{ scimAttribute: 'emails[type eq' }, 'is not a SCIM attribute path'],
      [{ scimAttribute: 'password' }, 'cannot be mapped'],
      [{ scimAttribute: 'groups' }, 'cannot be mapped'],
      [{ scimAttribute: 'x'.repeat(257) }, 'at most 256 characters'],
      [{ idenplaneAttribute: 'username' }, 'idenplaneAttribute must be one of'],
      [
        { idenplaneAttribute: 'attributes.' },
        'idenplaneAttribute must be one of',
      ],
      [
        { idenplaneAttribute: 'passwordHash' },
        'idenplaneAttribute must be one of',
      ],
    ])('refuses %j', (override, message) => {
      const problems = scimMappingProblems({
        resourceType: 'User',
        scimAttribute: 'title',
        idenplaneAttribute: 'attributes.jobTitle',
        ...override,
      });
      expect(problems.join('\n')).toContain(message);
    });
  });

  describe('resolveScimPath', () => {
    const resource = {
      userName: 'jdoe',
      title: 'Engineer',
      Name: { givenName: 'Jane', middleName: 'Q' },
      emails: [
        { value: 'home@example.com', type: 'home' },
        { value: 'work@example.com', type: 'work', primary: true },
      ],
      phoneNumbers: [{ value: '+15550100', type: 'mobile' }],
      [ENTERPRISE]: { department: 'R&D', manager: { value: 'boss-1' } },
      [ACME]: { costCode: 42, active: true },
    };

    it.each([
      ['title', 'Engineer'],
      ['TITLE', 'Engineer'],
      ['name.middleName', 'Q'],
      ['emails', 'work@example.com'], // primary first
      ['emails.value', 'work@example.com'],
      ['emails[type eq "home"].value', 'home@example.com'],
      ['phoneNumbers[type eq "mobile"].value', '+15550100'],
      [`${ENTERPRISE}:department`, 'R&D'],
      [`${ENTERPRISE}:manager`, 'boss-1'],
      [`${ENTERPRISE}:manager.value`, 'boss-1'],
      [`${ACME}:costCode`, '42'],
      [`${ACME}:active`, 'true'],
      [`urn:ietf:params:scim:schemas:core:2.0:User:title`, 'Engineer'],
    ])('%s', (path, expected) => {
      expect(value(path, resource)).toBe(expected);
    });

    it.each([
      'nickName',
      'emails[type eq "other"].value',
      'title.value',
      'name',
      `${ACME}:missing`,
      'urn:ietf:params:scim:schemas:extension:other:2.0:User:x',
    ])('%s has no value', (path) => {
      expect(value(path, resource)).toBeUndefined();
    });
  });

  describe('takeExtensionOperations', () => {
    const urns = new Set([ACME.toLowerCase()]);
    const ops = (list: Array<Record<string, unknown>>) =>
      list as unknown as NormalizedScimPatchOperation[];

    it('takes out the operations on a mapped extension and keeps the rest', () => {
      const taken = takeExtensionOperations(
        ops([
          { op: 'replace', path: `${ACME}:costCode`, value: 'A1' },
          { op: 'replace', path: 'title', value: 'Boss' },
          {
            op: 'add',
            value: { displayName: 'J', [ACME]: { region: 'EMEA' } },
          },
          { op: 'remove', path: `${ACME}:team` },
        ]),
        urns,
      );
      expect(taken.operations).toEqual([
        { op: 'replace', path: 'title', value: 'Boss' },
        { op: 'add', value: { displayName: 'J' } },
      ]);
      expect(taken.extension.get(ACME.toLowerCase())).toEqual({
        costcode: 'A1',
        region: 'EMEA',
        team: null,
      });
    });

    it('a remove of the whole extension clears every mapped value', () => {
      const taken = takeExtensionOperations(
        ops([{ op: 'remove', path: ACME }]),
        urns,
      );
      expect(taken.operations).toEqual([]);
      expect(taken.extension.get(ACME.toLowerCase())).toBeNull();
    });

    it('leaves unmapped extensions to the PATCH engine', () => {
      const list = ops([
        { op: 'replace', path: 'urn:example:other:User:x', value: '1' },
      ]);
      expect(takeExtensionOperations(list, urns).operations).toEqual(list);
    });

    it('refuses a filter in an extension path', () => {
      expect(() =>
        takeExtensionOperations(
          ops([{ op: 'replace', path: `${ACME}:codes[type eq "a"]` }]),
          urns,
        ),
      ).toThrow(ScimException);
    });
  });

  describe('mappedValues', () => {
    const toCustom = mapping(`${ACME}:costCode`, 'attributes.costCode');
    const toTitle = mapping('title', 'attributes.jobTitle');

    it('reads a POST or PUT body for extension schemas', () => {
      const values = mappedValues([toCustom, toTitle], {
        resource: { title: 'Engineer' },
        body: { [ACME]: { costCode: 'C-7' } },
      });
      expect(values.map((v) => v.value)).toEqual(['C-7', 'Engineer']);
    });

    it('is null when the attribute has no value', () => {
      const values = mappedValues([toCustom, toTitle], {
        resource: {},
        body: {},
      });
      expect(values.map((v) => v.value)).toEqual([null, null]);
    });

    it('in a PATCH, skips an extension the request does not touch', () => {
      const untouched = mappedValues([toCustom], {
        resource: {},
        extension: new Map(),
      });
      expect(untouched[0].value).toBeUndefined();

      const removed = mappedValues([toCustom], {
        resource: {},
        extension: new Map([[ACME.toLowerCase(), { costcode: null }]]),
      });
      expect(removed[0].value).toBeNull();

      const set = mappedValues([toCustom], {
        resource: {},
        extension: new Map([[ACME.toLowerCase(), { costcode: 'X' }]]),
      });
      expect(set[0].value).toBe('X');
    });
  });
});
