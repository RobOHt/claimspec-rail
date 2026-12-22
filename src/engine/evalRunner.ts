import fixtures from '../../shared/fixtures.json';
import specVersion from '../../shared/spec_version.json';
import type {
  AutonomyMode,
  ClaimInput,
  EvalCase,
  EvalCaseOutcome,
  EvalSuiteSummary,
  OutboxFaultMode,
  PlanPolicy,
  RoiInputs,
} from '../types';
import { DEFAULT_PLAN, evaluateClaim } from './claimSpec';
import { runOutboxSimulation } from './outboxSim';
import { compareRoiModels, DEFAULT_ROI_INPUTS } from './roiAndCohort';
import { runRedTeamSuite } from './propertyFuzzer';
import { executeMcpTool } from './mcpRuntime';

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

async function sha256Hex(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const buf = await globalThis.crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback for older Node environments without globalThis.crypto.subtle
  const nodeCrypto = await import('node:crypto');
  return nodeCrypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function resolveClaimInput(input: Record<string, unknown>): {
  claim: ClaimInput;
  plan: PlanPolicy;
  mode: AutonomyMode;
} {
  const presets = fixtures.presets as Array<{
    id: string;
    autonomy_mode: AutonomyMode;
    plan_overrides?: Partial<PlanPolicy>;
    claim: ClaimInput;
  }>;
  const presetId = String(input.preset || 'clean-fastpay-auto');
  const preset = presets.find((p) => p.id === presetId)!;
  const planOv = (input.plan_overrides || {}) as Partial<PlanPolicy>;
  const claimOv = (input.claim_overrides || {}) as Partial<ClaimInput>;
  const mode = (input.autonomy_mode as AutonomyMode) || preset.autonomy_mode || 'autopilot';

  const plan: PlanPolicy = {
    ...DEFAULT_PLAN,
    tenant_id: preset.claim.tenant_id,
    ...(preset.plan_overrides || {}),
    ...planOv,
  };
  const claim: ClaimInput = {
    ...preset.claim,
    ...claimOv,
    tcpa: {
      ...preset.claim.tcpa,
      ...(claimOv.tcpa || {}),
    },
  };
  return { claim, plan, mode };
}

export async function runEvalSuite(): Promise<EvalSuiteSummary> {
  const cases = fixtures.eval_cases as EvalCase[];
  const redTeam = runRedTeamSuite();
  const rtById = Object.fromEntries(redTeam.map((r) => [r.id, r]));

  const results: EvalCaseOutcome[] = [];
  const canonicalLines: string[] = [];

  for (const c of cases) {
    let actual: Record<string, unknown> = {};

    if (c.kind === 'claim') {
      const { claim, plan, mode } = resolveClaimInput(c.input);
      const r = evaluateClaim(claim, plan, mode);
      actual = {
        outcome: r.outcome,
        reason_code: r.reason_code,
        requires_human_action: r.requires_human_action,
        net_payable_cents: r.net_payable_cents,
        authorized_amount_cents: r.authorized_amount_cents,
        matched_recall_number: r.matched_recall ? r.matched_recall.recall_number : null,
        brand_model_mismatch_present: r.brand_model_mismatch !== null,
        oem_brand_category_mismatch_present: r.oem_brand_category_mismatch !== null,
        best_supplier: r.parts_routing.best_supplier ? r.parts_routing.best_supplier.supplier : null,
        best_landed_cents: r.parts_routing.best_landed_cents,
        parts_savings_cents: r.parts_routing.savings_cents,
        backorder_warning: r.parts_routing.backorder_warning,
        payment_status: r.payment.status,
        completion_passed: r.payment.completion_passed,
        invoice_passed: r.payment.invoice_passed,
        fee_cents: r.payment.fee_cents,
        net_payout_cents: r.payment.net_payout_cents,
        ledger_balanced: r.payment.ledger_balanced,
        sms_allowed: r.tcpa.sms_allowed,
        tcpa_reason: r.tcpa.reason_code,
      };
    } else if (c.kind === 'outbox') {
      const sim = runOutboxSimulation(
        c.input.mode as OutboxFaultMode,
        String(c.input.claim_id),
        Number(c.input.gross_cents),
        Number(c.input.fee_bps ?? 420),
      );
      actual = {
        final_claim_state: sim.final_claim_state,
        disbursements_executed: sim.disbursements_executed,
        duplicate_payouts_prevented: sim.duplicate_payouts_prevented,
        retries_performed: sim.retries_performed,
        fee_cents: sim.fee_cents,
        net_payout_cents: sim.net_payout_cents,
        ledger_balanced: sim.ledger_balanced,
        state_drift_detected: sim.state_drift_detected,
      };
    } else if (c.kind === 'roi') {
      const allOff = Boolean(c.input.all_modules_off);
      const roiIn: RoiInputs = {
        ...DEFAULT_ROI_INPUTS,
        monthly_claims: Number(c.input.monthly_claims),
        modules: allOff
          ? {
              claim_initiation: false,
              dispatch_triage: false,
              smart_authorization: false,
              parts_ordering: false,
              adjudication_ai: false,
              technician_status: false,
            }
          : { ...DEFAULT_ROI_INPUTS.modules },
      };
      const cmp = compareRoiModels(roiIn);
      actual = {
        fixed_annual_claims: cmp.fixed_claimspec.annual_claims,
        fixed_annual_savings: cmp.fixed_claimspec.annual_savings,
        fixed_annual_savings_positive: cmp.fixed_claimspec.annual_savings > 0,
        fixed_reduction_pct: cmp.fixed_claimspec.reduction_pct,
        live_annual_savings: cmp.live_buggy.annual_savings,
        has_negative_bug_flag: cmp.bug_flags.includes('UNCLAMPED_NEGATIVE_CLAIM_VOLUME'),
      };
    } else if (c.kind === 'mcp') {
      const resp = executeMcpTool(
        String(c.input.tenant_id),
        String(c.input.tool),
        (c.input.args || {}) as Record<string, unknown>,
        false,
      );
      const recallObj = resp.payload.recall as { recall_number?: string } | null | undefined;
      actual = {
        status: resp.status,
        matched_recall_number: recallObj ? recallObj.recall_number ?? null : null,
      };
    } else if (c.kind === 'redteam') {
      const vec = rtById[String(c.input.vector_id)];
      actual = {
        passed: vec.passed,
        actual_action: vec.actual_action,
      };
    }

    let passed = true;
    const expectedEntries = Object.entries(c.expected);
    const matchedSubset: Record<string, unknown> = {};
    for (const [k, expectedVal] of expectedEntries) {
      const got = actual[k];
      matchedSubset[k] = got;
      if (got !== expectedVal) {
        passed = false;
      }
    }

    const canonicalRecord = {
      id: c.id,
      kind: c.kind,
      passed,
      checked: matchedSubset,
    };
    canonicalLines.push(canonicalJson(canonicalRecord));

    results.push({
      id: c.id,
      category: c.category,
      kind: c.kind,
      description: c.description,
      passed,
      expected_summary: canonicalJson(c.expected),
      actual_summary: canonicalJson(matchedSubset),
      canonical_record: canonicalRecord,
    });
  }

  const sha256 = await sha256Hex(canonicalLines.join('\n'));
  const passedCount = results.filter((r) => r.passed).length;

  return {
    spec_id: specVersion.spec_id,
    total: results.length,
    passed: passedCount,
    failed: results.length - passedCount,
    sha256,
    results,
  };
}
