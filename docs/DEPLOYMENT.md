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

## Production (Phase 6 target)

Portable deployment first (Compose or equivalent with pinned images and migrations). The GCP option includes private PostgreSQL, protected persistent storage, TLS/load balancer/proxy, IAM least privilege, backup/restore and metrics. Keep the social module on the same client origin under `/_synapse/client/openlivemessenger/v1/social`, protect its persistent database and backups, and review scaling before any worker deployment. Separate external-facing API from administrative endpoints and disable federation by default. Centralized logs redact Matrix tokens, private message content, crypto errors containing secrets and contact details. Define retention, encrypted backups, admin access, DoS protection and disaster-recovery objectives before launch. Test restore as well as backup.

Desktop releases require Apple/Windows signing where applicable, artifact integrity and update signature verification, trusted HTTPS update origin and rollback strategy, cross-OS package testing and published privacy terms. Builds and infra must be security-reviewed; AGPL/commercial Synapse licensing must be settled by owner/legal counsel. No production credentials in CI, use short-lived scoped deployment identity and protected environments.
