import { afterEach, describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../../test/utils';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import PasswordGrantNotice, { listsPasswordGrant } from '../PasswordGrantNotice';

afterEach(() => resetI18nForTests());

describe('listsPasswordGrant', () => {
  it('finds password as one of the comma-separated grant types', () => {
    expect(listsPasswordGrant('password')).toBe(true);
    expect(listsPasswordGrant('authorization_code , password,refresh_token')).toBe(true);
    expect(listsPasswordGrant('authorization_code, refresh_token')).toBe(false);
    expect(listsPasswordGrant('')).toBe(false);
    expect(listsPasswordGrant('password_reset')).toBe(false);
  });
});

describe('PasswordGrantNotice', () => {
  it('says the grant will be removed in 1.0, with the grant type in Latin script', async () => {
    await setLanguage('ar');
    render(<PasswordGrantNotice grantTypes="password" />);
    expect(await screen.findByText(/سيُزال في Idenplane 1\.0/)).toBeInTheDocument();
    const notice = screen.getByTestId('password-grant-notice');
    expect(notice.querySelector('code')).toHaveTextContent('password');
  });

  it('renders nothing without the password grant', () => {
    render(<PasswordGrantNotice grantTypes="client_credentials" />);
    expect(screen.queryByTestId('password-grant-notice')).not.toBeInTheDocument();
  });
});
