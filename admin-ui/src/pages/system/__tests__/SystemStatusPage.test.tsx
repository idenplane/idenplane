import { afterEach, describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import SystemStatusPage from '../SystemStatusPage';

afterEach(() => resetI18nForTests());

describe('SystemStatusPage', () => {
  it("names the server's health indicators in the console language", async () => {
    server.use(
      http.get('/health/ready', () =>
        HttpResponse.json({
          status: 'ok',
          info: { database: { status: 'up' }, memory_heap: { status: 'up' }, custom_check: { status: 'up' } },
        }),
      ),
    );
    await setLanguage('ar');
    render(<SystemStatusPage />);

    expect(await screen.findByText('قاعدة البيانات')).toBeInTheDocument();
    expect(screen.getByText('ذاكرة الكومة')).toBeInTheDocument();
    // An indicator the console does not know keeps its own name.
    expect(screen.getByText('custom check')).toBeInTheDocument();
  });
});
