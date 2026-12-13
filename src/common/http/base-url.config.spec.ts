import { normalizeBaseUrl } from './base-url.config.js';

describe('BASE_URL at configuration load', () => {
  it('strips trailing slashes for ConfigService and environment consumers', () => {
    const previous = process.env['BASE_URL'];
    try {
      process.env['BASE_URL'] = 'https://auth.example.test///';
      expect(normalizeBaseUrl(process.env)['BASE_URL']).toBe(
        'https://auth.example.test',
      );
      expect(process.env['BASE_URL']).toBe('https://auth.example.test');
    } finally {
      if (previous === undefined) delete process.env['BASE_URL'];
      else process.env['BASE_URL'] = previous;
    }
  });
});
