import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  mainSidebar: [
    {
      type: 'doc',
      id: 'intro',
      label: 'Introduction',
    },
    {
      type: 'doc',
      id: 'quickstart',
      label: 'Quickstart',
    },
    {
      type: 'category',
      label: 'Getting Started',
      items: [
        {
          type: 'doc',
          id: 'getting-started/installation',
          label: 'Installation',
        },
        {
          type: 'doc',
          id: 'getting-started/configuration',
          label: 'Configuration',
        },
        {
          type: 'doc',
          id: 'getting-started/admin-console',
          label: 'Admin Console',
        },
        {
          type: 'doc',
          id: 'getting-started/admin-roles',
          label: 'Admin Roles',
        },
      ],
    },
    {
      type: 'category',
      label: 'API Reference',
      link: {
        type: 'doc',
        id: 'api/index',
      },
      items: [
        {
          type: 'doc',
          id: 'api/authentication',
          label: 'Authentication',
        },
        {
          type: 'doc',
          id: 'api/oauth',
          label: 'OAuth',
        },
        {
          type: 'doc',
          id: 'api/users',
          label: 'Users',
        },
        {
          type: 'doc',
          id: 'api/clients',
          label: 'Clients',
        },
        {
          type: 'doc',
          id: 'api/realms',
          label: 'Realms',
        },
        {
          type: 'doc',
          id: 'api/usage',
          label: 'Instance Usage',
        },
      ],
    },
    {
      type: 'category',
      label: 'SDK Guides',
      items: [
        {
          type: 'doc',
          id: 'guides/sdks/javascript-sdk',
          label: 'JavaScript',
        },
        {
          type: 'doc',
          id: 'guides/sdks/express-sdk',
          label: 'Express.js',
        },
        {
          type: 'doc',
          id: 'guides/sdks/nestjs-sdk',
          label: 'NestJS',
        },
        {
          type: 'doc',
          id: 'guides/sdks/react-sdk',
          label: 'React',
        },
        {
          type: 'doc',
          id: 'guides/sdks/nextjs-sdk',
          label: 'Next.js',
        },
        {
          type: 'doc',
          id: 'guides/sdks/angular-sdk',
          label: 'Angular',
        },
        {
          type: 'doc',
          id: 'guides/sdks/vue-sdk',
          label: 'Vue',
        },
        {
          type: 'doc',
          id: 'guides/sdks/android-sdk',
          label: 'Android',
        },
        {
          type: 'doc',
          id: 'guides/sdks/ios-sdk',
          label: 'iOS',
        },
        {
          type: 'doc',
          id: 'guides/sdks/go-sdk',
          label: 'Go',
        },
        {
          type: 'doc',
          id: 'guides/sdks/java-sdk',
          label: 'Java',
        },
        {
          type: 'doc',
          id: 'guides/sdks/python-sdk',
          label: 'Python',
        },
        {
          type: 'doc',
          id: 'guides/sdks/python-django',
          label: 'Django',
        },
        {
          type: 'doc',
          id: 'guides/sdks/cli',
          label: 'CLI',
        },
      ],
    },
    {
      type: 'category',
      label: 'Guides',
      items: [
        {
          type: 'doc',
          id: 'guides/first-app',
          label: 'Your First Application',
        },
        {
          type: 'doc',
          id: 'guides/authentication',
          label: 'Authentication',
        },
        {
          type: 'doc',
          id: 'guides/oracle-apex',
          label: 'Oracle APEX',
        },
        {
          type: 'doc',
          id: 'guides/microsoft-entra-id',
          label: 'Microsoft Entra ID',
        },
        {
          type: 'doc',
          id: 'guides/saml-identity-providers',
          label: 'SAML Identity Providers',
        },
        {
          type: 'doc',
          id: 'guides/saml-applications',
          label: 'SAML Applications',
        },
        {
          type: 'doc',
          id: 'guides/identity-provider-mappers',
          label: 'Identity Provider Mappers',
        },
        {
          type: 'doc',
          id: 'guides/roles-and-groups-in-tokens',
          label: 'Roles and Groups in Tokens',
        },
        {
          type: 'doc',
          id: 'guides/organization-sso',
          label: 'Organization SSO',
        },
        {
          type: 'doc',
          id: 'guides/organization-admin-portal',
          label: 'Organization Admin Portal',
        },
        {
          type: 'doc',
          id: 'guides/passwordless',
          label: 'Passwordless Sign-in',
        },
        {
          type: 'doc',
          id: 'guides/authorization',
          label: 'Authorization',
        },
        {
          type: 'doc',
          id: 'guides/authorization-decisions',
          label: 'Authorization Decisions',
        },
        {
          type: 'doc',
          id: 'guides/mfa',
          label: 'Multi-Factor Authentication',
        },
        {
          type: 'doc',
          id: 'guides/auth-flows',
          label: 'Custom Auth Flows',
        },
        {
          type: 'doc',
          id: 'guides/forward-auth',
          label: 'Reverse Proxy / Forward Auth',
        },
        {
          type: 'doc',
          id: 'guides/mtls-client-auth',
          label: 'mTLS Client Authentication',
        },
        {
          type: 'doc',
          id: 'guides/dpop',
          label: 'DPoP Sender-Constrained Tokens',
        },
        {
          type: 'doc',
          id: 'guides/nhi-credentials',
          label: 'NHI Credentials',
        },
        {
          type: 'doc',
          id: 'guides/private-key-jwt',
          label: 'private_key_jwt Client Authentication',
        },
        {
          type: 'doc',
          id: 'guides/pushed-authorization-requests',
          label: 'Pushed Authorization Requests',
        },
        {
          type: 'doc',
          id: 'guides/fapi-2',
          label: 'FAPI 2.0 Settings',
        },
        {
          type: 'doc',
          id: 'guides/protecting-an-api',
          label: 'Protecting an API',
        },
        {
          type: 'doc',
          id: 'guides/service-account-api-keys',
          label: 'Service Account API Keys',
        },
        {
          type: 'doc',
          id: 'guides/token-exchange',
          label: 'Token Exchange',
        },
        {
          type: 'doc',
          id: 'guides/dynamic-client-registration',
          label: 'Dynamic Client Registration',
        },
        {
          type: 'doc',
          id: 'guides/remote-mcp',
          label: 'Remote MCP',
        },
        {
          type: 'doc',
          id: 'guides/registration-captcha',
          label: 'Self-Registration and CAPTCHA',
        },
        {
          type: 'doc',
          id: 'guides/custom-themes',
          label: 'Custom Themes',
        },
        {
          type: 'doc',
          id: 'guides/plugins',
          label: 'Plugins',
        },
        {
          type: 'doc',
          id: 'guides/webhooks',
          label: 'Webhooks',
        },
        {
          type: 'doc',
          id: 'guides/key-rotation',
          label: 'Signing Key Rotation',
        },
        {
          type: 'doc',
          id: 'guides/audit-trail',
          label: 'Tamper-Evident Audit Trail',
        },
        {
          type: 'doc',
          id: 'guides/account-console',
          label: 'Account Console',
        },
        {
          type: 'doc',
          id: 'guides/organizations',
          label: 'Organizations',
        },
        {
          type: 'doc',
          id: 'guides/scim',
          label: 'SCIM 2.0 Provisioning',
        },
      ],
    },
    {
      type: 'category',
      label: 'Configuration',
      items: [
        {
          type: 'doc',
          id: 'configuration/environment-variables',
          label: 'Environment Variables',
        },
        {
          type: 'doc',
          id: 'configuration/options',
          label: 'Configuration Options',
        },
      ],
    },
    {
      type: 'category',
      label: 'Security',
      items: [
        {
          type: 'doc',
          id: 'security/secure-defaults',
          label: 'Secure Defaults',
        },
        {
          type: 'doc',
          id: 'security/admin-mfa',
          label: 'Admin Console MFA',
        },
        {
          type: 'doc',
          id: 'security/scoped-admin-api-keys',
          label: 'Scoped Admin API Keys',
        },
        {
          type: 'doc',
          id: 'security/threat-model',
          label: 'Threat Model',
        },
        {
          type: 'doc',
          id: 'security/asvs-assessment',
          label: 'OWASP ASVS Assessment',
        },
        {
          type: 'doc',
          id: 'security/verify-releases',
          label: 'Verifying Releases',
        },
        {
          type: 'doc',
          id: 'security/acknowledgments',
          label: 'Acknowledgments',
        },
        {
          type: 'doc',
          id: 'security/security-txt',
          label: 'security.txt',
        },
      ],
    },
    {
      type: 'category',
      label: 'Deployment',
      items: [
        {
          type: 'doc',
          id: 'deployment/docker',
          label: 'Docker',
        },
        {
          type: 'doc',
          id: 'deployment/kubernetes',
          label: 'Kubernetes',
        },
        {
          type: 'doc',
          id: 'deployment/bare-metal',
          label: 'Bare Metal',
        },
        {
          type: 'doc',
          id: 'deployment/unattended-bootstrap',
          label: 'Unattended Bootstrap',
        },
        {
          type: 'doc',
          id: 'deployment/production',
          label: 'Production Checklist',
        },
        {
          type: 'doc',
          id: 'deployment/secrets-encryption-keys',
          label: 'Secrets Encryption Keys',
        },
        {
          type: 'doc',
          id: 'deployment/observability',
          label: 'Observability',
        },
        {
          type: 'doc',
          id: 'deployment/upgrading',
          label: 'Upgrading',
        },
      ],
    },
    {
      type: 'category',
      label: 'Operations Runbooks',
      items: [
        {
          type: 'doc',
          id: 'operations/upgrade-and-rollback',
          label: 'Upgrade and Rollback',
        },
        {
          type: 'doc',
          id: 'operations/backup-and-restore',
          label: 'Backup and Restore',
        },
        {
          type: 'doc',
          id: 'operations/incident-response',
          label: 'Incident Response',
        },
      ],
    },
    {
      type: 'category',
      label: 'Migration',
      items: [
        {
          type: 'doc',
          id: 'migration/keycloak',
          label: 'From Keycloak',
        },
        {
          type: 'doc',
          id: 'migration/auth0',
          label: 'From Auth0',
        },
        {
          type: 'doc',
          id: 'migration/authentik',
          label: 'From Authentik',
        },
      ],
    },
    {
      type: 'category',
      label: 'Project',
      items: [
        {
          type: 'doc',
          id: 'project/versioning-and-support',
          label: 'Versioning and Support',
        },
      ],
    },
    {
      type: 'doc',
      id: 'benchmarks',
      label: 'Benchmark report (2026-11-09)',
    },
    {
      type: 'doc',
      id: 'troubleshooting',
      label: 'Troubleshooting & FAQ',
    },
    {
      type: 'category',
      label: 'Contributing',
      items: [
        {
          type: 'doc',
          id: 'contributing/development-setup',
          label: 'Development Setup',
        },
        {
          type: 'doc',
          id: 'contributing/architecture',
          label: 'Architecture Overview',
        },
        {
          type: 'doc',
          id: 'contributing/coding-standards',
          label: 'Coding Standards',
        },
        {
          type: 'doc',
          id: 'contributing/adrs',
          label: 'Architecture Decision Records',
        },
        {
          type: 'doc',
          id: 'contributing/releasing',
          label: 'Releasing',
        },
        {
          type: 'doc',
          id: 'contributing/maintainers',
          label: 'Maintaining Idenplane',
        },
      ],
    },
  ],
};

export default sidebars;
