# Production operations

## Account recovery and erasure

Keep a verified recovery route for each account from the provisioning session. Confirm against that record using a one-time challenge through the enrolled channel and record the verification and operator approval in the restricted case system. Deny recovery when the verifier cannot establish ownership. For compromised administrators, use a second authorized administrator and the incident procedure. The application’s encryption recovery key is separate from the account password.

From the private host terminal, acquire an administrator session for the approved operation, then run the appropriate command. Enter its token at the hidden prompt. Invalidate the administrative session when finished. Ensure the operator terminal is outside support recordings and session transcripts when displaying report text or entering credentials.

```bash
bash infrastructure/production/compose.sh exec synapse python /opt/production/account_admin.py reset-password '@name:matrix.example.org'
bash infrastructure/production/compose.sh exec synapse python /opt/production/account_admin.py erase-account '@name:matrix.example.org'
```

Use a randomly generated temporary password and deliver it through the approved secure channel. Have the user replace it over TLS. Reset revokes current device sessions and requires a new login. The user needs their existing encryption recovery key to recover encrypted backup history on a new device. Erasure deactivates the account, revokes devices, removes its encrypted server-side key backup and account data, marks the Matrix account erased, and deletes its uploads and live social data. Material already received or exported can persist. Matrix retains its account identifier and historical room state. The social store retains the identifier needed to reject work from an in-flight deactivated session. [Synapse user administration](https://element-hq.github.io/synapse/latest/admin_api/user_admin_api.html)

Keep a restricted case identifier and a record of completed erasures outside the homeserver backup so operators can replay changes before reopening a restored server. Review related reports and legal holds with the privacy owner. Existing encrypted backups expire under the backup policy. [Synapse media administration](https://element-hq.github.io/synapse/latest/admin_api/media_admin_api.html)

## Moderation and retention

Run `reports` through the same private operator command to see recent report IDs and timestamps, then `reports ID` to review the reason. A report can include a user-consented excerpt. Keep general incident records limited to case IDs, decision, date, and reviewer. Use the private Synapse Admin API for restrictions or suspensions under the reviewed policy. [Synapse reports API](https://element-hq.github.io/synapse/latest/admin_api/event_reports.html)

| Data | Policy |
| --- | --- |
| Local media | Synapse expires files after 90 days without access. Account erasure removes that uploader’s live files and thumbnails. |
| Redacted events and IP records | Synapse retains redacted content and client IP history for seven days. |
| Unredacted timeline, room state, account identifiers | Kept for the life of an active room or account and subject to Matrix room lifecycle and erasure semantics. Review the policy before onboarding real users. |
| Social data | Codes expire after 24 hours, pending contacts after seven days, online leases after 20 seconds. Cleanup runs as the social endpoint is used. Erasure removes social data except the deactivation marker. |
| Reports | Review daily. Expire reports older than 90 days with `expire-reports` and a repeated `--hold ID` for each approved exception. |
| Backups | Encrypted daily backup, retained for 30 days. Apply the same age limit to secondary copies. |

## Backups and recovery

Schedule a daily maintenance window for a consistent database dump and Synapse volume archive. Keep recovery objectives at a 24-hour data-loss target and a four-hour restoration target until measured with expected data sizes. Import the recovery public key on the server and keep the private key in the recovery environment. Verify the public-key fingerprint out of band.

```bash
export OLM_BACKUP_RECIPIENT=approved-full-openpgp-fingerprint
bash infrastructure/production/backup.sh /private/backups/2026-12-27
```

The script stops Caddy and Synapse, writes the PostgreSQL dump and Synapse state into separate encrypted files, and restarts both services. Upload the complete directory to restricted off-host storage. Record the source revision, pinned image digests and backup result separately. Alert if the last verified off-host backup is older than 26 hours.

Restore from the trusted backup store to a new Compose project and private host. Use the original homeserver name and database password with the same pinned software. The script decrypts into a private tmpfs or encrypted scratch directory, validates the archive and imports the database in one transaction. It leaves the proxy closed.

```bash
export OLM_PRODUCTION_PROJECT=openlivemessenger-recovery
export OLM_RESTORE_STAGING=/private/restore-scratch
OLM_FRESH_RESTORE=YES bash infrastructure/production/restore.sh /private/backups/2026-12-27
bash infrastructure/production/compose.sh up -d --wait synapse
```

Verify the signing key, room history, test authentication, encrypted key recovery, media and social state. Replay post-backup erasures and session revocations before reopening traffic. A restore can reintroduce old access tokens and credentials. Evaluate and revoke affected sessions before cutover. Run the public HTTPS probe after cutover and record elapsed time, data loss and exceptions.

## Incident response

1. Identify the affected release, data, deployment and start time from aggregate metrics and operator records. Assign an incident owner and a communications owner.
2. Pause enrollment or updates and stop the proxy if continued exposure outweighs availability. Preserve access-controlled evidence and avoid exporting request, contact or message data.
3. Contain and recover. Revoke affected sessions, rotate deployment and recovery credentials as needed, and verify application signing and backup integrity on clean machines. Publish a clean release with a higher version if rolling back a faulty update. If an update signing key is compromised, suspend its feed and distribute a new trust anchor through a trusted installer or signed package repository.
4. Restore on a clean host if needed and run acceptance probes. Notify affected users and required parties using the approved incident policy, record the findings and rehearse the affected control.

Collect host disk, memory and process health, proxy reachability, database capacity and backup age. Synapse aggregate metrics are available via `compose.sh exec` at `http://127.0.0.1:9000/_synapse/metrics`. Keep monitoring and administration behind operator access.
