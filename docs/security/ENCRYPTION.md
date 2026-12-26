# Encryption and recovery

The desktop uses Matrix Rust crypto for text, attachments and custom interactions. Direct conversations use exactly two participants. Groups use the app’s Matrix group type and support up to 12 members. The client creates both room types with Megolm, invitation-only access and joined-only history. Every send checks the synced room policy, SDK encryption readiness, participant roster and device trust. The session validates the final encrypted request body. Electron’s network filter independently rejects cleartext timeline send URLs.

The app warns about unverified devices and requires approval for the actual device keys that would receive each send. A changed cross-signing identity detected by the SDK blocks sending. Direct-chat nudges and winks require verified devices and mutual contact status. Read receipts are explicit and expose the read event ID and activity. Reply and edit references can also be visible to the homeserver. [Matrix client-server API](https://spec.matrix.org/latest/client-server-api/)

## Local storage

The OS-protected session records the access token, crypto-store wrapping key and public device fingerprint. Restore checks the account, device, database and fingerprint before syncing. Profiles that predate the saved fingerprint are checked against their own published device key. The SDK sync cache holds its cursor and recent wire events, including any clear events received through other clients. This app displays encrypted room messages and holds decrypted messages, search results and unsent local echoes in memory.

Signing out removes the device’s saved session, sync cache and encryption store from that profile. A previously saved attachment remains at the path the user selected. Message deletion requests Matrix redaction, which removes the message from the room view after sync. Other clients can retain copies, and media retention is governed by the homeserver.

## Recovering on a new device

1. On a device that has the message keys, open **Security → Set up encrypted backup**. Save the new recovery key, confirm you saved it, and enable backup. Matrix stores encrypted room keys and encrypted cross-signing material. Use a different, safe place to keep your recovery key.
2. Sign in on the new device and open **Security → Restore history**. Enter the saved key. The session checks it locally, restores the existing Matrix signing identity and imports the keys from the current backup. If a verified device has shared a usable backup key, **Restore with this device’s key** uses it.
3. Check the imported key count and open the affected conversations. History outside the joined room’s Matrix visibility policy can be unavailable. Events whose keys were never backed up or shared remain unreadable.
4. If recovery material has been lost, try verification with a device that still has it. An explicitly confirmed encryption reset changes the Matrix signing identity and replaces the server backup. Contacts may need to verify the new identity. A password reset restores account access only. [Matrix secret storage and backup](https://spec.matrix.org/latest/client-server-api/#key-storage)

Recovery keys appear only in the Contacts security view during setup and are accepted only by that view. The session keeps the generated key for five minutes while the user confirms saving it and holds an entered key for the duration of recovery. The recovery key and unencrypted backup secrets stay on the client. Recovery setup never silently replaces an existing backup. Device revocation ends the remote device’s authenticated server access. It cannot withdraw information already received by that device.

## Attachments

The existing Matrix Rust WASM attachment helper encrypts and verifies the attachment bytes. The homeserver receives ciphertext and can see upload timing and size. The filename, checksum, decryption parameters and media reference travel inside the encrypted room message. The app accepts JPEG, PNG, PDF and UTF-8 text up to 5 MiB. The selected homeserver performs authenticated download, and the client validates byte count, integrity and file type before presenting a save dialog. Save writes plaintext only to the location the user selects. [Phase 5 design and limitations](../decisions/0007-extended-messaging.md)
