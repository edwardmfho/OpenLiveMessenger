#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "${RESET_LOCAL_DEV_DATA:-}" == YES ]] || { echo 'Set RESET_LOCAL_DEV_DATA=YES to delete local Synapse/PostgreSQL data' >&2; exit 1; }
[[ "$(pwd -P)" == *'/OpenLiveMessenger' ]] || { echo 'Unexpected directory; refusing to reset' >&2; exit 1; }
source scripts/dev-docker.sh
require_local_docker
if [[ -d infrastructure/synapse/data/openlivemessenger-social ]]; then
  docker compose -f docker-compose.yml run --rm --no-deps --user 0:0 --entrypoint rm synapse -rf -- /data/openlivemessenger-social
fi
docker compose -f docker-compose.yml down --volumes --remove-orphans
rm -rf -- infrastructure/synapse/data
rm -f -- .env
echo 'Local development data removed. Run pnpm dev:setup to recreate it.'
