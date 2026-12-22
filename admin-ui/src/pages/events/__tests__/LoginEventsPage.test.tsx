import { it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { makeLoginEvent } from '../../../test/mocks/data';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import LoginEventsPage from '../LoginEventsPage';

it('filters login events by refused logout redirects', async () => {
  const user = userEvent.setup();
  const event = makeLoginEvent({
    type: 'LOGOUT_ERROR',
    error: 'invalid_post_logout_redirect_uri',
  });
  server.use(
    http.get('/admin/realms/:name/events', ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get('type') === event.type ? [event] : [],
      ),
    ),
  );
  render(<LoginEventsPage />, {
    initialUrl: '/console/realms/acme/events',
    routePattern: '/console/realms/:name/events',
  });

  await user.selectOptions(screen.getByLabelText('Event Type'), event.type);
  expect(await screen.findByText('invalid_post_logout_redirect_uri')).toBeInTheDocument();
});
