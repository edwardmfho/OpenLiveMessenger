# ADR 0008: Production deployment and releases

Status: Implemented for review. Hosting and cross-platform releases require approval and documented acceptance.

The portable deployment retains single-process Synapse and uses PostgreSQL for Matrix state and private SQLite for social state. Caddy handles TLS and public routing. No Synapse or database ports are published. The optional Google Cloud deployment runs the same Compose stack on one Shielded VM with a persistent disk and a separate encrypted-backup bucket. This keeps deployments portable and backups consistent across both stores. The single VM and the maintenance window needed for backups limit availability.

Production registration is closed. Operators provision invited users, verify requests on an enrolled recovery channel, and use Synapse administrative APIs over the private console. Synapse account erasure revokes devices and removes key backups. The social module transaction removes the account’s live social state and records deactivation so a previously authenticated request cannot recreate it. The operator verifies social erasure and removes the uploader’s media. Report retention and legal holds are handled through the private moderation workflow. [Operations](../OPERATIONS.md)

For signed desktop releases, distribute through a dedicated HTTPS origin with expiring Ed25519-signed manifests on macOS and Windows, explicit platform and architecture targets, SHA-512 artifact verification, and platform signing. Linux uses APT’s signed repository and native upgrade behavior. Signing and hosting credentials live outside the source tree. [Release process](../RELEASE.md)

The first local restore rehearsal used disposable accounts, a private test CA and an ephemeral OpenPGP key. Production domain, credentials, IAM, review outcomes and release signing identity must be supplied for the live acceptance gates. [Phase 6 testing](../TESTING.md#phase-6-checks)
