import { use } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import { render } from '../../../test/utils';
import RealmDetailPage from '../RealmDetailPage';

// The SMS tab stands in for any tab whose namespace is fetched the first time
// it shows (sms, email, magic-link): its form suspends until a promise the test
// controls settles.
const gate = vi.hoisted(() => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
});

vi.mock('../../../components/sms/SmsProviderForm', () => ({
  default: function SmsProviderFormStub() {
    use(gate.promise);
    return <p>SMS form ready</p>;
  },
}));

afterEach(() => gate.release());

describe('RealmDetailPage tabs', () => {
  it('waits for a lazily loaded tab in place, keeping the page on screen', async () => {
    render(<RealmDetailPage />, {
      initialUrl: '/console/realms/test-realm',
      routePattern: '/console/realms/:name',
    });
    await screen.findByText('General Settings');

    // Clicked as in the browser, outside act(): React shows the fallback and
    // retries the suspended tab by itself once its strings have loaded.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      screen.getByRole('button', { name: 'SMS' }).click();

      expect(await screen.findByText('Loading…')).toBeVisible();
      // The page itself did not suspend: its heading and tabs stay visible.
      expect(screen.getByRole('heading', { name: 'test-realm' })).toBeVisible();
      expect(within(screen.getByRole('navigation')).getByRole('button', { name: 'General' })).toBeVisible();

      gate.release();
      expect(await screen.findByText('SMS form ready')).toBeInTheDocument();
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
  });
});
