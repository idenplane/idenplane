# node:25-alpine (and node:25-slim) breaks `prisma generate` under QEMU arm64
# emulation with a nonsensical "does not start with any known Prisma schema
# keyword" error — actually a JSON-parsing bug in Prisma's engine on that
# combination, unrelated to schema content. amd64 is unaffected; this only
# surfaced because docker-publish.yml's actual tag-generation bug (fixed
# separately) had been silently preventing this stage from ever running on a
# push to main. Tracked upstream: https://github.com/prisma/prisma/issues/29464.
# The image stays on Node 24 (the LTS every CI job tests with through
# actions/setup-node) rather than 25; move on once that issue is closed and a
# newer LTS is tested in CI.
#
# Every stage pins the same node:24-alpine3.24 index by digest, so a build is
# reproducible and a re-pushed tag cannot change what ships. Dependabot's
# docker ecosystem (.github/dependabot.yml) proposes the new digest as soon as
# the tag moves, which is how base-image security fixes arrive.
# Stage 1: Dependencies
FROM node:24-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: the root "postinstall" runs `prisma generate`, which needs
# prisma/schema.prisma + prisma.config.ts (not present in this deps-only stage).
# The Prisma client is generated explicitly in the build stage instead.
RUN npm ci --ignore-scripts

# Stage 1b: Admin UI dependencies
FROM node:24-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS admin-deps
WORKDIR /app/admin-ui
COPY admin-ui/package.json admin-ui/package-lock.json ./
RUN npm ci

# Stage 1c: MCP dependencies. Keep the sibling layout for the local package.
# Only the build tools are platform-specific.
FROM --platform=$BUILDPLATFORM node:24-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS mcp-deps
WORKDIR /app/packages/idenplane-http-internal
COPY packages/idenplane-http-internal/package*.json ./
RUN npm ci
WORKDIR /app/packages/idenplane-mcp
COPY packages/idenplane-mcp/package*.json ./
RUN npm ci

# tsup inlines http-internal. Keep the SDK, jose and the other runtime
# dependencies alongside the ESM package, separate from the server's modules.
FROM mcp-deps AS mcp-build
COPY packages/idenplane-http-internal ../idenplane-http-internal/
RUN npm --prefix ../idenplane-http-internal run build
COPY packages/idenplane-mcp ./
RUN npm run build \
    && npm prune --omit=dev --ignore-scripts \
    && find node_modules -type f \( -name '*.map' -o -name '*.d.ts' \) -delete

# Stage 2: Build
FROM node:24-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=admin-deps /app/admin-ui/node_modules ./admin-ui/node_modules
COPY . .
# Build admin UI
RUN cd admin-ui && npm run build
# Build NestJS backend
RUN npx prisma generate
RUN npm run build
# Copy admin-ui build output into dist
RUN cp -r admin-ui/dist dist/admin-ui

# Stage 3: Production
FROM node:24-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS production
WORKDIR /app

# pg_dump / pg_restore, used by the upgrade flow to take a backup before running
# migrations and to restore it on rollback. Without these the upgrade endpoints
# abort at pre-validation (by design — an upgrade that cannot be rolled back
# should not start), so this is what makes UPGRADE_API_ENABLED usable at all.
#
# The client major must EQUAL the server major. An earlier revision of this file
# claimed "client >= server is the supported direction"; that is true for taking
# a dump and false for restoring one. Measured against a PostgreSQL 16 server:
#
#   pg_dump 18   → archive written fine
#   pg_restore 18 → ERROR: unrecognized configuration parameter
#                   "transaction_timeout"      (that GUC arrived in PG 17)
#   pg_restore 16 on that same archive
#                 → ERROR: unsupported version (1.16) in file header
#
# So a newer client produces backups that nothing can restore onto an older
# server — the rollback is broken exactly when it is needed. An older client is
# no better: pg_dump refuses to dump a newer server outright.
#
# Idenplane supports PostgreSQL 16 and later, and docker-compose.yml ships 16
# while the Helm chart's bundled database is 17. So the image installs one
# client per supported server major, side by side: Alpine keeps each under
# /usr/libexec/postgresqlN. At runtime DatabaseBackupService reads the server's
# major version and runs the matching pg_dump / pg_restore from that directory
# (PG_BIN_DIR overrides it). The pre-validation check `pg_client_version` still
# compares the chosen client with the server and refuses to upgrade on a
# mismatch, so an unsupported server major fails loudly rather than silently
# disabling rollback.
#
# The floating Node 24 Alpine tag moved to 3.25, which dropped
# postgresql16-client. Keep 3.24 until a newer Alpine ships every supported
# client major or a major Idenplane release drops PostgreSQL 16 support.
ARG PG_CLIENT_MAJORS="16 17 18"
RUN set -eux; \
    for v in ${PG_CLIENT_MAJORS}; do \
      apk add --no-cache "postgresql${v}-client"; \
      "/usr/libexec/postgresql${v}/pg_dump" --version | grep -q " ${v}\."; \
      "/usr/libexec/postgresql${v}/pg_restore" --version | grep -q " ${v}\."; \
    done; \
    pg_dump --version; \
    pg_restore --version

# Manifests + prisma schema/config first, so `npm ci`'s postinstall
# (`prisma generate`) has what it needs; then a clean production-only
# install directly in this stage, rather than copying the build stage's
# full node_modules (including devDependencies) and pruning afterward —
# simpler, and doesn't depend on npm's prune graph-pruning being exactly
# right.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/package-lock.json ./package-lock.json
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
COPY --from=build /app/prisma ./prisma
COPY scripts/prune-production-modules.mjs /tmp/prune-production-modules.mjs
# One layer: the install, then what the server can never load (Prisma
# Studio and its local-dev database, packages nothing reaches any more,
# query compilers for other databases, source maps; see the script), and
# npm's and Prisma's download caches, which would otherwise ship in it.
RUN npm ci --omit=dev     && node /tmp/prune-production-modules.mjs     && npm cache clean --force     && rm -rf /root/.cache /root/.npm /tmp/*

# prisma.config.ts is TypeScript and cannot be executed directly by Node in
# this image (no compiler present) — it was only needed above, for
# `prisma generate` during the npm ci postinstall step. `migrate deploy`
# only needs the schema file (already present under ./prisma/schema.prisma —
# the --schema flag is passed explicitly in docker-entrypoint.sh instead),
# so drop it rather than ship a file nothing here can run.
RUN rm prisma.config.ts

COPY --from=build /app/dist ./dist
COPY --from=build --chown=node:node /app/themes ./themes
COPY --from=mcp-build /app/packages/idenplane-mcp/package.json ./mcp/
COPY --from=mcp-build /app/packages/idenplane-mcp/dist ./mcp/dist
COPY --from=mcp-build /app/packages/idenplane-mcp/node_modules ./mcp/node_modules

# Use the existing 'node' user (UID 1000, GID 1000) from the base image
# instead of creating a new group/user that conflicts with the pre-existing GID

ENV NODE_ENV=production
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -q --spider http://localhost:3000/health/ready || exit 1

COPY docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

# The code and node_modules stay owned by root, so the app cannot rewrite
# them, and no layer copies them again just to change their owner (a
# `chown -R /app` here added ~620 MB). The node user owns only what it writes:
#   /app          the entrypoint writes prisma.config.js
#   /app/uploads  theme assets uploaded before 0.26.0 (now in the database;
#                 copied in once at start)
#   /app/backups  the default BACKUP_DIR for the upgrade flow
#   /var/lib/idenplane/backups  the named volume mount in Compose
#   /app/themes   (copied above with --chown) a mount point in the Helm chart
RUN mkdir -p uploads backups /var/lib/idenplane/backups \
    && chown node:node /app uploads backups /var/lib/idenplane/backups

USER node
ENTRYPOINT ["/docker-entrypoint.sh"]
