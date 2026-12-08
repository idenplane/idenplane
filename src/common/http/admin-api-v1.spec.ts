import type { NextFunction, Request, Response } from 'express';
import {
  adminApiV1Alias,
  isVersionedAdminUrl,
  registerAdminApiV1Alias,
  unversionedAdminUrl,
} from './admin-api-v1.js';

describe('the /api/v1 admin alias', () => {
  it.each([
    ['/api/v1/admin', '/admin'],
    ['/api/v1/admin/', '/admin/'],
    ['/api/v1/admin/realms', '/admin/realms'],
    [
      '/api/v1/admin/realms/demo/users?first=0&max=5',
      '/admin/realms/demo/users?first=0&max=5',
    ],
    ['/api/v1/admin?x=1', '/admin?x=1'],
    ['/API/V1/admin/realms', '/admin/realms'],
    ['/api/v1/ADMIN/realms', '/ADMIN/realms'],
  ])('%s is %s', (url, expected) => {
    expect(isVersionedAdminUrl(url)).toBe(true);
    expect(unversionedAdminUrl(url)).toBe(expected);
  });

  it.each([
    '/admin/realms',
    '/api/v1',
    '/api/v1/',
    '/api/v1/administrators',
    '/api/v1/realms/demo/protocol/openid-connect/token',
    '/api/v1/.well-known/openid-configuration',
    '/api/v1/health',
    '/api/v1/scim/v2/demo/Users',
    '/api/v2/admin/realms',
    '/api/v1//admin/realms',
    '/x/api/v1/admin/realms',
    '/realms/demo/api/v1/admin/realms',
    '/api-json',
    '',
  ])('%s is left alone', (url) => {
    expect(isVersionedAdminUrl(url)).toBe(false);
    expect(unversionedAdminUrl(url)).toBe(url);
  });

  it('is not fooled by an undefined URL', () => {
    expect(isVersionedAdminUrl(undefined)).toBe(false);
  });

  it('rewrites req.url, keeps originalUrl and calls next', () => {
    const req = {
      url: '/api/v1/admin/realms?first=0',
      originalUrl: '/api/v1/admin/realms?first=0',
    } as Request;
    const next = jest.fn() as NextFunction;
    adminApiV1Alias(req, {} as Response, next);
    expect(req.url).toBe('/admin/realms?first=0');
    expect(req.originalUrl).toBe('/api/v1/admin/realms?first=0');
    expect(next).toHaveBeenCalledWith();
  });

  it('passes any other request on untouched', () => {
    const req = { url: '/realms/demo/account' } as Request;
    const next = jest.fn() as NextFunction;
    adminApiV1Alias(req, {} as Response, next);
    expect(req.url).toBe('/realms/demo/account');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('registers the middleware on the app', () => {
    const app = { use: jest.fn() };
    registerAdminApiV1Alias(app);
    expect(app.use).toHaveBeenCalledWith(adminApiV1Alias);
  });
});
