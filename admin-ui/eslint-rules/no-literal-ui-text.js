/**
 * Flags user-visible text written as a literal instead of a translation
 * (`t('key')`, see src/i18n). It checks:
 *
 * - JSX text: `<p>Save</p>`, `{'Save'}`, `{ok ? 'Yes' : 'No'}`;
 * - user-visible attributes: `placeholder`, `title`, `alt`, `aria-label`, …
 *   and the text props of our components (`label`, `hint`, `message`, …);
 * - messages handed to an error/notice setter (`setError('Failed')`,
 *   `setSuccessMessage('Saved')`) or to `getErrorMessage(err, 'Failed')`;
 * - error messages (`new Error('No passkey was used')`), in `.ts` files too:
 *   the pages show `err.message`. A developer-only error (a hook used outside
 *   its provider) takes an eslint-disable comment saying so.
 *
 * Allowed: text without letters (`—`, `404`, `•`), protocol and product names
 * that never change (`OAuth`, `SAML`, …, see ALLOWED_WORDS), and anything
 * inside `<code>`, `<pre>`, `<kbd>`, `<samp>`, `<Ltr>` or an element with
 * `translate="no"` (code, commands, sample values).
 *
 * The check covers all of src/ except tests. A directory listed in
 * src/i18n/untranslated-areas.txt (none since 0.30.0) is skipped while its
 * translation is under way (see eslint.config.js).
 */

const TEXT_ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'placeholder',
  'title',
  // Text props of our own components (components/ui, ConfirmDialog, …).
  'cancelLabel',
  'confirmLabel',
  'confirmText',
  'description',
  'emptyMessage',
  'errorFallback',
  'heading',
  'helperText',
  'hint',
  'label',
  'message',
  'subtitle',
  'successMessage',
  'tooltip',
]);

const MESSAGE_SETTER = /^set\w*(Error|Message|Msg|Notice|Success|Warning|Feedback)$/;

const CODE_ELEMENTS = new Set(['code', 'pre', 'kbd', 'samp', 'Ltr']);

/** Names that stay in Latin script in every language (see src/i18n/GLOSSARY.md). */
const ALLOWED_WORDS = [
  'Idenplane',
  'idenplane',
  'OAuth',
  'OAuth 2.0',
  'OpenID Connect',
  'OIDC',
  'SAML',
  'SCIM',
  'LDAP',
  'JWT',
  'JWKS',
  'PKCE',
  'DPoP',
  'WebAuthn',
  'FIDO2',
  'TOTP',
  'SMTP',
  'JSON',
  'YAML',
  'HTTP',
  'HTTPS',
  'URL',
  'URI',
  'API',
  'SDK',
  'SSO',
  'MFA',
  'IP',
  'ID',
  'UTC',
];

const LETTER = /\p{L}/u;
const allowedWordPattern = new RegExp(
  `(?<![\\p{L}\\d])(?:${[...ALLOWED_WORDS]
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?![\\p{L}\\d])`,
  'gu',
);

/**
 * One token that reads as a value, not as words: a URL, email, path, scope or
 * claim (`https://…`, `a@b.example`, `/realms/x`, `given_name`, `my-client`,
 * `{{var}}`, `RS256`).
 */
const CODE_LIKE = /^(?:\S*(?::\/\/|@|\/|_|=|\{|\.\w)\S*|[a-z0-9]+(?:-[a-z0-9]+)+|[A-Z0-9]*\d[A-Z0-9]*)$/;

function needsTranslation(text) {
  if (CODE_LIKE.test(text)) return false;
  return LETTER.test(text.replace(allowedWordPattern, ''));
}

function elementName(node) {
  const name = node.openingElement?.name;
  if (!name) return null;
  if (name.type === 'JSXIdentifier') return name.name;
  if (name.type === 'JSXMemberExpression') return name.property.name;
  return null;
}

function isNoTranslateElement(node) {
  if (CODE_ELEMENTS.has(elementName(node))) return true;
  return node.openingElement.attributes.some(
    (attr) =>
      attr.type === 'JSXAttribute' &&
      attr.name.name === 'translate' &&
      attr.value?.type === 'Literal' &&
      attr.value.value === 'no',
  );
}

function insideNoTranslate(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'JSXElement' && isNoTranslateElement(p)) return true;
  }
  return false;
}

/** The string literals an expression can evaluate to (through ?:, &&, ||, ??). */
function literalStrings(node, out = []) {
  if (!node) return out;
  switch (node.type) {
    case 'Literal':
      if (typeof node.value === 'string') out.push(node);
      break;
    case 'TemplateLiteral':
      out.push(node);
      break;
    case 'ConditionalExpression':
      literalStrings(node.consequent, out);
      literalStrings(node.alternate, out);
      break;
    case 'LogicalExpression':
      literalStrings(node.left, out);
      literalStrings(node.right, out);
      break;
    case 'TSAsExpression':
    case 'TSNonNullExpression':
      literalStrings(node.expression, out);
      break;
    default:
      break;
  }
  return out;
}

function textOf(node) {
  if (node.type === 'Literal') return String(node.value);
  if (node.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked ?? '').join(' ');
  if (node.type === 'JSXText') return node.value;
  return '';
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require translated (t(...)) text instead of literal strings in the admin console UI',
    },
    schema: [],
    messages: {
      literal:
        'Untranslated text "{{text}}": use t(...) from src/i18n (see admin-ui/README.md, "Languages").',
    },
  },
  create(context) {
    function report(node) {
      const text = textOf(node).trim().replace(/\s+/g, ' ');
      if (!needsTranslation(text)) return;
      if (insideNoTranslate(node)) return;
      context.report({
        node,
        messageId: 'literal',
        data: { text: text.length > 40 ? `${text.slice(0, 40)}…` : text },
      });
    }

    return {
      JSXText(node) {
        report(node);
      },
      JSXExpressionContainer(node) {
        if (node.parent.type === 'JSXAttribute') return; // handled below
        literalStrings(node.expression).forEach(report);
      },
      JSXAttribute(node) {
        const name = node.name.type === 'JSXIdentifier' ? node.name.name : null;
        if (!name || !TEXT_ATTRIBUTES.has(name) || !node.value) return;
        if (node.value.type === 'Literal') report(node.value);
        else if (node.value.type === 'JSXExpressionContainer') literalStrings(node.value.expression).forEach(report);
      },
      CallExpression(node) {
        const callee = node.callee.type === 'Identifier' ? node.callee.name : null;
        if (!callee) return;
        if (MESSAGE_SETTER.test(callee)) literalStrings(node.arguments[0]).forEach(report);
        else if (callee === 'getErrorMessage') literalStrings(node.arguments[1]).forEach(report);
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name.endsWith('Error')) {
          literalStrings(node.arguments[0]).forEach(report);
        }
      },
    };
  },
};

export default {
  meta: { name: 'idenplane-i18n' },
  rules: { 'no-literal-ui-text': rule },
};
