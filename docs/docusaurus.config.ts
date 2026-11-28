import { themes as prismThemes } from 'prism-react-renderer';
import type { Config } from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

// Idenplane brand colors from themes/idenplane/theme.json
const idenplaneColors = {
  primaryColor: '#2563eb',
  backgroundColor: '#f0f2f5',
};

const config: Config = {
  title: 'Idenplane',
  tagline: 'Open-source authentication made simple',
  favicon: 'img/icon.svg',

  // Published by .github/workflows/docs-pages.yml (GitHub Pages) from main,
  // so the site always describes the latest release.
  url: 'https://docs.idenplane.com',
  baseUrl: '/',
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
        alt: 'Idenplane Logo',
        src: 'img/logo.svg',
        srcDark: 'img/logo.svg',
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
          href: 'https://github.com/idenplane/idenplane',
          label: 'GitHub',
          position: 'right',
        },
        {
          href: 'https://discord.gg/idenplane',
          label: 'Discord',
          position: 'right',
        },
      ],
    },

    footer: {
      style: 'dark',
      links: [
        {
          title: 'Docs',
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
          title: 'SDKs',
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
              label: 'Discord',
              href: 'https://discord.gg/idenplane',
            },
            {
              label: 'Twitter',
              href: 'https://twitter.com/idenplane',
            },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} Idenplane. Built with Docusaurus.`,
    },

    prism: {
      theme: prismThemes.oneLight,
      darkTheme: prismThemes.oneDark,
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
      backgroundColor: idenplaneColors.primaryColor,
      textColor: '#ffffff',
      isCloseable: true,
    },
  } satisfies Config['themeConfig'],
};

export default config;