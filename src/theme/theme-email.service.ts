import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { readFileSync } from 'fs';
import Handlebars from 'handlebars';
import { ThemeService } from './theme.service.js';
import { ThemeTemplateService } from './theme-template.service.js';
import { ThemeMessageService } from './theme-message.service.js';
import { I18nService } from './i18n.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Who an email goes to, as far as its language goes: a user id, or the
 * user's saved locale when the caller already has it (`locale: null` = no
 * saved locale, so no lookup is needed).
 */
export type EmailRecipient =
  | { userId: string; locale?: undefined }
  | { email: string; locale?: undefined }
  | { locale: string | null };

/** The opening `<html>` tag of a full-document template. */
const HTML_TAG = /<html\b[^>]*>/i;

/**
 * Gives a rendered email its language and text direction.
 *
 * - A full document (the template has its own `<html>`): `lang` and
 *   `dir` are added to its `<html>` tag when the template does not set
 *   them; a template that sets them keeps its own. Nothing is wrapped
 *   around the document.
 * - A fragment (the bundled templates): wrapped in a `<div>` with `lang`,
 *   `dir` and an inline `direction`/`text-align` style, for mail clients
 *   that ignore the attributes.
 */
export function withLanguage(
  body: string,
  lang: string,
  isRtl: boolean,
): string {
  const dir = isRtl ? 'rtl' : 'ltr';
  const htmlTag = HTML_TAG.exec(body);
  if (htmlTag) {
    const tag = htmlTag[0];
    let attrs = '';
    if (!/\slang\s*=/i.test(tag)) attrs += ` lang="${lang}"`;
    if (!/\sdir\s*=/i.test(tag)) attrs += ` dir="${dir}"`;
    if (!attrs) return body;
    const updated = tag.replace(/^<html\b/i, (open) => open + attrs);
    return (
      body.slice(0, htmlTag.index) +
      updated +
      body.slice(htmlTag.index + tag.length)
    );
  }
  const style = isRtl
    ? 'direction:rtl;text-align:right'
    : 'direction:ltr;text-align:left';
  return `<div dir="${dir}" lang="${lang}" style="${style}">${body}</div>`;
}

@Injectable()
export class ThemeEmailService {
  private readonly logger = new Logger(ThemeEmailService.name);
  private compiledTemplates = new Map<string, HandlebarsTemplateDelegate>();
  private compiledSources = new Map<string, HandlebarsTemplateDelegate>();

  constructor(
    private readonly themeService: ThemeService,
    private readonly templateService: ThemeTemplateService,
    private readonly messageService: ThemeMessageService,
    @Optional() private readonly i18n: I18nService = new I18nService(),
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  /**
   * The language to write an email to a recipient in: their saved locale
   * when the realm accepts it, else the realm's default, else English.
   * Never throws; a failed lookup gives the realm's default.
   */
  async localeFor(
    realm: Realm,
    recipient?: EmailRecipient | null,
  ): Promise<string> {
    if (!recipient) return this.i18n.recipientLocale(realm);
    if ('locale' in recipient && recipient.locale !== undefined) {
      return this.i18n.recipientLocale(realm, recipient.locale);
    }
    let saved: string | null = null;
    if (this.prisma) {
      try {
        const user =
          'userId' in recipient
            ? await this.prisma.user.findUnique({
                where: { id: recipient.userId },
                select: { locale: true },
              })
            : 'email' in recipient
              ? await this.prisma.user.findFirst({
                  where: { realmId: realm.id, email: recipient.email },
                  select: { locale: true },
                })
              : null;
        saved = user?.locale ?? null;
      } catch (err) {
        this.logger.warn(
          `Could not read the recipient's locale: ${(err as Error).message}`,
        );
      }
    }
    return this.i18n.recipientLocale(realm, saved);
  }

  /**
   * Renders an email template with theme support.
   *
   * @param realm - The current realm
   * @param templateName - Email template name (e.g., "verify-email", "reset-password")
   * @param data - Template data (URLs, user info, etc.)
   * @param locale - The recipient's language (see `localeFor`); the realm's
   *                 default when omitted.
   * @returns Rendered HTML string with the language and text direction
   *          (see `withLanguage`).
   */
  renderEmail(
    realm: Realm,
    templateName: string,
    data: Record<string, any>,
    locale?: string,
  ): string {
    const lang = locale ?? this.i18n.recipientLocale(realm);
    const themeName = this.themeService.getRealmThemeName(realm, 'email');
    const templatePath = this.templateService.resolve(
      themeName,
      'email',
      templateName,
    );
    const messages = this.messageService.getMessages(themeName, 'email', lang);
    const colors = this.themeService.resolveColors(themeName, realm);
    const isRtl = this.i18n.isRtl(lang);

    const compiled = this.getCompiledTemplate(templatePath);

    const body = compiled({
      ...data,
      ...colors,
      _messages: messages,
      realmName: realm.name,
      realmDisplayName: realm.displayName ?? realm.name,
      locale: lang,
      isRtl,
      dir: isRtl ? 'rtl' : 'ltr',
    });
    return withLanguage(body, lang, isRtl);
  }

  /**
   * Renders a realm's own template source (a realm setting that replaces a
   * theme template, such as `magicLinkEmailTemplate`) with the same data,
   * colors, messages and language wrapper as `renderEmail`.
   */
  renderEmailSource(
    realm: Realm,
    source: string,
    data: Record<string, any>,
    locale?: string,
  ): string {
    const lang = locale ?? this.i18n.recipientLocale(realm);
    const themeName = this.themeService.getRealmThemeName(realm, 'email');
    const messages = this.messageService.getMessages(themeName, 'email', lang);
    const colors = this.themeService.resolveColors(themeName, realm);
    const isRtl = this.i18n.isRtl(lang);
    let compiled = this.compiledSources.get(source);
    if (!compiled) {
      this.registerHelpers();
      compiled = Handlebars.compile(source);
      // A realm's setting changes rarely; keep only a few of them.
      if (this.compiledSources.size >= 50) this.compiledSources.clear();
      this.compiledSources.set(source, compiled);
    }
    const body = compiled({
      ...data,
      ...colors,
      _messages: messages,
      realmName: realm.name,
      realmDisplayName: realm.displayName ?? realm.name,
      locale: lang,
      isRtl,
      dir: isRtl ? 'rtl' : 'ltr',
    });
    return withLanguage(body, lang, isRtl);
  }

  /**
   * Gets a message value for use as email subject, in the given language
   * (the realm's default when omitted). `{0}`, `{1}`… are replaced by `args`.
   */
  getSubject(
    realm: Realm,
    messageKey: string,
    locale?: string,
    args: Array<string | number> = [],
  ): string {
    const lang = locale ?? this.i18n.recipientLocale(realm);
    const themeName = this.themeService.getRealmThemeName(realm, 'email');
    const messages = this.messageService.getMessages(themeName, 'email', lang);
    let text = messages[messageKey] ?? messageKey;
    args.forEach((arg, i) => {
      text = text.replace(`{${i}}`, String(arg));
    });
    return text;
  }

  private getCompiledTemplate(
    templatePath: string,
  ): HandlebarsTemplateDelegate {
    let compiled = this.compiledTemplates.get(templatePath);
    if (!compiled) {
      const source = readFileSync(templatePath, 'utf-8');
      this.registerHelpers();
      compiled = Handlebars.compile(source);
      this.compiledTemplates.set(templatePath, compiled);
    }
    return compiled;
  }

  private helpersRegistered = false;

  /* eslint-disable @typescript-eslint/no-unsafe-assignment,@typescript-eslint/no-unsafe-member-access -- Handlebars helper types are inherently any */
  private registerHelpers(): void {
    if (this.helpersRegistered) return;
    Handlebars.registerHelper('msg', function (key: string, options: any) {
      const messages: Record<string, string> =
        options?.data?.root?._messages ?? {};
      return messages[key] ?? key;
    });
    Handlebars.registerHelper(
      'msgArgs',
      function (key: string, ...args: any[]) {
        const options = args.pop();
        const messages: Record<string, string> =
          options?.data?.root?._messages ?? {};
        let text = messages[key] ?? key;
        for (let i = 0; i < args.length; i++) {
          text = text.replace(`{${i}}`, String(args[i] ?? ''));
        }
        return text;
      },
    );
    this.helpersRegistered = true;
  }
  /* eslint-enable @typescript-eslint/no-unsafe-assignment,@typescript-eslint/no-unsafe-member-access */
}
