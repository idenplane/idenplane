import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { themeHandlebars } from '../theme/theme-handlebars.js';
import { registerHandlebarsHelpers } from '../theme/handlebars-helpers.js';

describe.each(['idenplane', 'midnight'])('%s hosted forms', (theme) => {
  beforeAll(registerHandlebarsHelpers);
  function render(type: string, page: string, data: Record<string, unknown>) {
    const source = readFileSync(
      join(process.cwd(), 'themes', theme, type, 'templates', page + '.hbs'),
      'utf8',
    );
    return themeHandlebars.compile(source)(data);
  }

  it('links the privacy policy independently of terms and renders defaults and hints safely', () => {
    const html = render('login', 'register', {
      privacyPolicyUrl: 'https://example.com/privacy',
      customAttributes: [
        {
          name: 'team',
          type: 'text',
          value: 'sales',
          required: true,
          placeholder: 'Your team',
          helpText: 'Choose <one>',
          validationPattern: '[a-z]+',
        },
        { name: 'size', type: 'select', value: 'M', options: ['S', 'M'] },
        { name: 'agree', type: 'checkbox', checked: true },
      ],
    });
    expect(html).toContain(
      'href="https://example.com/privacy" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).not.toContain('name="terms_accepted"');
    expect(html).toContain(
      'placeholder="Your team" pattern="[a-z]+" value="sales"',
    );
    expect(html).toContain('Choose &lt;one&gt;');
    expect(html).toContain('value="M" selected');
    expect(html).toContain('name="attr_agree" value="true" checked');
  });

  it('posts a policy snapshot and leaves optional consent unchecked', () => {
    const html = render('login', 'consent', {
      policySnapshot: 'revision',
      gdprCategories: [
        { id: 'news', name: 'News', version: 'v2', content: 'A <policy>' },
        { id: 'basic', name: 'Basic', required: true },
      ],
    });
    expect(html).toContain('name="policy_snapshot" value="revision"');
    expect(html).toContain('News v2');
    expect(html).toContain('A &lt;policy&gt;');
    expect(html).toMatch(/value="basic"\s+checked disabled/);
    expect(html).not.toMatch(/value="news"[^>]+checked/);
    expect(render('login', 'consent', {})).not.toContain('policy_snapshot');
  });

  it('keeps custom attribute values off the account page', () => {
    const profile = render('account', 'account', {
      profileAttributes: [
        { displayName: 'Internal label', value: 'Private value' },
      ],
    });
    expect(profile).not.toContain('Internal label');
    expect(profile).not.toContain('Private value');
    expect(profile).not.toMatch(/name="(?:attr|present)_/);
  });

  it('posts only the selected category for withdrawal', () => {
    const apps = render('account', 'applications', {
      realmName: 'r',
      csrfToken: 'csrf',
      applications: [
        {
          id: 'app',
          categories: [
            { id: 'news', removable: true },
            { id: 'basic', removable: false },
          ],
        },
      ],
    });
    expect(apps).toContain('name="categoryId" value="news"');
    expect(apps).not.toContain('name="categoryId" value="basic"');
    expect(apps.match(/name="_csrf" value="csrf"/g)).toHaveLength(2);
    expect(apps.match(/name="clientId" value="app"/g)).toHaveLength(2);
    expect(
      apps.match(/action="\/realms\/r\/account\/applications\/revoke"/g),
    ).toHaveLength(2);
  });
});
