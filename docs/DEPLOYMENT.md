# Local development and deployment plan

## Local development

The generated loopback configuration allows a larger login burst per client address so the Synapse and Electron test suites can run together. Account and failed-login limits retain the Synapse defaults. [Synapse rate-limit configuration](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#rc_login)

`pnpm dev:setup` generates local configuration and starts the Compose services. PostgreSQL uses a named volume. Synapse uses a local bind mount, waits for PostgreSQL health, and publishes its client port at `127.0.0.1:8008`. Setup restarts Synapse when the generated configuration changes and preserves the database volume. The generated configuration enables registration on that loopback listener and omits the federation listener. `pnpm dev:users` provisions two non-admin accounts, `alice` and `bob`, through the Synapse registration command. It keeps their passwords in `infrastructure/synapse/data/dev-users.txt`. Repeated provisioning preserves existing accounts and their passwords. Git ignores that directory and the generated `.env` file. Keep this configuration on the development machine.

The Compose listener loads [the social configuration](../infrastructure/synapse/social.yaml) after the generated homeserver config. It disables the native presence feed and user directory, limits Matrix profile lookups, and mounts the social module read-only. The single Synapse process keeps its separate social database in `infrastructure/synapse/data/openlivemessenger-social/` with access restricted to the container user. Run `pnpm dev:setup` to pick up the Phase 3 Compose config. After editing the mounted module or social config during development, run `docker compose restart synapse` to reload it.

`pnpm dev` builds and launches the desktop app. `pnpm build:desktop` produces the Electron bundles. Using the built renderer gives the SDK store a stable local origin across launches. The development app can create accounts only on `http://127.0.0.1:8008`. Desktop sign-in requires OS-backed credential storage. On Linux, use an unlocked GNOME Secret Service or KWallet keyring.

To open two development profiles on the same Linux machine, build the desktop once and launch with a different profile directory for each instance. Reuse each directory to test restarting the same device.

```bash
pnpm build:desktop
alice_profile=$(mktemp -d)
bob_profile=$(mktemp -d)
MODERN_MESSENGER_PROFILE_DIR="$alice_profile" pnpm dev &
MODERN_MESSENGER_PROFILE_DIR="$bob_profile" pnpm dev
```

New profiles use the `messenger:` application scheme for the SDK store. An unversioned saved profile can reopen its prototype `file:` store if it exists. A prototype profile created under the former Vite development origin must clear the saved session and sign in again if the store cannot be found.

For Phase 5, the desktop uses the same homeserver origin for authenticated media downloads, ciphertext uploads, key backup and report submission. If using a reverse proxy, pass through Matrix authenticated media and upload routes, allow requests up to 5 MiB for ciphertext uploads, and keep media downloads on the selected origin. The tests use the development Synapse media repository and its local volume. [Extended messaging](decisions/0007-extended-messaging.md)

`RESET_LOCAL_DEV_DATA=YES pnpm dev:reset` deletes the local Compose database volume, Synapse data, and generated credentials. Run it only when you intend to recreate the local homeserver and its accounts.

## Production deployment

The [production Compose project](../infrastructure/production/compose.yaml) runs one Synapse process and one PostgreSQL instance on a private Docker network. Caddy handles public HTTPS and permits Matrix client traffic, authenticated uploads, and the same-origin social endpoint. There is no public Synapse, federation, administrative, metrics, or legacy media download listener. Synapse disables federation and URL previews, and the private container network has no external route. [Synapse configuration](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#federation_domain_whitelist)

Use a dedicated Linux host with Docker Compose v2, persistent encrypted storage, a permanent lowercase DNS name pointing to the host, and TCP ports 80 and 443 available for Caddy. Keep the host administration interface private. The homeserver DNS name becomes part of every user and room ID. Review the Synapse licensing terms and operating policies before hosting. [Synapse licensing](https://github.com/element-hq/synapse/blob/develop/LICENSE)

Create a protected directory outside the checkout, accessible to the operator. Generate the PostgreSQL password with `umask 077; openssl rand -hex 32 > /path/to/production/postgres-password`. Put these values in its Compose environment file and retain the password securely with the backup and recovery instructions.

```dotenv
MATRIX_HOST=matrix.example.org
POSTGRES_PASSWORD_FILE=/path/to/production/postgres-password
```

```bash
export OLM_PRODUCTION_ENV=/path/to/production/compose.env
export OLM_PRODUCTION_PROJECT=openlivemessenger-production
bash infrastructure/production/compose.sh up -d --wait
python3 infrastructure/production/probe.py https://matrix.example.org
```

Use the probe from a separate network. Confirm that only ports 80 and 443 are reachable, HTTP redirects, renewal works with the production CA, and signed-in clients can exchange encrypted messages and media. Caddy persists ACME state in its own volume. Keep its data directory protected. Deploy an external uptime probe before opening registration by invitation through the operator. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

Provision the first dedicated administrator and invite each approved user individually using the private console. The command prompts for the username, password and administrator flag. Enroll the approved recovery channel during provisioning and keep that record in a restricted support system.

```bash
bash infrastructure/production/compose.sh exec synapse register_new_matrix_user \
  -c /data/homeserver.yaml http://127.0.0.1:8008
```

For operational alerts, collect coarse latency, status, capacity, TLS expiry, and backup age. Synapse metrics are available inside its container on port 9000. Collect only approved aggregates through the private operator path. Production discards proxy, Synapse and database runtime logs to avoid retaining request data and SQL parameters. During incidents prefer isolated reproduction and metrics over enabling verbose logs on live traffic. [Production operations](OPERATIONS.md)

## Google Cloud deployment option

The [Terraform configuration](../infrastructure/production/gcp/main.tf) provisions a Shielded Compute Engine VM, attached data disk, reserved address, dedicated VPC, web ingress, IAP-only SSH, and a private backup bucket with a 30-day object lifecycle. PostgreSQL remains on the VM’s private Compose network. The VM’s service account can create backup objects. Grant backup read access separately to recovery operators only. [Compute Engine persistent disks](https://cloud.google.com/compute/docs/disks/add-persistent-disk) · [IAP TCP forwarding](https://cloud.google.com/iap/docs/using-tcp-forwarding) · [Cloud Storage lifecycle](https://cloud.google.com/storage/docs/lifecycle)

Use an approved project with billing, IAM, Compute Engine, IAP, OS Login and Cloud Storage enabled. Set `project_id`, `region`, `zone` and a globally unique `backup_bucket` through an external variables file. Configure a restricted Terraform state backend and review the plan before applying it with a scoped provisioning identity. Grant `roles/iap.tunnelResourceAccessor` and the appropriate OS Login role to named operators. Connect with `gcloud compute ssh openlivemessenger --zone ZONE --tunnel-through-iap`.

Format a new empty disk only after verifying its identity and mount it persistently using its filesystem UUID. Set Docker’s data directory on that disk and make Docker’s systemd unit require the mount before starting. Follow the Compose steps once Docker, DNS and host updates are ready. Upload each complete encrypted backup under a unique object prefix. Use the VM’s attached identity and keep the decryption key off the host. Verify uploads from a recovery account with read access. Practice restoration to a fresh private project before directing live traffic to it.
