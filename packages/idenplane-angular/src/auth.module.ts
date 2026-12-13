import { makeEnvironmentProviders, type EnvironmentProviders } from '@angular/core';
import { IDENPLANE_CONFIG } from './auth.config.js';
import type { IdenplaneConfig } from './auth.config.js';
import { AuthService } from './auth.service.js';
import { AUTH_INTERCEPTOR_PROVIDER } from './auth.interceptor.js';

/** Register Idenplane in the application's environment providers. */
export function provideIdenplane(config: IdenplaneConfig): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: IDENPLANE_CONFIG, useValue: config },
    {
      provide: AuthService,
      useFactory: (settings: IdenplaneConfig) => new AuthService(settings),
      deps: [IDENPLANE_CONFIG],
    },
  ]);
}

/** @deprecated Use provideIdenplane in the application providers. */
export type IdenplaneModule = typeof IdenplaneModule;
/** @deprecated Use provideIdenplane in the application providers. */
export const IdenplaneModule = {
  forRoot(config: IdenplaneConfig): EnvironmentProviders {
    return makeEnvironmentProviders([provideIdenplane(config), AUTH_INTERCEPTOR_PROVIDER]);
  },
};
