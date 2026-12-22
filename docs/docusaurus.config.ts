import { themes as prismThemes } from 'prism-react-renderer';
import type { Config } from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import serverPackage from '../package.json';

const serverTag = `v${serverPackage.version}`;

// The marketing site's terminal palette stays dark in both modes.
const codeTheme = {
  ...prismThemes.oneDark,
  plain: {
    ...prismThemes.oneDark.plain,
    backgroundColor: 'var(--ifm-pre-background)',
    color: 'var(--ifm-pre-color)',
  },
  styles: prismThemes.oneDark.styles.map((rule) =>
    rule.types.includes('comment')
      ? { ...rule, style: { ...rule.style, color: '#a0aec0' } }
      : rule,
  ),
};

const config: Config = {
  title: 'Idenplane',
  tagline: 'Open-Source Identity & Access Management',
  favicon: 'img/icon.svg',

  // Published by .github/workflows/docs-pages.yml (GitHub Pages) from main,
  // so the site always describes the latest release.
  url: 'https://docs.idenplane.com',
  baseUrl: '/',
  // GitHub Pages serves every page from a directory and redirects /page to
  // /page/. Emit the slashed form, so canonical links and the sitemap name the
  // URL that answers 200 and not one that redirects.
  trailingSlash: true,
  organizationName: 'idenplane',
  projectName: 'idenplane-docs',

  // Fail the build rather than warn. Warnings scrolled past unread for long
  // enough that 72 internal links pointed at a /docs/ prefix the site does not
  // use, and three "next steps" cards led to pages nobody had written.
  onBrokenLinks: 'throw',
  onBrokenMarkdownLinks: 'throw',
  onBrokenAnchors: 'throw',

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  markdown: {
    mermaid: true,
  },
  themes: ['@docusaurus/theme-mermaid'],

  presets: [
    [
      'classic',
      {
        docs: {
          sidebarPath: './sidebars.ts',
          editUrl: 'https://github.com/idenplane/idenplane/tree/dev/docs',
          routeBasePath: '/',
        },
        blog: false,
        sitemap: {},
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  plugins: [],

  themeConfig: {
    image: 'img/social-card.png',

    colorMode: {
      defaultMode: 'light',
      disableSwitch: false,
      respectPrefersColorScheme: true,
    },

    navbar: {
      title: 'Idenplane',
      logo: {
        alt: '',
        src: 'img/logo.svg',
        srcDark: 'img/logo-dark.svg',
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'mainSidebar',
          position: 'left',
          label: 'Documentation',
        },
        {
          to: '/api',
          label: 'API Reference',
          position: 'left',
        },
        {
          href: `https://github.com/idenplane/idenplane/releases/tag/${serverTag}`,
          label: `Docs for server ${serverTag}`,
          position: 'right',
        },
        {
          href: 'https://github.com/idenplane/idenplane',
          label: 'GitHub',
          position: 'right',
        },
      ],
    },

    footer: {
      style: 'dark',
      links: [
        {
          title: 'Documentation',
          items: [
            {
              label: 'Quickstart',
              to: '/quickstart',
            },
            {
              label: 'Installation',
              to: '/getting-started/installation',
            },
            {
              label: 'Configuration',
              to: '/getting-started/configuration',
            },
          ],
        },
        {
          title: 'SDK Guides',
          items: [
            {
              label: 'React',
              to: '/guides/sdks/react-sdk',
            },
            {
              label: 'Next.js',
              to: '/guides/sdks/nextjs-sdk',
            },
            {
              label: 'Vue',
              to: '/guides/sdks/vue-sdk',
            },
          ],
        },
        {
          title: 'Resources',
          items: [
            {
              label: 'API Reference',
              to: '/api',
            },
            {
              label: 'Deployment',
              to: '/deployment/docker',
            },
            {
              label: 'Migration',
              to: '/migration/keycloak',
            },
          ],
        },
        {
          title: 'Community',
          items: [
            {
              label: 'GitHub',
              href: 'https://github.com/idenplane/idenplane',
            },
            {
              label: 'X',
              href: 'https://x.com/Idenplane',
            },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} Idenplane`,
    },

    prism: {
      theme: codeTheme,
      darkTheme: codeTheme,
      additionalLanguages: ['bash', 'yaml', 'json', 'typescript', 'javascript', 'kotlin', 'swift'],
    },

    docs: {
      sidebar: {
        hideable: true,
        autoCollapseCategories: true,
      },
    },

    announcementBar: {
      id: 'support_us',
      content: '⭐️ If you like Idenplane, give it a star on <a href="https://github.com/idenplane/idenplane" target="_blank" rel="noopener noreferrer">GitHub</a>!',
      backgroundColor: 'var(--idenplane-active-background)',
      textColor: 'var(--ifm-color-content)',
      isCloseable: true,
    },
  } satisfies Config['themeConfig'],
};

export default config;
