# Data model and ownership

| Data | Owner / identifier | Persistence and exposure |
| --- | --- | --- |
| Account and device | Synapse; Matrix `@localpart:server`, opaque device ID | Server DB; access tokens encrypted in OS-backed local secret storage; token exists in session memory during use |
| Room/membership/encryption | Synapse events; `!room:server`; `m.room.encryption` | Metadata/state and ciphertext on Synapse; room membership and event timing not E2EE |
| Messages/relations | Matrix event IDs and client transaction IDs | Ciphertext on Synapse and in the SDK sync cache, decryption in session memory, scoped plaintext in the visible UI. Retry reuses a transaction ID during the running session. |
| Crypto identity, sessions and key backup | Matrix Rust crypto APIs | Encrypted per-account IndexedDB crypto store; cross-signing secrets/backup key never sent to app API; backed-up keys server-side only via SDK encrypted backup |
| Media | Matrix media IDs; encrypted file descriptor in message | Encrypted bytes on server; encryption metadata in encrypted event; plaintext temp files and thumbnails require deliberate policy |
| Presence/profile | Synapse social module and its authenticated Matrix user/device IDs | Account-wide visibility setting, short per-device online leases, server-readable app profiles shown only to approved contacts |
| Contact preferences | Synapse social module, scoped by relationship and preference owner | Groups and favourites persist across devices and are visible only to the preferences owner and the homeserver |
| Friendship requests | Synapse social module, one active relationship per unordered pair of users | Random request ID, single-use discovery code, mutually approved contact, persistent direction-specific blocks, bounded expiry and idempotent actions |
| Desktop preferences and interaction cooldowns | Local app profile | Main stores a finite set of desktop preferences in JSON. The isolated session stores two cooldown timestamps. No conversation content or peer IDs in either record. |
| Nudges and winks | Matrix encrypted room timeline | Versioned kind, creation time and random UUID inside ciphertext. Only fresh live events can surface an alert. |
| Local search | Isolated Matrix session | Bounded scans of loaded decrypted messages and attachment names in memory. Contacts receives room metadata and match counts. No persistent index. |
| Reports and redactions | Synapse; room and event IDs | Report reason and consented text excerpt are readable by the homeserver. Redaction removes the displayed message after sync. Uploaded media and cached copies can persist. |

Phase 3 stores social data in a separate SQLite file on the single Synapse process's persistent volume. The module validates tokens through Synapse and owns its database independently of Synapse's PostgreSQL schema. See [ADR 0005](../decisions/0005-contacts-and-presence.md) for expiry, access, and data retention.

Signing out removes the local session and IndexedDB stores. Search has no independent index to clear. Key backup and secret storage are encrypted client-side with separate Matrix recovery material. Irretrievable keys can leave prior ciphertext undecipherable after account access is restored. The private Phase 6 operator flow deactivates and marks Matrix accounts erased, removes social data and deletes uploaded media. See the [production retention policy](../OPERATIONS.md#moderation-and-retention). Distinct apps and devices each use their own device ID and crypto database.
