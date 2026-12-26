# ADR 0001: Matrix/Synapse rather than a custom messaging protocol

Status: **approved for Phase 1** (2026-12-26). Hosted deployment remains subject to licensing and operations review.

Context: E2EE, offline/multi-device messaging, verification and media are costly and risky to rebuild. Decision: plan a single non-federated Synapse deployment with PostgreSQL, `matrix-js-sdk` and its supported Rust WASM crypto. Use Matrix for identity, rooms, sync, media, typing/receipts and crypto; no custom protocol. Alternative: proprietary websocket/FastAPI chat, rejected because custom cryptography and sync would sharply increase risk. Trade-offs: complex SDK, visible server metadata, Synapse AGPL/commercial licensing and operational load. Consequences: server inspection tests; legal review before hosting; no production security claim until reviewed. Federation remains off by default; future opt-in requires separate threat/privacy review.
