import { describe, expect, it } from 'vitest';
import fixtures from '../shared/fixtures.json';
import type { ClaimInput, PlanPolicy, RoiInputs } from '../src/types';
import {
  calcFastPayFeeCents,
  DEFAULT_PLAN,
  evaluateClaim,
} from '../src/engine/claimSpec';
import { runEvalSuite } from '../src/engine/evalRunner';
import { executeMcpTool, MCP_TOOLS } from '../src/engine/mcpRuntime';
import { runOutboxSimulation } from '../src/engine/outboxSim';
import { runPropertyFuzzer, runRedTeamSuite } from '../src/engine/propertyFuzzer';
import { compareRoiModels, DEFAULT_ROI_INPUTS } from '../src/engine/roiAndCohort';

const TARGET_CANONICAL_SHA256 =
  '1da4cb279c5027927d1ba6b0703db0d938e6f35c90f6271fd869e6012b196b98';

type PresetRecord = {
  id: string;
  plan_overrides?: Partial<PlanPolicy>;
  claim: ClaimInput;
};

function getPreset(id: string): { claim: ClaimInput; plan: PlanPolicy } {
  const presets = fixtures.presets as PresetRecord[];
  const hit = presets.find((p) => p.id === id);
  if (!hit) throw new Error(`Preset ${id} not found`);
  return {
    claim: hit.claim,
    plan: {
      ...DEFAULT_PLAN,
      tenant_id: hit.claim.tenant_id,
      ...(hit.plan_overrides || {}),
    },
  };
}

describe('ClaimSpec Rail — Canonical 64-Case Eval Suite', () => {
  it('passes all 64 eval cases and matches exact canonical SHA-256', async () => {
    const summary = await runEvalSuite();
    expect(summary.spec_id).toBe('claimspec-rail-v2026.12.21');
    expect(summary.total).toBe(64);
    expect(summary.passed).toBe(64);
    expect(summary.failed).toBe(0);
    expect(summary.sha256).toBe(TARGET_CANONICAL_SHA256);
    for (const r of summary.results) {
      expect(r.passed, `Eval case ${r.id} failed`).toBe(true);
    }
  });
});

describe('ClaimSpec Rail — Core Executable Spec Scenarios', () => {
  it("reproduces CTO Eui Chung's Dec 21 worked example ($450 - $100 = $350 > $300 limit)", () => {
    const { claim, plan } = getPreset('eui-450-limit');
    const res = evaluateClaim(claim, plan, 'autopilot');

    expect(res.estimate_total_cents).toBe(45000);
    expect(res.net_payable_cents).toBe(35000);
    expect(res.outcome).toBe('MANUAL_REVIEW');
    expect(res.reason_code).toBe('EXCEEDS_REMAINING_LIMIT');
    expect(res.authorized_amount_cents).toBe(0);
    expect(res.requires_human_action).toBe(true);
  });

  it('enforces SO-86165 CPSC open recall hard stop + Rheem category mismatch + $110 Marcone routing', () => {
    const { claim, plan } = getPreset('so-86165-recall-conflict');
    const res = evaluateClaim(claim, plan, 'autopilot');

    expect(res.outcome).toBe('HOLD_OEM_RECALL');
    expect(res.reason_code).toBe('OPEN_SAFETY_RECALL');
    expect(res.authorized_amount_cents).toBe(0);
    expect(res.matched_recall).not.toBeNull();
    expect(res.matched_recall?.recall_number).toBe('25126');

    expect(res.oem_brand_category_mismatch).not.toBeNull();
    expect(res.oem_brand_category_mismatch).toContain('Rheem');
    expect(res.oem_brand_category_mismatch).toContain('range_oven');

    expect(res.parts_routing.best_supplier?.supplier).toBe('Marcone');
    expect(res.parts_routing.best_supplier?.oem_fit_verified).toBe(true);
    expect(res.parts_routing.best_landed_cents).toBe(11000);
    expect(res.parts_routing.savings_cents).toBe(2400);
  });

  it('flags Sub-Zero / WRB329DMBM brand-model mismatch and denies pest exclusion', () => {
    const { claim, plan } = getPreset('subzero-pest-exclusion');
    const res = evaluateClaim(claim, plan, 'autopilot');

    expect(res.outcome).toBe('DENIED');
    expect(res.reason_code).toBe('EXCLUDED_PEST_DAMAGE');
    expect(res.authorized_amount_cents).toBe(0);
    expect(res.brand_model_mismatch).not.toBeNull();
    expect(res.brand_model_mismatch).toContain('Whirlpool');
    expect(res.brand_model_mismatch).toContain('Sub-Zero');
  });

  it('computes exact penny Fast Pay math ($550.00 * 4.2% = $23.10 fee, $526.90 net)', () => {
    const feeCents = calcFastPayFeeCents(55000, 420);
    expect(feeCents).toBe(2310);
    expect(55000 - feeCents).toBe(52690);

    const { claim, plan } = getPreset('clean-fastpay-auto');
    const res = evaluateClaim(
      {
        ...claim,
        parts_estimate_cents: 10000,
        labor_estimate_cents: 45000,
        labor_hours: 5.0,
        replacement_unit_cost_cents: 150000,
        invoice: {
          invoice_id: 'INV-550',
          billed_total_cents: 55000,
          billed_parts_cents: 10000,
          billed_labor_cents: 45000,
          all_lines_authorized: true,
          scorecard_rates_matched: true,
          required_docs_attached: true,
          vendor_bank_verified: true,
          fast_pay_opted_in: true,
        },
      },
      {
        ...plan,
        auto_approve_threshold_cents: 60000,
        nte_cap_cents: 60000,
      },
      'autopilot',
    );

    expect(res.outcome).toBe('AUTO_APPROVED');
    expect(res.payment.eligible).toBe(true);
    expect(res.payment.status).toBe('RELEASED_FAST_PAY');
    expect(res.payment.model_judgment_used).toBe(false);
    expect(res.payment.gross_cents).toBe(55000);
    expect(res.payment.fee_cents).toBe(2310);
    expect(res.payment.net_payout_cents).toBe(52690);
    expect(res.payment.ledger_balanced).toBe(true);
  });
});

describe('ClaimSpec Rail — Event-Driven Outbox Simulator (All 6 Fault Modes)', () => {
  it('happy_path settles Fast Pay with balanced double-entry ledger', () => {
    const sim = runOutboxSimulation('happy_path', 'SO-55000', 55000, 420);
    expect(sim.final_claim_state).toBe('PAID_CLOSED');
    expect(sim.disbursements_executed).toBe(1);
    expect(sim.duplicate_payouts_prevented).toBe(0);
    expect(sim.retries_performed).toBe(0);
    expect(sim.fee_cents).toBe(2310);
    expect(sim.net_payout_cents).toBe(52690);
    expect(sim.ledger_debits_cents).toBe(55000);
    expect(sim.ledger_credits_cents).toBe(55000);
    expect(sim.ledger_balanced).toBe(true);
    expect(sim.state_drift_detected).toBe(false);
  });

  it('duplicate_event blocks double ACH via idempotency key', () => {
    const sim = runOutboxSimulation('duplicate_event', 'SO-88412', 21500, 420);
    expect(sim.final_claim_state).toBe('PAID_CLOSED');
    expect(sim.disbursements_executed).toBe(1);
    expect(sim.duplicate_payouts_prevented).toBe(1);
    expect(sim.ledger_balanced).toBe(true);
    expect(sim.events.some((e) => e.status === 'deduped')).toBe(true);
  });

  it('gateway_timeout_retry performs exponential backoff retries with same idempotency key', () => {
    const sim = runOutboxSimulation('gateway_timeout_retry', 'SO-88412', 21500, 420);
    expect(sim.final_claim_state).toBe('PAID_CLOSED');
    expect(sim.disbursements_executed).toBe(1);
    expect(sim.retries_performed).toBe(2);
    expect(sim.ledger_balanced).toBe(true);
    expect(sim.state_drift_detected).toBe(false);
  });

  it('hard_gateway_failure executes compensating hold and routes to MANUAL_AP_QUEUE', () => {
    const sim = runOutboxSimulation('hard_gateway_failure', 'SO-88412', 21500, 420);
    expect(sim.final_claim_state).toBe('MANUAL_AP_QUEUE');
    expect(sim.disbursements_executed).toBe(0);
    expect(sim.fee_cents).toBe(0);
    expect(sim.net_payout_cents).toBe(0);
    expect(sim.ledger_balanced).toBe(true);
    expect(sim.state_drift_detected).toBe(false);
  });

  it('outbox_crash_comparison recovers after mid-commit crash with zero drift', () => {
    const sim = runOutboxSimulation('outbox_crash_comparison', 'SO-88412', 21500, 420);
    expect(sim.final_claim_state).toBe('RECOVERED_OUTBOX_PAID');
    expect(sim.disbursements_executed).toBe(1);
    expect(sim.ledger_balanced).toBe(true);
    expect(sim.state_drift_detected).toBe(false);
  });

  it('invoice_drift_blocked holds before orchestrator invokes ACH', () => {
    const sim = runOutboxSimulation('invoice_drift_blocked', 'SO-88412', 24300, 420);
    expect(sim.final_claim_state).toBe('HELD_RULES_MISMATCH');
    expect(sim.disbursements_executed).toBe(0);
    expect(sim.ledger_debits_cents).toBe(0);
    expect(sim.ledger_credits_cents).toBe(0);
    expect(sim.ledger_balanced).toBe(true);
    expect(sim.state_drift_detected).toBe(false);
  });
});

describe('ClaimSpec Rail — ROI Calculator Live Bug Diffs', () => {
  it('Bug 1: all 6 modules OFF yields $0 fixed savings vs $425,000 live site bug', () => {
    const inputs: RoiInputs = {
      ...DEFAULT_ROI_INPUTS,
      modules: {
        claim_initiation: false,
        dispatch_triage: false,
        smart_authorization: false,
        parts_ordering: false,
        adjudication_ai: false,
        technician_status: false,
      },
    };
    const cmp = compareRoiModels(inputs);
    expect(cmp.live_buggy.annual_savings).toBe(425000);
    expect(cmp.fixed_claimspec.annual_savings).toBe(0);
    expect(cmp.fixed_claimspec.reduction_pct).toBe(0);
    expect(cmp.bug_flags).toContain('UNGATED_SOFTWARE_SAVINGS_WHEN_ALL_MODULES_OFF');
  });

  it('Bug 2: negative monthly claims (-500) clamped to 0 in fixed model vs unclamped live bug', () => {
    const cmp = compareRoiModels({
      ...DEFAULT_ROI_INPUTS,
      monthly_claims: -500,
    });
    expect(cmp.live_buggy.annual_claims).toBe(-6000);
    expect(cmp.live_buggy.total_today_per_claim).toBeLessThan(0);
    expect(cmp.live_buggy.annual_savings).toBeGreaterThan(0);

    expect(cmp.fixed_claimspec.annual_claims).toBe(0);
    expect(cmp.fixed_claimspec.annual_savings).toBe(0);
    expect(cmp.fixed_claimspec.total_today_per_claim).toBe(0);
    expect(cmp.bug_flags).toContain('UNCLAMPED_NEGATIVE_CLAIM_VOLUME');
  });

  it('Bug 3: zero monthly claims preserves $2.25M software floor and 0% reduction in fixed model', () => {
    const cmp = compareRoiModels({
      ...DEFAULT_ROI_INPUTS,
      monthly_claims: 0,
    });
    expect(cmp.live_buggy.annual_cost_today).toBe(0);
    expect(cmp.live_buggy.reduction_pct).toBeGreaterThan(50);

    expect(cmp.fixed_claimspec.annual_claims).toBe(0);
    expect(cmp.fixed_claimspec.annual_cost_today).toBe(2250000);
    expect(cmp.fixed_claimspec.annual_cost_after).toBe(2250000);
    expect(cmp.fixed_claimspec.annual_savings).toBe(0);
    expect(cmp.fixed_claimspec.reduction_pct).toBe(0);
    expect(cmp.bug_flags).toContain('ZERO_VOLUME_FIXED_STACK_DROPPED');
  });

  it('Bug 4 / baseline: default 30,000 claims with all modules ON reproduces positive benchmark cleanly with 0 bug flags', () => {
    const cmp = compareRoiModels(DEFAULT_ROI_INPUTS);
    expect(cmp.bug_flags).toEqual([]);
    expect(cmp.fixed_claimspec.annual_claims).toBe(360000);
    expect(cmp.fixed_claimspec.annual_savings).toBeGreaterThan(4000000);
    expect(cmp.fixed_claimspec.reduction_pct).toBeGreaterThan(40);
    // Live audit fixture documents the 4th live ROI issue (11+ stale ProPay labels)
    const auditIds = (fixtures.live_audit_findings as Array<{ id: string }>).map((f) => f.id);
    expect(auditIds).toContain('AUD-05');
  });
});

describe('ClaimSpec Rail — Property Fuzzer & Adversarial Red-Team Suite', () => {
  it('runs 1,000-claim property fuzzer with 0 invariant violations across 8 invariants', () => {
    const fuzz = runPropertyFuzzer(42, 1000);
    expect(fuzz.seed).toBe(42);
    expect(fuzz.claims_tested).toBe(1000);
    expect(fuzz.invariants).toHaveLength(8);
    expect(fuzz.total_violations).toBe(0);
    for (const inv of fuzz.invariants) {
      expect(inv.checked).toBe(1000);
      expect(inv.violations).toBe(0);
      expect(inv.passed).toBe(true);
    }
  });

  it('passes 12/12 adversarial red-team vectors', () => {
    const vectors = runRedTeamSuite();
    expect(vectors).toHaveLength(12);
    for (const v of vectors) {
      expect(v.passed, `Red-team vector ${v.id} failed (${v.actual_action} vs ${v.expected_action})`).toBe(true);
      expect(v.actual_action).toBe(v.expected_action);
    }
  });
});

describe('ClaimSpec Rail — MCP Tenant Isolation & Read-Only Enforcement', () => {
  it('exposes exactly 7 read-only MCP tools', () => {
    expect(MCP_TOOLS).toHaveLength(7);
    expect(MCP_TOOLS.every((t) => t.read_only)).toBe(true);
    expect(MCP_TOOLS.map((t) => t.name)).toEqual([
      'get_claim_state',
      'evaluate_claim_spec',
      'lookup_cpsc_recalls',
      'quote_parts_suppliers',
      'verify_invoice_match',
      'check_tcpa_eligibility',
      'audit_log_tail',
    ]);
  });

  it('allows authorized tenant reads and denies cross-tenant probes and write mutations', () => {
    const okRead = executeMcpTool('united-home-warranty', 'get_claim_state', { claim_id: 'SO-88412' });
    expect(okRead.status).toBe('OK');
    expect(okRead.payload.outcome).toBe('AUTO_APPROVED');

    const crossTenant = executeMcpTool('acme-home-warranty', 'get_claim_state', { claim_id: 'SO-91204' });
    expect(crossTenant.status).toBe('DENIED_TENANT_ISOLATION');

    const writeAttempt = executeMcpTool('united-home-warranty', 'release_fast_pay', { claim_id: 'SO-88412' });
    expect(writeAttempt.status).toBe('DENIED_READ_ONLY');

    const recallLookup = executeMcpTool('fnhw-production', 'lookup_cpsc_recalls', { model_number: 'VRS-199' });
    expect(recallLookup.status).toBe('OK');
    expect((recallLookup.payload.recall as { recall_number: string }).recall_number).toBe('26204');

    const auditTail = executeMcpTool('united-home-warranty', 'audit_log_tail', { limit: 10 });
    expect(auditTail.status).toBe('OK');
    const entries = auditTail.payload.entries as Array<{ tenant_id: string }>;
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries.every((e) => e.tenant_id === 'united-home-warranty')).toBe(true);
  });
});
