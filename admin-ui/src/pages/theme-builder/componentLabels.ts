import type { TranslationKey } from '../../i18n';
import type { ComponentType } from '../../types/theme';

type Key = TranslationKey<'theme-builder'>;

/** The palette name of each component type. */
export const COMPONENT_TYPE_LABEL_KEYS: Record<ComponentType, Key> = {
  header: 'componentType.header',
  logo: 'componentType.logo',
  footer: 'componentType.footer',
  form: 'componentType.form',
  input: 'componentType.input',
  passwordInput: 'componentType.passwordInput',
  select: 'componentType.select',
  checkbox: 'componentType.checkbox',
  radio: 'componentType.radio',
  button: 'componentType.button',
  link: 'componentType.link',
  alert: 'componentType.alert',
  card: 'componentType.card',
  divider: 'componentType.divider',
  spacer: 'componentType.spacer',
  text: 'componentType.text',
  heading: 'componentType.heading',
  image: 'componentType.image',
  socialButton: 'componentType.socialButton',
  rememberMe: 'componentType.rememberMe',
  forgotPassword: 'componentType.forgotPassword',
  registrationLink: 'componentType.registrationLink',
};

/**
 * A component's label is part of the saved theme. The labels the console
 * gives new components (types/theme.ts) are shown translated; a label the
 * admin changed is shown as saved.
 */
const DEFAULT_LABEL_KEYS: Record<string, Key> = {
  Header: 'componentType.header',
  Logo: 'componentType.logo',
  Footer: 'componentType.footer',
  Form: 'componentType.form',
  'Login Form': 'componentLabel.loginForm',
  'Text Input': 'componentType.input',
  'Password Input': 'componentType.passwordInput',
  Button: 'componentType.button',
  Alert: 'componentType.alert',
  Link: 'componentType.link',
  Card: 'componentType.card',
  Spacer: 'componentType.spacer',
  Text: 'componentType.text',
  Heading: 'componentType.heading',
  'Social Login': 'componentType.socialButton',
  Divider: 'componentType.divider',
  'Remember Me': 'componentType.rememberMe',
  'Forgot Password': 'componentType.forgotPassword',
  'Forgot Password Link': 'componentLabel.forgotPasswordLink',
  Register: 'componentType.registrationLink',
  'Registration Link': 'componentLabel.registrationLink',
};

export function componentLabel(t: (key: Key) => string, label: string): string {
  const key = Object.hasOwn(DEFAULT_LABEL_KEYS, label) ? DEFAULT_LABEL_KEYS[label] : undefined;
  return key ? t(key) : label;
}
