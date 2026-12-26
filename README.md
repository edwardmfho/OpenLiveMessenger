# Modern Messenger (working name)

Modern Messenger is an independent Matrix desktop messenger inspired by classic instant messaging. The desktop supports encrypted one-to-one and group conversations on Synapse, with local development tooling for Synapse and PostgreSQL.

## Contacts and desktop controls

**Contacts** supports mutual friend requests, groups, favourites, profiles, and contacts-only presence on the configured Synapse server. To connect two accounts, open **Contacts → Add a contact**, create a single-use code on one account, and submit it from the other. The code owner accepts the request. Presence starts in Invisible and applies across the account’s devices. A known Matrix ID can still be used to start an encrypted conversation. See the [roadmap and phase gates](docs/ROADMAP.md).

Use **Find a contact** to filter the buddy list by name or Matrix ID. Select a contact’s name or a shortcut under **Favourites** to open its chat. **Chats** jumps to conversation invitations, search and recent chats. Each conversation opens in its own window. The app uses a single light design. **Settings** in Contacts controls chat backgrounds, fonts, sounds, native alerts, reduced motion, background tray operation and launch at login on installed builds. Mutual contacts with verified devices can send encrypted nudges and winks. Enable **Receive nudges and winks** to see them. [Classic desktop controls](docs/decisions/0006-classic-desktop.md)

Use **New group conversation** to invite two to eleven people by Matrix ID. **Attach file** sends encrypted JPEG, PNG, PDF, or UTF-8 text files up to 5 MiB. Chats can search their loaded history. Contacts can find conversations with matching messages. **Security** manages signed-in devices and encrypted backup. Save your recovery key before you enable backup. On a fresh device, enter that key in **Security** to recover the available history. [Extended messaging](docs/decisions/0007-extended-messaging.md)

## Local development

Use Node.js 26, pnpm 12.18.0, Docker Compose, Python 3, and an OS-backed credential store. From the repository root, run `pnpm install --frozen-lockfile`, `pnpm dev:setup`, `pnpm dev:users`, and `pnpm dev`. The desktop launcher builds and opens the app with the same local origin used by desktop builds. Sign in at `http://127.0.0.1:8008` as `alice` or `bob` using `infrastructure/synapse/data/dev-users.txt`, or create a development account from the app. See the [deployment guide](docs/DEPLOYMENT.md) and [test commands](docs/TESTING.md).

## Security and scope

The desktop uses Matrix Rust crypto and requires OS-backed credential storage. Synapse can see group names, room membership, event timing and sizes, reply and edit references where the protocol exposes them, and explicit read receipts. The homeserver also holds the social graph and app profiles. Invisible suppresses presence, while chat and receipt activity can still be visible. Signing out deletes this profile’s cached history and encryption keys. A recovery key can restore backed-up keys. If no device or backup still holds a key, messages protected by it remain unreadable. [Threat model](docs/security/THREAT_MODEL.md) · [Encryption and recovery](docs/security/ENCRYPTION.md)

## Documentation index

- [PRD](docs/product/PRD.md) · [System design](docs/architecture/SYSTEM_DESIGN.md) · [Data model](docs/architecture/DATA_MODEL.md)
- [Threat model](docs/security/THREAT_MODEL.md) · [Encryption](docs/security/ENCRYPTION.md) · [Dependency assessment](docs/architecture/DEPENDENCIES.md)
- [Roadmap/backlog](docs/ROADMAP.md) · [Testing](docs/TESTING.md) · [Deployment](docs/DEPLOYMENT.md) · [Operations](docs/OPERATIONS.md) · [Releases](docs/RELEASE.md)

Documentation and decisions must be updated when implementation findings change the plan.
