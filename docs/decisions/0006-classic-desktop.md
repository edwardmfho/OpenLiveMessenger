# ADR 0006 — Keep classic desktop features local and interactions encrypted

Status **Phase 4 implementation for owner review**.

Electron main owns the contacts window, up to 12 independent chat windows, the tray, notifications and local preferences. Opening the same room focuses its existing window. The account still has one hidden Matrix session renderer. Each chat window gets a room binding from main. Chat IPC can request only that room and its applicable verification flows. The contacts window owns account, social and settings commands and receives the conversation list. Main dismisses active native alerts and closes chat windows when the protected session ends.

Desktop appearance, notification, sound, interaction, reduced-motion and tray preferences are per local app profile and survive restart. Appearance uses bundled artwork, CSS backgrounds and system-font choices. The app accepts preset selections only. Emoticon artwork appears in the picker and inserts plain-text symbols into messages. The app mark, interaction drawings and brief noise-based alert effects are original. Launch at login uses the OS login-item API on Windows and macOS and an XDG autostart entry on Linux. It is available to installed apps. Platform permission prompts and desktop-environment support apply. [Electron login items](https://www.electronjs.org/docs/latest/api/app/#appsetloginitemsettingssettings-macos-windows) · [XDG autostart](https://specifications.freedesktop.org/autostart/latest/)

Nudges and winks use the timeline event type `com.openlivemessenger.interaction`. The version 1 payload has a kind, UUID and creation time. The SDK encrypts the type and payload, and the final request guard accepts only an encrypted Matrix room envelope. The sender must have current mutual contact approval in the app, a joined eligible encrypted room, and a verified device set. The receiver checks its mutual-contact view, the encrypted event and verified sender device, and the current room membership before offering an alert. Contact changes on other devices propagate through the social refresh interval. The homeserver can still see event timing and size.

Both kinds share one outbound interaction per 30 seconds across all rooms and a separate inbound cooldown of the same length. Both timestamps are local to the app profile and survive restart. The receiver deduplicates recent event IDs and interaction UUIDs, accepts fresh live events, and suppresses initial sync, reconnect catch-up, old timestamps and history pagination. A failed interaction can be sent again after the cooldown as a new interaction. Each app profile enforces its own limits. The homeserver sees an encrypted event envelope regardless of whether the content is a text message, nudge or wink.

Native alerts, alert sounds and incoming interactions start disabled. Native alerts show generic wording with no plaintext, room or sender name. A notification click can open the conversation after a fresh room check. Incoming alerts leave window focus and position alone. Live interactions show a short in-window banner in an open chat, with a static visual when system or app reduced motion is active. A closed chat can surface a generic native alert with the relevant settings enabled. Banners are transient and require a live interaction. Native alert and sound dispatch share a three-second profile-wide throttle.

Tray availability and notification presentation depend on the desktop. Tray use is opt-in for background operation. App exit and session failure clean up associated windows and alerts. Packaged startup, notification activation and tray behavior across operating systems remain part of release validation. [Electron tray](https://www.electronjs.org/docs/latest/api/tray/) · [Electron notifications](https://www.electronjs.org/docs/latest/api/notification)

## Desktop design review before Phase 6

The initial review used Windows Live Messenger 2009 (Wave 3) as a historical reference. Its separate conversation windows were a closer fit for this app than the tabbed conversations introduced in the 2011 release. The table records the baseline before the desktop refresh. [Windows 7 Product Guide, p. 48](https://core-docs.s3.amazonaws.com/documents/asset/uploaded_file/607323/OS_Windows7ProductGuide.pdf#page=48) · [Windows Live Essentials 2011 review](https://arstechnica.com/information-technology/2010/10/windows-live-essentials-2011-brings-good-bad-in-equal-measure/)

| Area | Findings |
| --- | --- |
| Sign-in | Modern Messenger used a Matrix homeserver, username and password form. The Windows Live Messenger screen used a Windows Live ID and had options to remember the account and sign in automatically. [Windows 7 sign-in walkthrough](https://www.dummies.com/article/launching-windows-live-messenger-for-the-first-time-in-windows-7-206335/) |
| Contacts | Both apps showed a profile, presence and contact groups. The 2009 reference gave contact search and favourites prominent positions. Modern Messenger put Matrix invitations and recent conversations above the buddy list. With one conversation and two sample contacts, the first contact was below the fold in a 450 × 660 content viewport. [Contemporary Wave 3 review and screenshots](https://assets.locaweb.com.br/revista/Locaweb13.pdf#page=21) |
| Conversation | Both apps opened conversations in separate windows. The 2009 reference paired a transcript with persistent display pictures and a composer toolbar. Modern Messenger used a Matrix ID heading, left- and right-aligned message bubbles, and visible encryption and device-verification controls. [Windows 7 Product Guide, p. 48](https://core-docs.s3.amazonaws.com/documents/asset/uploaded_file/607323/OS_Windows7ProductGuide.pdf#page=48) |
| Artwork and sound | The baseline used a CSS header mark, generated initials, CSS backgrounds and interaction drawings. The tray icon was drawn in code, toolbar icons came from Lucide, and the emoticon picker displayed plain-text symbols. Alerts were synthesized from filtered noise. |

The desktop refresh puts the buddy list in a 364-pixel-wide default window, with a profile banner, contact search and a shortcut to friend codes above the list. Favourite chats have quick links above the Online and Offline groups. The account controls and connection status sit beneath the scrollable list. Separate chat windows use a transcript with inline sender and time, a portrait column on the right and a composer toolbar above the message field. A smile emoji at the start of the toolbar opens the emoticon picker above the message field. Chat windows derive initials from the account and room identifiers already available in that window.

The app uses one light design with `#A7D7F9` for scene surfaces, `#FFFFFF` for content, `#6AAFE6` for the accent, `#F2F6FA` for secondary panels and `#4B4B4B` for body text. Electron is set to light appearance. Existing profiles retain their other desktop preferences when the obsolete theme field is read. The same original app mark is bundled for the header, windows, tray and native notifications. The coastal scene appears on sign-in, and **Blue-hour coast** is an optional chat background alongside Plain, Graph paper and Colour wash. Portrait tiles use bundled artwork with pastel colour tints and initials. The emoticon picker and in-window interactions use original CSS illustrations. Message, nudge and wink sounds use distinct filtered-noise envelopes. [Electron appearance settings](https://www.electronjs.org/docs/latest/api/native-theme#nativethemethemesource)

Profile and chat headers use translucent highlights over the pale blue scene colour. Portrait frames, buttons and toolbars use beveled edges, while the transcript and text fields have inset shading on white surfaces. Buttons use an inset shadow for the pressed state.

The built-in ImageGen tool generated the [coastal artwork](../../apps/desktop/public/assets/harbour.webp) and [default portrait](../../apps/desktop/public/assets/portrait.webp). Both were resized and encoded as WebP for bundling.

<details>
<summary>Coastal artwork generation prompt</summary>

> Use case: photorealistic-natural. Create one original ultra-wide header photograph for a desktop chat app, with a 2.7:1 crop of a calm Southern Ocean inlet at blue hour. Quiet indigo water and soft turquoise haze, terraced cliffs and one pale warm window of light on a tiny headland at the far right. Keep the left third deep blue and uncluttered for white app text. Subtle natural film grain, believable coastal weather, sweeping panoramic composition, rich deep navy and petrol blue. Keep enough of the scene around the horizontal middle for a shallow banner crop. No people, no typography, no graphics, no trademarks, no references to existing software artwork.

</details>

<details>
<summary>Default portrait generation prompt</summary>

> Use case: stylized-concept. Create a square original default profile picture for a desktop messenger. One anonymous frosted ceramic bust with a simple oval head and angular shoulders, like a hand-crafted small desk sculpture, facing slightly to the left. Matte pale ivory glazed surface, one subtle cool-blue edge light, and a quiet desaturated slate-blue studio backdrop, with a trace of natural shadow underneath. Strong legible silhouette even as a 24-pixel cropped thumbnail. Position the sculpture centrally with a little negative space to the edges and no visible face details. No graphics, letters, decorative frames, watermark, brand or existing app artwork.

</details>
