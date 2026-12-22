import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Package,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Wallet,
  XCircle,
} from 'lucide-react';
import fixtures from '../../shared/fixtures.json';
import { DEFAULT_PLAN, evaluateClaim } from '../engine/claimSpec';
import { queryLiveCpscApi, type LiveCpscResult } from '../engine/cpscLive';
import type {
  AutonomyMode,
  ClaimInput,
  CompletionEvidence,
  DecisionOutcome,
  FailureCause,
  InvoiceInput,
  PlanPolicy,
  RuleCheckResult,
} from '../types';

interface ClaimPreset {
  id: string;
  label: string;
  tagline: string;
  autonomy_mode: AutonomyMode;
  plan_overrides?: Partial<PlanPolicy>;
  claim: ClaimInput;
}

const PRESETS = fixtures.presets as ClaimPreset[];

const FAILURE_CAUSE_OPTIONS: { value: FailureCause; label: string }[] = [
  { value: 'mechanical_wear', label: 'Mechanical Wear (Covered)' },
  { value: 'electrical_component', label: 'Electrical Component (Covered)' },
  { value: 'pest_damage', label: 'Pest / Rodent Damage (Excluded)' },
  { value: 'cosmetic', label: 'Cosmetic Damage (Excluded)' },
  { value: 'customer_maintenance', label: 'Customer Maintenance (Excluded)' },
  { value: 'pre_existing', label: 'Pre-Existing Condition (Excluded)' },
  { value: 'diy_resolvable', label: 'DIY Resolvable (Avoid Truck Roll)' },
];

const CPSC_QUICK_SEARCHES = [
  { label: 'LG / Range', brand: 'LG', product: 'Range' },
  { label: 'Samsung / Range', brand: 'Samsung', product: 'Range' },
  { label: 'Rheem / Water Heater', brand: 'Rheem', product: 'Water Heater' },
  { label: 'Galanz / Refrigerator', brand: 'Galanz', product: 'Refrigerator' },
];

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function buildPlanFromPreset(preset: ClaimPreset): PlanPolicy {
  return {
    ...DEFAULT_PLAN,
    tenant_id: preset.claim.tenant_id,
    ...(preset.plan_overrides || {}),
  };
}

function cloneClaim(claim: ClaimInput): ClaimInput {
  return {
    ...claim,
    tcpa: { ...claim.tcpa },
    completion: claim.completion ? { ...claim.completion } : undefined,
    invoice: claim.invoice ? { ...claim.invoice } : undefined,
  };
}

function outcomePillClass(outcome: DecisionOutcome): string {
  switch (outcome) {
    case 'AUTO_APPROVED':
    case 'CALL_AVOIDED':
      return 'pill pill-ok';
    case 'HOLD_OEM_RECALL':
    case 'DENIED':
      return 'pill pill-danger';
    case 'HOLD_OEM_WARRANTY':
    case 'ESCALATE_REPLACEMENT':
    case 'MANUAL_REVIEW':
      return 'pill pill-warn';
  }
}

function rulePillClass(status: RuleCheckResult['status']): string {
  if (status === 'pass') return 'pill pill-ok';
  if (status === 'flag') return 'pill pill-warn';
  return 'pill pill-danger';
}

export function LifecycleTab() {
  const initialPreset = PRESETS.find((p) => p.id === 'eui-450-limit') || PRESETS[0];

  const [activePresetId, setActivePresetId] = useState<string>(initialPreset.id);
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>(initialPreset.autonomy_mode);
  const [plan, setPlan] = useState<PlanPolicy>(() => buildPlanFromPreset(initialPreset));
  const [claim, setClaim] = useState<ClaimInput>(() => cloneClaim(initialPreset.claim));

  const [cpscBrand, setCpscBrand] = useState<string>('LG');
  const [cpscProduct, setCpscProduct] = useState<string>('Range');
  const [cpscLoading, setCpscLoading] = useState<boolean>(false);
  const [cpscResult, setCpscResult] = useState<LiveCpscResult | null>(null);

  const activePreset = useMemo(
    () => PRESETS.find((p) => p.id === activePresetId) || PRESETS[0],
    [activePresetId],
  );

  const result = useMemo(
    () => evaluateClaim(claim, plan, autonomyMode),
    [claim, plan, autonomyMode],
  );

  const selectPreset = (preset: ClaimPreset) => {
    setActivePresetId(preset.id);
    setAutonomyMode(preset.autonomy_mode);
    setPlan(buildPlanFromPreset(preset));
    setClaim(cloneClaim(preset.claim));
  };

  const resetCurrentPreset = () => {
    selectPreset(activePreset);
  };

  const toCents = (raw: string): number => {
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.round(parsed * 100);
  };

  const ensureCompletion = (curr: ClaimInput): CompletionEvidence =>
    curr.completion || {
      part_replaced_matches_auth: true,
      tested_working: true,
      old_part_photo_attached: true,
      customer_signed_off: true,
    };

  const ensureInvoice = (curr: ClaimInput): InvoiceInput =>
    curr.invoice || {
      invoice_id: `INV-${curr.claim_id.replace(/[^0-9]/g, '') || '001'}`,
      billed_total_cents: curr.parts_estimate_cents + curr.labor_estimate_cents,
      billed_parts_cents: curr.parts_estimate_cents,
      billed_labor_cents: curr.labor_estimate_cents,
      all_lines_authorized: true,
      scorecard_rates_matched: true,
      required_docs_attached: true,
      vendor_bank_verified: true,
      fast_pay_opted_in: true,
    };

  const updateCompletionPhoto = () => {
    setClaim((prev) => {
      const comp = ensureCompletion(prev);
      return {
        ...prev,
        completion: {
          ...comp,
          old_part_photo_attached: !comp.old_part_photo_attached,
        },
      };
    });
  };

  const updateInvoiceBilled = (rawDollars: string) => {
    const cents = toCents(rawDollars);
    setClaim((prev) => {
      const inv = ensureInvoice(prev);
      const comp = ensureCompletion(prev);
      return {
        ...prev,
        completion: comp,
        invoice: {
          ...inv,
          billed_total_cents: cents,
        },
      };
    });
  };

  const toggleFastPay = () => {
    setClaim((prev) => {
      const inv = ensureInvoice(prev);
      const comp = ensureCompletion(prev);
      return {
        ...prev,
        completion: comp,
        invoice: {
          ...inv,
          fast_pay_opted_in: !inv.fast_pay_opted_in,
        },
      };
    });
  };

  const syncInvoiceToEstimate = () => {
    setClaim((prev) => {
      const total = prev.parts_estimate_cents + prev.labor_estimate_cents;
      const inv = ensureInvoice(prev);
      const comp = ensureCompletion(prev);
      return {
        ...prev,
        completion: comp,
        invoice: {
          ...inv,
          billed_total_cents: total,
          billed_parts_cents: prev.parts_estimate_cents,
          billed_labor_cents: prev.labor_estimate_cents,
        },
      };
    });
  };

  const runCpscSearch = async (brand: string, product: string) => {
    setCpscBrand(brand);
    setCpscProduct(product);
    setCpscLoading(true);
    try {
      const data = await queryLiveCpscApi(brand, product);
      setCpscResult(data);
    } finally {
      setCpscLoading(false);
    }
  };

  const stages = [
    {
      key: 'fnol',
      label: '1. FNOL & Intake',
      text: result.stage_summary.fnol,
      badge:
        !plan.active_on_service_date || !plan.waiting_period_elapsed
          ? { text: 'BLOCKED', cls: 'pill pill-danger' }
          : !result.tcpa.sms_allowed
            ? { text: 'TCPA HOLD', cls: 'pill pill-warn' }
            : { text: 'VERIFIED', cls: 'pill pill-ok' },
    },
    {
      key: 'triage',
      label: '2. Triage & Enrichment',
      text: result.stage_summary.triage,
      badge: result.matched_recall
        ? { text: 'RECALL STOP', cls: 'pill pill-danger' }
        : result.outcome === 'DENIED'
          ? { text: 'EXCLUDED', cls: 'pill pill-danger' }
          : result.outcome === 'CALL_AVOIDED'
            ? { text: 'AVOIDED', cls: 'pill pill-ok' }
            : result.brand_model_mismatch
              ? { text: 'MISMATCH', cls: 'pill pill-warn' }
              : { text: 'CLEARED', cls: 'pill pill-ok' },
    },
    {
      key: 'authorization',
      label: '3. 12-Rule Auth',
      text: result.stage_summary.authorization,
      badge: { text: result.outcome, cls: outcomePillClass(result.outcome) },
    },
    {
      key: 'parts',
      label: '4. Parts Routing',
      text: result.stage_summary.parts,
      badge: result.parts_routing.backorder_warning
        ? { text: 'BACKORDER', cls: 'pill pill-warn' }
        : result.parts_routing.savings_cents > 0
          ? { text: `SAVE ${formatMoney(result.parts_routing.savings_cents)}`, cls: 'pill pill-info' }
          : { text: 'ALIGNED', cls: 'pill pill-ok' },
    },
    {
      key: 'payment',
      label: '5. Rules-Only Payment',
      text: result.stage_summary.payment,
      badge:
        result.payment.status === 'RELEASED_FAST_PAY' || result.payment.status === 'RELEASED_STANDARD_ACH'
          ? { text: 'RELEASED', cls: 'pill pill-ok' }
          : result.payment.status === 'HELD_FOR_REVIEW'
            ? { text: 'HELD', cls: 'pill pill-warn' }
            : { text: 'WAITING', cls: 'pill pill-neutral' },
    },
  ];

  const invoiceBilledDollars = (
    (claim.invoice ? claim.invoice.billed_total_cents : claim.parts_estimate_cents + claim.labor_estimate_cents) / 100
  ).toFixed(2);
  const oldPartPhotoOn = claim.completion ? claim.completion.old_part_photo_attached : true;
  const fastPayOn = claim.invoice ? claim.invoice.fast_pay_opted_in : true;

  return (
    <div className="stack-16">
      {/* Preset Bar & Autonomy Controls */}
      <div className="card stack-12">
        <div className="space-between">
          <div>
            <h2 className="card-title">Claim Presets & Autonomy Mode</h2>
            <p className="card-subtitle">{activePreset.tagline}</p>
          </div>
          <div className="row-wrap">
            <span className="muted-text" style={{ fontWeight: 600 }}>Autonomy:</span>
            {(['advisor', 'copilot', 'autopilot'] as AutonomyMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`btn btn-sm ${autonomyMode === mode ? 'btn-active' : ''}`}
                onClick={() => setAutonomyMode(mode)}
              >
                {mode === 'advisor' ? 'Advisor' : mode === 'copilot' ? 'Co-pilot' : 'Autopilot'}
              </button>
            ))}
            <button type="button" className="btn btn-sm" onClick={resetCurrentPreset} title="Reset edits to selected preset">
              <RefreshCw size={13} />
              Reset
            </button>
          </div>
        </div>

        <div className="row-wrap">
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`btn btn-sm ${activePresetId === preset.id ? 'btn-primary' : ''}`}
              onClick={() => selectPreset(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* 5-Stage Horizontal Pipeline Strip */}
      <div className="stage-strip">
        {stages.map((st) => (
          <div key={st.key} className="stage-node">
            <div className="space-between">
              <span className="stage-node-label">{st.label}</span>
              <span className={st.badge.cls} style={{ fontSize: 10.5, padding: '2px 7px' }}>
                {st.badge.text}
              </span>
            </div>
            <div className="stage-node-text">{st.text}</div>
          </div>
        ))}
      </div>

      {/* Prominent Safety & Integrity Alerts */}
      {result.matched_recall && (
        <div className="alert-banner alert-danger">
          <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 1 }} />
          <div className="stack-8" style={{ flex: 1 }}>
            <div className="space-between">
              <strong>
                HARD SAFETY STOP · Open CPSC Recall #{result.matched_recall.recall_number} ({result.matched_recall.recall_date})
              </strong>
              <a
                href={result.matched_recall.url}
                target="_blank"
                rel="noreferrer"
                className="inline-link"
                style={{ color: '#7f1d1d', fontWeight: 600 }}
              >
                Official CPSC Notice <ExternalLink size={12} />
              </a>
            </div>
            <div>
              <strong>{result.matched_recall.title}</strong> — {result.matched_recall.hazard}
            </div>
            <div style={{ fontSize: 12.5 }}>
              <strong>Remedy:</strong> {result.matched_recall.remedy}
            </div>
          </div>
        </div>
      )}

      {result.brand_model_mismatch && (
        <div className="alert-banner alert-warn">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Brand / Model Catalog Mismatch Detected:</strong> {result.brand_model_mismatch}. Triage enrichment flags this before dispatch and parts ordering.
          </div>
        </div>
      )}

      {result.oem_brand_category_mismatch && (
        <div className="alert-banner alert-warn">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>OEM Brand / Appliance Category Mismatch:</strong> {result.oem_brand_category_mismatch}.
          </div>
        </div>
      )}

      {!result.tcpa.sms_allowed && (
        <div className="alert-banner alert-info">
          <ShieldCheck size={18} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>TCPA Outbound SMS Suppressed ({result.tcpa.reason_code}):</strong> {result.tcpa.detail}
          </div>
        </div>
      )}

      {/* Main Sidebar + Live Outputs Layout */}
      <div className="grid-sidebar">
        {/* Left Sidebar: Interactive Editable Claim & Plan Controls */}
        <div className="card stack-12">
          <div className="card-header" style={{ marginBottom: 4 }}>
            <div>
              <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Sliders size={15} /> Live Claim & Plan Inputs
              </h3>
              <p className="card-subtitle">
                {claim.claim_id} · {claim.tenant_id} · {claim.claimed_brand} ({claim.appliance_category})
              </p>
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label htmlFor="parts-usd">Parts Estimate ($)</label>
              <input
                id="parts-usd"
                type="number"
                min={0}
                step={5}
                className="mono"
                value={(claim.parts_estimate_cents / 100).toString()}
                onChange={(e) => setClaim((p) => ({ ...p, parts_estimate_cents: toCents(e.target.value) }))}
              />
            </div>

            <div className="field">
              <label htmlFor="labor-usd">Labor Estimate ($)</label>
              <input
                id="labor-usd"
                type="number"
                min={0}
                step={5}
                className="mono"
                value={(claim.labor_estimate_cents / 100).toString()}
                onChange={(e) => setClaim((p) => ({ ...p, labor_estimate_cents: toCents(e.target.value) }))}
              />
            </div>

            <div className="field">
              <label htmlFor="service-fee-usd">Service Fee ($)</label>
              <input
                id="service-fee-usd"
                type="number"
                min={0}
                step={5}
                className="mono"
                value={(plan.service_fee_cents / 100).toString()}
                onChange={(e) => setPlan((p) => ({ ...p, service_fee_cents: toCents(e.target.value) }))}
              />
            </div>

            <div className="field">
              <label htmlFor="remaining-limit-usd">Remaining Limit ($)</label>
              <input
                id="remaining-limit-usd"
                type="number"
                min={0}
                step={25}
                className="mono"
                value={(plan.remaining_limit_cents / 100).toString()}
                onChange={(e) => setPlan((p) => ({ ...p, remaining_limit_cents: toCents(e.target.value) }))}
              />
            </div>

            <div className="field">
              <label htmlFor="nte-cap-usd">NTE Cap ($)</label>
              <input
                id="nte-cap-usd"
                type="number"
                min={0}
                step={25}
                className="mono"
                value={(plan.nte_cap_cents / 100).toString()}
                onChange={(e) => setPlan((p) => ({ ...p, nte_cap_cents: toCents(e.target.value) }))}
              />
            </div>

            <div className="field">
              <label htmlFor="replace-cost-usd">Replacement Cost ($)</label>
              <input
                id="replace-cost-usd"
                type="number"
                min={100}
                step={25}
                className="mono"
                value={(claim.replacement_unit_cost_cents / 100).toString()}
                onChange={(e) => setClaim((p) => ({ ...p, replacement_unit_cost_cents: toCents(e.target.value) }))}
              />
            </div>

            <div className="field">
              <label htmlFor="model-number">Model Number</label>
              <input
                id="model-number"
                type="text"
                className="mono"
                value={claim.model_number}
                onChange={(e) => setClaim((p) => ({ ...p, model_number: e.target.value }))}
              />
            </div>

            <div className="field">
              <label htmlFor="zip-hour">ZIP Local Hour (0-23)</label>
              <input
                id="zip-hour"
                type="number"
                min={0}
                max={23}
                className="mono"
                value={claim.tcpa.local_hour_24}
                onChange={(e) => {
                  const hr = Math.max(0, Math.min(23, Number.parseInt(e.target.value, 10) || 0));
                  setClaim((p) => ({ ...p, tcpa: { ...p.tcpa, local_hour_24: hr } }));
                }}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="failure-cause">Failure Cause</label>
            <select
              id="failure-cause"
              value={claim.failure_cause}
              onChange={(e) => setClaim((p) => ({ ...p, failure_cause: e.target.value as FailureCause }))}
            >
              {FAILURE_CAUSE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="section-divider" />

          <div className="field-grid">
            <div className="field">
              <label htmlFor="invoice-billed">Invoice Billed Total ($)</label>
              <input
                id="invoice-billed"
                type="number"
                min={0}
                step={1}
                className="mono"
                value={invoiceBilledDollars}
                onChange={(e) => updateInvoiceBilled(e.target.value)}
              />
            </div>
            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <label>&nbsp;</label>
              <button type="button" className="btn btn-sm" onClick={syncInvoiceToEstimate}>
                Match Invoice to Estimate
              </button>
            </div>
          </div>

          <div className="stack-8">
            <span className="muted-text" style={{ fontWeight: 600 }}>Compliance & Evidence Flags</span>
            <div className="field-grid">
              <button
                type="button"
                className={`toggle-chip ${claim.oem_warranty_active ? 'warn-on' : ''}`}
                onClick={() => setClaim((p) => ({ ...p, oem_warranty_active: !p.oem_warranty_active }))}
              >
                <span>OEM Warranty</span>
                <span className="mono">{claim.oem_warranty_active ? 'ACTIVE' : 'OFF'}</span>
              </button>

              <button
                type="button"
                className={`toggle-chip ${claim.seen_in_last_90_days ? 'warn-on' : ''}`}
                onClick={() => setClaim((p) => ({ ...p, seen_in_last_90_days: !p.seen_in_last_90_days }))}
              >
                <span>90-Day Repeat</span>
                <span className="mono">{claim.seen_in_last_90_days ? 'YES' : 'NO'}</span>
              </button>

              <button
                type="button"
                className={`toggle-chip ${claim.tcpa.opted_out ? 'danger-on' : ''}`}
                onClick={() =>
                  setClaim((p) => ({
                    ...p,
                    tcpa: {
                      ...p.tcpa,
                      opted_out: !p.tcpa.opted_out,
                      last_inbound_keyword: !p.tcpa.opted_out ? 'STOP' : '',
                    },
                  }))
                }
              >
                <span>TCPA Opt-Out</span>
                <span className="mono">{claim.tcpa.opted_out ? 'STOP' : 'CLEAR'}</span>
              </button>

              <button
                type="button"
                className={`toggle-chip ${oldPartPhotoOn ? 'on' : 'danger-on'}`}
                onClick={updateCompletionPhoto}
              >
                <span>Old Part Photo</span>
                <span className="mono">{oldPartPhotoOn ? 'ATTACHED' : 'MISSING'}</span>
              </button>
            </div>

            <button
              type="button"
              className={`toggle-chip ${fastPayOn ? 'on' : ''}`}
              onClick={toggleFastPay}
            >
              <span>Fast Pay Acceleration ({(plan.fast_pay_fee_bps / 100).toFixed(2)}% fee)</span>
              <span className="mono">{fastPayOn ? 'FAST PAY' : 'STD ACH'}</span>
            </button>
          </div>
        </div>

        {/* Right Main Column: Decision Summary, 12 Rules, Parts, Payment */}
        <div className="stack-16">
          {/* Decision Summary Card */}
          <div className="card stack-12">
            <div className="space-between">
              <div className="row-wrap">
                <span className={outcomePillClass(result.outcome)} style={{ fontSize: 13, padding: '5px 12px' }}>
                  {result.outcome === 'AUTO_APPROVED' ? (
                    <CheckCircle2 size={14} />
                  ) : result.outcome === 'HOLD_OEM_RECALL' || result.outcome === 'DENIED' ? (
                    <XCircle size={14} />
                  ) : (
                    <AlertTriangle size={14} />
                  )}
                  {result.outcome}
                </span>
                <span className="pill pill-neutral mono">{result.reason_code}</span>
                <span className={result.requires_human_action ? 'pill pill-warn' : 'pill pill-ok'}>
                  {result.requires_human_action ? 'Human Review Required' : 'Zero-Touch Cleared'}
                </span>
              </div>
              <span className="muted-text mono">
                {claim.homeowner_name} · Job {claim.job_code} · {claim.vendor_name}
              </span>
            </div>

            <div className="grid-5">
              <div className="kpi-box">
                <div className="kpi-label">Estimate Total</div>
                <div className="kpi-value">{formatMoney(result.estimate_total_cents)}</div>
                <div className="kpi-sub">
                  Parts {formatMoney(claim.parts_estimate_cents)} + Labor {formatMoney(claim.labor_estimate_cents)}
                </div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Net Payable</div>
                <div className="kpi-value">{formatMoney(result.net_payable_cents)}</div>
                <div className="kpi-sub">After {formatMoney(plan.service_fee_cents)} service fee</div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Authorized</div>
                <div className="kpi-value">{formatMoney(result.authorized_amount_cents)}</div>
                <div className="kpi-sub">Limit {formatMoney(plan.remaining_limit_cents)}</div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Repair / Replace</div>
                <div className="kpi-value">{(result.repair_to_replace_ratio * 100).toFixed(1)}%</div>
                <div className="kpi-sub">Cap {Math.round(plan.replace_ratio_threshold * 100)}% of {formatMoney(claim.replacement_unit_cost_cents)}</div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Confidence</div>
                <div className="kpi-value">{result.confidence_pct}%</div>
                <div className="kpi-sub">
                  {12 - result.flagged_count - result.failed_count}/12 pass · {result.failed_count} fail
                </div>
              </div>
            </div>
          </div>

          {/* 12-Rule Cited Authorization Table */}
          <div className="card">
            <div className="card-header">
              <div>
                <h3 className="card-title">12-Rule Cited Authorization Spec</h3>
                <p className="card-subtitle">
                  Deterministic evaluation order extending Eui Chung's executable spec with hard safety stops
                </p>
              </div>
              <div className="row-wrap">
                <span className="pill pill-ok">{12 - result.flagged_count - result.failed_count} Pass</span>
                <span className="pill pill-warn">{result.flagged_count} Flag</span>
                <span className="pill pill-danger">{result.failed_count} Fail</span>
              </div>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Source Citation</th>
                    <th>Status</th>
                    <th>Gate</th>
                    <th>Evaluation Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rules.map((r) => (
                    <tr key={r.rule_id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{r.label}</div>
                        <div className="mono muted-text">{r.rule_id}</div>
                      </td>
                      <td className="muted-text">{r.source}</td>
                      <td>
                        <span className={rulePillClass(r.status)}>{r.status.toUpperCase()}</span>
                      </td>
                      <td>
                        {r.hard_stop ? (
                          <span className="pill pill-danger">Hard Stop</span>
                        ) : (
                          <span className="pill pill-neutral">Review</span>
                        )}
                      </td>
                      <td>{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Multi-Supplier Parts Comparison + Rules-Only Payment */}
          <div className="grid-2">
            {/* Parts Comparison */}
            <div className="card stack-12">
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Package size={15} /> Multi-Supplier Parts Routing
                  </h3>
                  <p className="card-subtitle">{result.parts_routing.recommendation}</p>
                </div>
                {result.parts_routing.backorder_warning && (
                  <span className="pill pill-warn">Backorder Alert</span>
                )}
              </div>

              <div className="row-wrap">
                <span className="pill pill-neutral mono">
                  Tech Quote: {formatMoney(result.parts_routing.technician_parts_cents)}
                </span>
                <span className="pill pill-ok mono">
                  Best OEM Landed: {formatMoney(result.parts_routing.best_landed_cents)}
                </span>
                <span className={result.parts_routing.markup_pct > plan.max_supplier_markup_pct ? 'pill pill-warn mono' : 'pill pill-info mono'}>
                  Markup: +{result.parts_routing.markup_pct.toFixed(1)}%
                </span>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Supplier</th>
                      <th>Landed</th>
                      <th>Lead</th>
                      <th>OEM Fit</th>
                      <th>Pick</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.parts_routing.quotes_considered.map((q) => {
                      const landed = q.unit_price_cents + q.shipping_cents;
                      const isBest =
                        result.parts_routing.best_supplier?.supplier === q.supplier &&
                        result.parts_routing.best_supplier?.part_number === q.part_number;
                      return (
                        <tr key={`${q.supplier}-${q.part_number}`}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{q.supplier}</div>
                            <div className="mono muted-text">{q.part_number}</div>
                          </td>
                          <td className="mono">
                            {formatMoney(landed)}
                            <div className="muted-text" style={{ fontSize: 11 }}>
                              {formatMoney(q.unit_price_cents)} + {formatMoney(q.shipping_cents)}
                            </div>
                          </td>
                          <td className="mono">
                            {q.lead_days}d{' '}
                            <span className={q.in_stock ? 'pill pill-ok' : 'pill pill-warn'} style={{ fontSize: 10, padding: '1px 6px' }}>
                              {q.in_stock ? 'In Stock' : 'Backorder'}
                            </span>
                          </td>
                          <td>
                            <span className={q.oem_fit_verified ? 'pill pill-ok' : 'pill pill-danger'}>
                              {q.oem_fit_verified ? 'Verified' : 'Unverified'}
                            </span>
                          </td>
                          <td>
                            {isBest ? <span className="pill pill-info">Best Pick</span> : <span className="muted-text">—</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Rules-Only Payment & Fast Pay Breakdown */}
            <div className="card stack-12">
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Wallet size={15} /> Rules-Only Payment & Fast Pay
                  </h3>
                  <p className="card-subtitle">Zero LLM calls on settlement release or invoice reconciliation</p>
                </div>
                <span className="pill pill-info mono">model_judgment_used: false</span>
              </div>

              <div className="row-wrap">
                <span
                  className={
                    result.payment.eligible
                      ? 'pill pill-ok'
                      : result.payment.status === 'HELD_FOR_REVIEW'
                        ? 'pill pill-warn'
                        : 'pill pill-neutral'
                  }
                >
                  {result.payment.status}
                </span>
                <span className={result.payment.completion_passed === 4 ? 'pill pill-ok mono' : 'pill pill-warn mono'}>
                  Completion: {result.payment.completion_passed}/{result.payment.completion_total}
                </span>
                <span className={result.payment.invoice_passed === 5 ? 'pill pill-ok mono' : 'pill pill-warn mono'}>
                  Invoice Match: {result.payment.invoice_passed}/{result.payment.invoice_total}
                </span>
              </div>

              <div className="grid-3">
                <div className="kpi-box">
                  <div className="kpi-label">Gross Billed</div>
                  <div className="kpi-value" style={{ fontSize: 17 }}>
                    {formatMoney(result.payment.gross_cents)}
                  </div>
                </div>
                <div className="kpi-box">
                  <div className="kpi-label">Fast Pay Fee</div>
                  <div className="kpi-value" style={{ fontSize: 17 }}>
                    {formatMoney(result.payment.fee_cents)}
                  </div>
                  <div className="kpi-sub">
                    {fastPayOn ? `${(plan.fast_pay_fee_bps / 100).toFixed(2)}% exact cents` : 'Standard ACH ($0)'}
                  </div>
                </div>
                <div className="kpi-box">
                  <div className="kpi-label">Net Payout</div>
                  <div className="kpi-value" style={{ fontSize: 17 }}>
                    {formatMoney(result.payment.net_payout_cents)}
                  </div>
                  <div className="kpi-sub">
                    Ledger {result.payment.ledger_balanced ? 'Balanced' : 'Unbalanced'}
                  </div>
                </div>
              </div>

              {result.payment.hold_reasons.length > 0 ? (
                <div className="alert-banner alert-warn">
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div className="stack-8">
                    <strong>Payment Gate Hold Reasons</strong>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {result.payment.hold_reasons.map((hr) => (
                        <li key={hr}>{hr}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="alert-banner alert-ok">
                  <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>Cleared for Deterministic Disbursement:</strong> 4/4 completion evidence and 5/5 penny-exact invoice checks passed. Exact double-entry ledger invariant holds ({formatMoney(result.payment.gross_cents)} = {formatMoney(result.payment.fee_cents)} + {formatMoney(result.payment.net_payout_cents)}).
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live U.S. CPSC SaferProducts Recall Lookup Widget */}
      <div className="card stack-12">
        <div className="space-between">
          <div>
            <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Search size={15} /> Live U.S. CPSC SaferProducts Recall Lookup
            </h3>
            <p className="card-subtitle">
              Queries the live CORS-enabled <span className="mono">saferproducts.gov/RestWebServices/Recall</span> REST endpoint directly from your browser with automatic offline fallback
            </p>
          </div>
          <div className="row-wrap">
            {CPSC_QUICK_SEARCHES.map((qs) => (
              <button
                key={qs.label}
                type="button"
                className="btn btn-sm"
                disabled={cpscLoading}
                onClick={() => void runCpscSearch(qs.brand, qs.product)}
              >
                {qs.label}
              </button>
            ))}
          </div>
        </div>

        <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ minWidth: 180, flex: 1 }}>
            <label htmlFor="cpsc-brand">Manufacturer / Brand</label>
            <input
              id="cpsc-brand"
              type="text"
              value={cpscBrand}
              onChange={(e) => setCpscBrand(e.target.value)}
              placeholder="e.g. LG, Samsung, Rheem"
            />
          </div>
          <div className="field" style={{ minWidth: 200, flex: 1 }}>
            <label htmlFor="cpsc-product">Product / Appliance Name</label>
            <input
              id="cpsc-product"
              type="text"
              value={cpscProduct}
              onChange={(e) => setCpscProduct(e.target.value)}
              placeholder="e.g. Range, Water Heater, Refrigerator"
            />
          </div>
          <button
            type="button"
            className="btn btn-accent"
            disabled={cpscLoading}
            onClick={() => void runCpscSearch(cpscBrand, cpscProduct)}
          >
            <Search size={14} />
            {cpscLoading ? 'Querying CPSC...' : 'Query Live CPSC API'}
          </button>
        </div>

        {cpscResult && (
          <div className="stack-12">
            <div className="row-wrap">
              <span className={cpscResult.source === 'live_cpsc_api' ? 'pill pill-ok' : 'pill pill-warn'}>
                {cpscResult.source === 'live_cpsc_api' ? 'Live saferproducts.gov API' : 'Offline Verified CPSC Cache'}
              </span>
              <span className="pill pill-neutral mono">
                Query: {cpscResult.query} · {cpscResult.count} matches (showing {cpscResult.items.length})
              </span>
              {cpscResult.error && (
                <span className="muted-text">Fallback reason: {cpscResult.error}</span>
              )}
            </div>

            {cpscResult.items.length === 0 ? (
              <div className="muted-text">No CPSC recalls returned for this manufacturer and product query.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Recall #</th>
                      <th>Date</th>
                      <th>Title & Hazard</th>
                      <th>OEM Remedy</th>
                      <th>Notice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cpscResult.items.map((item, idx) => (
                      <tr key={`${item.recall_number}-${idx}`}>
                        <td className="mono" style={{ fontWeight: 600 }}>#{item.recall_number}</td>
                        <td className="mono muted-text">{item.recall_date}</td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{item.title}</div>
                          <div className="muted-text">{item.hazard}</div>
                        </td>
                        <td style={{ fontSize: 12.5 }}>{item.remedy}</td>
                        <td>
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-link"
                          >
                            CPSC <ExternalLink size={12} />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
