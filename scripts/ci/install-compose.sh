#!/usr/bin/env bash
set -euo pipefail

# Run from the checkout root so the shipped Compose file resolves its mounts.
if [[ ! -e .env ]]; then
  node scripts/setup-env.cjs
fi
exec docker compose --env-file .env.example --env-file .env -f docker-compose.yml "$@"
