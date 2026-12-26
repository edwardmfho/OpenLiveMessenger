#!/usr/bin/env bash
set -euo pipefail
umask 077
production_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
compose=(bash "$production_directory/compose.sh")
scratch=$(mktemp -d)
export OLM_PRODUCTION_ENV="$scratch/compose.env"
export OLM_PRODUCTION_PROJECT="olm-phase6-$(basename "$scratch" | tr '[:upper:].' '[:lower:]-')"
first_project=$OLM_PRODUCTION_PROJECT
cleanup() {
  OLM_PRODUCTION_PROJECT="${first_project}-restore" "${compose[@]}" down --volumes --remove-orphans >/dev/null
  OLM_PRODUCTION_PROJECT="$first_project" "${compose[@]}" down --volumes --remove-orphans >/dev/null
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
openssl rand -hex 32 > "$scratch/password"
cat > "$OLM_PRODUCTION_ENV" <<ENV
MATRIX_HOST=matrix.example.test
POSTGRES_PASSWORD_FILE=$scratch/password
CADDY_TLS_DIRECTIVE=tls internal
EDGE_BIND=127.0.0.1
EDGE_HTTP_PORT=${OLM_TEST_HTTP_PORT:-18096}
EDGE_HTTPS_PORT=${OLM_TEST_HTTPS_PORT:-18496}
ENV

"${compose[@]}" up -d --wait --wait-timeout 150
"${compose[@]}" exec -T proxy cat /data/caddy/pki/authorities/local/root.crt > "$scratch/root.crt"
python3 "$production_directory/probe.py" "https://matrix.example.test:${OLM_TEST_HTTPS_PORT:-18496}" \
  --address 127.0.0.1 --ca "$scratch/root.crt" --requests 100 --concurrency 10
"${compose[@]}" exec -T synapse python /opt/production/check_accounts.py seed > "$scratch/seed-output"
tail -n 1 "$scratch/seed-output" > "$scratch/fixture"
printf 'Password recovery revoked device sessions. Account erasure, private moderation, and media deletion passed.\n'

export GNUPGHOME="$scratch/gnupg"
mkdir -m 700 "$GNUPGHOME"
gpg --batch --pinentry-mode loopback --passphrase '' \
  --quick-generate-key 'Disposable staging restore' default default 1d
OLM_BACKUP_RECIPIENT=$(gpg --batch --with-colons --fingerprint | awk -F: '$1 == "fpr" { print $10; exit }')
export OLM_BACKUP_RECIPIENT
"${compose[@]}" exec -T synapse sha256sum /data/server.signing.key | cut -d ' ' -f 1 > "$scratch/original-fingerprint"
bash "$production_directory/backup.sh" "$scratch/backup"

export OLM_PRODUCTION_PROJECT="${first_project}-restore"
OLM_FRESH_RESTORE=YES OLM_RESTORE_STAGING="$scratch" bash "$production_directory/restore.sh" "$scratch/backup"
"${compose[@]}" up -d --wait --wait-timeout 150 synapse
"${compose[@]}" exec -T synapse sha256sum /data/server.signing.key | cut -d ' ' -f 1 > "$scratch/restored-fingerprint"
cmp "$scratch/original-fingerprint" "$scratch/restored-fingerprint"
"${compose[@]}" exec -T synapse python /opt/production/check_accounts.py verify-restore < "$scratch/fixture"
