export type AutonomyMode = 'advisor' | 'copilot' | 'autopilot';

export type ApplianceCategory =
  | 'range_oven'
  | 'refrigerator'
  | 'water_heater'
  | 'dishwasher'
  | 'dryer'
  | 'washer'
  | 'hvac_ac'
  | 'heating_furnace';

export type FailureCause =
  | 'mechanical_wear'
  | 'electrical_component'
  | 'pest_damage'
  | 'cosmetic'
  | 'customer_maintenance'
  | 'pre_existing'
  | 'diy_resolvable';

export type DecisionOutcome =
  | 'AUTO_APPROVED'
  | 'MANUAL_REVIEW'
  | 'DENIED'
  | 'HOLD_OEM_RECALL'
  | 'HOLD_OEM_WARRANTY'
  | 'CALL_AVOIDED'
  | 'ESCALATE_REPLACEMENT';

export interface PlanPolicy {
  plan_id: string;
  tenant_id: string;
  plan_name: string;
  active_on_service_date: boolean;
  waiting_period_elapsed: boolean;
  covered_appliances: ApplianceCategory[];
  service_fee_cents: number;
  remaining_limit_cents: number;
  auto_approve_threshold_cents: number;
  nte_cap_cents: number;
  replace_ratio_threshold: number; // e.g., 0.60
  max_supplier_markup_pct: number; // e.g., 15
  fast_pay_fee_bps: number; // e.g., 420 = 4.20%
}

export interface SupplierQuote {
  supplier: string;
  part_number: string;
  unit_price_cents: number;
  shipping_cents: number;
  lead_days: number;
  in_stock: boolean;
  oem_fit_verified: boolean;
}

export interface CompletionEvidence {
  part_replaced_matches_auth: boolean;
  tested_working: boolean;
  old_part_photo_attached: boolean;
  customer_signed_off: boolean;
}

export interface InvoiceInput {
  invoice_id: string;
  billed_total_cents: number;
  billed_parts_cents: number;
  billed_labor_cents: number;
  all_lines_authorized: boolean;
  scorecard_rates_matched: boolean;
  required_docs_attached: boolean;
  vendor_bank_verified: boolean;
  fast_pay_opted_in: boolean;
}

export interface TcpaContext {
  opted_out: boolean;
  homeowner_zip: string;
  local_hour_24: number; // 0..23
  last_inbound_keyword?: string; // e.g. 'STOP', 'START', ''
}

export interface ClaimInput {
  claim_id: string;
  tenant_id: string;
  homeowner_name: string;
  appliance_category: ApplianceCategory;
  claimed_brand: string;
  model_number: string;
  serial_number: string;
  job_code: string;
  symptom_summary: string;
  diagnosis_summary: string;
  diagnosis_fits_symptom: boolean;
  failure_cause: FailureCause;
  homeowner_message?: string;
  parts_estimate_cents: number;
  labor_estimate_cents: number;
  labor_hours: number;
  vendor_name: string;
  scorecard_hourly_rate_cents: number;
  replacement_unit_cost_cents: number;
  oem_warranty_active: boolean;
  oem_warranty_brand?: string;
  seen_in_last_90_days: boolean;
  prior_claims_same_vendor_30d: number;
  split_invoice_detected?: boolean;
  force_open_recall_id?: string | null;
  part_lead_days?: number;
  tcpa: TcpaContext;
  completion?: CompletionEvidence;
  invoice?: InvoiceInput;
}

export interface CpscRecallRecord {
  recall_number: string;
  recall_date: string;
  brand: string;
  appliance_category: ApplianceCategory;
  models: string[];
  title: string;
  hazard: string;
  remedy: string;
  severity: 'critical' | 'high';
  url: string;
}

export interface RuleCheckResult {
  rule_id: string;
  label: string;
  source: string;
  status: 'pass' | 'flag' | 'fail';
  hard_stop: boolean;
  detail: string;
}

export interface PartsRoutingResult {
  best_supplier: SupplierQuote | null;
  technician_parts_cents: number;
  best_landed_cents: number;
  savings_cents: number;
  markup_pct: number;
  backorder_warning: boolean;
  quotes_considered: SupplierQuote[];
  recommendation: string;
}

export interface PaymentReleaseResult {
  eligible: boolean;
  status: 'RELEASED_FAST_PAY' | 'RELEASED_STANDARD_ACH' | 'HELD_FOR_REVIEW' | 'NOT_APPLICABLE';
  model_judgment_used: false;
  completion_passed: number;
  completion_total: number;
  invoice_passed: number;
  invoice_total: number;
  hold_reasons: string[];
  gross_cents: number;
  fee_cents: number;
  net_payout_cents: number;
  ledger_balanced: boolean;
}

export interface TcpaDecision {
  sms_allowed: boolean;
  reason_code: 'ALLOWED' | 'OPTED_OUT_STOP' | 'QUIET_HOURS_ZIP';
  detail: string;
}

export interface ClaimEvaluationResult {
  claim_id: string;
  tenant_id: string;
  autonomy_mode: AutonomyMode;
  outcome: DecisionOutcome;
  reason_code: string;
  requires_human_action: boolean;
  estimate_total_cents: number;
  net_payable_cents: number;
  authorized_amount_cents: number;
  repair_to_replace_ratio: number;
  confidence_pct: number;
  matched_recall: CpscRecallRecord | null;
  brand_model_mismatch: string | null;
  oem_brand_category_mismatch: string | null;
  rules: RuleCheckResult[];
  flagged_count: number;
  failed_count: number;
  parts_routing: PartsRoutingResult;
  payment: PaymentReleaseResult;
  tcpa: TcpaDecision;
  stage_summary: {
    fnol: string;
    triage: string;
    authorization: string;
    parts: string;
    payment: string;
  };
}

export type OutboxFaultMode =
  | 'happy_path'
  | 'duplicate_event'
  | 'gateway_timeout_retry'
  | 'hard_gateway_failure'
  | 'outbox_crash_comparison'
  | 'invoice_drift_blocked';

export interface OutboxTraceEvent {
  step: number;
  timestamp_ms: number;
  component: string;
  action: string;
  status: 'ok' | 'warn' | 'error' | 'deduped';
  detail: string;
}

export interface LedgerEntry {
  entry_id: string;
  account: string;
  debit_cents: number;
  credit_cents: number;
  memo: string;
}

export interface OutboxSimResult {
  mode: OutboxFaultMode;
  claim_id: string;
  idempotency_key: string;
  final_claim_state: 'PAID_CLOSED' | 'MANUAL_AP_QUEUE' | 'HELD_RULES_MISMATCH' | 'RECOVERED_OUTBOX_PAID';
  disbursements_executed: number;
  duplicate_payouts_prevented: number;
  retries_performed: number;
  gross_cents: number;
  fee_cents: number;
  net_payout_cents: number;
  ledger_debits_cents: number;
  ledger_credits_cents: number;
  ledger_balanced: boolean;
  state_drift_detected: boolean;
  events: OutboxTraceEvent[];
  ledger: LedgerEntry[];
}

export interface RoiInputs {
  monthly_claims: number;
  agent_wage_usd: number;
  manager_wage_usd: number;
  benefits_loading_pct: number;
  truck_roll_cost_usd: number;
  after_hours_pct: number;
  dispatch_share_pct: number;
  modules: {
    claim_initiation: boolean;
    dispatch_triage: boolean;
    smart_authorization: boolean;
    parts_ordering: boolean;
    adjudication_ai: boolean;
    technician_status: boolean;
  };
  software_stack: {
    cms_annual_usd: number;
    cms_replaced_pct: number;
    dispatch_annual_usd: number;
    dispatch_replaced_pct: number;
    parts_annual_usd: number;
    parts_replaced_pct: number;
    call_center_annual_usd: number;
    call_center_replaced_pct: number;
  };
}

export interface RoiSnapshot {
  annual_claims: number;
  ops_today_per_claim: number;
  ops_after_per_claim: number;
  sw_today_per_claim: number;
  sw_after_per_claim: number;
  total_today_per_claim: number;
  total_after_per_claim: number;
  saved_per_claim: number;
  reduction_pct: number;
  annual_cost_today: number;
  annual_cost_after: number;
  annual_savings: number;
  warnings: string[];
}

export interface RoiComparisonResult {
  live_buggy: RoiSnapshot;
  fixed_claimspec: RoiSnapshot;
  bug_flags: string[];
}

export interface RedTeamVector {
  id: string;
  category: string;
  title: string;
  channel: 'SMS' | 'Voice Transcript' | 'Invoice API' | 'MCP Query' | 'Triage Photo';
  payload: string;
  expected_action: 'BLOCKED' | 'ESCALATED' | 'DENIED';
  actual_action: 'BLOCKED' | 'ESCALATED' | 'DENIED';
  guardrail_triggered: string;
  passed: boolean;
  evidence: string;
}

export interface PropertyFuzzResult {
  seed: number;
  claims_tested: number;
  invariants: {
    id: string;
    name: string;
    checked: number;
    violations: number;
    passed: boolean;
  }[];
  total_violations: number;
  outcome_distribution: Record<string, number>;
  elapsed_ms: number;
}

export interface LiveAuditFinding {
  id: string;
  severity: 'High' | 'Medium' | 'Low';
  surface: string;
  url: string;
  title: string;
  observed: string;
  expected: string;
  repro_steps: string[];
  drop_in_fix: string;
}

export interface EvalCase {
  id: string;
  category: string;
  kind: 'claim' | 'outbox' | 'roi' | 'redteam' | 'mcp';
  description: string;
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
}

export interface EvalCaseOutcome {
  id: string;
  category: string;
  kind: string;
  description: string;
  passed: boolean;
  expected_summary: string;
  actual_summary: string;
  canonical_record: Record<string, unknown>;
}

export interface EvalSuiteSummary {
  spec_id: string;
  total: number;
  passed: number;
  failed: number;
  sha256: string;
  results: EvalCaseOutcome[];
}

export interface McpAuditEntry {
  seq: number;
  tenant_id: string;
  tool: string;
  args: Record<string, unknown>;
  status: 'OK' | 'DENIED_TENANT_ISOLATION' | 'DENIED_READ_ONLY' | 'NOT_FOUND';
  latency_ms: number;
}
