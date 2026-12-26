# Testing guide and acceptance plan

## Phase 1 checks

- `pnpm typecheck`, `pnpm test`, and `pnpm build:desktop` check types, request and sender validation, and Electron bundling. The default test run skips the real Synapse smoke test.
- `RUN_SYNAPSE_INTEGRATION=1 pnpm test:integration` checks two accounts and invalid credentials against local Synapse. Run `pnpm dev:setup` and `pnpm dev:users` first.
- `RUN_SYNAPSE_E2E=1 pnpm --filter @modern-messenger/desktop test:e2e` runs built Electron with the Chromium sandbox enabled. Build the desktop and prepare the local Synapse accounts first. The suite tests two independent profiles, restoration of the same device IDs, sign-out, development registration, and rejection of Linux basic-text storage. The registration case creates one disposable non-admin account on the local Synapse server. The suite needs a graphical session and an OS-backed credential store. CI uses Xvfb and a temporary GNOME keyring on its own D-Bus session.

On 2026-12-26, TypeScript checking, the desktop build, six Vitest boundary tests, one real Synapse integration test, and all three Electron end-to-end tests passed on Linux. Electron 45.8.2 with Synapse 1.167.1 and GNOME Secret Service restored Alice and Bob with their original device IDs, registered and signed out a local account, and blocked sign-in with basic-text storage. Hosted CI, Windows and macOS keychain behavior, and app upgrades remained open at the Phase 1 gate.

## Phase 2 checks

Run the Phase 1 checks and the full real-Synapse Electron suite against the generated loopback server. The messaging test creates disposable accounts and profiles, verifies devices over SAS, and inspects the room timeline returned by Synapse. It checks that the send gate rejects a joined clear room and a room with a third invitee, ciphertext survives both client restarts, and a message sent while the recipient is offline is available after reconnect. The test also exercises replies, edits, explicit read receipts, sync reconnect, the warning and explicit send approval for an unverified new device, and the fail-closed restart after deleting the local IndexedDB data.

A loopback relay forwards sends to Synapse and can withhold the event acknowledgement and sender sync. The test compares the two request paths and the event IDs Synapse returns to confirm that retry uses the original transaction ID. Playwright traces, screenshots, and videos are disabled for these tests. Use the generated local development server and scratch profiles only.

On 2026-12-26, TypeScript checking, the desktop build, nine Vitest boundary tests, one real Synapse smoke test, and all four Electron end-to-end tests passed on Linux with Electron 45.8.2, Synapse 1.167.1, and GNOME Secret Service. The raw Synapse timeline contained four `m.room.encrypted` events for the original text, reply, edit, and offline delivery. Retrying the original send returned the same event ID. Both restored profiles decrypted history and exchanged post-restart messages.

Hosted CI, Windows and macOS keychains, packaged app upgrades, and interoperability with an external Matrix client remain unverified. Phase 2 does not set up cross-signing or encrypted backup, so external cross-signing identity reset and recovery still need real-server validation. The local unsent queue lasts for the current run.

## Phase 3 checks

Run `pnpm dev:setup` to load the social module. Then run `RUN_SYNAPSE_INTEGRATION=1 pnpm test:integration` and `RUN_SYNAPSE_E2E=1 pnpm --filter @modern-messenger/desktop test:e2e --workers=1` with the built desktop and an OS-backed credential store. Running the Electron tests sequentially gives disposable account registrations time to stay within the development homeserver's rate limits.

The real-Synapse integration case uses three accounts and an extra device. It verifies unavailable presence before approval, an unrelated observer who shares a Matrix room, disabled native presence and directory search, and the difference between native invitation metadata and the app's private profile and status. It also exercises replayed friend actions, spoofed social identity, concurrent device preferences, account-wide Invisible with a stale setting on the other device, offline lease expiry, and independent blocks affecting future Matrix invitations.

The Electron case follows the UI from setting up a profile and sharing a code through accepting the friend request, seeing the sign-in notice, and watching the contact move offline when Invisible is set. It checks that groups and favourites survive restarting the app and that blocking removes the contact from the list.

On 2026-12-26, the development setup, TypeScript check, desktop build, ten Vitest boundary tests, both real-Synapse integration tests, and all five Electron end-to-end tests passed on Linux with Synapse 1.167.1, Electron 45.8.2, and an OS-backed Secret Service. This includes the existing encrypted chat, retry, verification, and restart checks.

Phase 3 runs on the private single-process Synapse deployment. Native Matrix membership, existing chat and receipt activity, and room invitation metadata can still be visible to participants. Avatar options are generated initials and colours. In-app sign-in notices only show transitions observed while the app is running. Cross-platform and packaged upgrade checks remain open.

## Phase 4 checks

Run the Phase 3 commands against the built desktop with the Chromium sandbox enabled and an OS-backed credential store. The new Playwright case uses disposable accounts and real Synapse. It exercises independently closing contacts and chat windows, denying cross-room requests, keeping drafts in their own windows, applying appearance preferences, and inserting an emoticon. It exchanges a nudge and wink between verified contacts, inspects the encrypted server events, and exercises burst rejection across a client restart. It checks incoming opt-out, mute, both sources of reduced motion, suppression of restored interaction banners, and that incoming alerts leave a hidden chat window hidden.

On 2026-12-26, TypeScript checking, the desktop build, 12 Vitest boundary tests, both real-Synapse integration tests and all six Electron end-to-end tests passed on Linux with Electron 45.8.2, Synapse 1.167.1 and GNOME Secret Service. Synapse stored the three interactions and the test message as four encrypted events. A local Linux notification service received the two generic native alerts. A scratch profile passed tray background close, reactivation and explicit quit. A scratch packaged Electron app registered and removed the Linux XDG startup entry. A repeat run hit Synapse’s login limit on a seeded account. All three authentication cases passed when rerun.

For installed-app desktop smoke tests, enable launch at login, sign out of the OS, and sign in again to confirm launch. Disable it and repeat. Verify tray reopening and quitting with **Keep running in the tray** enabled, plus native alert delivery and click routing with a chat unfocused or closed. Confirm the OS alert contains only the app name and generic wording. Check Windows toast registration, macOS signing and notification permissions, and Linux desktop-environment support. Record the OS and packaging format. Actual OS login, desktop notification clicks and the Windows and macOS checks remain open.

## Phase 5 checks

Run `pnpm typecheck`, `pnpm test`, `pnpm build:desktop`, and the Phase 3 real-Synapse integration and Electron commands. To run just the new desktop cases, use `RUN_SYNAPSE_E2E=1 pnpm --filter @modern-messenger/desktop test:e2e extended.spec.ts --workers=1` with a disposable local homeserver, an OS-backed keyring and the built desktop. The Electron tests create disposable accounts and profile directories.

- The group case checks joined-only history, encrypted timeline events, recovery IPC scope, room-scoped and Contacts search, consented reports, redaction, and blocking a participant. It inspects raw media from Synapse, checks that an invitee lacks access to the encrypted file event and tests saving the plaintext bytes as an authorised participant. The test substitutes a destination for the native save dialog. Vitest exercises file validation, media network scope and rejection of corrupted ciphertext.
- The recovery case checks that both original devices back up room keys and that a fresh device for each account sees an undecryptable event until valid recovery material is supplied. It checks wrong-key handling, backup import, recovered history, device token revocation and creation of a replacement backup after an explicit encryption reset.
- Windows and macOS keychain, dialog and packaged upgrade checks remain open. Password reset, account erasure and operator handling of reports remain Phase 6 work. Search covers the currently loaded history within the documented bounds. [Phase 5 decisions and limitations](decisions/0007-extended-messaging.md)

On 2026-12-26, TypeScript checking, the desktop build, 15 Vitest boundary and attachment tests, both real-Synapse integration tests and all eight Linux Electron end-to-end tests passed with Synapse 1.167.1, Electron 45.8.2 and GNOME Secret Service. Synapse stored the group’s text and file events as ciphertext. The invitee could fetch opaque media bytes with the media URL but could not access the corresponding room event with its decryption information. Both fresh devices restored history after entering the correct recovery keys. Synapse refused the revoked device’s token, and the recovered account successfully replaced its backup on explicit reset.

## Desktop refresh checks

On 2026-12-27, TypeScript checking, the desktop build, 15 Vitest boundary and attachment tests, and both real-Synapse integration tests passed. A headless Electron smoke test loaded sign-in, the coastal scene, portrait artwork and native icon in a scratch profile with the renderer sandbox enabled. Chromium checks with sample data covered the compact buddy list, presence groups, favourite shortcuts, contact group and friend code controls, local filtering, Chats shortcut focus, switching back to Contacts, the two-portrait chat layout, the background preference, emoticon insertion, alert sound envelopes and reduced motion at the minimum chat size. The full authenticated Electron suite and platform-native tray and audio playback checks were outside this run. [Desktop design review](decisions/0006-classic-desktop.md#desktop-design-review-before-phase-6)

After consolidating the app to one light design, the TypeScript check, desktop build and 15 Vitest tests passed again. The sign-in, Contacts and chat render checks confirmed all five palette colours with Chromium emulating a dark system preference. A sandboxed Electron smoke test opened a scratch profile saved with the former dark theme, verified its background, font and alert preferences, and confirmed the next preference save omitted the obsolete theme field.

## Phase 6 checks

- Run `bash infrastructure/production/test.sh` on a disposable Docker host. It uses an independent Compose project and temporary CA and verifies TLS, closed registration, public admin and federation exclusions, password reset and token revocation, social and media erasure, moderation reports, and restoration of the signing key, database, media and social state.
- Run `python3 infrastructure/production/probe.py https://matrix.example.org` from a separate network after deployment. Check firewall policy, ACME renewal, permitted encrypted client operations, and a fresh-host restore before inviting users. Exercise authenticated sync and media under representative load. The probe’s optional workload measures the client versions endpoint only.
- Run the [desktop release checks](RELEASE.md#acceptance-before-distribution) using two successive platform-signed packages. Unit tests cover signed update metadata acceptance and rejection of a tampered envelope, wrong signer, wrong target and expired metadata. The keyboard test checks sign-in focus order and the accessible error role.
- Run the [dependency and artifact inventory checks](RELEASE.md#desktop-releases). Save the results and consult the [operations runbook](OPERATIONS.md) for monitoring, data retention, recovery and incident rehearsals.

The local Phase 6 drill used PostgreSQL 17.12, Synapse 1.167.1 and Caddy 2.11.9 with a private staging CA. The final 100-request run with 10 workers measured 81.0 ms p95 for TLS and the client versions endpoint. A 50-pair authenticated sync and social read run with five workers measured 89.8 ms p95 per pair. The encrypted restore recovered a Matrix user, an encrypted timeline event, uploaded media bytes, a social profile and the original homeserver signing key. Terraform formatting and validation passed.

The desktop TypeScript check, 17 unit tests, two real Synapse integration tests and all nine sandboxed Linux Electron tests passed. The packaged Debian build launched with its sandbox enabled and hid the development account creation control. A disposable signing key verified the APT repository metadata. The final JavaScript dependency audit reported no known advisories, and CycloneDX inventories were generated for the runtime and workspace.

Operator-assisted recovery requires a pre-enrolled identity-verification channel. Production ACME, GCP provisioning and recovery, Windows and macOS signing and updates, full keyboard and screen-reader review, independently reviewed security and legal acceptance, and sustained load remain release gates.

## Pyramid and environment

Vitest covers TypeScript validation and real Synapse HTTP API checks. Playwright covers Electron windows and IPC. Docker Compose supplies Synapse and PostgreSQL. The privacy tests use isolated accounts, with extra devices to exercise account-wide choices. Reset each test namespace or use dedicated dev volumes. CI waits for health checks. Encryption claims require real Matrix networking. Cross-OS packaged-app smoke tests and manual accessibility review are planned. Record SDK, server and build versions and redact tokens and contents from logs.

| Requirement | Test grounded in observable behaviour | First required gate |
| --- | --- | --- |
| Authentication, registration | Two distinct accounts sign in on separate instances; wrong credentials fail; dev-only registration not exposed in production | 1 |
| IPC security | Arbitrary channel, cross-window/cross-origin sender, malformed/oversize input and unapproved URL rejected; sandbox/no Node verified | 1 |
| Encrypted message delivery/decryption | Send between two users, inspect raw server timeline for `m.room.encrypted` and absence of plaintext, receive/decrypt; unencrypted room send blocked | 2 |
| Offline messaging and restart/key persistence | Disconnect recipient, send, restart both independently, reconnect, decrypt history/new events with same device identity | 2 |
| Duplicate prevention/network recovery | Withhold the acknowledgement after server accepts send, retry with stable transaction ID; only one displayed event after resync; out-of-order events reconciled | 2 |
| Device verification | Compare SAS across devices and warn when an unverified device is added. Exercise cross-signing reset and device revocation in Phase 5. | 2/5 |
| Friend requests | Code submission without discovery results, mutual acceptance, repeat/decline/remove, and blocked-code suppression | 3 |
| Presence privacy | Two users, multiple devices; status and invisible transitions, idle/reconnect; unapproved accounts/API observe no actual online status | 3 |
| Nudge rate limit | Shared 30-second limit survives restart and window changes. Live ciphertext delivery, opt-out, mute, reduced motion and suppression of restored alerts | 4 |
| Attachment encryption | Upload with known marker, inspect homeserver media for no plaintext marker, decrypt as authorised recipient; reject malicious file previews | 5 |
| Blocking/reporting | Phase 3 blocks social discovery and future Matrix invitations. Phase 5 covers existing chat interactions and reporting with explicit consent for sharing plaintext | 3/5 |
| Group/recovery/search | Encrypted group invite + sync, backup restore onto new device, lost-key honest error, local search index privacy/deletion | 5 |
| Operational | Signed update rejection, no token/plaintext logs, federation restriction, recovery drill and backup restore | 6 |

Threat-model-driven security tests also include hostile remote URLs, CSP injection, malicious attachment payloads, wrong crypto store key, missing OS keychain, room without encryption state, wrong-account event routing and server device changes. Integration tests can use deterministic message markers for ciphertext inspection but must never print secrets in CI. At each milestone document observed pass/fail evidence and known limitations; Phase 0 validation is limited to documentation/link/consistency checks.
