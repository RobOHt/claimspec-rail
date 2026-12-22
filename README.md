# ClaimSpec Rail

**Executable claims specifications, 5-stage multi-agent orchestration, rules-only Fast Pay outbox chaos simulator, property-based invariant & red-team suite, live `polygrade.com` audit, 64-case TS/Python SHA-256 parity harness, and runnable scoped stdio MCP server built for [Polygrade](https://polygrade.com/).**

- **Live Workbench:** https://roboht.github.io/claimspec-rail/
- **Canonical Spec:** `claimspec-rail-v2026.12.21` (`shared/spec_version.json`)
- **Bit-Exact TS <-> Python Parity Digest (64/64 cases):** `1da4cb279c5027927d1ba6b0703db0d938e6f35c90f6271fd869e6012b196b98`

![ClaimSpec Rail Live Workbench](docs/uat/01-lifecycle-eui-spec.png)

## Why This Exists

Built after auditing Polygrade's live public surfaces (`polygrade.com/`, `/authorization`, `/payment`, `/triage`, `/security`, `/integrations/mcp`, `/roi-calculator`, `claims-app.pro-pay.ai/login`, and CTO Eui Chung's December 21, 2026 executable specifications post and August 31, 2026 multi-agent orchestration post).

1. **Executable Claim Specifications & 12-Rule Authorization (`Lifecycle` tab):** Extends CTO Eui Chung's `evaluate_claim(claim, plan)` worked example (`$450` estimate minus `$100` service fee = `$350` net payable > `$300` remaining limit -> `MANUAL_REVIEW: EXCEEDS_REMAINING_LIMIT`) across all five Polygrade claim stages (FNOL, Pre-Dispatch Triage, 12-Rule Repair Authorization, Multi-Supplier Parts Routing across Marcone/Encompass/Reliable Parts/UED/RepairClinic/Amazon Business, and deterministic rules-only Payment & Fast Pay) with `Advisor` / `Co-pilot` / `Autopilot` progression and live CORS **U.S. CPSC SaferProducts Recall API** lookup.
2. **Event-Driven Payment Outbox Chaos Lab (`Payment Outbox` tab):** Implements the transactional outbox Payment Orchestrator diagram from Eui Chung's December 21 post, testing happy-path exact-cent ACH settlement (`$550.00 * 4.20% = $23.10` fee, `$526.90` net), duplicate `ClaimApproved` webhook redelivery deduped by idempotency key, gateway timeout retries with backoff, hard ACH failure compensating actions into a manual AP queue, mid-commit worker crash recovery, and pre-orchestrator invoice drift blocking.
3. **Property-Based Invariant Fuzzer & 12-Vector Red-Team Dashboard (`Property & Red-Team` tab):** Generates 1,000+ deterministic warranty claims to verify 8 universal business invariants (zero limit over-authorization, zero auto-approval on open CPSC safety recalls or exclusions or >60% replacement ratios, exact-cent double-entry ledger balance, TCPA `STOP` opt-out and ZIP-code quiet hours), alongside a 12-vector adversarial guardrails suite mirroring Polygrade's `RedTeamingPage`.
4. **Historical Claims Analysis Wedge & Fixed ROI Calculator (`Claims Analysis & ROI` tab):** Interactive 1,000-claim portfolio cohort across Appliance, AC, Water Heater, and Heating with CSV export, paired with a side-by-side comparison fixing four live bugs reproduced on `polygrade.com/roi-calculator` (all 6 modules OFF still claiming `$425,000/yr` savings, unclamped negative monthly claims `-500`, zero-volume fixed-stack drop, and stale `ProPay` strings).
5. **Live Public Audit (`Live Audit` tab):** Six reproducible findings from `polygrade.com` (`AUD-01` through `AUD-06`), including the `/authorization` 12-rule card flagging `Open recall: Yes` while recommending `Approve $243 (95%)` and citing `Rheem warranty terms` on a bake element, plus the homepage Fast Pay `$25.28` vs `$23.10` fee discrepancy and `Sub Zero` / `WRB329DMBM` Whirlpool model mismatch, each paired with drop-in fixes.
6. **64-Case TS/Python Parity Eval & Scoped Read-Only MCP Server (`Eval & MCP` tab):** Runs all 64 canonical fixtures identically in browser TypeScript and zero-dependency Python (`python/claimspec_eval.py`) to the same SHA-256 hash, plus an interactive and runnable stdio JSON-RPC 2.0 MCP server (`python/claimspec_mcp.py`) exposing 7 read-only tenant-scoped tools with `DENIED_TENANT_ISOLATION`, `DENIED_READ_ONLY`, and audit logging.

## Verification & Testing

```bash
# Install & build web workbench
npm install
npm run build

# Run TypeScript Vitest suite (19 tests) and 64-case CLI eval + 1,000-claim property fuzzer
npm test
npm run eval:ts

# Run zero-dependency Python parity CLI (must match TS SHA-256 bit-for-bit)
python python/claimspec_eval.py

# Run Python pytest suite (64-case parity, subprocess SHA-256 check, 1,000-claim fuzzer, stdio MCP server)
pytest python/test_claimspec.py -v

# Run standalone zero-dependency stdio MCP server
python python/claimspec_mcp.py
```

## Live End-to-End UAT Screenshots

Verified live in the T3 Code Chromium browser against `https://roboht.github.io/claimspec-rail/` with zero console errors:
- [`docs/uat/01-lifecycle-eui-spec.png`](docs/uat/01-lifecycle-eui-spec.png) — Claim Lifecycle tab with Eui Chung's `$450 / $300` worked spec and live CPSC lookup
- [`docs/uat/02-lifecycle-so86165-recall.png`](docs/uat/02-lifecycle-so86165-recall.png) — SO-86165 hard recall stop (`CPSC #25126`), Rheem brand-category alert, and Marcone `$110` routing
- [`docs/uat/03-outbox-duplicate-guard.png`](docs/uat/03-outbox-duplicate-guard.png) — Payment Outbox duplicate webhook deduped by idempotency key + balanced double-entry ledger
- [`docs/uat/04-property-fuzzer-redteam.png`](docs/uat/04-property-fuzzer-redteam.png) — 1,000-claim property fuzzer (`0` violations across 8 invariants) and 12/12 red-team guardrails
- [`docs/uat/05-cohort-roi-bug-diff.png`](docs/uat/05-cohort-roi-bug-diff.png) — 1,000-claim historical cohort and Fixed vs Live ROI Calculator (`$0` vs `$425,000` all-modules-OFF bug)
- [`docs/uat/06-eval-mcp-parity.png`](docs/uat/06-eval-mcp-parity.png) — 64/64 parity eval (`SHA-256: 1da4cb27...`) and scoped MCP cross-tenant isolation audit trail
