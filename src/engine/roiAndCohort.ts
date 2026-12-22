import type { ApplianceCategory, RoiComparisonResult, RoiInputs, RoiSnapshot } from '../types';

export const DEFAULT_ROI_INPUTS: RoiInputs = {
  monthly_claims: 30000,
  agent_wage_usd: 25,
  manager_wage_usd: 50,
  benefits_loading_pct: 35,
  truck_roll_cost_usd: 100,
  after_hours_pct: 30,
  dispatch_share_pct: 85,
  modules: {
    claim_initiation: true,
    dispatch_triage: true,
    smart_authorization: true,
    parts_ordering: true,
    adjudication_ai: true,
    technician_status: true,
  },
  software_stack: {
    cms_annual_usd: 1000000,
    cms_replaced_pct: 0,
    dispatch_annual_usd: 500000,
    dispatch_replaced_pct: 20,
    parts_annual_usd: 250000,
    parts_replaced_pct: 90,
    call_center_annual_usd: 500000,
    call_center_replaced_pct: 20,
  },
};

function round2(v: number): number {
  const sign = v < 0 ? -1 : 1;
  return (sign * Math.floor(Math.abs(v) * 100 + 0.500000001)) / 100;
}

function round1(v: number): number {
  const sign = v < 0 ? -1 : 1;
  return (sign * Math.floor(Math.abs(v) * 10 + 0.500000001)) / 10;
}

/**
 * Reproduces the exact stage-by-stage cost structure observed on https://polygrade.com/roi-calculator
 * and contrasts the live site's 4 bugs against the fixed ClaimSpec ROI engine:
 *   1. Live site still credits $425,000 software savings when ALL 6 modules are toggled OFF.
 *   2. Live site fails to clamp negative monthly claims (-500 -> -6,000/yr, -$351.27/claim, +$351k savings).
 *   3. Live site hides $2.25M fixed software stack at 0 claims while reporting 51.7% reduction.
 *   4. Live site still labels 11+ elements "ProPay" instead of "Polygrade".
 */
export function compareRoiModels(inputs: RoiInputs): RoiComparisonResult {
  const loadedScale = (inputs.agent_wage_usd / 25) * ((1 + inputs.benefits_loading_pct / 100) / 1.35);
  const stages = [
    { key: 'claim_initiation', base: 4.45 * loadedScale, reduction: 0.947, active: inputs.modules.claim_initiation },
    { key: 'scheduling', base: 8.91 * loadedScale, reduction: 0.0, active: false },
    { key: 'dispatch_triage', base: 1.88 * loadedScale, reduction: 0.94, active: inputs.modules.dispatch_triage },
    { key: 'smart_authorization', base: 3.75 * loadedScale, reduction: 0.75, active: inputs.modules.smart_authorization },
    { key: 'parts_ordering', base: 2.81 * loadedScale, reduction: 0.80, active: inputs.modules.parts_ordering },
    { key: 'adjudication_ai', base: 1.41 * loadedScale, reduction: 0.867, active: inputs.modules.adjudication_ai },
    { key: 'escalations', base: 0.53 * loadedScale, reduction: 0.0, active: false },
  ];

  const opsToday = round2(stages.reduce((a, s) => a + s.base, 0));
  const opsAfter = round2(stages.reduce((a, s) => a + s.base * (s.active ? 1 - s.reduction : 1), 0));
  const sw = inputs.software_stack;
  const totalSwAnnual = sw.cms_annual_usd + sw.dispatch_annual_usd + sw.parts_annual_usd + sw.call_center_annual_usd;

  // LIVE BUGGY BEHAVIOR (mirrors polygrade.com/roi-calculator)
  const rawAnnualClaims = inputs.monthly_claims * 12;
  const liveSwSavedAnnual =
    sw.cms_annual_usd * (sw.cms_replaced_pct / 100) +
    sw.dispatch_annual_usd * (sw.dispatch_replaced_pct / 100) +
    sw.parts_annual_usd * (sw.parts_replaced_pct / 100) +
    sw.call_center_annual_usd * (sw.call_center_replaced_pct / 100);
  const liveSwAfterAnnual = totalSwAnnual - liveSwSavedAnnual;
  const liveSwTodayPerClaim = rawAnnualClaims !== 0 ? round2(totalSwAnnual / rawAnnualClaims) : 0;
  const liveSwAfterPerClaim = rawAnnualClaims !== 0 ? round2(liveSwAfterAnnual / rawAnnualClaims) : 0;
  const liveTotalToday = round2(opsToday + liveSwTodayPerClaim);
  const liveTotalAfter = round2(opsAfter + liveSwAfterPerClaim);
  const liveSavedPerClaim = round2(liveTotalToday - liveTotalAfter);
  const liveReductionPct = liveTotalToday !== 0 ? round1((liveSavedPerClaim / liveTotalToday) * 100) : 0;
  const liveAnnualToday = Math.round(opsToday * rawAnnualClaims + (rawAnnualClaims !== 0 ? totalSwAnnual : 0));
  const liveAnnualAfter = Math.round(opsAfter * rawAnnualClaims + (rawAnnualClaims !== 0 ? liveSwAfterAnnual : 0));
  const liveAnnualSavings = liveAnnualToday - liveAnnualAfter;

  const liveWarnings: string[] = [];
  const anyModuleEnabled = Object.values(inputs.modules).some(Boolean);
  if (!anyModuleEnabled && liveSwSavedAnnual > 0) {
    liveWarnings.push(`BUG: All 6 modules are OFF yet live site still credits $${Math.round(liveSwSavedAnnual).toLocaleString()}/yr in software savings.`);
  }
  if (inputs.monthly_claims < 0) {
    liveWarnings.push(`BUG: Negative monthly claims (${inputs.monthly_claims}) not clamped -> negative cost per claim and bogus positive savings.`);
  }
  if (inputs.monthly_claims === 0) {
    liveWarnings.push(`BUG: At 0 claims, live site hides $${totalSwAnnual.toLocaleString()} fixed annual software spend while claiming ${liveReductionPct}% reduction.`);
  }

  const live_buggy: RoiSnapshot = {
    annual_claims: rawAnnualClaims,
    ops_today_per_claim: opsToday,
    ops_after_per_claim: opsAfter,
    sw_today_per_claim: liveSwTodayPerClaim,
    sw_after_per_claim: liveSwAfterPerClaim,
    total_today_per_claim: liveTotalToday,
    total_after_per_claim: liveTotalAfter,
    saved_per_claim: liveSavedPerClaim,
    reduction_pct: liveReductionPct,
    annual_cost_today: liveAnnualToday,
    annual_cost_after: liveAnnualAfter,
    annual_savings: liveAnnualSavings,
    warnings: liveWarnings,
  };

  // FIXED CLAIMSPEC BEHAVIOR
  const clampedMonthly = Math.max(0, Math.floor(Number.isFinite(inputs.monthly_claims) ? inputs.monthly_claims : 0));
  const fixedAnnualClaims = clampedMonthly * 12;

  // Software replacement savings gated strictly on corresponding active Polygrade modules!
  const fixedSwSavedAnnual =
    (inputs.modules.smart_authorization || inputs.modules.adjudication_ai ? sw.cms_annual_usd * (sw.cms_replaced_pct / 100) : 0) +
    (inputs.modules.dispatch_triage ? sw.dispatch_annual_usd * (sw.dispatch_replaced_pct / 100) : 0) +
    (inputs.modules.parts_ordering ? sw.parts_annual_usd * (sw.parts_replaced_pct / 100) : 0) +
    (inputs.modules.claim_initiation ? sw.call_center_annual_usd * (sw.call_center_replaced_pct / 100) : 0);

  const fixedSwAfterAnnual = totalSwAnnual - (fixedAnnualClaims > 0 ? fixedSwSavedAnnual : 0);
  const fixedSwTodayPerClaim = fixedAnnualClaims > 0 ? round2(totalSwAnnual / fixedAnnualClaims) : 0;
  const fixedSwAfterPerClaim = fixedAnnualClaims > 0 ? round2(fixedSwAfterAnnual / fixedAnnualClaims) : 0;
  const fixedOpsTodayShown = fixedAnnualClaims > 0 ? opsToday : 0;
  const fixedOpsAfterShown = fixedAnnualClaims > 0 ? opsAfter : 0;
  const fixedTotalToday = round2(fixedOpsTodayShown + fixedSwTodayPerClaim);
  const fixedTotalAfter = round2(fixedOpsAfterShown + fixedSwAfterPerClaim);
  const fixedSavedPerClaim = round2(fixedTotalToday - fixedTotalAfter);
  const fixedReductionPct = fixedTotalToday > 0 ? round1((fixedSavedPerClaim / fixedTotalToday) * 100) : 0;
  const fixedAnnualToday = Math.round(opsToday * fixedAnnualClaims + totalSwAnnual);
  const fixedAnnualAfter = Math.round(opsAfter * fixedAnnualClaims + fixedSwAfterAnnual);
  const fixedAnnualSavings = fixedAnnualClaims > 0 ? fixedAnnualToday - fixedAnnualAfter : 0;

  const fixedWarnings: string[] = [];
  if (inputs.monthly_claims < 0) {
    fixedWarnings.push('Clamped negative monthly claim volume to 0.');
  }
  if (!anyModuleEnabled) {
    fixedWarnings.push('Zero modules selected: software replacement savings gated to $0.');
  }

  const fixed_claimspec: RoiSnapshot = {
    annual_claims: fixedAnnualClaims,
    ops_today_per_claim: fixedOpsTodayShown,
    ops_after_per_claim: fixedOpsAfterShown,
    sw_today_per_claim: fixedSwTodayPerClaim,
    sw_after_per_claim: fixedSwAfterPerClaim,
    total_today_per_claim: fixedTotalToday,
    total_after_per_claim: fixedTotalAfter,
    saved_per_claim: fixedSavedPerClaim,
    reduction_pct: fixedReductionPct,
    annual_cost_today: fixedAnnualToday,
    annual_cost_after: fixedAnnualAfter,
    annual_savings: fixedAnnualSavings,
    warnings: fixedWarnings,
  };

  const bug_flags: string[] = [];
  if (!anyModuleEnabled && live_buggy.annual_savings > 0) bug_flags.push('UNGATED_SOFTWARE_SAVINGS_WHEN_ALL_MODULES_OFF');
  if (inputs.monthly_claims < 0) bug_flags.push('UNCLAMPED_NEGATIVE_CLAIM_VOLUME');
  if (inputs.monthly_claims === 0) bug_flags.push('ZERO_VOLUME_FIXED_STACK_DROPPED');

  return { live_buggy, fixed_claimspec, bug_flags };
}

export interface CohortClaimRow {
  claim_id: string;
  category: 'Appliance' | 'AC' | 'Water Heater' | 'Heating';
  appliance_category: ApplianceCategory;
  brand: string;
  model: string;
  bucket: 'Incorrect Dispatch' | 'Uncovered Repair' | 'Customer Maintenance' | 'OEM Warranty / Recall' | 'Parts Overspend' | 'Clean Paid';
  historical_paid_usd: number;
  claimspec_outcome: string;
  savings_usd: number;
  reason: string;
}

export interface CohortAnalysisResult {
  total_claims: number;
  flagged_claims: number;
  total_historical_spend_usd: number;
  total_savings_usd: number;
  savings_pct: number;
  buckets: {
    bucket: string;
    count: number;
    savings_usd: number;
    share_of_savings_pct: number;
  }[];
  sample_flagged: CohortClaimRow[];
}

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
 * Deterministic 1,000-claim historical claims analysis mirroring Polygrade's
 * "See it on your own claims" sales wedge across Appliance, AC, Water Heater, and Heating.
 */
export function runHistoricalClaimsAnalysis(
  categoryFilter: 'All' | 'Appliance' | 'AC' | 'Water Heater' | 'Heating',
  truckRollCostUsd: number,
  partsDiscountPct: number,
): CohortAnalysisResult {
  const rng = mulberry32(20261221);
  const cats: Array<{
    cat: CohortClaimRow['category'];
    app: ApplianceCategory;
    brands: string[];
    models: string[];
    avgCost: number;
  }> = [
    { cat: 'Appliance', app: 'range_oven', brands: ['Whirlpool', 'LG', 'Samsung', 'GE'], models: ['WDT750SAKZ', 'LDE4411ST', 'NE58K9430SS/AA', 'WRB329DMBM'], avgCost: 340 },
    { cat: 'AC', app: 'hvac_ac', brands: ['Trane', 'Rheem', 'Carrier'], models: ['XR14-036', 'RA1436AJ1NA', '24ACC636A003'], avgCost: 520 },
    { cat: 'Water Heater', app: 'water_heater', brands: ['Rheem', 'VESTA.DS', 'AO Smith'], models: ['XE50M12EC55U1', 'VRS-199', 'ENT-50'], avgCost: 480 },
    { cat: 'Heating', app: 'heating_furnace', brands: ['Trane', 'Rheem', 'Lennox'], models: ['S9V2B080', 'R801T075', 'ML196UH070'], avgCost: 440 },
  ];

  const rows: CohortClaimRow[] = [];
  for (let i = 0; i < 1000; i++) {
    const rCat = rng();
    const spec = rCat < 0.48 ? cats[0] : rCat < 0.72 ? cats[1] : rCat < 0.87 ? cats[2] : cats[3];
    const brand = spec.brands[Math.floor(rng() * spec.brands.length)];
    const model = spec.models[Math.floor(rng() * spec.models.length)];
    const paid = Math.round(spec.avgCost * (0.65 + rng() * 0.85));
    const rBucket = rng();

    let bucket: CohortClaimRow['bucket'] = 'Clean Paid';
    let savings = 0;
    let outcome = 'AUTO_APPROVED';
    let reason = 'Covered repair within NTE and supplier benchmark';

    if (rBucket < 0.145) {
      bucket = 'Incorrect Dispatch';
      savings = Math.round(truckRollCostUsd + paid * 0.42);
      outcome = 'CALL_AVOIDED';
      reason = 'Pre-dispatch triage DIY fix or wrong-trade dispatch prevented';
    } else if (rBucket < 0.220) {
      bucket = 'Uncovered Repair';
      savings = paid;
      outcome = 'DENIED';
      reason = 'Pest, cosmetic, or out-of-plan exclusion caught pre-authorization';
    } else if (rBucket < 0.265) {
      bucket = 'Customer Maintenance';
      savings = Math.round(paid * 0.85);
      outcome = 'DENIED';
      reason = 'Clogged filter / neglected descaling flagged before dispatch';
    } else if (rBucket < 0.285) {
      bucket = 'OEM Warranty / Recall';
      savings = paid;
      outcome = 'HOLD_OEM_RECALL';
      reason = 'Active OEM warranty or CPSC safety recall recovered from manufacturer';
    } else if (rBucket < 0.435) {
      bucket = 'Parts Overspend';
      savings = Math.round(paid * 0.55 * (partsDiscountPct / 100));
      outcome = 'PARTS_ROUTED';
      reason = `Multi-supplier parts routing saved ${partsDiscountPct}% vs technician quote`;
    }

    rows.push({
      claim_id: `CLM-${10001 + i}`,
      category: spec.cat,
      appliance_category: spec.app,
      brand,
      model,
      bucket,
      historical_paid_usd: paid,
      claimspec_outcome: outcome,
      savings_usd: savings,
      reason,
    });
  }

  const filtered = categoryFilter === 'All' ? rows : rows.filter((r) => r.category === categoryFilter);
  const totalSpend = filtered.reduce((a, r) => a + r.historical_paid_usd, 0);
  const totalSavings = filtered.reduce((a, r) => a + r.savings_usd, 0);
  const flagged = filtered.filter((r) => r.bucket !== 'Clean Paid');

  const bucketOrder: CohortClaimRow['bucket'][] = [
    'Incorrect Dispatch',
    'Uncovered Repair',
    'Customer Maintenance',
    'Parts Overspend',
    'OEM Warranty / Recall',
  ];

  const buckets = bucketOrder.map((b) => {
    const subset = filtered.filter((r) => r.bucket === b);
    const s = subset.reduce((a, r) => a + r.savings_usd, 0);
    return {
      bucket: b,
      count: subset.length,
      savings_usd: s,
      share_of_savings_pct: totalSavings > 0 ? round1((s / totalSavings) * 100) : 0,
    };
  });

  return {
    total_claims: filtered.length,
    flagged_claims: flagged.length,
    total_historical_spend_usd: totalSpend,
    total_savings_usd: totalSavings,
    savings_pct: totalSpend > 0 ? round1((totalSavings / totalSpend) * 100) : 0,
    buckets,
    sample_flagged: flagged.slice(0, 18),
  };
}
