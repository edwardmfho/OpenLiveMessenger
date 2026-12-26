# System design

The desktop runs account, encrypted direct and group messaging, and recovery in Electron. A contacts window and independent chat windows share one dedicated Matrix session renderer per profile. Electron main owns system notifications, the tray and window lifecycle. The Synapse social module handles contacts and presence.

## Assumptions and boundaries

One private, non-federated Synapse homeserver with PostgreSQL and one account per local app profile. Each application instance has its own Matrix device ID and durable SDK crypto store. A TLS-terminating reverse proxy is required outside loopback development. Matrix owns identity, room membership, messages, receipts, and media. The Phase 3 module owns the app profile, friendships, and presence and uses its own SQLite database.

```mermaid
flowchart LR
  subgraph Desktop[Electron desktop]
    UI[Contacts window and room-scoped chat windows]
    Bridge[Allowlisted preload IPC]
    Main[Main: window lifecycle and OS secrets]
    Session[Single isolated session renderer: Matrix SDK + Rust WASM crypto]
    IDB[(Per-account SDK crypto and sync stores)]
    UI --> Bridge --> Main --> Session --> IDB
  end
  Session -- Matrix and same-origin social API --> Proxy[TLS reverse proxy outside local development]
  Proxy --> Synapse[Synapse: auth, rooms, sync, media]
  Synapse --> Social[Contacts and presence module]
  Social --> SocialDB[(Private social SQLite file)]
  Synapse --> PG[(PostgreSQL)]
  Main --> OS[(OS credential store)]
```

The session renderer is a dedicated, hidden and sandboxed local page. It owns one MatrixClient and IndexedDB crypto store per profile. Main brokers typed IPC between the visible windows and the session. Access tokens and crypto-store wrapping keys stay within main and the session. Chat windows receive bounded plaintext views for their room. Contacts can display the user-held recovery key during setup. Rust WASM crypto uses a per-device IndexedDB store wrapped by an OS-protected key. The SDK stores the sync cursor and recent Matrix events in a separate IndexedDB cache. The client fails closed if protected storage, crypto initialization, or the durable sync store fails. A single session owner keeps concurrent windows from opening the same crypto store. Future storage changes require an ADR and a supported durable backend.

```mermaid
sequenceDiagram
  participant A as UI window
  participant M as Electron main
  participant S as Isolated Matrix session
  participant H as Synapse
  A->>M: Allowlisted validated chat command
  M->>S: Typed request + originating window scope
  S->>S: Check room encryption, device policy, encrypt locally
  S->>H: m.room.encrypted over TLS
  H-->>S: Sync events (may repeat after reconnect)
  S->>S: Decrypt + reconcile by event ID / txn ID
  S-->>M: Bounded conversation view
  M-->>A: Scoped conversation update
```

## Module boundaries

| Boundary | Responsibility | Trust consideration |
| --- | --- | --- |
| `apps/desktop/src/main` | Windows/tray, secret storage, URL policy, validated IPC routing, update lifecycle | Never expose generic filesystem, shell, network, or credential methods |
| `apps/desktop/src/preload` | Versioned minimal API and typed schemas | `contextIsolation`, `sandbox`, `nodeIntegration:false`; sender and input validation in main too |
| `apps/desktop/src/renderer` | Accessible views and design tokens | Receives account status and bounded conversation and social views through IPC |
| `apps/desktop/src/session` | Matrix authentication, sync, verification, encrypted room operations, and social requests on a dedicated local page | SDK credentials remain in the session process and main |
| `packages/messaging` (when reused) | Matrix domain adapter, sync and dedup policy, E2EE-only room operations | No custom cryptography; never silently downgrade |
| `packages/ui`, `shared-types`, `config` | Add only for genuine cross-app reuse; may defer until needed | Avoid unused packages |
| `infrastructure/synapse/social` | Consent-based discovery, mutual requests, profiles, and presence | Uses existing device-token authentication. Manages social metadata in a separate database |
| `infrastructure` | Local Compose, production Compose and GCP Terraform | No public federation by default; dev vs prod configs separated |

The session owner calls the authenticated social endpoint on the selected homeserver and validates its responses before the UI receives them. Electron’s network filter restricts requests to the approved Matrix client, authenticated media, ciphertext upload and social endpoints on that origin. Synapse identifies the account and device from the access token. The visible UI cannot send network requests or obtain the token. [ADR 0005](../decisions/0005-contacts-and-presence.md) · [ADR 0007](../decisions/0007-extended-messaging.md)

## Protocol mapping and gaps

| Feature | Matrix capability | App responsibility |
| --- | --- | --- |
| Login/registration, unique localpart | Client-server auth and server namespace | Registration/abuse policy; password reset needs configured out-of-band identity flow; account deletion policy |
| 1:1/group, offline sync, delivery, typing, receipts, replies, edits, redaction, media | Rooms, `/sync`, `m.room.message`, `m.relates_to`, redactions, media repository | E2EE creation/join policy; retries/dedup; local presentation and decrypted search; attachment validation |
| Verification, cross-signing, key backup | Rust crypto / secret storage APIs | Setup, recovery UX, trust warnings, persistence verification |
| Presence and personal status | Native presence is disabled on the configured homeserver | Module uses device leases and an account-wide mode. Only approved contacts receive visible presence and the personal status line |
| Contacts, requests, groups, favourites, blocking | Matrix chat invitations continue independently | Module uses single-use codes, mutual consent, private preferences and blocks. Synapse rejects new room invitations in either direction between blocked accounts |
| Nudges and winks | Encrypted custom room timeline event | Versioned bounded payload, contact and verified-device checks, deduplication, local cooldown and opt-in |
| Appearance and emoticons | Local presets and plain text | A single light interface, background presets, system fonts, reduced motion and text emoticon insertion |
| Multi-window, tray, sounds, updates | None | Electron main and OS integration, signatures, update provenance |

Custom events must be encrypted by the SDK when sent to encrypted rooms; test actual wire event `m.room.encrypted`, never send clear custom state events or secrets. Room names, membership and most state/metadata may be visible to the server even in encrypted rooms; avoid sensitive group names/metadata. Presence visibility in a single homeserver must be tested against Synapse's actual policy, not assumed private. Suppressing presence cannot hide message activity from counterparties.

## Alternatives and trade-offs

- **Electron/React vs Tauri/native**: Electron meets requested JS SDK/desktop ecosystem and independent windows; cost is memory and renderer attack surface. Minimise active windows and remote content.
- **Matrix/Synapse vs bespoke protocol/server**: Matrix offers tested E2EE and sync, at cost of protocol complexity, metadata visibility and Synapse ops/licensing. Do not invent cryptography.
- **Isolated session renderer vs Matrix in every window**: one owner prevents conflicting crypto stores and inconsistent sync; IPC and process lifecycle are harder. Putting SDK in main lacks guaranteed browser IndexedDB storage; choose session renderer pending spike.
- **Social data in a Synapse module**: apply one consent policy to discovery and presence with native token validation and no new service. This depends on a single Synapse process and a persistent volume for the social database.
- **WASM crypto vs native crypto Node addon**: WASM is an SDK dependency compatible with browser/Electron renderer; native Node addon has different engine/native ABI requirements and is not interchangeable. OS-backed wrapping key plus IndexedDB must be tested across OSes.

## Failure handling

Phase 2 enables sending after live sync confirms private two-member room state, supported encryption, and eligible devices. The session also checks the final SDK request for an encrypted timeline event. The SDK retries network failures and reconciles transaction IDs with server event IDs on sync. The visible timeline shows pending or unconfirmed delivery and allows a retry of the same event. Drafts and unsent events are held in memory for the current run. Synapse queues events for offline recipients, and the client resumes with its saved sync cursor and crypto state after restart. Sign-in and session restore require a reachable homeserver. The contacts and chat windows can close and reopen independently. App exit or loss of the protected Matrix session closes all chat windows.

Phase 3 drops its cached social view when the social endpoint fails or is unavailable. The client refreshes presence every four seconds while the endpoint responds. A device lease lasts 20 seconds, including on abrupt close or network loss, and sign-out releases it when the server is reachable. An Invisible update invalidates every device lease immediately on the server. An account that becomes visible needs a fresh lease to appear online.

Phase 4 routes live alert metadata from the session to main, which validates the sending frame, applies local preferences and dispatches generic native alerts and room-scoped visual cues. The visible windows do not construct native notifications or play sounds based on raw Matrix events. The native tray can reopen Contacts or quit. Startup and tray controls are local to the installation and profile. See [ADR 0006](../decisions/0006-classic-desktop.md).

Phase 5 keeps attachment decryption, recovery and search in the isolated session. Main alone can write a decrypted attachment to a user-selected path. Chats receive bounded results for their room. The Contacts window owns recovery and device changes and receives room counts for searches across conversations. The session stops sending if the active membership changes before dispatch. Recovery failures leave the message placeholder in the timeline. [ADR 0007](../decisions/0007-extended-messaging.md)
