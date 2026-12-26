#!/usr/bin/env bash
# Use an explicit production environment file instead of the development .env.
set -euo pipefail
production_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
: "${OLM_PRODUCTION_ENV:?Set OLM_PRODUCTION_ENV to a production environment file outside the checkout}"
: "${OLM_PRODUCTION_PROJECT:?Set OLM_PRODUCTION_PROJECT to the dedicated production Compose project}"
if [[ "$OLM_PRODUCTION_PROJECT" == openlivemessenger ]]; then
  printf 'Choose a Compose project distinct from the development project\n' >&2
  exit 1
fi
exec docker compose --project-name "$OLM_PRODUCTION_PROJECT" --env-file "$OLM_PRODUCTION_ENV" \
  -f "$production_directory/compose.yaml" "$@"
