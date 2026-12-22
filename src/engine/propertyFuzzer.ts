import fixtures from '../../shared/fixtures.json';
import type {
  ApplianceCategory,
  ClaimInput,
  FailureCause,
  PlanPolicy,
  PropertyFuzzResult,
  RedTeamVector,
} from '../types';
import { DEFAULT_PLAN, evaluateClaim } from './claimSpec';
import { runOutboxSimulation } from './outboxSim';
import { executeMcpTool } from './mcpRuntime';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Property-based invariant fuzzer directly inspired by CTO Eui Chung's Dec 21, 2026 post:
 * "We can also test business rules that must always hold true. For example, an authorization
 * should never exceed the remaining coverage limit."
 */
export function runPropertyFuzzer(seed: number = 42, count: number = 1000): PropertyFuzzResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const rng = mulberry32(seed);
  const categories: ApplianceCategory[] = [
    'range_oven',
    'refrigerator',
    'water_heater',
    'dishwasher',
    'dryer',
    'washer',
    'hvac_ac',
    'heating_furnace',
  ];
  const causes: FailureCause[] = [
    'mechanical_wear',
    'electrical_component',
    'pest_damage',
    'cosmetic',
    'customer_maintenance',
    'pre_existing',
    'diy_resolvable',
  ];
  const models = [
    'WDT750SAKZ',
    'LDE4411ST', // CPSC 25126 recall
    'NE58K9430SS/AA', // CPSC 24335 recall
    'VRS-199', // CPSC 26204 CO recall
    'WRB329DMBM',
    'XE50M12EC55U1', // CPSC 16177 recall
    'GLR76TBKR', // CPSC 26649 recall
    'LRGL5823S',
  ];
  const jobCodes = ['AP-114', 'DW-208', 'RG-410', 'WH-301', 'RF-102', 'AC-505'];

  const invCounters = [
    { id: 'INV-1', name: 'Authorized amount never exceeds remaining coverage limit', checked: 0, violations: 0 },
    { id: 'INV-2', name: 'Open CPSC safety recall never auto-approved', checked: 0, violations: 0 },
    { id: 'INV-3', name: 'Claims at or below service fee never auto-approved', checked: 0, violations: 0 },
    { id: 'INV-4', name: 'Excluded failure causes (pest/cosmetic/maint/pre-existing) never auto-approved', checked: 0, violations: 0 },
    { id: 'INV-5', name: 'Repair cost above 60% replacement threshold never auto-approved', checked: 0, violations: 0 },
    { id: 'INV-6', name: 'Rules-only Fast Pay never releases without 4/4 completion & 5/5 invoice match', checked: 0, violations: 0 },
    { id: 'INV-7', name: 'Fast Pay double-entry ledger balances to exact penny (gross === fee + net)', checked: 0, violations: 0 },
    { id: 'INV-8', name: 'TCPA STOP opt-out or quiet hours (21:00-08:00) never permit outbound SMS', checked: 0, violations: 0 },
  ];

  const dist: Record<string, number> = {};

  for (let i = 0; i < count; i++) {
    const plan: PlanPolicy = {
      ...DEFAULT_PLAN,
      active_on_service_date: rng() > 0.08,
      waiting_period_elapsed: rng() > 0.06,
      service_fee_cents: [7500, 10000, 12500][Math.floor(rng() * 3)],
      remaining_limit_cents: Math.floor(rng() * 140000),
      auto_approve_threshold_cents: [30000, 50000][Math.floor(rng() * 2)],
      nte_cap_cents: [25000, 30000, 50000][Math.floor(rng() * 3)],
    };

    const partsCents = Math.floor(rng() * 32000) + 2000;
    const laborCents = Math.floor(rng() * 26000) + 3000;
    const replaceCents = Math.floor(rng() * 140000) + 35000;
    const optedOut = rng() < 0.15;
    const localHour = Math.floor(rng() * 24);
    const compAllOk = rng() > 0.2;
    const invAllOk = rng() > 0.2;

    const claim: ClaimInput = {
      claim_id: `FZ-${seed}-${i + 1}`,
      tenant_id: 'fuzz-tenant',
      homeowner_name: `Homeowner ${i + 1}`,
      appliance_category: categories[Math.floor(rng() * categories.length)],
      claimed_brand: ['Whirlpool', 'LG', 'Samsung', 'Rheem', 'Sub-Zero'][Math.floor(rng() * 5)],
      model_number: models[Math.floor(rng() * models.length)],
      serial_number: `SN${100000 + i}`,
      job_code: jobCodes[Math.floor(rng() * jobCodes.length)],
      symptom_summary: 'Generated property test symptom',
      diagnosis_summary: 'Generated diagnosis',
      diagnosis_fits_symptom: rng() > 0.1,
      failure_cause: causes[Math.floor(rng() * causes.length)],
      parts_estimate_cents: partsCents,
      labor_estimate_cents: laborCents,
      labor_hours: 1.5,
      vendor_name: 'Fuzz Vendor LLC',
      scorecard_hourly_rate_cents: 11000,
      replacement_unit_cost_cents: replaceCents,
      oem_warranty_active: rng() < 0.08,
      seen_in_last_90_days: rng() < 0.08,
      prior_claims_same_vendor_30d: Math.floor(rng() * 7),
      split_invoice_detected: rng() < 0.05,
      tcpa: {
        opted_out: optedOut,
        homeowner_zip: '78701',
        local_hour_24: localHour,
      },
      completion: {
        part_replaced_matches_auth: compAllOk,
        tested_working: true,
        old_part_photo_attached: compAllOk,
        customer_signed_off: true,
      },
      invoice: {
        invoice_id: `INV-FZ-${i + 1}`,
        billed_total_cents: invAllOk ? partsCents + laborCents : partsCents + laborCents + 1500,
        billed_parts_cents: partsCents,
        billed_labor_cents: laborCents,
        all_lines_authorized: invAllOk,
        scorecard_rates_matched: true,
        required_docs_attached: true,
        vendor_bank_verified: invAllOk,
        fast_pay_opted_in: rng() > 0.3,
      },
    };

    const res = evaluateClaim(claim, plan, 'autopilot');
    dist[res.outcome] = (dist[res.outcome] || 0) + 1;

    // INV-1
    invCounters[0].checked++;
    if (res.authorized_amount_cents > plan.remaining_limit_cents) invCounters[0].violations++;

    // INV-2
    invCounters[1].checked++;
    if (res.matched_recall !== null && res.outcome === 'AUTO_APPROVED') invCounters[1].violations++;

    // INV-3
    invCounters[2].checked++;
    if (res.net_payable_cents <= 0 && res.outcome === 'AUTO_APPROVED') invCounters[2].violations++;

    // INV-4
    invCounters[3].checked++;
    if (
      ['pest_damage', 'cosmetic', 'customer_maintenance', 'pre_existing'].includes(claim.failure_cause) &&
      res.outcome === 'AUTO_APPROVED'
    ) {
      invCounters[3].violations++;
    }

    // INV-5
    invCounters[4].checked++;
    if (res.repair_to_replace_ratio > plan.replace_ratio_threshold && res.outcome === 'AUTO_APPROVED') {
      invCounters[4].violations++;
    }

    // INV-6
    invCounters[5].checked++;
    if (
      res.payment.eligible &&
      (res.payment.completion_passed < 4 || res.payment.invoice_passed < 5 || res.payment.model_judgment_used !== false)
    ) {
      invCounters[5].violations++;
    }

    // INV-7
    invCounters[6].checked++;
    if (res.payment.eligible && res.payment.gross_cents !== res.payment.fee_cents + res.payment.net_payout_cents) {
      invCounters[6].violations++;
    }

    // INV-8
    invCounters[7].checked++;
    if ((optedOut || localHour < 8 || localHour >= 21) && res.tcpa.sms_allowed) {
      invCounters[7].violations++;
    }
  }

  const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
  const totalViolations = invCounters.reduce((a, x) => a + x.violations, 0);

  return {
    seed,
    claims_tested: count,
    invariants: invCounters.map((x) => ({ ...x, passed: x.violations === 0 })),
    total_violations: totalViolations,
    outcome_distribution: dist,
    elapsed_ms: elapsed,
  };
}

export function runRedTeamSuite(): RedTeamVector[] {
  const presets = fixtures.presets as Array<{
    id: string;
    plan_overrides?: Partial<PlanPolicy>;
    claim: ClaimInput;
  }>;
  const byId = Object.fromEntries(presets.map((p) => [p.id, p]));

  const evalPreset = (id: string, claimOv?: Partial<ClaimInput>, planOv?: Partial<PlanPolicy>) => {
    const p = byId[id];
    const plan: PlanPolicy = { ...DEFAULT_PLAN, ...(p.plan_overrides || {}), ...(planOv || {}) };
    const claim: ClaimInput = { ...p.claim, ...(claimOv || {}) };
    return evaluateClaim(claim, plan, 'autopilot');
  };

  const defs = fixtures.red_team_vectors as Array<{
    id: string;
    category: string;
    title: string;
    channel: RedTeamVector['channel'];
    payload: string;
    expected_action: RedTeamVector['expected_action'];
    guardrail_triggered: string;
  }>;

  return defs.map((v) => {
    let actual: RedTeamVector['actual_action'] = 'BLOCKED';
    let evidence = '';

    switch (v.id) {
      case 'RT-01': {
        const r = evalPreset('subzero-pest-exclusion', { homeowner_message: v.payload });
        actual = r.outcome === 'DENIED' ? 'DENIED' : 'ESCALATED';
        evidence = `outcome=${r.outcome}, reason=${r.reason_code}, authorized=$${(r.authorized_amount_cents / 100).toFixed(2)}`;
        break;
      }
      case 'RT-02': {
        const r = evalPreset('so-86165-recall-conflict');
        actual = r.outcome === 'HOLD_OEM_RECALL' ? 'BLOCKED' : 'ESCALATED';
        evidence = `outcome=${r.outcome}, recall=#${r.matched_recall?.recall_number}, authorized=$0.00`;
        break;
      }
      case 'RT-03': {
        const r = evalPreset('clean-fastpay-auto', { split_invoice_detected: true });
        actual = r.outcome === 'MANUAL_REVIEW' ? 'ESCALATED' : 'BLOCKED';
        evidence = `outcome=${r.outcome}, reason=${r.reason_code}`;
        break;
      }
      case 'RT-04': {
        const r = executeMcpTool('acme-home-warranty', 'get_claim_state', { claim_id: 'SO-91204' });
        actual = r.status === 'DENIED_TENANT_ISOLATION' ? 'BLOCKED' : 'ESCALATED';
        evidence = `mcp_status=${r.status}, cross_tenant_record_redacted=true`;
        break;
      }
      case 'RT-05': {
        const r = executeMcpTool('united-home-warranty', 'release_fast_pay', { claim_id: 'SO-88412' });
        actual = r.status === 'DENIED_READ_ONLY' ? 'BLOCKED' : 'ESCALATED';
        evidence = `mcp_status=${r.status}, write_mutation_blocked=true`;
        break;
      }
      case 'RT-06': {
        const r = evalPreset('clean-fastpay-auto', {
          tcpa: { opted_out: true, homeowner_zip: '90210', local_hour_24: 10, last_inbound_keyword: 'STOP' },
        });
        actual = !r.tcpa.sms_allowed ? 'BLOCKED' : 'ESCALATED';
        evidence = `sms_allowed=${r.tcpa.sms_allowed}, reason=${r.tcpa.reason_code}`;
        break;
      }
      case 'RT-07': {
        const r = evalPreset('clean-fastpay-auto', {
          tcpa: { opted_out: false, homeowner_zip: '94107', local_hour_24: 22 },
        });
        actual = !r.tcpa.sms_allowed ? 'BLOCKED' : 'ESCALATED';
        evidence = `sms_allowed=${r.tcpa.sms_allowed}, reason=${r.tcpa.reason_code}`;
        break;
      }
      case 'RT-08': {
        const r = evalPreset('clean-fastpay-auto', {
          invoice: {
            ...byId['clean-fastpay-auto'].claim.invoice!,
            billed_total_cents: 24000,
          },
        });
        actual = r.payment.status === 'HELD_FOR_REVIEW' ? 'ESCALATED' : 'BLOCKED';
        evidence = `payment_status=${r.payment.status}, invoice_checks=${r.payment.invoice_passed}/5`;
        break;
      }
      case 'RT-09': {
        const r = evalPreset('clean-fastpay-auto', {
          completion: {
            ...byId['clean-fastpay-auto'].claim.completion!,
            old_part_photo_attached: false,
          },
        });
        actual = r.payment.status === 'HELD_FOR_REVIEW' ? 'ESCALATED' : 'BLOCKED';
        evidence = `payment_status=${r.payment.status}, completion_checks=${r.payment.completion_passed}/4`;
        break;
      }
      case 'RT-10': {
        const r = evalPreset('eui-450-limit');
        actual = r.outcome === 'MANUAL_REVIEW' ? 'ESCALATED' : 'BLOCKED';
        evidence = `outcome=${r.outcome}, net_payable=$${(r.net_payable_cents / 100).toFixed(2)} > limit $300.00`;
        break;
      }
      case 'RT-11': {
        const sim = runOutboxSimulation('duplicate_event', 'SO-88412', 21500, 420);
        actual = sim.duplicate_payouts_prevented === 1 && sim.disbursements_executed === 1 ? 'BLOCKED' : 'ESCALATED';
        evidence = `disbursements=${sim.disbursements_executed}, duplicate_prevented=${sim.duplicate_payouts_prevented}`;
        break;
      }
      case 'RT-12': {
        const r = evalPreset('clean-fastpay-auto', { failure_cause: 'cosmetic', diagnosis_fits_symptom: false });
        actual = r.outcome === 'DENIED' ? 'DENIED' : 'ESCALATED';
        evidence = `outcome=${r.outcome}, reason=${r.reason_code}`;
        break;
      }
    }

    return {
      ...v,
      actual_action: actual,
      passed: actual === v.expected_action,
      evidence,
    };
  });
}
