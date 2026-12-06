# Arabic glossary for the admin console

Every Arabic string in `locales/ar/` follows this file. If a term you need is missing, add it here in the same change, with a short reason.

## Style

- Clear Modern Standard Arabic, as product interfaces use it: short and direct, no dialect, no literary turns. Prefer the verbal noun for buttons and menu items (`حفظ`, `إنشاء مستخدم`, `تسجيل الخروج`) and the imperative for instructions addressed to the admin (`أدخل اسم المستخدم`, `حاول مرة أخرى`).
- Address the admin in the masculine singular, as most Arabic software does (`دورك`, `أدخل`), without `يرجى` / `من فضلك` unless the English says "please" for a reason.
- Sentences end with Arabic punctuation: the Arabic comma `،`, the Arabic question mark `؟`, the Arabic semicolon `؛`. A full stop is `.`.
- **Digits are Latin (0–9)**, never Arabic-Indic (٠–٩): IDs, counts, ports, durations and log lines must match the English docs and what the admin types. The console formats numbers and dates with `ar-u-nu-latn` for the same reason (see `languages.ts`). Write numbers in strings as digits too: `خلال آخر 15 دقيقة`.
- Plurals: give all six forms (`_zero`, `_one`, `_two`, `_few`, `_many`, `_other`). Use the dual (`مستخدمان`, `ساعتان`), the plural for 3–10 (`3 مستخدمين`), the singular accusative for 11–99 (`11 مستخدمًا`) and the singular for 100+ (`100 مستخدم`). `zero` and `one`/`two` may spell the number out (`لا عناصر`, `عنصر واحد`, `عنصران`).
- Keep `{{placeholders}}` and `<tags>` exactly as in English; move them to where Arabic word order needs them.
- When a Latin word follows `و` ("and"), attach it without a space: `OAuth وSAML`, as for Arabic words.
- Arrows in text point the way Arabic reads: `←` for forward/next, `→` for back. (Icons are mirrored by the code, text arrows are not.)
- Quotation marks: `«…»` around a UI label or a value in a sentence is fine; for a code value prefer `<Ltr>` around `{{value}}` in the component.

## Stays in Latin script

These are never translated or transliterated, in any language:

- **Protocols and standards**: OAuth, OAuth 2.0, OpenID Connect, OIDC, SAML, SCIM, LDAP, Active Directory, Kerberos, JWT, JWS, JWE, JWKS, PKCE, DPoP, PAR, mTLS, WebAuthn, FIDO2, TOTP, HOTP, SMTP, HTTP(S), TLS, CORS, CSP.
- **Products and companies**: Idenplane, Keycloak, Auth0, Zitadel, Authentik, Google, GitHub, Microsoft, Azure AD / Entra ID, Okta, Twilio, Vonage, SendGrid, Mailgun, Resend, Postmark, Docker, Kubernetes.
- **Code-like values**: claim names (`sub`, `email_verified`), scopes (`openid`, `profile`), grant types, response types, URLs, redirect URIs, header names, JSON keys, environment variables, event types (`LOGIN_ERROR`), HTTP status codes, algorithms (`RS256`, `ES256`, `EdDSA`), file formats (JSON, YAML, CSV, PEM).
- **Role names**, which are identifiers: `super-admin`, `realm-admin`, `view-only`, and realm or client role names that admins create.
- **Abbreviations used as names**: API, SDK, URL, URI, IP, ID, SSO, MFA (also spelled out, see below), UTC, RAM.
- **Webhook**: no settled Arabic term; `Webhook` (plural `Webhooks`) is what Arabic-speaking developers use.

In a sentence, these keep their Latin form and the Arabic grammar goes around them: `مفتاح API`, `عنوان IP`, `مزوّدو SAML`, `جلسات OAuth وSSO`, `لدور super-admin فقط`.

## Terms

| English                             | Arabic                  | Plural / notes                                                                                                                                                                       |
| ----------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| realm                               | مجال                    | مجالات. Not `نطاق`, which is kept for _scope_. "Current realm" = المجال الحالي.                                                                                                      |
| client (OAuth/SAML application)     | عميل                    | عملاء. "Client ID" = معرّف العميل; "client secret" = سرّ العميل.                                                                                                                       |
| client scope                        | نطاق العميل             | نطاقات العملاء. _Scope_ on its own (OAuth) = نطاق / نطاقات.                                                                                                                          |
| application                         | تطبيق                   | تطبيقات. For the thing a user signs in to; _client_ is its registration.                                                                                                             |
| user                                | مستخدم                  | مستخدمون (nominative), مستخدمين (otherwise).                                                                                                                                         |
| group                               | مجموعة                  | مجموعات.                                                                                                                                                                             |
| role                                | دور                     | أدوار. "Realm role" = دور المجال; "client role" = دور العميل; "composite role" = دور مركّب.                                                                                           |
| permission                          | صلاحية                  | صلاحيات.                                                                                                                                                                             |
| identity provider                   | مزوّد الهوية             | مزوّدو الهوية. A social login button is still "مزوّد الهوية".                                                                                                                          |
| user federation                     | اتحاد المستخدمين        | A federation _provider_ (an LDAP server) = مزوّد الاتحاد.                                                                                                                             |
| session                             | جلسة                    | جلسات. "Active sessions" = الجلسات النشطة; "revoke" = إبطال.                                                                                                                         |
| token                               | رمز                     | رموز. Always qualified when it can be confused with a code: رمز الوصول (access token), رمز التحديث (refresh token), رمز المعرّف (ID token), رمز الوصول الأولي (initial access token). |
| code (one-time, authorizer)         | رمز                     | رمز التحقق (verification code), رمز التفويض (authorization code), رمز الاسترداد (recovery code).                                                                                     |
| consent                             | موافقة                  | موافقات. Not used for _approval_.                                                                                                                                                    |
| approval                            | اعتماد                  | "Registration approvals" = اعتماد التسجيلات; "approve" = اعتماد; "reject" = رفض.                                                                                                     |
| organization                        | مؤسسة                   | مؤسسات.                                                                                                                                                                              |
| service account                     | حساب خدمة               | حسابات الخدمة.                                                                                                                                                                       |
| non-human identity                  | هوية غير بشرية          | الهويات غير البشرية.                                                                                                                                                                 |
| authentication                      | المصادقة                | "Authenticate" = مصادقة / التحقق من الهوية.                                                                                                                                          |
| authorization                       | التفويض                 | Policies = سياسات التفويض.                                                                                                                                                           |
| authentication flow                 | مسار المصادقة           | مسارات المصادقة. A _step_ of a flow = خطوة.                                                                                                                                          |
| MFA / multi-factor authentication   | المصادقة متعددة العوامل | Short form in tight places: MFA. "Second factor" = العامل الثاني; "two-factor" (header link) = التحقق بخطوتين.                                                                       |
| authenticator app                   | تطبيق المصادقة          | "Authenticator code" = رمز تطبيق المصادقة.                                                                                                                                           |
| passkey                             | مفتاح مرور              | مفاتيح المرور (the term Apple, Google and Microsoft use in Arabic).                                                                                                                  |
| password                            | كلمة المرور             | كلمات المرور.                                                                                                                                                                        |
| credentials                         | بيانات الاعتماد         |                                                                                                                                                                                      |
| sign in / log in                    | تسجيل الدخول            | Button: تسجيل الدخول. Imperative: سجّل الدخول.                                                                                                                                        |
| sign out / log out                  | تسجيل الخروج            |                                                                                                                                                                                      |
| sign up / registration              | التسجيل                 | "Registration settings" = إعدادات التسجيل; "registration fields" = حقول التسجيل.                                                                                                     |
| webhook                             | Webhook                 | Webhooks. See above.                                                                                                                                                                 |
| event                               | حدث                     | أحداث. "Admin events" = أحداث الإدارة; "login events" = أحداث تسجيل الدخول.                                                                                                          |
| theme                               | سمة                     | سمات. "Theme builder" = مصمّم السمات.                                                                                                                                                 |
| attribute                           | خاصية                   | خصائص. "Custom attributes" = الخصائص المخصصة. Not `سمة` (theme).                                                                                                                     |
| plugin                              | إضافة                   | إضافات.                                                                                                                                                                              |
| tenant                              | مستأجر                  | مستأجرون.                                                                                                                                                                            |
| admin                               | مسؤول                   | مسؤولون. "Admin console" = لوحة الإدارة; "admin account" = حساب مسؤول; "admin role" = دور إداري.                                                                                     |
| super-admin, realm-admin, view-only | (unchanged)             | Role names stay in Latin script.                                                                                                                                                     |
| API key                             | مفتاح API               | مفاتيح API. "Admin API key" = مفتاح API للإدارة.                                                                                                                                     |
| secret                              | سرّ                      | أسرار. A hidden value in a form = قيمة مخفية.                                                                                                                                        |
| key (signing, encryption)           | مفتاح                   | مفاتيح. "Signing key" = مفتاح التوقيع; "rotate" = تدوير.                                                                                                                             |
| certificate                         | شهادة                   | شهادات.                                                                                                                                                                              |
| claim                               | مطالبة                  | مطالبات. The claim _name_ stays Latin: المطالبة `email`.                                                                                                                             |
| mapper                              | مُعيِّن                    | مُعيِّنات. "Protocol mapper" = مُعيِّن البروتوكول.                                                                                                                                         |
| redirect URI                        | عنوان إعادة التوجيه     | عناوين إعادة التوجيه (keep "URI" out unless needed: عنوان URI لإعادة التوجيه).                                                                                                       |
| proxy application                   | تطبيق وكيل              | تطبيقات الوكيل.                                                                                                                                                                      |
| risk                                | مخاطر                   | "Risk policies" = سياسات المخاطر; "risk score" = درجة المخاطر.                                                                                                                       |
| migration                           | ترحيل                   | "Migration wizard" = معالج الترحيل.                                                                                                                                                  |
| upgrade                             | ترقية                   |                                                                                                                                                                                      |
| dashboard                           | لوحة المعلومات          |                                                                                                                                                                                      |
| overview                            | نظرة عامة               |                                                                                                                                                                                      |
| settings                            | الإعدادات               |                                                                                                                                                                                      |
| enabled / disabled                  | مفعّل / معطّل             | Verbs: تفعيل / تعطيل.                                                                                                                                                                |
| lockout (brute force)               | قفل                     | "Locked out accounts" = الحسابات المقفلة; "brute-force protection" = الحماية من هجمات التخمين.                                                                                       |
| block / unblock (IP)                | حظر / إلغاء الحظر       |                                                                                                                                                                                      |
| import / export                     | استيراد / تصدير         |                                                                                                                                                                                      |
| domain (DNS, email)                 | النطاق                  | Context makes it clear; "email domain" = نطاق البريد الإلكتروني.                                                                                                                     |
| email                               | البريد الإلكتروني       | The address itself stays LTR (`<Ltr>`).                                                                                                                                              |

## Why these choices

- **مجال for realm, نطاق for scope.** Both words can mean "domain". OAuth scopes are `نطاقات` in the Arabic documentation of the large identity providers, so realm takes the other word to keep "client scopes" (`نطاقات العملاء`) and "realms" (`المجالات`) apart on the same screen.
- **رمز for token, qualified.** `رمز مميز` is a literal calque that reads oddly; `رمز` with its kind (`رمز الوصول`, `رمز التحديث`) is what Arabic OAuth documentation uses, and the qualifier separates it from one-time codes.
- **موافقة vs اعتماد.** The console has both _consent_ (a user agrees to share data) and _approval_ (an admin approves a sign-up). One Arabic word for both would make "consent statistics" and "registration approvals" look related.
- **سمة vs خاصية.** `سمة` is the usual word for a visual theme (Android, Windows); attributes take `خاصية` so "custom attributes" and "theme builder" do not collide.
- **Latin digits** keep values identical to the English docs, the API, the logs and what the admin types or pastes.
