import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import type { OpenAPIObject } from '@nestjs/swagger';
import {
  declarePathParameters,
  pathParameterProblems,
  pathTemplateParameters,
  versionAdminPaths,
} from './openapi-document.js';

const documentWith = (paths: Record<string, unknown>) =>
  ({ openapi: '3.0.0', info: {}, paths }) as unknown as OpenAPIObject;

describe('path parameters', () => {
  it('reads the placeholders of a path template', () => {
    expect(
      pathTemplateParameters('/admin/realms/{realmName}/users/{id}/roles'),
    ).toEqual(['realmName', 'id']);
    expect(pathTemplateParameters('/health')).toEqual([]);
  });

  it('declares the missing ones first and keeps the declared ones', () => {
    const query = { name: 'first', in: 'query', required: false };
    const id = { name: 'id', in: 'path', required: true, description: 'x' };
    const doc = declarePathParameters(
      documentWith({
        '/admin/realms/{realmName}/users/{id}': {
          get: { parameters: [id, query] },
          delete: {},
        },
        '/health': { get: {} },
      }),
    );
    const item = doc.paths['/admin/realms/{realmName}/users/{id}'];
    const realmName = {
      name: 'realmName',
      required: true,
      in: 'path',
      description: 'Realm name',
      schema: { type: 'string' },
    };
    expect(item.get?.parameters).toEqual([realmName, id, query]);
    expect(item.delete?.parameters).toEqual([
      realmName,
      {
        name: 'id',
        required: true,
        in: 'path',
        schema: { type: 'string' },
      },
    ]);
    expect(doc.paths['/health'].get?.parameters).toBeUndefined();
    expect(pathParameterProblems(doc)).toEqual([]);
  });

  it('drops a path parameter that is not in the path', () => {
    // A controller-wide @ApiParam lands on routes without the placeholder.
    const realmName = { name: 'realmName', in: 'path', required: true };
    const query = { name: 'realmName', in: 'query' };
    const doc = declarePathParameters(
      documentWith({
        '/scim/v2/Schemas': { get: { parameters: [realmName, query] } },
        '/scim/v2/{realmName}/Schemas': { get: { parameters: [realmName] } },
      }),
    );
    expect(doc.paths['/scim/v2/Schemas'].get?.parameters).toEqual([query]);
    expect(doc.paths['/scim/v2/{realmName}/Schemas'].get?.parameters).toEqual([
      realmName,
    ]);
  });

  it('reports every mismatch, counting parameters shared by the whole path', () => {
    const doc = documentWith({
      '/r/{realmName}/x': {
        parameters: [{ name: 'realmName', in: 'path', required: true }],
        get: {},
      },
      '/q/{name}': { post: { parameters: [{ name: 'name', in: 'query' }] } },
      '/s': { put: { parameters: [{ name: 'slug', in: 'path' }] } },
    });
    expect(pathParameterProblems(doc)).toEqual([
      'POST /q/{name}: {name} is not declared',
      'PUT /s: declares "slug", which is not in the path',
    ]);
  });

  it('all match in the committed openapi.yaml', () => {
    const file = join(
      __dirname,
      '..',
      '..',
      '..',
      'docs',
      'docs',
      'api',
      'openapi.yaml',
    );
    const committed = load(readFileSync(file, 'utf8')) as OpenAPIObject;
    expect(Object.keys(committed.paths).length).toBeGreaterThan(100);
    expect(pathParameterProblems(committed)).toEqual([]);
  });
});

describe('versioned admin paths', () => {
  it('documents the admin API under /api/v1 and nothing else there', () => {
    const users = { get: { summary: 'List users' } };
    const doc = versionAdminPaths(
      documentWith({
        '/health': { get: {} },
        '/admin/realms': { get: {} },
        '/admin/realms/{realmName}/users': users,
        '/administrators': { get: {} },
        '/realms/{realmName}/protocol/openid-connect/token': { post: {} },
        '/realms/{realmName}/registration/admin/pending': { get: {} },
      }),
    );
    expect(Object.keys(doc.paths)).toEqual([
      '/health',
      '/api/v1/admin/realms',
      '/api/v1/admin/realms/{realmName}/users',
      '/administrators',
      '/realms/{realmName}/protocol/openid-connect/token',
      '/realms/{realmName}/registration/admin/pending',
    ]);
    expect(doc.paths['/api/v1/admin/realms/{realmName}/users']).toBe(users);
  });

  it('the committed openapi.yaml lists every admin path once, under /api/v1', () => {
    const file = join(
      __dirname,
      '..',
      '..',
      '..',
      'docs',
      'docs',
      'api',
      'openapi.yaml',
    );
    const paths = Object.keys(
      (load(readFileSync(file, 'utf8')) as OpenAPIObject).paths,
    );
    const versioned = paths.filter((p) => p.startsWith('/api/v1/'));
    expect(versioned.length).toBeGreaterThan(100);
    expect(versioned.every((p) => p.startsWith('/api/v1/admin/'))).toBe(true);
    expect(paths.filter((p) => /^\/admin(\/|$)/.test(p))).toEqual([]);
  });
});
