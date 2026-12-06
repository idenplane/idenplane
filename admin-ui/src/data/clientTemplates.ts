import type { TranslationKey } from '../i18n';

type ClientsKey = TranslationKey<'clients'>;

export type ClientTemplateCategory = 'DevOps' | 'Productivity' | 'Infrastructure' | 'Media' | 'Communication';

/** The translation key (namespace `clients`) of each category's label. */
export const TEMPLATE_CATEGORY_LABELS: Record<ClientTemplateCategory, ClientsKey> = {
  DevOps: 'templates.categories.devOps',
  Productivity: 'templates.categories.productivity',
  Infrastructure: 'templates.categories.infrastructure',
  Media: 'templates.categories.media',
  Communication: 'templates.categories.communication',
};

export interface ClientTemplate {
  id: string;
  /** The application's product name (not translated). */
  name: string;
  category: ClientTemplateCategory;
  /** Translation key (namespace `clients`) of the short description. */
  descriptionKey: ClientsKey;
  /** Redirect URI pattern with a {baseUrl} placeholder for the target app's own URL. */
  redirectUriPattern: string;
  clientType: 'CONFIDENTIAL' | 'PUBLIC';
  grantTypes: string[];
  /** Translation keys (namespace `clients`) of the short, numbered setup steps on the target application's side. */
  setupInstructionKeys: ClientsKey[];
}

/**
 * A starter catalog of pre-configured OIDC client templates for popular
 * self-hosted applications. Redirect URI patterns and setup steps reflect
 * each application's generic/OpenID-Connect login mechanism as of the
 * versions commonly deployed today — always double-check against the
 * specific version you're running, since third-party apps change these
 * paths between releases.
 *
 * Contribute more templates by adding an entry here and its texts to
 * `src/i18n/locales/{en,ar}/clients.json` (`templates.<id>.*`) — see CONTRIBUTING.md.
 */
export const CLIENT_TEMPLATES: ClientTemplate[] = [
  {
    id: 'grafana',
    name: 'Grafana',
    category: 'DevOps',
    descriptionKey: 'templates.grafana.description',
    redirectUriPattern: '{baseUrl}/login/generic_oauth',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.grafana.step1',
      'templates.grafana.step2',
      'templates.grafana.step3',
      'templates.grafana.step4',
    ],
  },
  {
    id: 'gitlab',
    name: 'GitLab (self-hosted)',
    category: 'DevOps',
    descriptionKey: 'templates.gitlab.description',
    redirectUriPattern: '{baseUrl}/users/auth/openid_connect/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.gitlab.step1',
      'templates.gitlab.step2',
      'templates.gitlab.step3',
      'templates.gitlab.step4',
    ],
  },
  {
    id: 'argocd',
    name: 'Argo CD',
    category: 'DevOps',
    descriptionKey: 'templates.argocd.description',
    redirectUriPattern: '{baseUrl}/auth/callback',
    clientType: 'PUBLIC',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.argocd.step1',
      'templates.argocd.step2',
      'templates.argocd.step3',
      'templates.argocd.step4',
    ],
  },
  {
    id: 'portainer',
    name: 'Portainer',
    category: 'Infrastructure',
    descriptionKey: 'templates.portainer.description',
    redirectUriPattern: '{baseUrl}',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.portainer.step1',
      'templates.portainer.step2',
      'templates.portainer.step3',
      'templates.portainer.step4',
    ],
  },
  {
    id: 'nextcloud',
    name: 'Nextcloud',
    category: 'Productivity',
    descriptionKey: 'templates.nextcloud.description',
    redirectUriPattern: '{baseUrl}/apps/user_oidc/code',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.nextcloud.step1',
      'templates.nextcloud.step2',
      'templates.nextcloud.step3',
    ],
  },
  {
    id: 'outline',
    name: 'Outline',
    category: 'Productivity',
    descriptionKey: 'templates.outline.description',
    redirectUriPattern: '{baseUrl}/auth/oidc.callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.outline.step1',
      'templates.outline.step2',
      'templates.outline.step3',
    ],
  },
  {
    id: 'mattermost',
    name: 'Mattermost',
    category: 'Productivity',
    descriptionKey: 'templates.mattermost.description',
    redirectUriPattern: '{baseUrl}/signup/openid/complete',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.mattermost.step1',
      'templates.mattermost.step2',
      'templates.mattermost.step3',
    ],
  },
  {
    id: 'pgadmin',
    name: 'pgAdmin',
    category: 'Infrastructure',
    descriptionKey: 'templates.pgadmin.description',
    redirectUriPattern: '{baseUrl}/oauth2/authorize',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.pgadmin.step1',
      'templates.pgadmin.step2',
      'templates.pgadmin.step3',
    ],
  },
  {
    id: 'jenkins',
    name: 'Jenkins',
    category: 'DevOps',
    descriptionKey: 'templates.jenkins.description',
    redirectUriPattern: '{baseUrl}/securityRealm/finishLogin',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.jenkins.step1',
      'templates.jenkins.step2',
      'templates.jenkins.step3',
      'templates.jenkins.step4',
    ],
  },
  {
    id: 'gitea',
    name: 'Gitea',
    category: 'DevOps',
    descriptionKey: 'templates.gitea.description',
    redirectUriPattern: '{baseUrl}/user/oauth2/idenplane/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.gitea.step1',
      'templates.gitea.step2',
      'templates.gitea.step3',
    ],
  },
  {
    id: 'forgejo',
    name: 'Forgejo',
    category: 'DevOps',
    descriptionKey: 'templates.forgejo.description',
    redirectUriPattern: '{baseUrl}/user/oauth2/idenplane/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.forgejo.step1',
      'templates.forgejo.step2',
      'templates.forgejo.step3',
    ],
  },
  {
    id: 'harbor',
    name: 'Harbor',
    category: 'Infrastructure',
    descriptionKey: 'templates.harbor.description',
    redirectUriPattern: '{baseUrl}/c/oidc/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.harbor.step1',
      'templates.harbor.step2',
      'templates.harbor.step3',
    ],
  },
  {
    id: 'rancher',
    name: 'Rancher',
    category: 'Infrastructure',
    descriptionKey: 'templates.rancher.description',
    redirectUriPattern: '{baseUrl}/verify-auth',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.rancher.step1',
      'templates.rancher.step2',
      'templates.rancher.step3',
    ],
  },
  {
    id: 'vault',
    name: 'HashiCorp Vault',
    category: 'Infrastructure',
    descriptionKey: 'templates.vault.description',
    redirectUriPattern: '{baseUrl}/ui/vault/auth/oidc/oidc/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.vault.step1',
      'templates.vault.step2',
      'templates.vault.step3',
      'templates.vault.step4',
    ],
  },
  {
    id: 'sonarqube',
    name: 'SonarQube',
    category: 'DevOps',
    descriptionKey: 'templates.sonarqube.description',
    redirectUriPattern: '{baseUrl}/oauth2/callback/oidc',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.sonarqube.step1',
      'templates.sonarqube.step2',
      'templates.sonarqube.step3',
    ],
  },
  {
    id: 'bookstack',
    name: 'BookStack',
    category: 'Productivity',
    descriptionKey: 'templates.bookstack.description',
    redirectUriPattern: '{baseUrl}/oidc/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.bookstack.step1',
      'templates.bookstack.step2',
      'templates.bookstack.step3',
    ],
  },
  {
    id: 'rocketchat',
    name: 'Rocket.Chat',
    category: 'Communication',
    descriptionKey: 'templates.rocketchat.description',
    redirectUriPattern: '{baseUrl}/_oauth/idenplane',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.rocketchat.step1',
      'templates.rocketchat.step2',
      'templates.rocketchat.step3',
    ],
  },
  {
    id: 'coder',
    name: 'Coder',
    category: 'DevOps',
    descriptionKey: 'templates.coder.description',
    redirectUriPattern: '{baseUrl}/api/v2/users/oidc/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.coder.step1',
      'templates.coder.step2',
      'templates.coder.step3',
    ],
  },
  {
    id: 'n8n',
    name: 'n8n',
    category: 'DevOps',
    descriptionKey: 'templates.n8n.description',
    redirectUriPattern: '{baseUrl}/rest/sso/oidc/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.n8n.step1',
      'templates.n8n.step2',
      'templates.n8n.step3',
    ],
  },
  {
    id: 'minio-console',
    name: 'MinIO Console',
    category: 'Infrastructure',
    descriptionKey: 'templates.minioConsole.description',
    redirectUriPattern: '{baseUrl}/oauth_callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.minioConsole.step1',
      'templates.minioConsole.step2',
      'templates.minioConsole.step3',
    ],
  },
  {
    id: 'zammad',
    name: 'Zammad',
    category: 'Productivity',
    descriptionKey: 'templates.zammad.description',
    redirectUriPattern: '{baseUrl}/auth/generic_oauth/callback',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.zammad.step1',
      'templates.zammad.step2',
      'templates.zammad.step3',
    ],
  },
  {
    id: 'immich',
    name: 'Immich',
    category: 'Media',
    descriptionKey: 'templates.immich.description',
    redirectUriPattern: '{baseUrl}/auth/login',
    clientType: 'PUBLIC',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.immich.step1',
      'templates.immich.step2',
      'templates.immich.step3',
    ],
  },
  {
    id: 'jellyfin',
    name: 'Jellyfin',
    category: 'Media',
    descriptionKey: 'templates.jellyfin.description',
    redirectUriPattern: '{baseUrl}/sso/OID/redirect/idenplane',
    clientType: 'CONFIDENTIAL',
    grantTypes: ['authorization_code', 'refresh_token'],
    setupInstructionKeys: [
      'templates.jellyfin.step1',
      'templates.jellyfin.step2',
      'templates.jellyfin.step3',
    ],
  },
];
