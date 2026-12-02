export interface Auth0User {
  user_id?: string;
  email?: string;
  email_verified?: boolean;
  username?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  blocked?: boolean;
  password_hash?: string;
  custom_password_hash?: {
    algorithm: string;
    hash: { value: string; encoding: string };
    salt?: { value: string; position: string };
  };
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
}

export interface Auth0Client {
  client_id: string;
  name?: string;
  client_secret?: string;
  app_type?: string;
  callbacks?: string[];
  allowed_origins?: string[];
  grant_types?: string[];
  token_endpoint_auth_method?: string;
  is_first_party?: boolean;
}

export interface Auth0Connection {
  id?: string;
  name: string;
  strategy: string;
  enabled_clients?: string[];
  options?: Record<string, unknown>;
}

export interface Auth0Role {
  name: string;
  description?: string;
  permissions?: Array<{
    permission_name: string;
    resource_server_identifier: string;
  }>;
}

/** An organization member (`GET /api/v2/organizations/{id}/members`). */
export interface Auth0OrganizationMember {
  user_id: string;
  email?: string;
  /** The member's organization roles, by name (or as `{ id, name }`). */
  roles?: Array<string | { id?: string; name?: string }>;
}

/** `GET /api/v2/organizations/{id}/enabled_connections` */
export interface Auth0OrganizationConnection {
  connection_id?: string;
  assign_membership_on_login?: boolean;
  show_as_button?: boolean;
  is_signup_enabled?: boolean;
  connection?: { name?: string; strategy?: string };
}

export interface Auth0Organization {
  id?: string;
  name: string;
  display_name?: string;
  branding?: { logo_url?: string; colors?: Record<string, string> };
  metadata?: Record<string, unknown>;
  members?: Auth0OrganizationMember[];
  enabled_connections?: Auth0OrganizationConnection[];
}

export interface Auth0Export {
  users?: Auth0User[];
  clients?: Auth0Client[];
  connections?: Auth0Connection[];
  roles?: Auth0Role[];
  organizations?: Auth0Organization[];
}
