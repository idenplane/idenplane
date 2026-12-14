#!/bin/sh
set -eu

discovery_url=$1
post_logout_url=$2
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT

curl --fail --silent --show-error --location --retry 3 \
  https://github.com/nextcloud-releases/user_oidc/releases/download/v8.13.0/user_oidc-v8.13.0.tar.gz \
  --output "$archive"
printf '%s  %s\n' 6f13fa0477144a6812d8648626c64cee91807d1d0b60ca41424543086b9e2775 "$archive" | sha256sum --check
tar -xzf "$archive" -C custom_apps
php occ app:enable user_oidc
# Its welcome dialog covers the page for a new account and swallows clicks.
php occ app:disable firstrunwizard
# user_oidc 8.13.0 uses the server HTTP client for private destinations.
php occ config:system:set allow_local_remote_servers --type=boolean --value=true
php occ config:system:set user_oidc enrich_login_id_token_with_userinfo --type=boolean --value=true
php occ config:system:set default_language --value=en
php occ config:app:set user_oidc allow_insecure_http --type=boolean --value=1
php occ config:app:set user_oidc store_login_token --value=1
php occ user_oidc:provider Idenplane --clientid=nextcloud --clientsecret-env=INTEROP_CLIENT_SECRET \
  --discoveryuri="$discovery_url" --postlogouturi="$post_logout_url" --send-id-token-hint=1
php occ user_oidc:provider
