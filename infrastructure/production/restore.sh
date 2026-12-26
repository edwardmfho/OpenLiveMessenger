#!/usr/bin/env bash
set -euo pipefail
umask 077
production_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
compose=(bash "$production_directory/compose.sh")
: "${OLM_RESTORE_STAGING:?Set OLM_RESTORE_STAGING to private tmpfs or encrypted scratch storage}"
if [[ $# != 1 || "${OLM_FRESH_RESTORE:-}" != YES ]]; then
  printf 'Set OLM_FRESH_RESTORE=YES and pass the encrypted backup directory. Use a new Compose project.\n' >&2
  exit 2
fi
existing_volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$OLM_PRODUCTION_PROJECT")
existing_containers=$("${compose[@]}" ps --all --quiet)
if [[ -n "$existing_volumes" || -n "$existing_containers" ]]; then
  printf 'Use a fresh Compose project with no existing volumes or containers\n' >&2
  exit 2
fi
scratch=$(mktemp -d -- "$OLM_RESTORE_STAGING/openlivemessenger.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
gpg --output "$scratch/postgres.dump" --decrypt "$1/postgres.dump.gpg"
gpg --output "$scratch/synapse.tar" --decrypt "$1/synapse.tar.gpg"

# Validate names, entry types and required files before passing the archive to Docker.
python3 - "$scratch/synapse.tar" <<'PY'
import sys
import tarfile
from pathlib import PurePosixPath

with tarfile.open(sys.argv[1], "r:") as archive:
    names = set()
    for item in archive:
        path = PurePosixPath(item.name)
        if path.is_absolute() or ".." in path.parts or not (item.isdir() or item.isreg()) or path in names:
            raise SystemExit("Unexpected Synapse archive entry")
        names.add(path)
    required = {"homeserver.yaml", "server.signing.key", "openlivemessenger-social/social.sqlite3"}
    if not {PurePosixPath(name) for name in required}.issubset(names):
        raise SystemExit("Incomplete Synapse archive")
PY

"${compose[@]}" up -d --wait postgres
"${compose[@]}" exec -T postgres pg_restore --dbname=synapse --username=synapse \
  --single-transaction --exit-on-error < "$scratch/postgres.dump"
"${compose[@]}" run --rm --no-deps -T --entrypoint tar configure -C /data -xpf - < "$scratch/synapse.tar"
"${compose[@]}" run --rm --no-deps configure
printf 'Restored database and Synapse state. Start Synapse privately and validate before opening the proxy.\n'
