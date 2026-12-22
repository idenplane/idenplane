// Run with node --test docusaurus.config.test.mjs after npm run build in docs/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const intro = readFileSync(
  new URL('./build/intro/index.html', import.meta.url),
  'utf8',
);

function hasLink(href, label) {
  return [...intro.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].some(
    ([, attrs, content]) =>
      attrs.includes(href) && content.replace(/<[^>]*>/g, '').trim() === label,
  );
}

test('the navbar links to the release of the server package', () => {
  const { version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  assert.ok(
    hasLink(
      `https://github.com/idenplane/idenplane/releases/tag/v${version}`,
      `Docs for server v${version}`,
    ),
  );
});

test('the community footer links to X', () => {
  assert.ok(hasLink('https://x.com/Idenplane', 'X'));
});
