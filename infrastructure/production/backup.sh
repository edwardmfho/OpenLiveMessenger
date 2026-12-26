#!/usr/bin/env bash
set -euo pipefail
umask 077
production_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
compose=(bash "$production_directory/compose.sh")
: "${OLM_BACKUP_RECIPIENT:?Set OLM_BACKUP_RECIPIENT to an approved GPG encryption key fingerprint}"
: "${OLM_PRODUCTION_ENV:?Set the production environment file}"
: "${OLM_PRODUCTION_PROJECT:?Set the production Compose project}"
if [[ $# != 1 ]]; then
  printf 'Usage: bash backup.sh /absolute/path/to/new-backup-directory\n' >&2
  exit 2
fi
destination=$1
if [[ "$destination" != /* || -e "$destination" ]]; then
  printf 'Set an absolute path for a new backup directory\n' >&2
  exit 2
fi
gpg --batch --list-keys "$OLM_BACKUP_RECIPIENT" >/dev/null
exec 9> "$(dirname -- "$OLM_PRODUCTION_ENV")/.$OLM_PRODUCTION_PROJECT.backup.lock"
if ! flock -n 9; then
  printf 'A backup is already running for this environment\n' >&2
  exit 1
fi
partial=$(mktemp -d -- "${destination}.partial.XXXXXXXX")
stopped=
cleanup() {
  local result=$?
  rm -rf -- "$partial"
  if [[ -n "$stopped" ]] && ! "${compose[@]}" start synapse proxy; then
    printf 'Restart failed. Inspect Synapse and the proxy before reopening service.\n' >&2
    result=1
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
"${compose[@]}" ps --status running --services | grep -qx synapse
stopped=yes
"${compose[@]}" stop proxy synapse
encrypt=(gpg --batch --trust-model always --encrypt --recipient "$OLM_BACKUP_RECIPIENT")
"${compose[@]}" exec -T postgres pg_dump -U synapse -d synapse --format=custom \
  | "${encrypt[@]}" --output "$partial/postgres.dump.gpg"
"${compose[@]}" run --rm --no-deps -T --entrypoint tar configure -C /data -cf - . \
  | "${encrypt[@]}" --output "$partial/synapse.tar.gpg"
mv -T -- "$partial" "$destination"
