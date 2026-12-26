# Repository working agreements

Phase 0 is documentation only. Do not start Phase 1 until the owner approves the architecture and roadmap. Consult `docs/ROADMAP.md` for gates, `docs/decisions/` for decisions, and `docs/security/THREAT_MODEL.md` before security-sensitive changes. Keep documentation accurate; distinguish planned from implemented features.

For subsequent milestones: use strict TypeScript, keep Matrix SDK state in one isolated session owner per signed-in account, keep the renderer sandboxed, validate every IPC call, fail closed on encryption and secret-store failures, and use original artwork/sounds only. Do not log message plaintext, secrets or access tokens. Never commit production secrets or generated dev credentials. Prefer real Synapse integration tests to mocks for messaging claims. Complete and test one approved phase at a time and report its limitations before starting the next. Avoid optional services and packages without demonstrated need.
