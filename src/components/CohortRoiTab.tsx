import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  CheckCircle2,
  Download,
  RotateCcw,
} from 'lucide-react';
import {
  compareRoiModels,
  DEFAULT_ROI_INPUTS,
  runHistoricalClaimsAnalysis,
} from '../engine/roiAndCohort';
import type { RoiInputs, RoiSnapshot } from '../types';

type CategoryFilter = 'All' | 'Appliance' | 'AC' | 'Water Heater' | 'Heating';
type ModuleKey = keyof RoiInputs['modules'];

const CATEGORIES: CategoryFilter[] = ['All', 'Appliance', 'AC', 'Water Heater', 'Heating'];

const MODULE_LABELS: { key: ModuleKey; label: string }[] = [
  { key: 'claim_initiation', label: 'Claim Initiation' },
  { key: 'dispatch_triage', label: 'Dispatch Triage' },
  { key: 'smart_authorization', label: 'Smart Authorization' },
  { key: 'parts_ordering', label: 'Parts Ordering' },
  { key: 'adjudication_ai', label: 'Adjudication AI' },
  { key: 'technician_status', label: 'Technician Status' },
];

function fmtUsd(amount: number, decimals: number = 0): string {
  const neg = amount < 0;
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${neg ? '-' : ''}$${formatted}`;
}

function csvEscape(val: string | number): string {
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function renderRoiCard(
  title: string,
  subtitle: string,
  snapshot: RoiSnapshot,
  variant: 'buggy' | 'fixed',
  hasBugs: boolean,
) {
  const cardClass =
    variant === 'buggy'
      ? hasBugs
        ? 'card card-danger-outline stack-12'
        : 'card stack-12'
      : 'card card-ok-outline stack-12';

  return (
    <div className={cardClass}>
      <div className="space-between">
        <div>
          <h3 className="card-title">{title}</h3>
          <p className="card-subtitle">{subtitle}</p>
        </div>
        <span
          className={
            variant === 'buggy'
              ? hasBugs
                ? 'pill pill-danger'
                : 'pill pill-neutral'
              : 'pill pill-ok'
          }
        >
          {variant === 'buggy' ? (hasBugs ? 'Bug Reproduced' : 'Matches Baseline') : 'Spec Verified'}
        </span>
      </div>

      <div className="grid-2">
        <div className="kpi-box">
          <div className="kpi-label">Annual Savings</div>
          <div
            className="kpi-value"
            style={{
              color:
                variant === 'buggy' && hasBugs
                  ? 'var(--danger)'
                  : snapshot.annual_savings > 0
                    ? 'var(--accent)'
                    : 'var(--ink)',
            }}
          >
            {fmtUsd(snapshot.annual_savings)}
          </div>
          <div className="kpi-sub mono">
            {snapshot.annual_claims.toLocaleString()} claims / yr
          </div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Saved Per Claim</div>
          <div className="kpi-value">{fmtUsd(snapshot.saved_per_claim, 2)}</div>
          <div className="kpi-sub mono">{snapshot.reduction_pct.toFixed(1)}% cost reduction</div>
        </div>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Line Item</th>
              <th className="text-right">Today</th>
              <th className="text-right">With Polygrade</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Ops Cost / Claim</td>
              <td className="mono text-right">{fmtUsd(snapshot.ops_today_per_claim, 2)}</td>
              <td className="mono text-right">{fmtUsd(snapshot.ops_after_per_claim, 2)}</td>
            </tr>
            <tr>
              <td>Software Stack / Claim</td>
              <td className="mono text-right">{fmtUsd(snapshot.sw_today_per_claim, 2)}</td>
              <td className="mono text-right">{fmtUsd(snapshot.sw_after_per_claim, 2)}</td>
            </tr>
            <tr style={{ fontWeight: 600 }}>
              <td>Total Cost / Claim</td>
              <td className="mono text-right">{fmtUsd(snapshot.total_today_per_claim, 2)}</td>
              <td className="mono text-right">{fmtUsd(snapshot.total_after_per_claim, 2)}</td>
            </tr>
            <tr style={{ fontWeight: 600, background: 'var(--surface-muted)' }}>
              <td>Annual Cost to Serve</td>
              <td className="mono text-right">{fmtUsd(snapshot.annual_cost_today)}</td>
              <td className="mono text-right">{fmtUsd(snapshot.annual_cost_after)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {snapshot.warnings.length > 0 && (
        <div className={variant === 'buggy' ? 'alert-banner alert-danger' : 'alert-banner alert-ok'}>
          {variant === 'buggy' ? (
            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          ) : (
            <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          )}
          <div className="stack-8">
            {snapshot.warnings.map((w) => (
              <div key={w}>{w}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function CohortRoiTab() {
  // Top section state: 1,000-claim historical analysis
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('All');
  const [truckRollUsd, setTruckRollUsd] = useState<number>(100);
  const [partsDiscountPct, setPartsDiscountPct] = useState<number>(18);

  const cohort = useMemo(
    () => runHistoricalClaimsAnalysis(categoryFilter, truckRollUsd, partsDiscountPct),
    [categoryFilter, truckRollUsd, partsDiscountPct],
  );

  // Bottom section state: ROI comparison
  const [monthlyInput, setMonthlyInput] = useState<string>(String(DEFAULT_ROI_INPUTS.monthly_claims));
  const [modules, setModules] = useState<RoiInputs['modules']>({ ...DEFAULT_ROI_INPUTS.modules });

  const roiInputs = useMemo<RoiInputs>(() => {
    const parsed = Number.parseFloat(monthlyInput);
    const monthly = Number.isFinite(parsed) ? parsed : 0;
    return {
      ...DEFAULT_ROI_INPUTS,
      monthly_claims: monthly,
      modules,
    };
  }, [monthlyInput, modules]);

  const roiComparison = useMemo(() => compareRoiModels(roiInputs), [roiInputs]);

  const handleExportCsv = () => {
    const headers = [
      'claim_id',
      'category',
      'brand',
      'model',
      'bucket',
      'historical_paid_usd',
      'claimspec_outcome',
      'savings_usd',
      'reason',
    ];
    const lines = [
      headers.join(','),
      ...cohort.sample_flagged.map((row) =>
        [
          row.claim_id,
          row.category,
          row.brand,
          row.model,
          row.bucket,
          row.historical_paid_usd,
          row.claimspec_outcome,
          row.savings_usd,
          row.reason,
        ]
          .map(csvEscape)
          .join(','),
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `claimspec-cohort-${categoryFilter.toLowerCase().replace(/\s+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const applyRoiPreset = (monthly: number, allOn: boolean) => {
    setMonthlyInput(String(monthly));
    setModules({
      claim_initiation: allOn,
      dispatch_triage: allOn,
      smart_authorization: allOn,
      parts_ordering: allOn,
      adjudication_ai: allOn,
      technician_status: allOn,
    });
  };

  const toggleModule = (key: ModuleKey) => {
    setModules((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const savingsDelta =
    roiComparison.live_buggy.annual_savings - roiComparison.fixed_claimspec.annual_savings;

  return (
    <div className="stack-16">
      {/* Top Section: 1,000-Claim Historical Claims Analysis */}
      <div className="card stack-16">
        <div className="space-between">
          <div>
            <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <BarChart3 size={16} /> 1,000-Claim Historical Claims Analysis ("See it on your own claims")
            </h2>
            <p className="card-subtitle">
              Deterministic carrier cohort audit identifying dispatch leakage, uncovered repairs, maintenance exclusions, OEM recalls, and supplier parts overspend
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={handleExportCsv}>
            <Download size={14} />
            Export Flagged CSV
          </button>
        </div>

        {/* Category Filter + Sliders */}
        <div className="grid-3" style={{ alignItems: 'end' }}>
          <div className="field">
            <label>Appliance / System Category</label>
            <div className="row-wrap">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`btn btn-sm ${categoryFilter === cat ? 'btn-active' : ''}`}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <div className="space-between">
              <label htmlFor="truck-roll-slider">Truck Roll Cost ($)</label>
              <span className="mono" style={{ fontWeight: 600 }}>${truckRollUsd}</span>
            </div>
            <input
              id="truck-roll-slider"
              type="range"
              min={50}
              max={250}
              step={5}
              className="range-input"
              value={truckRollUsd}
              onChange={(e) => setTruckRollUsd(Number.parseInt(e.target.value, 10))}
            />
          </div>

          <div className="field">
            <div className="space-between">
              <label htmlFor="parts-discount-slider">Multi-Supplier Parts Discount (%)</label>
              <span className="mono" style={{ fontWeight: 600 }}>{partsDiscountPct}%</span>
            </div>
            <input
              id="parts-discount-slider"
              type="range"
              min={5}
              max={40}
              step={1}
              className="range-input"
              value={partsDiscountPct}
              onChange={(e) => setPartsDiscountPct(Number.parseInt(e.target.value, 10))}
            />
          </div>
        </div>

        {/* Cohort KPIs */}
        <div className="grid-5">
          <div className="kpi-box">
            <div className="kpi-label">Claims Analyzed</div>
            <div className="kpi-value">{cohort.total_claims.toLocaleString()}</div>
            <div className="kpi-sub">Filter: {categoryFilter}</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Flagged Leakage</div>
            <div className="kpi-value">{cohort.flagged_claims.toLocaleString()}</div>
            <div className="kpi-sub">
              {cohort.total_claims > 0
                ? `${((cohort.flagged_claims / cohort.total_claims) * 100).toFixed(1)}% of cohort`
                : '0%'}
            </div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Historical Spend</div>
            <div className="kpi-value">{fmtUsd(cohort.total_historical_spend_usd)}</div>
            <div className="kpi-sub">Paid baseline</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Identified Savings</div>
            <div className="kpi-value" style={{ color: 'var(--accent)' }}>
              {fmtUsd(cohort.total_savings_usd)}
            </div>
            <div className="kpi-sub">Recoverable via ClaimSpec</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Loss Ratio Impact</div>
            <div className="kpi-value">{cohort.savings_pct.toFixed(1)}%</div>
            <div className="kpi-sub">Share of historical spend</div>
          </div>
        </div>

        {/* Savings Bucket Bar Chart + Table */}
        <div className="grid-2">
          <div className="card" style={{ background: 'var(--surface-muted)', padding: 14 }}>
            <h3 className="card-title" style={{ fontSize: 14, marginBottom: 12 }}>
              Savings by Leakage Bucket
            </h3>
            <div className="stack-12">
              {cohort.buckets.map((b, idx) => {
                const barCls =
                  idx === 0
                    ? 'bar-fill'
                    : idx === 1
                      ? 'bar-fill bar-fill-danger'
                      : idx === 2
                        ? 'bar-fill bar-fill-warn'
                        : idx === 3
                          ? 'bar-fill bar-fill-info'
                          : 'bar-fill bar-fill-ink';
                return (
                  <div key={b.bucket} className="stack-8" style={{ gap: 4 }}>
                    <div className="space-between">
                      <span style={{ fontWeight: 600, fontSize: 12.5 }}>{b.bucket}</span>
                      <span className="mono" style={{ fontSize: 12 }}>
                        {fmtUsd(b.savings_usd)} ({b.share_of_savings_pct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="bar-track">
                      <div className={barCls} style={{ width: `${Math.max(2, b.share_of_savings_pct)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Leakage Bucket</th>
                  <th className="text-right">Claims</th>
                  <th className="text-right">Savings</th>
                  <th className="text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {cohort.buckets.map((b) => (
                  <tr key={b.bucket}>
                    <td style={{ fontWeight: 600 }}>{b.bucket}</td>
                    <td className="mono text-right">{b.count.toLocaleString()}</td>
                    <td className="mono text-right" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                      {fmtUsd(b.savings_usd)}
                    </td>
                    <td className="mono text-right">{b.share_of_savings_pct.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Inspectable Sample Flagged Claims Table */}
        <div className="stack-8">
          <div className="space-between">
            <h3 className="card-title" style={{ fontSize: 14 }}>
              Sample Flagged Claims ({cohort.sample_flagged.length} shown of {cohort.flagged_claims})
            </h3>
            <span className="muted-text">Seeded deterministic cohort (seed 20261221)</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Claim ID</th>
                  <th>Category</th>
                  <th>Brand / Model</th>
                  <th>Bucket</th>
                  <th className="text-right">Hist. Paid</th>
                  <th>Outcome</th>
                  <th className="text-right">Savings</th>
                  <th>Finding</th>
                </tr>
              </thead>
              <tbody>
                {cohort.sample_flagged.map((row) => (
                  <tr key={row.claim_id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{row.claim_id}</td>
                    <td>{row.category}</td>
                    <td>
                      <div>{row.brand}</div>
                      <div className="mono muted-text">{row.model}</div>
                    </td>
                    <td>
                      <span className="pill pill-warn">{row.bucket}</span>
                    </td>
                    <td className="mono text-right">{fmtUsd(row.historical_paid_usd)}</td>
                    <td>
                      <span className="pill pill-neutral mono">{row.claimspec_outcome}</span>
                    </td>
                    <td className="mono text-right" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                      {fmtUsd(row.savings_usd)}
                    </td>
                    <td className="muted-text">{row.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Bottom Section: Live polygrade.com/roi-calculator (Buggy) vs Fixed ClaimSpec ROI */}
      <div className="card stack-16">
        <div className="space-between">
          <div>
            <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Calculator size={16} /> Live polygrade.com/roi-calculator (Buggy) vs. Fixed ClaimSpec ROI
            </h2>
            <p className="card-subtitle">
              Reproduces the exact software-gating, negative-volume, and zero-claim edge-case bugs verified on polygrade.com/roi-calculator next to the fixed math
            </p>
          </div>
          {savingsDelta !== 0 && (
            <span className="pill pill-danger mono">
              Discrepancy: {fmtUsd(savingsDelta)} / yr
            </span>
          )}
        </div>

        {/* Inputs + Bug Repro Presets */}
        <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ width: 180 }}>
            <label htmlFor="roi-monthly-claims">Monthly Claims</label>
            <input
              id="roi-monthly-claims"
              type="number"
              step={500}
              className="mono"
              value={monthlyInput}
              onChange={(e) => setMonthlyInput(e.target.value)}
            />
          </div>

          <div className="row-wrap" style={{ marginBottom: 2 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => applyRoiPreset(30000, true)}
            >
              <RotateCcw size={12} />
              Default 30k/mo
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger-soft"
              onClick={() => applyRoiPreset(30000, false)}
            >
              All 6 Modules OFF ($425k bug)
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger-soft"
              onClick={() => applyRoiPreset(-500, true)}
            >
              Negative -500/mo Bug
            </button>
            <button
              type="button"
              className="btn btn-sm btn-warn-soft"
              onClick={() => applyRoiPreset(0, true)}
            >
              Zero 0/mo Bug
            </button>
          </div>
        </div>

        {/* All 6 Module Toggle Buttons */}
        <div className="stack-8">
          <span className="muted-text" style={{ fontWeight: 600 }}>Polygrade Modules (toggle to test software stack gating)</span>
          <div className="grid-6">
            {MODULE_LABELS.map((m) => {
              const active = modules[m.key];
              return (
                <button
                  key={m.key}
                  type="button"
                  className={`toggle-chip ${active ? 'on' : ''}`}
                  onClick={() => toggleModule(m.key)}
                >
                  <span>{m.label}</span>
                  <span className="mono">{active ? 'ON' : 'OFF'}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Bug Flags */}
        {roiComparison.bug_flags.length > 0 && (
          <div className="alert-banner alert-danger">
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div className="row-wrap">
              <strong>Live Calculator Bug Flags Triggered:</strong>
              {roiComparison.bug_flags.map((flag) => (
                <span key={flag} className="pill pill-danger mono">
                  {flag}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Side-by-Side Comparison Cards */}
        <div className="grid-2">
          {renderRoiCard(
            'Live polygrade.com/roi-calculator (Buggy)',
            'Ungated software savings, unclamped negative inputs, and 0-claim stack drop',
            roiComparison.live_buggy,
            'buggy',
            roiComparison.bug_flags.length > 0,
          )}
          {renderRoiCard(
            'Fixed ClaimSpec ROI Engine',
            'Module-gated software replacement, non-negative clamp, and preserved fixed stack floor',
            roiComparison.fixed_claimspec,
            'fixed',
            false,
          )}
        </div>
      </div>
    </div>
  );
}
