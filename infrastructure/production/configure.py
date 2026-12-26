"""Initialise the private Synapse volume or verify its immutable deployment identity."""
import json
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path

DATA = Path("/data")
CONFIG = DATA / "homeserver.yaml"
SIGNING_KEY = DATA / "server.signing.key"


def main():
    host = os.environ["MATRIX_HOST"]
    if len(host) > 253 or not re.fullmatch(
        r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?",
        host,
    ):
        raise SystemExit("MATRIX_HOST must be a lower-case fully qualified DNS name without a port")
    password = Path("/run/secrets/postgres_password").read_text().removesuffix("\n")
    if not re.fullmatch(r"[0-9a-f]{64}", password):
        raise SystemExit("PostgreSQL password file must contain 64 lower-case hex characters")

    if CONFIG.exists():
        current = json.loads(CONFIG.read_text())
        if current["server_name"] != host or current["database"]["args"]["password"] != password:
            raise SystemExit("Existing volume does not match the server name or database credential")
        if not SIGNING_KEY.is_file() or not SIGNING_KEY.stat().st_size:
            raise SystemExit("Existing volume is missing its signing key. Restore it from backup.")
        return
    if any(DATA.iterdir()):
        raise SystemExit("Initialize only an empty data volume or restore its complete backup")

    os.umask(0o077)
    config = {
        "server_name": host,
        "public_baseurl": f"https://{host}/",
        "signing_key_path": str(SIGNING_KEY),
        "macaroon_secret_key": secrets.token_hex(32),
        "form_secret": secrets.token_hex(32),
        "registration_shared_secret": secrets.token_hex(32),
        "database": {
            "name": "psycopg2",
            "args": {
                "host": "postgres", "user": "synapse", "database": "synapse",
                "password": password, "cp_min": 2, "cp_max": 10,
            },
        },
    }
    # Generate the key before exposing a complete homeserver configuration.
    pending = DATA / "homeserver.pending"
    pending.write_text(json.dumps(config) + "\n")
    subprocess.run(
        [sys.executable, "-m", "synapse.app.homeserver", "--generate-keys",
         "-c", str(pending), "-c", "/opt/production/policy.yaml"],
        check=True,
    )
    os.chmod(SIGNING_KEY, 0o600)
    for path in (SIGNING_KEY, pending, DATA):
        os.chown(path, 991, 991)
    DATA.chmod(0o700)
    pending.replace(CONFIG)


if __name__ == "__main__":
    main()
