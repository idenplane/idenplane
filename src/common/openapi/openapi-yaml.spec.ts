import { load } from 'js-yaml';
import { VersioningType } from '@nestjs/common';
import {
  firstDifferentLine,
  openApiYaml,
  OPENAPI_YAML_HEADER,
} from './openapi-yaml.js';
import { API_VERSIONING, openApiConfig } from './openapi-document.js';
import { APP_VERSION } from '../../versioning/app-version.js';

describe('openApiYaml', () => {
  const shared = { type: 'string' };
  const doc = {
    openapi: '3.0.0',
    paths: {
      '/b': { get: { summary: 'b', parameters: [shared] } },
      '/a': { get: { summary: 'a', parameters: [shared], skipped: undefined } },
    },
    info: { description: `a long line ${'x'.repeat(200)}` },
  };

  it('starts with the do-not-edit header', () => {
    expect(openApiYaml(doc).startsWith(OPENAPI_YAML_HEADER)).toBe(true);
  });

  it('round-trips, keeping the order of keys and without anchors', () => {
    const yaml = openApiYaml(doc);
    expect(yaml).not.toMatch(/[&*]ref_/);
    expect(load(yaml)).toEqual(JSON.parse(JSON.stringify(doc)));
    expect(yaml.indexOf('  /b:')).toBeGreaterThan(0);
    expect(yaml.indexOf('  /b:')).toBeLessThan(yaml.indexOf('  /a:'));
  });

  it('puts the top-level sections in the usual order', () => {
    const yaml = openApiYaml({ extra: 1, ...doc });
    expect(yaml.indexOf('\nopenapi:')).toBeLessThan(yaml.indexOf('\ninfo:'));
    expect(yaml.indexOf('\ninfo:')).toBeLessThan(yaml.indexOf('\npaths:'));
    expect(yaml.indexOf('\npaths:')).toBeLessThan(yaml.indexOf('\nextra:'));
  });

  it('does not fold long lines', () => {
    expect(openApiYaml(doc)).toContain('x'.repeat(200));
  });

  it('is the same text every time', () => {
    expect(openApiYaml(doc)).toBe(openApiYaml(JSON.parse(JSON.stringify(doc))));
  });
});

describe('firstDifferentLine', () => {
  it('is 0 for equal texts', () => {
    expect(firstDifferentLine('a\nb', 'a\nb')).toBe(0);
  });

  it('names the first line that differs', () => {
    expect(firstDifferentLine('a\nb\nc', 'a\nB\nc')).toBe(2);
    expect(firstDifferentLine('a\nb', 'a\nb\nc')).toBe(3);
  });
});

describe('openApiConfig', () => {
  it('describes the server, its licence and its security schemes', () => {
    const config = openApiConfig();
    expect(config.info).toMatchObject({
      title: 'Idenplane',
      version: APP_VERSION,
      license: { name: 'AGPL-3.0' },
      contact: { name: 'Idenplane Project' },
    });
    expect(config.info.contact).not.toHaveProperty('email');
    expect(config.info.description).toContain('## Pagination');
    expect(Object.keys(config.components?.securitySchemes ?? {})).toEqual([
      'admin-api-key',
      'bearer',
    ]);
  });

  it('versions routes the way the server does', () => {
    expect(API_VERSIONING).toEqual({
      type: VersioningType.URI,
      prefix: 'api/v',
    });
  });
});
