/**
 * Text the server puts on the hosted pages (login, registration, password
 * reset, MFA, consent, device, magic link, account console): page titles,
 * errors, notices and confirmations.
 *
 * Every entry is a message key of the login and account themes, in all ten
 * languages; the English here is the canonical text (a test checks that the
 * built-in English bundles say exactly the same).
 *
 * Code uses `serverText(key, ...args)`, which returns the English text. That
 * text is what travels in a redirect (`?error=...`), an exception message or
 * an event, exactly as before. When a page renders, the theme renderer
 * recognises any of these texts in its display fields (`localizeThemeData`)
 * and shows the message of the same key in the page's language, so a theme
 * that overrides a key overrides it here too. Text the server does not know
 * (a client's own error description, say) is shown unchanged.
 *
 * Where one message is built from others (the registration password hint),
 * `themeMessage(key, ...args)` keeps the parts as keys until the page renders.
 */

export const SERVER_MESSAGES = {
  pageTitleSignIn: 'Sign In',
  pageTitleSignedOut: 'You are signed out',
  pageTitleSignInExpired: 'Sign-in expired',
  pageTitleTwoFactor: 'Two-Factor Authentication',
  pageTitleChangePassword: 'Change Password',
  pageTitleGrantAccess: 'Grant Access',
  pageTitleCreateAccount: 'Create Account',
  pageTitleEmailVerification: 'Email Verification',
  pageTitleForgotPassword: 'Forgot Password',
  pageTitleResetPassword: 'Reset Password',
  pageTitleDeviceAuthorization: 'Device Authorization',
  pageTitleSignInFailed: 'Sign-in failed',
  pageTitleRequestError: 'Request error',
  pageTitleCheckEmail: 'Check your email',
  pageTitleSignInWithLink: 'Sign in with a link',
  pageTitleMyAccount: 'My Account',
  pageTitleTwoFactorEnabled: 'Two-Factor Authentication Enabled',
  pageTitleSetUpTwoFactor: 'Set Up Two-Factor Authentication',
  pageTitleSmsEnabled: 'Text Message Verification Enabled',
  pageTitleSms: 'Text Message Verification',
  pageTitleDeleteAccount: 'Delete Account',
  pageTitleOrganizationInvitation: 'Organization invitation',
  errorTitleCannotComplete: 'We can’t complete this sign-in request',
  errorTitleLinkNotHere: 'This sign-in link cannot be used here',
  errorTitleSignInInProgress: 'Sign-in in progress',
  errorTitleSignInUnavailable: 'Sign-in unavailable',
  pageTitleAccessDenied: 'Access denied',
  errorTitleNoAppAccess: 'You don’t have access to this application',
  msgNoAppAccess:
    'You are signed in, but your account is not allowed to use this application. Ask your administrator for access.',
  msgNoSignInInProgress:
    'There is no sign-in in progress in this browser. Please start again from the application.',
  msgSignInFailedTryAgain: 'Sign-in failed. Please try again.',
  msgMfaSessionExpired: 'MFA session expired. Please login again.',
  msgMfaSessionExpiredOrAttempts:
    'MFA session expired or too many failed attempts. Please login again.',
  msgCodeSentTo: 'We sent a code to {0}.',
  msgTooManyFailedAttemptsLater:
    'Too many failed attempts. Please try again later.',
  msgInvalidCodeTryAgain: 'Invalid code. Please try again.',
  msgUserNotFound: 'User not found.',
  msgSignInExpiredAgain: 'Your sign-in expired. Please sign in again.',
  msgPleaseSignInAgain: 'Please sign in again.',
  policyHintMinLength: 'At least {0} characters',
  policyHintUppercase: 'At least one uppercase letter',
  policyHintLowercase: 'At least one lowercase letter',
  policyHintDigit: 'At least one digit',
  policyHintSpecial: 'At least one special character',
  msgAllFieldsRequired: 'All fields are required.',
  msgNewPasswordsMismatch: 'New passwords do not match.',
  msgChangePasswordSessionExpired:
    'Change password session expired. Please login again.',
  msgCurrentPasswordIncorrect: 'Current password is incorrect.',
  msgPasswordUsedRecently:
    'Password was used recently. Choose a different password.',
  msgPasswordChangedSignIn:
    'Password changed successfully. You can now sign in.',
  scopeOpenid: 'Verify your identity',
  scopeProfile: 'Access your profile information (name, username)',
  scopeEmail: 'Access your email address',
  scopeRoles: 'Access your role assignments',
  msgRegistrationNotAllowed: 'Registration is not allowed for this realm.',
  registerHintMustContain: 'Must contain {0}',
  registerHintMinLength: 'at least {0} characters',
  registerHintUppercase: 'an uppercase letter',
  registerHintLowercase: 'a lowercase letter',
  registerHintDigit: 'a digit',
  registerHintSpecial: 'a special character',
  msgUsernameTooShort: 'Username must be at least 2 characters.',
  msgNoHtmlInFields: 'Fields must not contain HTML tags or angle brackets.',
  msgFormExpired: 'This page has expired. Please try again.',
  msgFormExpiredHttp:
    'This page has expired. Please try again. Some browsers, including Safari and other WebKit browsers, may not save secure cookies over HTTP. Use HTTPS or try another browser for local testing.',
  msgConsentExpired: 'This consent request is invalid or has expired.',
  msgAccountCreatedAwaitingVerification:
    'Your account was created. Ask an administrator to verify your email address.',
  msgEmailAwaitsAdministrator:
    'An administrator must verify your email address before you can sign in.',
  msgVerificationResent:
    'If the address belongs to an account awaiting verification, we will send a verification email.',
  msgRiskBlocked:
    'Sign-in was blocked due to suspicious activity. Check your email for details.',
  msgSignedOut: 'You are signed out.',
  msgEmailRequired: 'Email is required.',
  msgEmailDomainNotAllowed:
    'Registration is only allowed for email domains: {0}',
  msgAcceptTerms: 'You must accept the terms of service to register.',
  msgPasswordRequired: 'Password is required.',
  msgPasswordsMismatch: 'Passwords do not match.',
  msgFieldRequired: "'{0}' is required.",
  msgAccountExists: 'An account with that username or email already exists.',
  msgAccountCreatedPendingApproval:
    'Account created successfully! Your account is pending approval by an administrator.',
  msgAccountCreatedVerifyEmail:
    'Account created successfully! Please check your email to verify your account, then sign in.',
  msgAccountCreated: 'Account created successfully! You can now sign in.',
  msgMissingVerificationToken: 'Missing verification token.',
  msgVerificationLinkInvalid:
    'This verification link is invalid or has expired.',
  msgPasswordResetSent:
    'If an account with that email exists, we sent a password reset link.',
  msgPasswordResetNoEmail:
    'Password reset by email is not available. Ask your administrator for help.',
  msgMissingResetToken: 'Missing reset token.',
  msgResetLinkInvalid: 'This reset link is invalid or has expired.',
  msgMissingRequiredFields: 'Missing required fields.',
  msgPasswordResetDone: 'Your password has been reset. You can now sign in.',
  msgVerifyEmailFirst:
    'Please verify your email address before signing in. Check your inbox for the verification link.',
  msgPasswordExpired: 'Your password has expired and must be changed.',
  msgTemporaryPasswordChangeRequired:
    'Change your temporary password to finish signing in.',
  msgMfaSetupRequired:
    'Two-factor authentication is required. Please set it up now.',
  msgUsernamePasswordRequired: 'Username and password are required',
  msgInvalidCredentials: 'Invalid credentials',
  msgDeviceAccountLocked:
    'Account is temporarily locked due to too many failed attempts. Please try again later.',
  msgDeviceAuthorized:
    'Device authorized successfully. You can close this page.',
  msgDeviceDenied: 'Device authorization denied.',
  msgDeviceCodeInvalid:
    'This code is not valid. Check the code shown on your device and try again.',
  msgDeviceCodeExpired:
    'This code has expired. Start again on your device to get a new code.',
  msgDeviceCodeUsed:
    'This code has already been used. Start again on your device if you need a new code.',
  msgDeviceRequestExpired:
    'Your device sign-in has expired. Please enter the code again.',
  msgSignInNotCompleted: 'Sign-in could not be completed. Please try again.',
  msgBrokerOtherBrowser:
    'This sign-in can only be finished in the browser where it started. Please sign in again.',
  msgBrokerEmailExists:
    'An account with this email address already exists. Sign in to that account and link the identity provider from the account page.',
  msgIdpDidNotSignIn: 'The identity provider did not sign you in.',
  msgFlowMisconfigured:
    'Sign-in for this application is not configured correctly. Please contact the administrator.',
  msgFlowUnexpectedStep:
    'This sign-in step was not expected. Please sign in again.',
  msgFlowConcurrent:
    'This sign-in is already being processed. Please wait a moment and reload the page.',
  msgFlowPasskeyStep:
    'This step signs in with a passkey. Use your passkey to continue.',
  msgFlowSocialStep:
    'This step signs in with an identity provider. Use one of the sign-in buttons to continue.',
  msgFlowOtherBrowser:
    'This sign-in link works only in the browser where you asked for it, while that sign-in is in progress. Open it there, or sign in again.',
  msgFlowLinkSent:
    'If an account with that address exists, we sent it a sign-in link. Open the link in this browser to continue.',
  noticeInvalid: 'Your sign-in is no longer valid. Please sign in again.',
  noticeFlowChanged:
    'The sign-in steps changed while you were signing in. Please sign in again.',
  noticeFailed: 'Sign-in failed. Please sign in again.',
  noticeLocked:
    'Too many failed attempts, or the account is temporarily locked. Please try again later.',
  noticeTooManyFailures: 'Too many failed attempts. Please sign in again.',
  noticeUserMismatch:
    'You must finish signing in with the account you started with.',
  noticeNotSetUp:
    'Your account is not set up for a sign-in step this application requires. Please contact the administrator.',
  msgTooManyLinks:
    'Too many sign-in links were requested. Please sign in again.',
  msgWaitBeforeLink: 'Please wait {0} seconds before requesting another link.',
  msgEnterEmail: 'Enter your email address.',
  msgLinkCannotBeSent: 'A sign-in link cannot be sent to this account.',
  msgLinkSentTo:
    'We sent a sign-in link to {0}. Open it in this browser to continue.',
  msgStrongerSignInRequired:
    'This application requires a stronger sign-in method',
  msgRequestNotProcessed:
    'The sign-in request could not be processed. Please try again.',
  msgSignInRequestExpired:
    'This sign-in request has expired or was already used. Please start again from the application.',
  msgAccountTemporarilyLocked: 'Account is temporarily locked',
  msgTooManyIncorrectCodesLater:
    'Too many incorrect codes. Please try again later.',
  msgCodeExpiredRequestNew: 'The code has expired. Please request a new one.',
  msgRequestCodeFirst: 'Please request a code first.',
  msgSignInLinkInvalid: 'This sign-in link is invalid or has expired.',
  msgSignInLinkUsed: 'This sign-in link has already been used or has expired.',
  msgProviderSignInFailed: 'Sign-in with this provider failed.',
  msgIdpCancelled: 'Sign-in with the identity provider was cancelled.',
  msgIdpFailed: 'Sign-in with the identity provider failed.',
  msgIdpNotLinked:
    'This identity provider account is not linked to your account.',
  msgAccountDisabled: 'This account is disabled.',
  msgChallengeExpired:
    'Authentication challenge expired or not found. Please try again.',
  msgPasskeyCannotBeUsed: 'This passkey cannot be used.',
  msgAccountLockedTryLater:
    'Account is temporarily locked. Please try again later.',
  msgPolicyMinLength: 'Password must be at least {0} characters',
  msgPolicyUppercase: 'Password must contain at least one uppercase letter',
  msgPolicyLowercase: 'Password must contain at least one lowercase letter',
  msgPolicyDigit: 'Password must contain at least one digit',
  msgPolicySpecial: 'Password must contain at least one special character',
  msgPolicyBreached:
    'Password has appeared in a data breach and cannot be used',
  msgSmsUnavailable: 'Text message verification is not available.',
  msgPhoneFormat:
    'Enter the number in international format, for example +201012345678.',
  msgNoPhone: 'No phone number is set up for this account.',
  msgTooManyIncorrectCodesRestart:
    'Too many incorrect codes. Please start again.',
  msgTooManyCodesRestart: 'Too many codes were requested. Please start again.',
  msgWaitBeforeCode: 'Please wait {0} seconds before requesting another code.',
  msgSmsSendFailed:
    'The text message could not be sent. Please try again later.',
  msgTooManySms:
    'Too many text messages were requested. Please try again later.',
  msgEmailCodeUnavailable: 'A code cannot be sent to this account by email.',
  pageTitleEmailMfa: 'Email Codes',
  pageTitleEmailMfaEnabled: 'Email Codes Enabled',
  msgEmailMfaUnavailable: 'Email codes are not available for this account.',
  msgEmailMfaTurnedOff: 'Email codes have been turned off.',
  msgEmailMfaCodeExpired: 'The code has expired. Please send a new one.',
  msgSecurityKeyUnavailable: 'A security key cannot be used for this sign-in.',
  pageTitleSecurityKeySetup: 'Set Up a Security Key',
  pageTitleSecurityKeyEnabled: 'Security Key Set Up',
  msgSecurityKeySetupUnavailable:
    'A security key cannot be set up for this sign-in.',
  msgSecurityKeySetupFailed:
    'The security key could not be set up. Please try again.',
  msgTooManyIncorrectCodesSignIn:
    'Too many incorrect codes. Please sign in again.',
  msgTooManyCodesSignIn: 'Too many codes were requested. Please sign in again.',
  msgTooManyCodesLater:
    'Too many codes were requested. Please try again later.',
  msgCaptchaRequired: 'CAPTCHA required',
  msgCaptchaFailed: 'CAPTCHA verification failed',
  msgRegistrationUnavailable:
    'Registration is temporarily unavailable. Please try again later.',
  msgSignInUnavailable:
    'Sign-in is temporarily unavailable. Please try again later.',
  msgPasswordResetUnavailable:
    'Password reset is temporarily unavailable. Please try again later.',
  msgTooManyRequests: 'Too many requests. Please try again later.',
  msgMfaRequiredCannotDisable:
    'Two-factor authentication is required for your account and cannot be turned off.',
  msgAccountLockedAttempts:
    'Your account is temporarily locked after too many failed attempts. Please try again later.',
  msgProfileUpdated: 'Profile updated successfully.',
  msgAllPasswordFieldsRequired: 'All password fields are required.',
  msgCannotChangePassword: 'Cannot change password for this account.',
  msgDirectoryUpdateFailed:
    "The change could not be saved in your organization's directory. Please try again later or contact your administrator.",
  msgPasswordChanged: 'Password changed successfully.',
  msgTwoFactorAlreadyEnabled: 'Two-factor authentication is already enabled.',
  msgEnterVerificationCode: 'Please enter the verification code.',
  msgEnterPhoneAgain: 'Please enter your phone number again.',
  msgPasswordIncorrect: 'Password is incorrect.',
  msgSecondFactorAdminOnly:
    'Your second factor can only be changed by an administrator for this account.',
  msgCodeExpiredEnterPhone:
    'Your code expired. Please enter your phone number again.',
  msgInvalidCodeAttempts: 'Invalid code. {0} attempt(s) remaining.',
  msgSmsTurnedOff: 'Text message verification has been turned off.',
  msgPasswordRequiredDisable2fa:
    'Password is required to disable two-factor authentication.',
  msgTwoFactorDisabled: 'Two-factor authentication has been disabled.',
  msgExportFailed: 'Failed to export data. Please try again.',
  msgPasswordRequiredDelete: 'Password is required to delete your account.',
  msgDeletionRequested:
    'Account deletion requested. Your account will be permanently deleted after {0} days unless cancelled.',
  msgDeletionRequestFailed: 'Failed to request account deletion.',
  msgPasswordRequiredCancelDeletion:
    'Password is required to cancel account deletion.',
  msgDeletionCancelled:
    'Account deletion has been cancelled. Your account is safe.',
  msgDeletionCancelFailed: 'Failed to cancel account deletion.',
  msgDeletionAlreadyPending: 'Account deletion is already pending',
  msgDeletionProcessing: 'Account deletion is currently being processed',
  msgNoPendingDeletion: 'No pending deletion found for this user',
  msgPasswordlessLinkSent:
    'If an account matches what you entered, we emailed it a sign-in link. Open the link to continue.',
  msgPasswordlessCodeSent:
    'If an account matches what you entered, we emailed it a sign-in code. Enter the code below.',
  msgPasswordlessUnavailable: 'This sign-in method is not available.',
  msgEnterEmailOrUsername: 'Enter your email address or username.',
  pageTitleFinishSignIn: 'Finish signing in',
  pageTitleSessions: 'Signed-in devices',
  pageTitleApplications: 'Applications',
  pageTitleChangeEmail: 'Change email address',
  pageTitleLinkedAccounts: 'Linked accounts',
  msgSessionSignedOut: 'The session has been signed out.',
  msgLogoutReturnFailed:
    'Could not return to the application after signing out.',
  msgOtherSessionsSignedOut: 'You have been signed out of every other session.',
  msgSessionNotFound: 'That session was not found. It may have ended already.',
  msgApplicationRevoked: 'Access for {0} has been revoked.',
  msgApplicationNotFound: 'That application was not found.',
  msgEmailChangeSent:
    'We sent a confirmation link to {0}. Your email address changes when you open it.',
  msgEmailChangeInvalid: 'Enter a valid email address.',
  msgEmailChangeSame: 'That is already your email address.',
  msgEmailChangeDomain: 'Only addresses in these domains can be used: {0}',
  msgEmailChangeFederated:
    "Your email address comes from your organization's directory and cannot be changed here.",
  msgEmailChangeAdminOnly:
    'Your email address can only be changed by an administrator for this account.',
  msgEmailChangeUnavailable:
    'Email cannot be sent right now, so your email address cannot be changed. Please try again later.',
  msgEmailChangeLinkInvalid:
    'This email change link is invalid or has expired.',
  msgEmailChangeTaken: 'This email address is already used by another account.',
  msgEmailChanged: 'Your email address has been changed to {0}.',
  msgAccountUnlinked: '{0} has been unlinked from your account.',
  msgLinkedAccountNotFound: 'That linked account was not found.',
  msgCannotUnlinkLast:
    'This account is your only way to sign in, so it cannot be unlinked.',
  pageTitleMyApplications: 'My applications',
  msgAccountLinked: '{0} has been linked to your account.',
  msgAccountAlreadyLinked: '{0} is already linked to your account.',
  msgAccountLinkOtherBrowser:
    'The account could not be linked: start again from this browser, and finish within ten minutes.',
  msgAccountLinkSessionEnded:
    'Your session ended before the account was linked. Sign in and try again.',
  msgAccountLinkedElsewhere:
    'That {0} account is already linked to another user.',
  msgProviderAlreadyLinked:
    'Your account is already linked to a different {0} account. Unlink it first.',
  msgIdentityProviderUnavailable: 'That identity provider is not available.',
  pageTitleOrganizationAdmin: 'Manage organizations',
  pageTitleOrganizationSso: 'Organization single sign-on',
  msgOrgAdminNotFound:
    'That organization was not found, or you cannot manage it.',
  msgOrgReauthRequired:
    'Sign in again to confirm this change to your organization, then make the change again.',
  msgOrgSettingsSaved: 'The organization settings were saved.',
  msgOrgFieldTooLong: 'A field is too long.',
  msgOrgInvalidLogoUrl: 'The logo must be an https address.',
  msgOrgInvalidColor: 'The color must be a hex color such as #2563eb.',
  msgOrgMfaRequired: 'Members now have to sign in with a second factor.',
  msgOrgMfaNotRequired: 'This organization no longer requires a second factor.',
  msgOrgMemberNotFound: 'That member was not found.',
  msgOrgRoleForbidden:
    'Only an owner can make someone an owner or change an owner.',
  msgOrgLastOwner: 'The organization must keep at least one owner.',
  msgOrgRoleChanged: 'The role of {0} was changed.',
  msgOrgMemberRemoved: '{0} was removed from the organization.',
  msgOrgAlreadyMember: '{0} is already a member.',
  msgOrgTooManyInvitations:
    'There are too many pending invitations. Revoke some first.',
  msgOrgInvitationEmailFailed:
    'The invitation could not be emailed. Please try again later.',
  msgOrgInvitationSent: 'An invitation was sent to {0}.',
  msgOrgInvitationRevoked: 'The invitation was revoked.',
  msgOrgInvitationNotFound: 'That invitation was not found.',
  msgOrgInvalidDomain: 'Enter a valid domain name, such as example.com.',
  msgOrgTooManyDomains: 'This organization cannot verify more domains.',
  msgOrgDomainTaken: 'Another organization has already verified this domain.',
  msgOrgDomainNotVerified:
    'The DNS record was not found. Publish it, wait for DNS to update, and try again.',
  msgOrgDomainVerified: 'The domain {0} is verified.',
  msgOrgDomainRemoved: 'The domain {0} was removed.',
  msgOrgSsoSaved:
    'The single sign-on connection was saved. Test it before you rely on it.',
  msgOrgSsoClientRequired: 'Enter the client ID and the client secret.',
  msgOrgSsoDiscoveryInvalid:
    'The OpenID Connect address or its configuration is not valid (https is required).',
  msgOrgSsoDiscoveryFailed:
    'The OpenID Connect configuration could not be read from that address.',
  msgOrgSsoIssuerMismatch:
    'The issuer in the OpenID Connect configuration does not match its address.',
  msgOrgSsoUrlNotPublic:
    'The identity provider must be reachable at a public https address.',
  msgOrgSsoMetadataFailed:
    'The SAML metadata could not be read, or it is not valid.',
  msgOrgSsoAliasTaken:
    'This realm already has an identity provider with the name this organization needs. Ask your administrator.',
  msgOrgSsoNotConfigured: 'Single sign-on is not set up yet.',
  msgOrgSsoTestPassed:
    'The connection works: the identity provider configuration and keys were read.',
  msgOrgSsoTestChanged:
    'The identity provider configuration has changed since it was saved. Save the connection again.',
  msgOrgSsoTestKeysFailed:
    'The signing keys of the identity provider could not be read.',
  msgOrgSsoTestCertExpired:
    'A signing certificate of the identity provider has expired.',
  msgOrgSsoEnabled: 'Single sign-on is on.',
  msgOrgSsoDisabled: 'Single sign-on is off.',
  msgOrgSsoDeleted: 'The single sign-on connection was deleted.',
  msgOrgSsoRedirectOn:
    'Sign-ins with an address in your verified domains now go to your identity provider.',
  msgOrgSsoRedirectOff:
    'Sign-ins with an address in your verified domains are no longer sent to your identity provider.',
} as const;

export type ServerMessageKey = keyof typeof SERVER_MESSAGES;
export type ServerMessageArg = string | number;

/** A message bundle: message key to text, in one language. */
type Messages = Readonly<Record<string, string>>;

/** Replaces `{0}`, `{1}`, ... with the arguments, as the `msgArgs` helper does. */
export function formatMessage(
  template: string,
  args: readonly ServerMessageArg[],
): string {
  return template.replace(/\{(\d+)\}/g, (whole, index: string) => {
    const arg = args[Number(index)];
    return arg === undefined ? whole : String(arg);
  });
}

/**
 * The English text of a server message, with its arguments filled in. The
 * page it ends up on shows it in the page's language.
 */
export function serverText(
  key: ServerMessageKey,
  ...args: ServerMessageArg[]
): string {
  return formatMessage(SERVER_MESSAGES[key], args);
}

/** A message whose arguments are messages too, resolved when the page renders. */
export interface ThemeMessage {
  readonly themeMessageKey: ServerMessageKey;
  readonly args: readonly ThemeMessageArg[];
}
/** An argument: plain text, a message, or a list of messages. */
export type ThemeMessageArg =
  ServerMessageArg | ThemeMessage | readonly ThemeMessage[];

export function themeMessage(
  key: ServerMessageKey,
  ...args: ThemeMessageArg[]
): ThemeMessage {
  return { themeMessageKey: key, args };
}

export function isThemeMessage(value: unknown): value is ThemeMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { themeMessageKey?: unknown }).themeMessageKey ===
      'string' &&
    Object.prototype.hasOwnProperty.call(
      SERVER_MESSAGES,
      (value as ThemeMessage).themeMessageKey,
    )
  );
}

/** How a language separates list items and joined sentences. */
const LIST_SEPARATORS: Readonly<Record<string, string>> = {
  ar: '، ',
  ja: '、',
  zh: '、',
};
const SENTENCE_SEPARATORS: Readonly<Record<string, string>> = {
  ja: '。',
  zh: '。',
};

function textOf(key: ServerMessageKey, messages: Messages): string {
  const text = messages[key];
  return typeof text === 'string' ? text : SERVER_MESSAGES[key];
}

/** A message in the language of `messages` (English where it has no text). */
export function resolveThemeMessage(
  message: ThemeMessage,
  messages: Messages,
  locale: string,
): string {
  const args = message.args.map((arg): ServerMessageArg => {
    if (isThemeMessage(arg)) return resolveThemeMessage(arg, messages, locale);
    if (Array.isArray(arg)) {
      return (arg as readonly ThemeMessage[])
        .map((item) => resolveThemeMessage(item, messages, locale))
        .join(LIST_SEPARATORS[locale] ?? ', ');
    }
    return arg as ServerMessageArg;
  });
  return formatMessage(textOf(message.themeMessageKey, messages), args);
}

// English text -> key, for messages without arguments, and a pattern per
// message with arguments (each `{n}` matches any text).
const BY_TEXT = new Map<string, ServerMessageKey>();
// The authorization endpoint can receive protocol errors before it has
// a trusted callback. Show the hosted request error in the page language.
for (const text of [
  'Client not found',
  'Invalid redirect_uri',
  'client_id and redirect_uri are required',
]) {
  BY_TEXT.set(text, 'msgRequestNotProcessed');
}
// Logout redirects now carry a key. Links from older versions can still carry
// the original protocol errors.
for (const text of [
  'msgLogoutReturnFailed',
  'Invalid logout request',
  'id_token_hint is required when post_logout_redirect_uri is specified',
  'id_token_hint or client_id is required when post_logout_redirect_uri is specified',
  'post_logout_redirect_uri is not valid for this client',
]) {
  BY_TEXT.set(text, 'msgLogoutReturnFailed');
}
const PATTERNS: { key: ServerMessageKey; regex: RegExp; order: number[] }[] =
  [];
for (const key of Object.keys(SERVER_MESSAGES) as ServerMessageKey[]) {
  const english: string = SERVER_MESSAGES[key];
  if (!/\{\d+\}/.test(english)) {
    BY_TEXT.set(english, key);
    continue;
  }
  const order: number[] = [];
  const source = english
    .split(/(\{\d+\})/)
    .map((part) => {
      const placeholder = /^\{(\d+)\}$/.exec(part);
      if (placeholder) {
        order.push(Number(placeholder[1]));
        return '([\\s\\S]+?)';
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  PATTERNS.push({ key, regex: new RegExp(`^${source}$`), order });
}

function localizeOne(text: string, messages: Messages): string | null {
  const key = BY_TEXT.get(text);
  if (key) return textOf(key, messages);
  for (const { key: patternKey, regex, order } of PATTERNS) {
    const match = regex.exec(text);
    if (!match) continue;
    const args: string[] = [];
    order.forEach((index, i) => {
      args[index] = match[i + 1] ?? '';
    });
    return formatMessage(textOf(patternKey, messages), args);
  }
  return null;
}

/**
 * The text in the language of `messages` when it is a server message (or
 * several, joined with ". " as the password policy's errors are); anything
 * else unchanged.
 */
export function localizeServerText(
  text: string,
  messages: Messages,
  locale: string,
): string {
  const whole = localizeOne(text, messages);
  if (whole !== null) return whole;
  if (text.includes('. ')) {
    const parts = text.split('. ').map((part) => localizeOne(part, messages));
    if (parts.every((part): part is string => part !== null)) {
      return parts.join(SENTENCE_SEPARATORS[locale] ?? '. ');
    }
  }
  return text;
}

/** Page fields that show server text (titles, errors, notices, hints). */
export const LOCALIZED_FIELDS: ReadonlySet<string> = new Set([
  'pageTitle',
  'errorTitle',
  'errorMessage',
  'error',
  'info',
  'success',
  'message',
  'passwordHint',
  'policyHints',
  'scopes',
]);

/**
 * Puts the server text of a page's data into the page's language, in place:
 * every `ThemeMessage`, and every known server text in a display field
 * (`LOCALIZED_FIELDS`, strings or lists of strings).
 */
export function localizeThemeData(
  data: Record<string, unknown>,
  messages: Messages,
  locale: string,
): void {
  const localize = (field: string, value: unknown): unknown => {
    if (isThemeMessage(value)) {
      return resolveThemeMessage(value, messages, locale);
    }
    if (typeof value === 'string' && LOCALIZED_FIELDS.has(field)) {
      return localizeServerText(value, messages, locale);
    }
    return value;
  };
  for (const [field, value] of Object.entries(data)) {
    data[field] = Array.isArray(value)
      ? value.map((item: unknown) => localize(field, item))
      : localize(field, value);
  }
}
