import { provideHttpClient, withInterceptors } from '@angular/common/http';
import type { ApplicationConfig } from '@angular/core';
import { provideRouter } from '@angular/router';
import { authInterceptor, provideIdenplane, type IdenplaneConfig } from 'idenplane-angular';
import { routes } from './app.routes';

export function appConfig(client: IdenplaneConfig): ApplicationConfig {
  return {
    providers: [
      provideRouter(routes),
      provideIdenplane({
        ...client,
        storage: 'sessionStorage',
        // The SDK already trusts the origin of client.url. Keep the app origin out.
        bearerTokenOrigins: [],
      }),
      provideHttpClient(withInterceptors([authInterceptor])),
    ],
  };
}
