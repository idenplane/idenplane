import {
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import express, { type Request } from 'express';
import {
  GlobalExceptionFilter,
  prismaClientError,
} from './http-exception.filter.js';
import { CertificateBindingError } from '../../mtls/certificate-binding.js';
import { OAuthTokenError } from '../../auth/oauth-token-error.js';
import { EmailDeliveryException } from '../../email/email-delivery.exception.js';

describe('GlobalExceptionFilter', () => {
  let filter: GlobalExceptionFilter;
  let mockResponse: { status: jest.Mock; json: jest.Mock };
  let mockHost: any;

  beforeEach(() => {
    filter = new GlobalExceptionFilter();
    mockResponse = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    mockHost = {
      switchToHttp: jest.fn().mockReturnValue({
        getResponse: jest.fn().mockReturnValue(mockResponse),
        getRequest: jest.fn().mockReturnValue({}),
      }),
    };
  });

  describe('unknown routes', () => {
    const send = jest.fn();
    const redirect = jest.fn();

    beforeEach(() => {
      jest.replaceProperty(process, 'env', { ...process.env });
      delete process.env.ROOT_REDIRECT_ENABLED;
      Object.assign(mockResponse, {
        vary: jest.fn(),
        setHeader: jest.fn(),
        type: jest.fn().mockReturnThis(),
        redirect: redirect.mockClear(),
        send: send.mockClear(),
      });
    });

    afterEach(() => jest.restoreAllMocks());

    function miss(
      method: string,
      url: string,
      accept?: string,
      lang?: string,
      route?: { path: string },
      mode: string | null = 'navigate',
    ) {
      const req = Object.assign(Object.create(express.request) as Request, {
        method,
        url,
        route,
        headers: {
          accept,
          'accept-language': lang,
          'sec-fetch-mode': mode ?? undefined,
        },
      });
      mockHost.switchToHttp().getRequest.mockReturnValue(req);
      filter.catch(new NotFoundException(`Cannot ${method} ${url}`), mockHost);
    }

    it.each(['GET', 'HEAD'])(
      'redirects a browser that opens %s /',
      (method) => {
        miss(method, '/?next=https://example.org', 'text/html');
        expect(redirect).toHaveBeenCalledWith(302, '/console/');
        expect(mockResponse.json).not.toHaveBeenCalled();
      },
    );

    it.each<[string, string, string | null]>([
      ['/', 'application/json', 'navigate'],
      ['/', 'text/html', null],
      ['/', 'text/html', 'cors'],
      ['/nope', 'text/html', null],
      ['/nope', 'text/html', 'no-cors'],
    ])(
      'keeps JSON for %s with Accept %s and Sec-Fetch-Mode %s',
      (url, accept, mode) => {
        miss('GET', url, accept, undefined, undefined, mode);
        expect(redirect).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(mockResponse.status).toHaveBeenCalledWith(404);
        expect(mockResponse.json).toHaveBeenCalled();
      },
    );

    it.each<[string, string | undefined]>([
      ['GET', undefined],
      ['GET', '*/*'],
      ['GET', 'text/*'],
      ['GET', 'text/html;q=0'],
      ['GET', 'text/html;q=0, */*'],
      ['GET', 'text/html;q=0.2, */*;q=0.8'],
      ['GET', 'text/html;q=0.3, application/json'],
      ['GET', 'text/html;q=0.3, application/json; charset=utf-8'],
      ['GET', 'application/json, text/html'],
      ['HEAD', 'application/json'],
      ['POST', 'text/html'],
      ['DELETE', 'text/html'],
    ])('keeps JSON for %s with Accept %s', (method, accept) => {
      miss(method, '/nope?code=private', accept);
      expect(mockResponse.status).toHaveBeenCalledWith(404);
      expect(mockResponse.json).toHaveBeenCalledWith({
        statusCode: 404,
        message: 'Not Found',
        error: 'Not Found',
        timestamp: expect.any(String),
      });
      expect(send).not.toHaveBeenCalled();
    });

    it('negotiates HTML and Arabic without echoing the URL', () => {
      miss(
        'GET',
        '/nope?code=private',
        'application/json;q=0.3, text/html; charset=UTF-8',
        'en;q=0.2, ar-EG',
      );
      expect(mockResponse.status).toHaveBeenCalledWith(404);
      const html = send.mock.calls[0][0] as string;
      expect(html).toContain('lang="ar" dir="rtl"');
      expect(html).toContain('الصفحة غير موجودة');
      expect(html).toContain('href="/console/"');
      expect(html).toContain('prefers-color-scheme: dark');
      expect(html).not.toMatch(/private|nope|<script|<link|src=/i);
    });

    it('treats the logger catch-all as a miss and honours header order on a tie', () => {
      miss('GET', '/nope', 'text/html, application/json', 'ar;q=0.2, en-GB', {
        path: '/{*splat}',
      });
      expect(send).toHaveBeenCalledWith(
        expect.stringContaining('lang="en" dir="ltr"'),
      );
    });

    it('treats / like any other path and omits the link when disabled', () => {
      process.env.ROOT_REDIRECT_ENABLED = ' FALSE ';
      miss('GET', '/', 'text/html', 'fr, ar;q=0');
      expect(redirect).not.toHaveBeenCalled();
      expect(mockResponse.status).toHaveBeenCalledWith(404);
      const html = send.mock.calls[0][0] as string;
      expect(html).toContain('lang="en" dir="ltr"');
      expect(html).not.toContain('/console');
    });

    it.each([
      '/admin/realms/:realmName',
      '/realms/:realmName/protocol/openid-connect/auth',
      '/realms/:realmName/protocol/saml',
    ])('preserves a 404 from the matched route %s', (path) => {
      mockHost.switchToHttp().getRequest.mockReturnValue({
        method: 'GET',
        headers: { accept: 'text/html' },
        route: { path },
      });
      filter.catch(new NotFoundException('Realm not found'), mockHost);
      expect(mockResponse.json).toHaveBeenCalledWith({
        statusCode: 404,
        message: 'Realm not found',
        error: 'Not Found',
        timestamp: expect.any(String),
      });
    });
  });

  describe('non-production environment', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
    });

    it('sends the WWW-Authenticate challenge of a refused bound token', () => {
      const setHeader = jest.fn();
      Object.assign(mockResponse, { setHeader });

      filter.catch(new CertificateBindingError('mismatch'), mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(401);
      expect(setHeader).toHaveBeenCalledWith(
        'WWW-Authenticate',
        expect.stringMatching(
          /^Bearer error="invalid_token", error_description="/,
        ),
      );
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'invalid_token' }),
      );
    });

    it('keeps the normal envelope for errors with OAuth-like fields on other routes', () => {
      const payload = {
        error: 'invalid_request',
        error_description: 'Send an action',
      };
      mockHost.switchToHttp().getRequest.mockReturnValue({
        route: { path: '/realms/:realmName/authz/decision' },
      });

      filter.catch(new BadRequestException(payload), mockHost);

      expect(mockResponse.json).toHaveBeenCalledWith({
        ...payload,
        statusCode: 400,
        timestamp: expect.any(String),
      });
    });

    it('returns the OAuth error alone on the logout endpoint', () => {
      mockHost.switchToHttp().getRequest.mockReturnValue({
        route: { path: '/realms/:realmName/protocol/openid-connect/logout' },
      });

      filter.catch(
        new OAuthTokenError('invalid_request', 'Repeated state'),
        mockHost,
      );

      expect(mockResponse.json).toHaveBeenCalledWith({
        error: 'invalid_request',
        error_description: 'Repeated state',
      });
    });

    it('should handle HttpException with string message', () => {
      const exception = new HttpException('Forbidden', HttpStatus.FORBIDDEN);

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(403);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 403,
          timestamp: expect.any(String),
        }),
      );
    });

    it('should handle HttpException with object response', () => {
      const exception = new BadRequestException({
        message: ['field is required'],
        error: 'Bad Request',
      });

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(400);
      const jsonArg = mockResponse.json.mock.calls[0][0];
      expect(jsonArg.statusCode).toBe(400);
      expect(jsonArg.timestamp).toBeDefined();
    });

    it('should handle non-HttpException as 500', () => {
      const exception = new Error('Something broke');

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 500,
          message: 'Internal server error',
        }),
      );
    });

    it('should handle non-Error exceptions as 500', () => {
      filter.catch('string-error', mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 500,
          message: 'Internal server error',
        }),
      );
    });

    it('should include ISO timestamp in response', () => {
      const exception = new HttpException('Test', 400);

      filter.catch(exception, mockHost);

      const jsonArg = mockResponse.json.mock.calls[0][0];
      // Verify it's a valid ISO string
      expect(new Date(jsonArg.timestamp).toISOString()).toBe(jsonArg.timestamp);
    });

    it('should expose HttpException message for 5xx in non-production', () => {
      const exception = new HttpException(
        'Service unavailable detail',
        HttpStatus.SERVICE_UNAVAILABLE,
      );

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(503);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 503,
          message: 'Service unavailable detail',
        }),
      );
    });
  });

  describe('production environment', () => {
    const originalEnv = process.env.NODE_ENV;

    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });

    afterEach(() => {
      process.env.NODE_ENV = originalEnv;
    });

    it('should return generic message for unhandled 500 errors', () => {
      const exception = new Error('DB password is hunter2');

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
      const jsonArg = mockResponse.json.mock.calls[0][0];
      expect(jsonArg.statusCode).toBe(500);
      expect(jsonArg.message).toBe('Internal server error');
      // Must NOT leak any internal detail
      expect(JSON.stringify(jsonArg)).not.toContain('hunter2');
    });

    it('should return generic message for HttpException with 5xx status in production', () => {
      const exception = new HttpException(
        'Database connection string: postgres://user:secret@host/db',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
      const jsonArg = mockResponse.json.mock.calls[0][0];
      expect(jsonArg.message).toBe('Internal server error');
      expect(JSON.stringify(jsonArg)).not.toContain('secret');
    });

    it('should return generic message for 503 HttpException in production', () => {
      const exception = new HttpException(
        { message: 'Internal service detail', internalCode: 'DB_FAIL' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(503);
      const jsonArg = mockResponse.json.mock.calls[0][0];
      expect(jsonArg.message).toBe('Internal server error');
      expect(JSON.stringify(jsonArg)).not.toContain('DB_FAIL');
    });

    it('keeps the message of a 5xx that marks it safe to show (EmailDeliveryException)', () => {
      filter.catch(
        new EmailDeliveryException('The test email could not be sent: x'),
        mockHost,
      );

      expect(mockResponse.status).toHaveBeenCalledWith(502);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 502,
          message: 'The test email could not be sent: x',
        }),
      );
    });

    it('still hides the message of an ordinary 502', () => {
      filter.catch(
        new HttpException('upstream said: secret', HttpStatus.BAD_GATEWAY),
        mockHost,
      );

      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Internal server error' }),
      );
    });

    it('should still expose specific messages for 4xx errors in production', () => {
      const exception = new BadRequestException({
        message: ['email must be an email'],
        error: 'Bad Request',
      });

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(400);
      const jsonArg = mockResponse.json.mock.calls[0][0];
      expect(jsonArg.statusCode).toBe(400);
      expect(JSON.stringify(jsonArg)).toContain('email must be an email');
    });

    it('should include ISO timestamp in production response', () => {
      const exception = new Error('boom');

      filter.catch(exception, mockHost);

      const jsonArg = mockResponse.json.mock.calls[0][0];
      expect(new Date(jsonArg.timestamp).toISOString()).toBe(jsonArg.timestamp);
    });
  });

  describe('database errors caused by the request', () => {
    const prismaError = (name: string, message: string, code?: string) =>
      Object.assign(new Error(message), { name, ...(code ? { code } : {}) });

    it.each([
      [
        'PrismaClientValidationError',
        undefined,
        'Argument `take`: Invalid value',
        400,
      ],
      [
        'PrismaClientKnownRequestError',
        'P2002',
        'Unique constraint failed',
        409,
      ],
      [
        'PrismaClientKnownRequestError',
        'P2025',
        'Record to update not found',
        404,
      ],
      ['PrismaClientKnownRequestError', 'P2000', 'value too long', 400],
      [
        'PrismaClientKnownRequestError',
        'P2010',
        'Database error. Code: `22021`. Message: `invalid byte sequence`',
        400,
      ],
    ])('%s %s -> %s', (name, code, message, status) => {
      expect(prismaClientError(prismaError(name, message, code))?.status).toBe(
        status,
      );
    });

    it('leaves other database errors as 500', () => {
      expect(
        prismaClientError(
          prismaError(
            'PrismaClientKnownRequestError',
            'Database error. Code: `57P01`',
            'P2010',
          ),
        ),
      ).toBeNull();
      expect(
        prismaClientError(
          prismaError('PrismaClientInitializationError', 'cannot reach'),
        ),
      ).toBeNull();
      expect(prismaClientError(new Error('boom'))).toBeNull();
    });

    it('answers with a generic message, never the query', () => {
      process.env.NODE_ENV = 'production';
      filter.catch(
        prismaError(
          'PrismaClientValidationError',
          'Invalid `prisma.user.findMany()` invocation: take: "x"',
        ),
        mockHost,
      );
      expect(mockResponse.status).toHaveBeenCalledWith(400);
      const body = mockResponse.json.mock.calls[0][0];
      expect(JSON.stringify(body)).not.toMatch(/prisma|findMany/);
    });
  });
});
