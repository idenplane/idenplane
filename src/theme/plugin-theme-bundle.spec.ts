import {
  MAX_PLUGIN_THEME_FILES,
  PluginThemeError,
  checkPluginThemeBundle,
} from './plugin-theme-bundle.js';

const problemsOf = (name: unknown, bundle: unknown): string[] => {
  try {
    checkPluginThemeBundle(name, bundle);
  } catch (err) {
    expect(err).toBeInstanceOf(PluginThemeError);
    return (err as PluginThemeError).problems;
  }
  return [];
};

describe('checkPluginThemeBundle', () => {
  const valid = {
    displayName: 'Teal',
    colors: { primaryColor: '#0f766e', textColor: 'rgb(1, 2, 3)' },
    css: { login: ['css/teal.css'] },
    files: {
      'login/templates/login.hbs':
        '<form>{{#unless passwordFormHidden}}x{{/unless}}</form>',
      'login/templates/layouts/main.hbs': '<html>{{{body}}}</html>',
      'login/messages/messages_en.properties': 'loginSignIn=Go\n',
      'login/messages/messages_pt-BR.properties': 'loginSignIn=Ir\n',
      'login/resources/css/teal.css': '.x{}',
      'login/resources/img/logo.png': new Uint8Array([0x89, 0x50]),
      'email/templates/welcome.hbs': 'Hi {{name}}',
    },
  };

  it('accepts a theme in the layout of a theme directory', () => {
    const checked = checkPluginThemeBundle('teal', valid);
    expect(checked).toMatchObject({
      name: 'teal',
      displayName: 'Teal',
      parent: 'idenplane',
      colors: { primaryColor: '#0f766e', textColor: 'rgb(1, 2, 3)' },
      types: { login: { css: ['css/teal.css'] } },
    });
    expect([...checked.files.keys()]).toHaveLength(7);
    expect(checked.files.get('login/resources/img/logo.png')).toEqual(
      Buffer.from([0x89, 0x50]),
    );
  });

  it('takes null as no parent', () => {
    expect(
      checkPluginThemeBundle('teal', { ...valid, parent: null }).parent,
    ).toBeNull();
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    [
      'a path outside the theme layout',
      { files: { '../../etc/passwd': 'x' } },
      /not a path inside the theme|not a theme path/,
    ],
    [
      'a server-side file',
      { files: { 'theme.json': '{}' } },
      /not a theme path/,
    ],
    [
      'a script as a resource',
      { files: { 'login/resources/app.js': 'alert(1)' } },
      /a resource must be a stylesheet/,
    ],
    [
      'an HTML page as a resource',
      { files: { 'login/resources/x.html': '<script>' } },
      /a resource must be a stylesheet/,
    ],
    [
      'a template that does not parse',
      { files: { 'login/templates/login.hbs': '{{#if x}}' } },
      /does not parse/,
    ],
    [
      'a template as bytes',
      { files: { 'login/templates/login.hbs': new Uint8Array([1]) } },
      /a template must be text/,
    ],
    [
      'a file over the upload limit',
      {
        files: {
          'login/resources/big.png': new Uint8Array(5 * 1024 * 1024 + 1),
        },
      },
      /larger than/,
    ],
    [
      'a colour that ends the rule',
      { colors: { primaryColor: 'red;} body{background:url(x)' } },
      /not a colour/,
    ],
    [
      'an unknown colour key',
      { colors: { evil: '#fff' } },
      /not a theme colour/,
    ],
    [
      'a stylesheet the theme does not have',
      { css: { login: ['css/missing.css'] } },
      /not a stylesheet of the theme/,
    ],
    ['its own parent', { parent: 'teal' }, /own parent/],
    [
      'content that is neither text nor bytes',
      { files: { 'login/resources/a.css': 7 } },
      /string or bytes/,
    ],
  ])('refuses %s', (_name, over, problem) => {
    const problems = problemsOf('teal', { ...valid, ...over });
    expect(problems.join('\n')).toMatch(problem);
  });

  it('refuses a bad theme name, a non-object and too many files', () => {
    expect(problemsOf('Teal Theme', valid).join()).toMatch(/themeName/);
    expect(problemsOf('teal', 'nope').join()).toMatch(/must return an object/);
    const files: Record<string, string> = {};
    for (let i = 0; i <= MAX_PLUGIN_THEME_FILES; i++) {
      files[`login/resources/f${i}.css`] = '';
    }
    expect(problemsOf('teal', { files }).join()).toMatch(/at most 200 files/);
  });

  it('refuses a theme over 20 MB in all', () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 5; i++) {
      files[`login/resources/f${i}.png`] = new Uint8Array(4.5 * 1024 * 1024);
    }
    expect(problemsOf('teal', { files }).join()).toMatch(/in all/);
  });
});
