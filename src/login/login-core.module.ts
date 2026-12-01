import { Module } from '@nestjs/common';
import { LoginService } from './login.service.js';
import { SessionIssuer } from './session-issuer.service.js';
import { UserFederationModule } from '../user-federation/user-federation.module.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { AuthFlowCoreModule } from '../auth-flow/auth-flow-core.module.js';
import { ThemeModule } from '../theme/theme.module.js';

/**
 * The login services, without the login pages. Modules that need to
 * authenticate a user or read the SSO session import this, never
 * LoginModule, so no controller module depends on another.
 */
@Module({
  // ThemeModule: the language picked on the sign-in pages is saved for the
  // user when a session is issued.
  imports: [UserFederationModule, AuthFlowCoreModule, ThemeModule],
  providers: [LoginService, SessionIssuer, CsrfService],
  exports: [LoginService, SessionIssuer, CsrfService],
})
export class LoginCoreModule {}
