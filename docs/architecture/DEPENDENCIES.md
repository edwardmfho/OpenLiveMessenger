# Dependency compatibility and licensing assessment

Research snapshot: **2026-12-25**, npm `/<package>/latest`, PyPI `/pypi/<project>/json`, and upstream source linked below. Registry snapshots are not lockfiles and do not prove platform compatibility, security or future maintenance; re-check at each phase gate, pin exact versions and transitive lockfile, audit native/WASM releases and licenses.

| Dependency | Registry latest at snapshot | Reported license / engine | Assessment |
| --- | --- | --- | --- |
| Electron | 45.8.2 | MIT; Node >=22.12 | Appropriate; verify embedded Node/Chromium, sandbox/OS keychain support on each OS |
| React | 19.3.1 | MIT | Appropriate; renderer only |
| TypeScript | 7.1.2 | Apache-2.0; Node >=16.20 | Strict TS; confirm Vite and type tooling support this new major before pinning |
| Vite | 8.4.6 | MIT; Node ^20.19 or >=22.12 | Choose Node >=22.12; validate Electron renderer/main bundling |
| `@vitejs/plugin-react` | 6.4.0 | MIT; Node ^20.19 or >=22.12 | Pin compatible Vite peer; confirm actual peer requirements |
| Tailwind CSS / `@tailwindcss/vite` | 4.3.5 / 4.3.5 | MIT | v4 differs from v3 setup; design tokens via CSS; verify build integration |
| Zustand | 5.1.1 | MIT; Node >=12.20 | UI state only; Matrix sync remains authoritative |
| `matrix-js-sdk` | 45.4.0 | Apache-2.0; Node >=22 | Depends on Rust WASM crypto 19.3.1; use `initRustCrypto`, not legacy Olm or an unaudited cryptographic implementation |
| `@matrix-org/matrix-sdk-crypto-wasm` | 19.3.1 | Apache-2.0; Node >=18 | Transitive SDK version pinned in SDK metadata; check WASM CSP/build loading, license of bundled transitive code |
| `@matrix-org/matrix-sdk-crypto-nodejs` | 0.8.0 | Apache-2.0; Node >=24 | **Not** a drop-in replacement for SDK's WASM crypto; mismatched engine vs chosen Node baseline; avoid until verified |
| Vitest / Playwright | 5.1.2 / 1.66.1 | MIT / Apache-2.0; Node ^22.12/^24/>=26 / >=20 | Node 22.12 meets both; verify Electron Playwright fixture and CI OS support |
| pnpm | 12.30.1 | MIT; Node >=18 | Corepack pin and lockfile; pnpm workspace |
| Synapse | 1.167.1 (PyPI) | `AGPL-3.0-or-later OR LicenseRef-Element-Commercial`; Python >=3.11,<4 | **Legal review before hosted service or code modification**; check actual image/source distribution and obligations, commercial terms if needed |
| PostgreSQL | version/image not pinned | PostgreSQL License (verify exact image components) | Prefer Synapse-supported major; pin digest after compatibility validation |
| Synapse module API and Python SQLite standard library | Bundled with Synapse 1.167.1 | Covered by the Synapse and Python runtime review | Phase 3 contacts and presence. No extra runtime dependency |
| Electron `safeStorage` | bundled with Electron | Electron MIT | Linux may offer `basic_text` fallback: explicitly reject; verify macOS Keychain/Windows DPAPI/Linux Secret Service behaviour |

`matrix-js-sdk` v45.4.0 source exposes `initRustCrypto({useIndexedDB, cryptoDatabasePrefix, storageKey})`; it warns to ensure only one MatrixClient instantiates the crypto database at a time. IndexedDB persistence and at-rest protection need an Electron spike. The Node-only crypto addon reports Node >=24 while the WASM bundle reports >=18; avoid assuming compatibility solely from engine ranges. A running Electron build, persisted encrypted two-user chat and CI across all supported OS targets are the release evidence.

**Maintenance check:** GitHub latest-release metadata observed on 2026-12-25: matrix-js-sdk v45.4.0 (published Dec 17), Synapse v1.167.1 (Dec 17), Electron v45.8.2 (Dec 18), Vite v8.4.6 (Dec 24), React v19.3.1 (Oct 14). These projects have recent releases, not proven support, compatibility, or security. Other dependencies were checked for registry availability only; before implementation check issue trackers, support policy, CVEs/advisories, package provenance, actual peer constraints and license notices/SBOM; license-test distribution artifacts. Synapse dual-license terms require counsel/owner approval. GitHub Actions, Docker Compose, GCP, proxy, signing and update providers require separate operating/terms review.

Sources: [npm registry](https://registry.npmjs.org/), [PyPI](https://pypi.org/), [matrix-js-sdk v45.4.0 client init API](https://github.com/matrix-org/matrix-js-sdk/blob/v45.4.0/src/client.ts), [Matrix spec](https://spec.matrix.org/latest/client-server-api/), [Synapse configuration](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html), [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), [Synapse licensing](https://github.com/element-hq/synapse). No package installation or test run occurred in Phase 0.
