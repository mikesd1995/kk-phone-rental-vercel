# Control-plane shard source reconciliation — 2026-11-29 ICT

Status: SOURCE RECONCILED / NO LIVE CHANGES / RELEASE HOLD.

- Actual active Supabase project is the existing unified inbox control plane (pinned by server/admin-write-control-oidc.js), not the inactive legacy runtime ledger. Provider Edge Function version 2, digest 094636dc5d81aa12fa364826a290642293ee76eda2033283b7136c0fc39f82b9, exact index.ts Git blob 6d3b52c2d31ec55206b20e808018027c0d87b4e0. Recovered on #889 commit e25672eec73c85d5c64077072b1ad7eff2b4a5c8; identical to donor #680 HEAD 07e6de1c82e106470959acd17679c032cf2b55fc.
- The provider migration ledger stores one exact SQL statement string per migration; both were compared byte-for-byte with donor #680. Recovered using the **provider-applied** versions below, not the historical draft filenames. The original comment saying proposed/not applied is preserved verbatim for provenance; it is no longer the live status.

| Applied version | Original donor file | Exact Git blob |
|---|---|---|
| 20261010155350 kk_ultradeep_shard_readonly_runtime_20261010 | 20261010002000_ultradeep_readonly_scan_shards.sql | 8b5bf10412dba1fcadd458411d586c6c68779392 |
| 20261010155501 kk_ultradeep_shard_service_role_immutable_acl_20261010 | 20261010162000_ultradeep_readonly_shard_privilege_lockdown.sql | 2a27efe12e545792598d6c556f4f3accdf561413 |

Live SELECT inspection confirmed typed commands, shard table constraints including PK/FK, hash/range/zero-write checks, RLS and immutable service-role SELECT/INSERT; all eight admin/ultra-deep RPCs SECURITY DEFINER with empty search_path, anon/authenticated EXECUTE false, service_role true. Historical 9 read-only commands, 1 COMPLETE / 8 FAILED, 0 shard receipts, 0 business write receipts. This is infrastructure inventory, not live runtime acceptance.

**Do not reapply migrations, repair remote migration history, or deploy the edge function merely because source files now exist.** Other historical migration versions still require separate provenance reconciliation. No native queue command, receipt, live business write, paid service, or deployment was created. Source #680 remains open/draft; only these verified artifacts have been reconciled. Native OIDC, end-to-end checkpoint execution, current provider availability, candidate queue, independent owner approval and release acceptance remain required.

Historical provenance: https://github.com/mikesd1995/kk-phone-rental-vercel/issues/368#issuecomment-6099472447

## New candidate-only checkpoint contract

Canonical sorted JSON SHA-256 is sent in the V1 wire envelope; JSONB key reordering cannot invalidate an otherwise exact receipt. Full task identity includes executor version, direct URL, date windows, and bounded query policy. Actual V2 provider executor result flags/truncation are required. OIDC bridge requires exact command/receipt identity and explicit zero-write counters; a 20-row live list is potentially truncated and is not complete. No HTTP ingress, command claim, native checkpoint write, or FULL authority is enabled by this change.

## Machine ingress hardening (candidate only)

Queue UUID is not authentication. Full-read-only GET and POST now require a separate >=32-character dispatch bearer (not configured by this recovery); exact typed command ID/month/kind/commit receipt; explicit zero writes; successful terminal persistence acknowledgement. Commit flags are not owner approval. Duplicate/conflicting selectors fail before claim. Shard HTTP dispatch remains blocked until native acceptance. A wrong-kind claim from a valid operator can still consume the queue state because the live legacy claim RPC is not typed at input: use only FULL_READ_ONLY command IDs; typed pre-claim RPC is a future native gate. Unconfirmed terminal responses must be reconciled rather than retried as FAILED.
