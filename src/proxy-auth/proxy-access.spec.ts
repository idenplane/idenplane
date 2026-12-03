import { proxyLaunchUrl } from './proxy-access.js';

describe('proxyLaunchUrl', () => {
  it('opens the page above a /* return URL', () => {
    expect(proxyLaunchUrl(['https://grafana.example.com/*'])).toBe(
      'https://grafana.example.com/',
    );
    expect(proxyLaunchUrl(['https://apps.example.com/wiki/*'])).toBe(
      'https://apps.example.com/wiki/',
    );
  });

  it('takes an exact return URL as it is', () => {
    expect(proxyLaunchUrl(['https://wiki.example.com/home'])).toBe(
      'https://wiki.example.com/home',
    );
  });

  it('skips entries it cannot open and takes the first usable one', () => {
    expect(
      proxyLaunchUrl([
        'https://*.example.com/*',
        'javascript:alert(1)',
        'not a url',
        'https://two.example.com/*',
      ]),
    ).toBe('https://two.example.com/');
  });

  it('is null without a usable entry', () => {
    expect(proxyLaunchUrl([])).toBeNull();
    expect(proxyLaunchUrl(['ftp://files.example.com/'])).toBeNull();
  });
});
