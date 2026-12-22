export const LoginEventType = {
  LOGIN: 'LOGIN',
  LOGIN_ERROR: 'LOGIN_ERROR',
  LOGOUT: 'LOGOUT',
  LOGOUT_ERROR: 'LOGOUT_ERROR',
  REGISTER: 'REGISTER',
  TOKEN_REFRESH: 'TOKEN_REFRESH',
  TOKEN_REFRESH_ERROR: 'TOKEN_REFRESH_ERROR',
  CODE_TO_TOKEN: 'CODE_TO_TOKEN',
  CODE_TO_TOKEN_ERROR: 'CODE_TO_TOKEN_ERROR',
  CLIENT_LOGIN: 'CLIENT_LOGIN',
  CLIENT_LOGIN_ERROR: 'CLIENT_LOGIN_ERROR',
  FEDERATED_LOGIN: 'FEDERATED_LOGIN',
  MFA_CHALLENGE: 'MFA_CHALLENGE',
  MFA_VERIFY: 'MFA_VERIFY',
  MFA_VERIFY_ERROR: 'MFA_VERIFY_ERROR',
  PASSWORD_RESET: 'PASSWORD_RESET',
  DEVICE_CODE_TO_TOKEN: 'DEVICE_CODE_TO_TOKEN',
  IMPERSONATION_START: 'IMPERSONATION_START',
  IMPERSONATION_END: 'IMPERSONATION_END',
  /** An application asked the decision API about a user. */
  AUTHZ_DECISION: 'AUTHZ_DECISION',
  /** A client's authorization policy refused a code or tokens for a user. */
  AUTHZ_DENIED: 'AUTHZ_DENIED',
  /** A user changed their email address (account console, after the link). */
  UPDATE_EMAIL: 'UPDATE_EMAIL',
  /** A user asked to change their email address; the link was sent. */
  SEND_UPDATE_EMAIL: 'SEND_UPDATE_EMAIL',
  /** A user revoked an application's access (consent and tokens). */
  REVOKE_GRANT: 'REVOKE_GRANT',
  /** A user linked an identity provider account to theirs (account console). */
  FEDERATED_IDENTITY_LINK: 'FEDERATED_IDENTITY_LINK',
  /** A user unlinked an identity provider account from theirs. */
  REMOVE_FEDERATED_IDENTITY: 'REMOVE_FEDERATED_IDENTITY',
  /** A client registered itself (RFC 7591 dynamic client registration). */
  CLIENT_REGISTER: 'CLIENT_REGISTER',
  /** A dynamic client registration, update or deletion was refused. */
  CLIENT_REGISTER_ERROR: 'CLIENT_REGISTER_ERROR',
  /** A registered client changed its registration (RFC 7592). */
  CLIENT_UPDATE: 'CLIENT_UPDATE',
  /** A registered client deleted its registration (RFC 7592). */
  CLIENT_DELETE: 'CLIENT_DELETE',
  /** A client exchanged an access token for another (RFC 8693). */
  TOKEN_EXCHANGE: 'TOKEN_EXCHANGE',
  /** A token exchange was refused. */
  TOKEN_EXCHANGE_ERROR: 'TOKEN_EXCHANGE_ERROR',
  /**
   * A user added a second factor in the account console (`details.credentialType`:
   * totp, sms, email or webauthn).
   */
  UPDATE_CREDENTIAL: 'UPDATE_CREDENTIAL',
  /** A user removed a second factor in the account console. */
  REMOVE_CREDENTIAL: 'REMOVE_CREDENTIAL',
} as const;

export type LoginEventTypeValue =
  (typeof LoginEventType)[keyof typeof LoginEventType];

export const OperationType = {
  CREATE: 'CREATE',
  UPDATE: 'UPDATE',
  DELETE: 'DELETE',
  PATCH: 'PATCH',
} as const;

export type OperationTypeValue =
  (typeof OperationType)[keyof typeof OperationType];

export const ResourceType = {
  USER: 'USER',
  CLIENT: 'CLIENT',
  REALM: 'REALM',
  ROLE: 'ROLE',
  GROUP: 'GROUP',
  SCOPE: 'SCOPE',
  IDP: 'IDP',
  IMPERSONATION: 'IMPERSONATION',
  SESSION: 'SESSION',
  SERVICE_ACCOUNT: 'SERVICE_ACCOUNT',
  SAML_SERVICE_PROVIDER: 'SAML_SERVICE_PROVIDER',
  RISK_ASSESSMENT: 'RISK_ASSESSMENT',
  USER_FEDERATION: 'USER_FEDERATION',
  AUTHORIZATION_POLICY: 'AUTHORIZATION_POLICY',
  ORGANIZATION: 'ORGANIZATION',
  CUSTOM_ATTRIBUTE: 'CUSTOM_ATTRIBUTE',
  BRUTE_FORCE: 'BRUTE_FORCE',
  MFA: 'MFA',
  WEBHOOK: 'WEBHOOK',
  AUTH_FLOW: 'AUTH_FLOW',
  THEME: 'THEME',
  PLUGIN: 'PLUGIN',
  MIGRATION: 'MIGRATION',
  SCIM_TOKEN: 'SCIM_TOKEN',
  SCIM_ATTRIBUTE_MAPPING: 'SCIM_ATTRIBUTE_MAPPING',
  ADMIN_REALM_ASSIGNMENT: 'ADMIN_REALM_ASSIGNMENT',
  /** An admin's console second factors, and the admin MFA requirement. */
  ADMIN_MFA: 'ADMIN_MFA',
  /** Initial access tokens for dynamic client registration. */
  CLIENT_INITIAL_ACCESS: 'CLIENT_INITIAL_ACCESS',
  /** Scoped admin API keys: created, revoked, and refused uses. */
  ADMIN_API_KEY: 'ADMIN_API_KEY',
  /** Refused uses of a delegated admin token. */
  ADMIN_DELEGATION: 'ADMIN_DELEGATION',
} as const;

export type ResourceTypeValue =
  (typeof ResourceType)[keyof typeof ResourceType];
