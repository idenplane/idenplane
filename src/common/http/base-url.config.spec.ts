import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { loadServerConfig } from './base-url.config.js';

describe('BASE_URL at configuration load', () => {
  it('normalizes BASE_URL without freezing other environment variables', async () => {
    const baseUrl = process.env['BASE_URL'];
    const adminMfa = process.env['ADMIN_MFA_REQUIRED'];
    process.env['BASE_URL'] = 'https://auth.example.test///';
    process.env['ADMIN_MFA_REQUIRED'] = 'false';
    const module = await Test.createTestingModule({
      imports: [loadServerConfig()],
    }).compile();
    try {
      const config = module.get(ConfigService);
      expect(process.env['BASE_URL']).toBe('https://auth.example.test');
      expect(config.get('BASE_URL')).toBe('https://auth.example.test');
      expect(config.get('ADMIN_MFA_REQUIRED')).toBe('false');

      delete process.env['ADMIN_MFA_REQUIRED'];
      expect(config.get('ADMIN_MFA_REQUIRED')).toBeUndefined();
      process.env['ADMIN_MFA_REQUIRED'] = 'true';
      expect(config.get('ADMIN_MFA_REQUIRED')).toBe('true');
    } finally {
      await module.close();
      if (baseUrl === undefined) delete process.env['BASE_URL'];
      else process.env['BASE_URL'] = baseUrl;
      if (adminMfa === undefined) delete process.env['ADMIN_MFA_REQUIRED'];
      else process.env['ADMIN_MFA_REQUIRED'] = adminMfa;
    }
  });
});
