# Product requirements — Phase 0 baseline

## Purpose and audience

A lightweight cross-platform desktop application for people who want a small, personal contact list and spontaneous, private conversations. Nostalgic, compact desktop UI with original branding/assets; no Microsoft affiliation, ad feed, algorithmic ranking, or AI. Windows, macOS, and Linux are targets; exact minimum OS versions and distribution channels remain open.

## Outcomes

- Contacts appear by presence (online/offline sections) with available, busy, away, invisible and offline states and a personal status line.
- One-to-one and group chats are encrypted by default, available across devices and after reconnection. Connection and sync status remain visible; no silent plaintext fallback.
- Contact list and conversations eventually function as independent desktop windows, with accessible, rate-limited opt-in nostalgic interactions.
- User controls for privacy, verification, notifications, profile, blocking, deletion and recovery are understandable.

## Scope by milestone

| Phase | User-visible outcome | Out of scope until later |
| --- | --- | --- |
| 0 | Reviewed plan and risks | Executable product |
| 1 | Two independent instances authenticate against local Synapse; sign-in/register and connection state | Claiming secure messaging, contacts, recovery |
| 2 | Encrypted private chat, restart/offline sync, verification and identity warnings | Social graph, groups, attachments |
| 3 | Authorised contacts, requests, groups/favourites, profiles/presence/privacy | Windows, winks, extended messaging |
| 4 | Separate windows, tray, nudges, winks, chat backgrounds, sounds | Unimplemented advanced security features |
| 5 | Encrypted groups/attachments, multi-device, key backup/recovery, device management, blocking/reporting, local search, message redaction | Signed distribution, server account erasure and password reset |
| 6 | Reviewed release candidate, infrastructure, updates, performance, backup | Claim of audited security without audit |

Account deletion, password recovery and packaged startup behavior require UX acceptance before release; see roadmap. Registration must be disabled outside a controlled local environment until anti-abuse and policy design exist. Matrix user IDs are canonical; usernames must be unique within the chosen homeserver namespace. E2EE is an acceptance condition for *every* production chat, not merely an option.

## UX and accessibility

Screens include sign-in, registration, contacts, private chat, group chat, profile editing, discovery, settings, security and devices, and connection status. The compact desktop interface uses a light blue and white palette with restrained borders and gradients. It supports keyboard navigation, screen-reader labels, reduced motion and controls to mute or opt out of nudges and winks. Presence is legible without relying on colour alone. Artwork, audio and interface assets follow the project’s original-asset policy.

## Open product decisions (owner approval required before implementation where relevant)

1. Working name, original brand/assets, supported OS versions and release channels? Phase 1 can use a neutral temporary name, but release identity must be decided for signing/updates.
2. Account policy: closed/invite-only vs open registration, password reset identity proof (email? admin?), handle changes, deletion retention/legal obligations? Default proposal: local development registration only; production invite-only until reviewed.
3. Phase 3 presence is contacts-only. Invisible suppresses presence and sign-in notices across the account. Messaging and explicit read receipts may reveal activity to participants.
4. Phase 3 contact approval is mutual. A friend request uses a single-use code. Matrix chat invitations and the friendship graph have separate consent.
5. Multi-device backup: recovery phrase UX and backup defaults; what is the expected behavior when keys are irrecoverably lost? Default: no recovery of old ciphertext, clear warning; account reset does not recreate lost keys.
6. Server operator/trust model: strictly single self-hosted domain or administrator-controlled private network of homeservers? Default: one non-federated server; see metadata caveats.
7. Accessibility and asset policy for custom fonts/emoticons/backgrounds, file limits, abuse reporting and group invite policy? Default: strict file allowlist/size limits, no remote executable content.
8. Whether presence/history and media metadata may be retained by the homeserver; define policy and privacy notice before deployment.

## Success metrics (not promises)

Phase gates in [ROADMAP](../ROADMAP.md) are measurable tests, not estimates of deployed capability. Product quality targets (performance, latency, accessible coverage) require hardware, network and user research baselines in Phase 1. No telemetry of plaintext messages.
