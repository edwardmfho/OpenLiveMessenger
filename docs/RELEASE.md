# Desktop releases

Build from a reviewed commit with Node 26 and the pinned pnpm toolchain. Use protected signing machines and release storage. Treat the Electron bundle, JavaScript dependency tree, packaging tools, and production images as separate review surfaces.

```bash
pnpm install --frozen-lockfile
pnpm audit --audit-level high
pnpm sbom --prod --sbom-format cyclonedx --sbom-type application --out runtime.cdx.json
pnpm sbom --lockfile-only --sbom-format cyclonedx --sbom-type application --out workspace.cdx.json
```

Scan each pinned production image and the packaged artifact on the release host with the approved vulnerability and SBOM scanner. For example, use `trivy image --severity HIGH,CRITICAL --exit-code 1 IMAGE@DIGEST` and `trivy image --format cyclonedx --output image.cdx.json IMAGE@DIGEST`. Review Electron and Chromium advisories and available upstream licenses separately. Save the SBOMs, scanner versions, commit ID, artifacts and checksums with the release evidence. Confirm the release and hosting license terms with counsel.

## macOS and Windows

Use native runners with a stable product and signing identity. Set `OLM_RELEASE_SETTINGS` to an absolute path outside the checkout with exactly these fields. The file contains public verification material. Set `feed` to the approved HTTPS distribution prefix for the channel, including its final slash.

```json
{
  "feed": "https://updates.example.org/desktop/stable/",
  "publicKey": "PEM-encoded Ed25519 public key",
  "windowsCertificates": ["sha256-fingerprint-of-the-DER-code-signing-certificate"]
}
```

On macOS, install a Developer ID Application signing identity and configure `APPLE_KEYCHAIN_PROFILE` or the App Store Connect API key location and IDs for notarization. On Windows, set `OLM_WINDOWS_PUBLISHER` to the certificate’s distinguished name. Configure an approved Electron Builder signing provider, such as the native certificate store or cloud-backed signer, and pin the SHA-256 digest of the signing leaf certificate in the settings. The client verifies the Authenticode signature against Windows trust and this pinned digest. To rotate certificates, first release an update that trusts the current and next certificate while it can still be signed by the current one. [Electron code signing](https://www.electronjs.org/docs/latest/tutorial/code-signing) · [Electron Builder signing](https://www.electron.build/docs/features/code-signing/code-signing-win/)

```bash
pnpm --filter @modern-messenger/desktop package --arm64
pnpm --filter @modern-messenger/desktop package --x64
```

Verify the macOS app with `codesign --verify --deep --strict`, Gatekeeper and notarization checks. Verify the installer and executable with the Windows SDK `signtool verify /pa /all`. Mount or install the native artifacts in disposable profiles and validate publisher, version and trust before signing their update metadata. [Apple notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

On the release signing machine, set `OLM_UPDATE_SIGNING_KEY_FILE` to the protected Ed25519 key file. Sign the verified macOS ZIP or Windows EXE with the platform and architecture it was built for. Publish the immutable, versioned artifact to the corresponding `darwin/arm64/`, `darwin/x64/`, `win32/arm64/` or `win32/x64/` directory under the feed. Publish its `release.json` last and use short cache times for metadata.

```bash
node apps/desktop/release/sign-update.mjs darwin arm64 Modern-Messenger-0.2.0-arm64.zip release.json 10
```

The application checks for updates in the background 30 seconds after launch and daily while running. It requires a signed, current, platform-specific envelope and a matching artifact hash. Use separate staging and production feeds and start with a limited rollout. Refresh the signed metadata before 30 days. A rollback is a new higher version built from reviewed source. Restrict publication access and keep the signing key separate from web hosting. [Electron update behavior](https://www.electronjs.org/docs/latest/api/auto-updater)

## Linux

Set `OLM_RELEASE_HOMEPAGE` and `OLM_LINUX_MAINTAINER` to the reviewed homepage and contact. Build Debian packages on Linux. Stage them in a new repository directory using a trusted APT signing key. The signer requires GnuPG and `apt-ftparchive`. Distribute the repository key fingerprint through a trusted channel.

```bash
pnpm --filter @modern-messenger/desktop package --x64
OLM_APT_SIGNING_KEY=approved-full-openpgp-fingerprint bash apps/desktop/release/sign-apt.sh \
  /path/to/new/repository apps/desktop/dist/Modern-Messenger-0.2.0-amd64.deb
```

Publish immutable packages before updating the signed `InRelease` and package indexes. Install and upgrade through the APT repository with a dedicated `signed-by` keyring. Use the distribution’s update policy for automatic upgrades. Refresh signed APT metadata within 30 days.

## Acceptance before distribution

Install each native package from a clean machine. Test update from an older signed release, handling of mismatched key or certificate, corrupted and expired metadata, wrong platform, interrupted download, reconnection, a lower version at the feed, and a subsequent valid higher version. Check that preexisting login, keychain access and decrypted history survive. Record platform, OS version, architecture, signature result, version before and after and any permission prompts. Validate application notifications, startup controls, tray, keyboard-only navigation, screen-reader labels, focus return, reduced motion and text scaling. Release requires independent application and infrastructure security review, licensing approval, privacy review, and sign-off for the supported platforms.
