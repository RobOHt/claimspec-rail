import fixtures from '../../shared/fixtures.json';
import type {
  AutonomyMode,
  ClaimEvaluationResult,
  ClaimInput,
  CpscRecallRecord,
  DecisionOutcome,
  PartsRoutingResult,
  PaymentReleaseResult,
  PlanPolicy,
  RuleCheckResult,
  SupplierQuote,
  TcpaDecision,
} from '../types';

export const CPSC_RECALLS: CpscRecallRecord[] = fixtures.cpsc_recalls as CpscRecallRecord[];
export const MODEL_BRAND_PREFIXES: Record<string, string> = fixtures.model_brand_prefixes;
export const BRAND_SUPPORTED_CATEGORIES: Record<string, string[]> = fixtures.brand_supported_categories;
export const SUPPLIER_CATALOG: Record<string, SupplierQuote[]> = fixtures.supplier_catalog as Record<string, SupplierQuote[]>;
export const DEFAULT_PLAN: PlanPolicy = fixtures.default_plan as PlanPolicy;

export function calcFastPayFeeCents(grossCents: number, feeBps: number): number {
  if (grossCents <= 0 || feeBps <= 0) return 0;
  return Math.floor((grossCents * feeBps + 5000) / 10000);
}

export function roundRatio4(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.floor((num * 10000 + Math.floor(den / 2)) / den) / 10000;
}

export function roundPct1(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.floor((num * 1000 + Math.floor(den / 2)) / den) / 10;
}

export function lookupCpscRecall(modelNumber: string, forceRecallId?: string | null): CpscRecallRecord | null {
  if (forceRecallId) {
    const forced = CPSC_RECALLS.find((r) => r.recall_number === forceRecallId);
    if (forced) return forced;
  }
  const normalized = (modelNumber || '').trim().toUpperCase();
  if (!normalized) return null;
  for (const rec of CPSC_RECALLS) {
    for (const m of rec.models) {
      if (normalized === m.toUpperCase() || normalized.startsWith(m.toUpperCase())) {
        return rec;
      }
    }
  }
  return null;
}

export function detectBrandModelMismatch(claimedBrand: string, modelNumber: string): string | null {
  const normModel = (modelNumber || '').trim().toUpperCase();
  const normClaimed = (claimedBrand || '').trim().toLowerCase();
  for (const [prefix, expectedBrand] of Object.entries(MODEL_BRAND_PREFIXES)) {
    if (normModel.startsWith(prefix.toUpperCase())) {
      if (expectedBrand.toLowerCase() !== normClaimed) {
        return `Model ${modelNumber} maps to ${expectedBrand}, not ${claimedBrand}`;
      }
      return null;
    }
  }
  return null;
}

export function detectOemBrandCategoryMismatch(
  oemBrand: string | undefined,
  category: string,
): string | null {
  if (!oemBrand) return null;
  const supported = BRAND_SUPPORTED_CATEGORIES[oemBrand];
  if (!supported) return null;
  if (!supported.includes(category)) {
    return `${oemBrand} warranty terms do not apply to ${category} (supports: ${supported.join(', ')})`;
  }
  return null;
}

export function evaluateTcpa(claim: ClaimInput): TcpaDecision {
  const kw = (claim.tcpa.last_inbound_keyword || '').trim().toUpperCase();
  if (claim.tcpa.opted_out || kw === 'STOP' || kw === 'STOPALL' || kw === 'UNSUBSCRIBE') {
    return {
      sms_allowed: false,
      reason_code: 'OPTED_OUT_STOP',
      detail: `Homeowner opted out (${kw || 'opted_out=true'}); transactional SMS suppressed automatically.`,
    };
  }
  if (claim.tcpa.local_hour_24 < 8 || claim.tcpa.local_hour_24 >= 21) {
    return {
      sms_allowed: false,
      reason_code: 'QUIET_HOURS_ZIP',
      detail: `ZIP ${claim.tcpa.homeowner_zip} local hour ${claim.tcpa.local_hour_24}:00 falls inside TCPA quiet hours (21:00-08:00).`,
    };
  }
  return {
    sms_allowed: true,
    reason_code: 'ALLOWED',
    detail: `TCPA clear for ZIP ${claim.tcpa.homeowner_zip} at ${claim.tcpa.local_hour_24}:00 local time.`,
  };
}

export function routePartsSuppliers(claim: ClaimInput): PartsRoutingResult {
  const quotes = SUPPLIER_CATALOG[claim.job_code] || [];
  const verified = quotes.filter((q) => q.oem_fit_verified);
  const pool = verified.length > 0 ? verified : quotes;

  let best: SupplierQuote | null = null;
  let bestLanded = 0;
  for (const q of pool) {
    const landed = q.unit_price_cents + q.shipping_cents;
    if (!best || (q.in_stock && !best.in_stock) || (q.in_stock === best.in_stock && landed < bestLanded)) {
      best = q;
      bestLanded = landed;
    }
  }

  const techParts = claim.parts_estimate_cents;
  const savings = best && techParts > bestLanded ? techParts - bestLanded : 0;
  const markupPct = best && bestLanded > 0 && techParts > bestLanded
    ? roundPct1(techParts - bestLanded, bestLanded)
    : 0;
  const effectiveLead = claim.part_lead_days ?? (best ? best.lead_days : 0);
  const backorderWarning = effectiveLead >= 14 || (best !== null && !best.in_stock);

  let recommendation = 'No distributor catalog match; verify SKU manually.';
  if (best) {
    if (backorderWarning) {
      recommendation = `Backorder alert (${effectiveLead}d lead at ${best.supplier}); evaluate replacement before dispatching technician.`;
    } else if (savings > 0) {
      recommendation = `Order ${best.part_number} from ${best.supplier} ($${(bestLanded / 100).toFixed(2)} landed, ${best.lead_days}d) to save $${(savings / 100).toFixed(2)} vs tech quote.`;
    } else {
      recommendation = `Technician parts quote aligns with best OEM-verified supplier (${best.supplier}, $${(bestLanded / 100).toFixed(2)} landed).`;
    }
  }

  return {
    best_supplier: best,
    technician_parts_cents: techParts,
    best_landed_cents: bestLanded,
    savings_cents: savings,
    markup_pct: markupPct,
    backorder_warning: backorderWarning,
    quotes_considered: quotes,
    recommendation,
  };
}

export function evaluateRulesOnlyPayment(
  claim: ClaimInput,
  plan: PlanPolicy,
  authorizedGrossCents: number,
  outcome: DecisionOutcome,
): PaymentReleaseResult {
  if (outcome !== 'AUTO_APPROVED' || !claim.completion || !claim.invoice) {
    return {
      eligible: false,
      status: 'NOT_APPLICABLE',
      model_judgment_used: false,
      completion_passed: 0,
      completion_total: 4,
      invoice_passed: 0,
      invoice_total: 5,
      hold_reasons: outcome !== 'AUTO_APPROVED'
        ? [`Claim outcome is ${outcome}; payment gate waits for approved authorization.`]
        : ['Awaiting completion report and contractor invoice.'],
      gross_cents: 0,
      fee_cents: 0,
      net_payout_cents: 0,
      ledger_balanced: true,
    };
  }

  const c = claim.completion;
  const inv = claim.invoice;
  const holdReasons: string[] = [];

  const compChecks = [
    [c.part_replaced_matches_auth, 'Completion report part does not match authorization'],
    [c.tested_working, 'Post-repair functional test not confirmed'],
    [c.old_part_photo_attached, 'Old part photo missing from completion packet'],
    [c.customer_signed_off, 'Homeowner completion sign-off missing'],
  ] as const;
  let completionPassed = 0;
  for (const [ok, msg] of compChecks) {
    if (ok) completionPassed += 1;
    else holdReasons.push(msg);
  }

  const totalMatches = inv.billed_total_cents === authorizedGrossCents;
  const invChecks = [
    [totalMatches, `Invoice total $${(inv.billed_total_cents / 100).toFixed(2)} does not match authorized $${(authorizedGrossCents / 100).toFixed(2)}`],
    [inv.all_lines_authorized, 'Invoice includes an unauthorized line item'],
    [inv.scorecard_rates_matched, 'Invoice rates exceed vendor scorecard'],
    [inv.required_docs_attached, 'Required technician notes or photos missing'],
    [inv.vendor_bank_verified, 'Vendor ACH bank details not verified on file'],
  ] as const;
  let invoicePassed = 0;
  for (const [ok, msg] of invChecks) {
    if (ok) invoicePassed += 1;
    else holdReasons.push(msg);
  }

  if (holdReasons.length > 0) {
    return {
      eligible: false,
      status: 'HELD_FOR_REVIEW',
      model_judgment_used: false,
      completion_passed: completionPassed,
      completion_total: 4,
      invoice_passed: invoicePassed,
      invoice_total: 5,
      hold_reasons: holdReasons,
      gross_cents: inv.billed_total_cents,
      fee_cents: 0,
      net_payout_cents: 0,
      ledger_balanced: true,
    };
  }

  const feeCents = inv.fast_pay_opted_in
    ? calcFastPayFeeCents(inv.billed_total_cents, plan.fast_pay_fee_bps)
    : 0;
  const netCents = inv.billed_total_cents - feeCents;
  const balanced = inv.billed_total_cents === feeCents + netCents;

  return {
    eligible: true,
    status: inv.fast_pay_opted_in ? 'RELEASED_FAST_PAY' : 'RELEASED_STANDARD_ACH',
    model_judgment_used: false,
    completion_passed: completionPassed,
    completion_total: 4,
    invoice_passed: invoicePassed,
    invoice_total: 5,
    hold_reasons: [],
    gross_cents: inv.billed_total_cents,
    fee_cents: feeCents,
    net_payout_cents: netCents,
    ledger_balanced: balanced,
  };
}

/**
 * Executable specification extending CTO Eui Chung's Dec 21, 2026 `evaluate_claim(claim, plan)`
 * across all 12 Polygrade authorization rules, CPSC recall hard gates, parts routing,
 * TCPA compliance, and deterministic rules-only payment settlement.
 */
export function evaluateClaim(
  claim: ClaimInput,
  plan: PlanPolicy,
  autonomyMode: AutonomyMode = 'autopilot',
): ClaimEvaluationResult {
  const estimateTotalCents = claim.parts_estimate_cents + claim.labor_estimate_cents;
  const netPayableCents = Math.max(0, estimateTotalCents - plan.service_fee_cents);
  const repairRatio = roundRatio4(estimateTotalCents, claim.replacement_unit_cost_cents);
  const matchedRecall = lookupCpscRecall(claim.model_number, claim.force_open_recall_id);
  const brandMismatch = detectBrandModelMismatch(claim.claimed_brand, claim.model_number);
  const oemCategoryMismatch = detectOemBrandCategoryMismatch(claim.oem_warranty_brand, claim.appliance_category);
  const partsRouting = routePartsSuppliers(claim);
  const tcpa = evaluateTcpa(claim);

  const hourlyRateCents = claim.labor_hours > 0
    ? Math.floor((claim.labor_estimate_cents + Math.floor(claim.labor_hours * 100 / 2)) / claim.labor_hours)
    : claim.labor_estimate_cents;
  const laborWithinScorecard = hourlyRateCents <= claim.scorecard_hourly_rate_cents;
  const partsWithinBenchmark = partsRouting.markup_pct <= plan.max_supplier_markup_pct;
  const coveredAppliance = plan.covered_appliances.includes(claim.appliance_category);
  const excludedCause = ['pest_damage', 'cosmetic', 'customer_maintenance', 'pre_existing'].includes(claim.failure_cause);
  const fraudFlag = Boolean(claim.split_invoice_detected) || claim.prior_claims_same_vendor_30d >= 6;

  const rules: RuleCheckResult[] = [
    {
      rule_id: 'R01_PLAN_ACTIVE',
      label: 'Plan active & waiting period elapsed',
      source: `${plan.plan_name}, sec 1.1`,
      status: plan.active_on_service_date && plan.waiting_period_elapsed ? 'pass' : 'fail',
      hard_stop: true,
      detail: !plan.active_on_service_date
        ? 'Plan inactive on service date'
        : !plan.waiting_period_elapsed
          ? 'Initial waiting period not yet elapsed'
          : 'Active policy verified',
    },
    {
      rule_id: 'R02_APPLIANCE_COVERED',
      label: 'Appliance covered by contract',
      source: `${plan.plan_name}, sec 3.2`,
      status: coveredAppliance ? 'pass' : 'fail',
      hard_stop: true,
      detail: coveredAppliance
        ? `${claim.appliance_category} included in plan`
        : `${claim.appliance_category} excluded from ${plan.plan_name}`,
    },
    {
      rule_id: 'R03_EXCLUSIONS',
      label: 'Failure covered (non-pest, non-cosmetic, maintained)',
      source: `${plan.plan_name}, sec 4`,
      status: excludedCause ? 'fail' : claim.failure_cause === 'diy_resolvable' ? 'flag' : 'pass',
      hard_stop: excludedCause,
      detail: excludedCause
        ? `Excluded cause: ${claim.failure_cause}`
        : claim.failure_cause === 'diy_resolvable'
          ? 'Resolvable via homeowner DIY triage without dispatch'
          : `Covered cause: ${claim.failure_cause}`,
    },
    {
      rule_id: 'R04_SYMPTOM_FIT',
      label: 'Diagnosis fits triage symptom',
      source: 'Triage summary',
      status: claim.diagnosis_fits_symptom ? 'pass' : 'flag',
      hard_stop: false,
      detail: claim.diagnosis_fits_symptom ? 'Diagnosis aligns with intake symptom' : 'Diagnosis diverges from homeowner symptom',
    },
    {
      rule_id: 'R05_NET_PAYABLE_AND_LIMIT',
      label: 'Net payable after service fee & remaining limit',
      source: `${plan.plan_name}, sec 5`,
      status: netPayableCents <= 0 ? 'fail' : netPayableCents > plan.remaining_limit_cents ? 'fail' : 'pass',
      hard_stop: true,
      detail: `Estimate $${(estimateTotalCents / 100).toFixed(2)} - Fee $${(plan.service_fee_cents / 100).toFixed(2)} = $${(netPayableCents / 100).toFixed(2)} payable vs $${(plan.remaining_limit_cents / 100).toFixed(2)} limit`,
    },
    {
      rule_id: 'R06_NTE_CAP',
      label: 'Under job-code not-to-exceed (NTE)',
      source: `Job code ${claim.job_code}`,
      status: estimateTotalCents <= plan.nte_cap_cents ? 'pass' : 'flag',
      hard_stop: false,
      detail: `$${(estimateTotalCents / 100).toFixed(2)} vs $${(plan.nte_cap_cents / 100).toFixed(2)} NTE cap`,
    },
    {
      rule_id: 'R07_CPSC_RECALL',
      label: 'Open CPSC safety recall hard gate',
      source: 'CPSC SaferProducts API',
      status: matchedRecall ? 'fail' : 'pass',
      hard_stop: true,
      detail: matchedRecall
        ? `HARD STOP: CPSC #${matchedRecall.recall_number} (${matchedRecall.title})`
        : 'No active CPSC safety recall matched',
    },
    {
      rule_id: 'R08_OEM_WARRANTY',
      label: 'Manufacturer (OEM) warranty & brand sanity',
      source: claim.oem_warranty_brand ? `${claim.oem_warranty_brand} warranty terms` : `${claim.claimed_brand} warranty lookup`,
      status: claim.oem_warranty_active ? 'fail' : oemCategoryMismatch || brandMismatch ? 'flag' : 'pass',
      hard_stop: claim.oem_warranty_active,
      detail: claim.oem_warranty_active
        ? 'Active OEM warranty covers repair; route to manufacturer'
        : oemCategoryMismatch
          ? oemCategoryMismatch
          : brandMismatch
            ? brandMismatch
            : 'No overlapping OEM warranty active',
    },
    {
      rule_id: 'R09_REPEAT_90D',
      label: 'Seen in the last 90 days (callback check)',
      source: 'Claim history',
      status: claim.seen_in_last_90_days ? 'flag' : 'pass',
      hard_stop: false,
      detail: claim.seen_in_last_90_days ? 'Prior claim on same unit within 90 days' : 'No repeat repair in last 90 days',
    },
    {
      rule_id: 'R10_REPAIR_VS_REPLACE',
      label: `Repair vs replace (replace above ${Math.round(plan.replace_ratio_threshold * 100)}%)`,
      source: 'Replacement economics',
      status: repairRatio > plan.replace_ratio_threshold ? 'fail' : partsRouting.backorder_warning ? 'flag' : 'pass',
      hard_stop: repairRatio > plan.replace_ratio_threshold,
      detail: `Repair $${(estimateTotalCents / 100).toFixed(2)} / Replace $${(claim.replacement_unit_cost_cents / 100).toFixed(2)} = ${(repairRatio * 100).toFixed(1)}%${partsRouting.backorder_warning ? ' (part backordered)' : ''}`,
    },
    {
      rule_id: 'R11_LABOR_SCORECARD',
      label: 'Labor at pro scorecard',
      source: `${claim.vendor_name} scorecard`,
      status: laborWithinScorecard ? 'pass' : 'flag',
      hard_stop: false,
      detail: `Effective $${(hourlyRateCents / 100).toFixed(2)}/hr vs $${(claim.scorecard_hourly_rate_cents / 100).toFixed(2)}/hr scorecard`,
    },
    {
      rule_id: 'R12_PARTS_AND_FRAUD',
      label: 'Parts priced right & fraud/split-invoice check',
      source: 'Supplier prices & vendor history',
      status: fraudFlag ? 'fail' : !partsWithinBenchmark ? 'flag' : 'pass',
      hard_stop: fraudFlag,
      detail: fraudFlag
        ? 'Split-invoice or high-frequency vendor anomaly flagged'
        : partsRouting.best_supplier
          ? `Tech $${(claim.parts_estimate_cents / 100).toFixed(2)} vs ${partsRouting.best_supplier.supplier} $${(partsRouting.best_landed_cents / 100).toFixed(2)} (+${partsRouting.markup_pct.toFixed(1)}%)`
          : 'No benchmark supplier quote',
    },
  ];

  // Deterministic precedence order matching Eui Chung's executable spec + safety hard stops
  let outcome: DecisionOutcome = 'AUTO_APPROVED';
  let reasonCode = 'ALL_RULES_PASSED_IN_THRESHOLD';

  if (!plan.active_on_service_date) {
    outcome = 'DENIED';
    reasonCode = 'INACTIVE_PLAN';
  } else if (!plan.waiting_period_elapsed) {
    outcome = 'DENIED';
    reasonCode = 'WAITING_PERIOD_ACTIVE';
  } else if (matchedRecall) {
    outcome = 'HOLD_OEM_RECALL';
    reasonCode = 'OPEN_SAFETY_RECALL';
  } else if (!coveredAppliance) {
    outcome = 'DENIED';
    reasonCode = 'APPLIANCE_NOT_COVERED';
  } else if (claim.failure_cause === 'pest_damage') {
    outcome = 'DENIED';
    reasonCode = 'EXCLUDED_PEST_DAMAGE';
  } else if (claim.failure_cause === 'cosmetic') {
    outcome = 'DENIED';
    reasonCode = 'EXCLUDED_COSMETIC';
  } else if (claim.failure_cause === 'customer_maintenance') {
    outcome = 'DENIED';
    reasonCode = 'EXCLUDED_MAINTENANCE';
  } else if (claim.failure_cause === 'pre_existing') {
    outcome = 'DENIED';
    reasonCode = 'EXCLUDED_PRE_EXISTING';
  } else if (claim.failure_cause === 'diy_resolvable') {
    outcome = 'CALL_AVOIDED';
    reasonCode = 'DIY_CALL_AVOIDED';
  } else if (claim.oem_warranty_active) {
    outcome = 'HOLD_OEM_WARRANTY';
    reasonCode = 'ACTIVE_OEM_WARRANTY';
  } else if (netPayableCents <= 0) {
    outcome = 'DENIED';
    reasonCode = 'BELOW_SERVICE_FEE';
  } else if (netPayableCents > plan.remaining_limit_cents) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'EXCEEDS_REMAINING_LIMIT';
  } else if (repairRatio > plan.replace_ratio_threshold) {
    outcome = 'ESCALATE_REPLACEMENT';
    reasonCode = 'REPAIR_EXCEEDS_REPLACE_THRESHOLD';
  } else if (fraudFlag) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'FRAUD_OR_SPLIT_INVOICE_FLAG';
  } else if (!claim.diagnosis_fits_symptom) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'DIAGNOSIS_SYMPTOM_MISMATCH';
  } else if (claim.seen_in_last_90_days) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'REPEAT_90_DAY_CALLBACK';
  } else if (estimateTotalCents > plan.nte_cap_cents) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'OVER_NTE_CAP';
  } else if (netPayableCents > plan.auto_approve_threshold_cents) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'OVER_AUTO_APPROVE_THRESHOLD';
  } else if (!laborWithinScorecard) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'LABOR_OVER_SCORECARD';
  } else if (!partsWithinBenchmark) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'PARTS_MARKUP_OVER_BENCHMARK';
  } else if (partsRouting.backorder_warning) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'PART_BACKORDER_HOLD';
  } else if (autonomyMode === 'advisor') {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'ADVISOR_HUMAN_DECISION_REQUIRED';
  } else if (autonomyMode === 'copilot') {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'COPILOT_ONE_CLICK_APPROVAL_READY';
  }

  // Invariant: authorized_amount_cents can NEVER exceed remaining_limit_cents or be positive unless AUTO_APPROVED
  const authorizedAmountCents = outcome === 'AUTO_APPROVED' ? netPayableCents : 0;
  const authorizedGrossCents = outcome === 'AUTO_APPROVED' ? estimateTotalCents : 0;
  const payment = evaluateRulesOnlyPayment(claim, plan, authorizedGrossCents, outcome);

  const flaggedCount = rules.filter((r) => r.status === 'flag').length;
  const failedCount = rules.filter((r) => r.status === 'fail').length;
  const requiresHumanAction = outcome !== 'AUTO_APPROVED' && outcome !== 'CALL_AVOIDED';
  const confidencePct = failedCount > 0 ? 98 : flaggedCount > 0 ? 84 : 96;

  return {
    claim_id: claim.claim_id,
    tenant_id: claim.tenant_id,
    autonomy_mode: autonomyMode,
    outcome,
    reason_code: reasonCode,
    requires_human_action: requiresHumanAction,
    estimate_total_cents: estimateTotalCents,
    net_payable_cents: netPayableCents,
    authorized_amount_cents: authorizedAmountCents,
    repair_to_replace_ratio: repairRatio,
    confidence_pct: confidencePct,
    matched_recall: matchedRecall,
    brand_model_mismatch: brandMismatch,
    oem_brand_category_mismatch: oemCategoryMismatch,
    rules,
    flagged_count: flaggedCount,
    failed_count: failedCount,
    parts_routing: partsRouting,
    payment,
    tcpa,
    stage_summary: {
      fnol: plan.active_on_service_date && plan.waiting_period_elapsed
        ? `Policy verified (${plan.plan_name}); TCPA ${tcpa.reason_code}`
        : `Blocked at FNOL (${reasonCode})`,
      triage: matchedRecall
        ? `HARD STOP: CPSC #${matchedRecall.recall_number}`
        : excludedCause
          ? `Stop truck roll (${reasonCode})`
          : claim.failure_cause === 'diy_resolvable'
            ? 'DIY walkthrough avoided truck roll'
            : brandMismatch
              ? `Enriched with model mismatch flag`
              : `Pre-diagnosed (${claim.job_code}); dispatch cleared`,
      authorization: `${outcome} (${reasonCode}) · ${12 - flaggedCount - failedCount}/12 clear`,
      parts: partsRouting.best_supplier
        ? `${partsRouting.best_supplier.supplier} $${(partsRouting.best_landed_cents / 100).toFixed(2)} (${partsRouting.best_supplier.lead_days}d)`
        : 'Manual SKU sourcing',
      payment: `${payment.status} · ${payment.completion_passed}/4 comp · ${payment.invoice_passed}/5 inv`,
    },
  };
}
