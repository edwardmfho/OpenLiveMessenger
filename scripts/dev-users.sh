#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
source scripts/dev-docker.sh
require_local_docker
[[ -f .env && -f infrastructure/synapse/data/homeserver.yaml ]] || { echo 'Run pnpm dev:setup first' >&2; exit 1; }
python3 - <<'PY'
from pathlib import Path
import secrets
import subprocess

path = Path('infrastructure/synapse/data/dev-users.txt')
reuse_credentials = path.exists()
if not reuse_credentials:
    path.write_text('alice=' + secrets.token_urlsafe(18) + '\n' + 'bob=' + secrets.token_urlsafe(18) + '\n')
path.chmod(0o600)
for line in path.read_text().splitlines():
    username, password = line.split('=', 1)
    command = ['docker', 'compose', 'exec', '-T', 'synapse', 'register_new_matrix_user',
        '-c', '/data/homeserver.yaml', '-u', username, '--password-file', '/dev/stdin', '--no-admin']
    if reuse_credentials:
        command.append('--exists-ok')
    result = subprocess.run(command + ['http://127.0.0.1:8008'], input=password + '\n', capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(f'Cannot provision {username}. Check that local Synapse is healthy and the development credentials match its accounts.')
print(f'Development accounts provisioned. Credentials are in {path}.')
PY
