#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
source scripts/dev-docker.sh
require_local_docker
if [[ ! -f .env ]]; then
  python3 - <<'PY'
from pathlib import Path
import secrets
Path('.env').write_text('POSTGRES_PASSWORD=' + secrets.token_hex(24) + '\nREGISTRATION_SECRET=' + secrets.token_hex(24) + '\n')
Path('.env').chmod(0o600)
PY
fi
mkdir -p infrastructure/synapse/data
if [[ ! -f infrastructure/synapse/data/localhost.signing.key ]]; then
  docker compose run --rm --no-deps -e SYNAPSE_SERVER_NAME=localhost -e SYNAPSE_REPORT_STATS=no synapse generate
fi
# Synapse runs as uid/gid 991. Share the generated configuration with the host user.
docker compose run --rm --no-deps --user 0:0 --entrypoint chown synapse "$(id -u):991" /data /data/homeserver.yaml
docker compose run --rm --no-deps --user 0:0 --entrypoint chmod synapse ug+rwX /data /data/homeserver.yaml
if [[ -f infrastructure/synapse/data/dev-users.txt ]]; then
  chmod 600 infrastructure/synapse/data/dev-users.txt
fi
config_changed=$(python3 - <<'PY'
from pathlib import Path
import re
values = dict(line.strip().split('=',1) for line in Path('.env').read_text().splitlines() if '=' in line)
for key in ('POSTGRES_PASSWORD', 'REGISTRATION_SECRET'):
    if not re.fullmatch('[a-f0-9]{48}', values.get(key,'')):
        raise SystemExit('Invalid local configuration; replace .env via pnpm dev:setup')
path = Path('infrastructure/synapse/data/homeserver.yaml')
original = path.read_text()
source = re.sub(r'(?m)^# Local development only; generated, never committed\.\n', '', original)
source = re.sub(r'(?m)^# Local integration test login budget\nrc_login:\n(?:[ \t]+[^\n]*\n)+', '', source)
source = re.sub(r'(?m)^database:\n(?:[ \t]+[^\n]*\n|\n)*', '', source)
source = re.sub(r'(?m)^registration_shared_secret:.*\n', '', source)
source = re.sub(r'(?m)^enable_registration:.*\n', '', source)
source = re.sub(r'(?m)^enable_registration_without_verification:.*\n', '', source)
source = re.sub(r'(?m)^federation_domain_whitelist:.*\n', '', source)
source = source.replace('names: [client, federation]', 'names: [client]')
source = re.sub(r'(?m)^\s+- federation\s*\n', '\n', source)
source = source.rstrip() + f'''\n\n# Local development only; generated, never committed.\ndatabase:\n  name: psycopg2\n  args:\n    user: synapse\n    password: "{values['POSTGRES_PASSWORD']}"\n    database: synapse\n    host: postgres\n    cp_min: 5\n    cp_max: 10\nregistration_shared_secret: "{values['REGISTRATION_SECRET']}"\nenable_registration: true\nenable_registration_without_verification: true\nfederation_domain_whitelist: []\n'''
if not re.search(r'(?m)^rc_login:', source):
    source += '''
# Local integration test login budget
rc_login:
  address:
    per_second: 1
    burst_count: 25
'''
if original != source:
    path.write_text(source)
print('yes' if original != source else 'no')
path.chmod(0o640)
PY
)
if [[ "$config_changed" == yes && -n "$(docker compose ps --status running -q synapse)" ]]; then
  docker compose restart synapse
fi
docker compose up -d --wait
printf 'Local Synapse is ready at http://127.0.0.1:8008\n'
