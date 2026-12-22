import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  FileSearch,
  Wrench,
} from 'lucide-react';
import fixtures from '../../shared/fixtures.json';
import type { LiveAuditFinding } from '../types';

const FINDINGS = fixtures.live_audit_findings as LiveAuditFinding[];

type SeverityFilter = 'All' | LiveAuditFinding['severity'];

function severityPill(sev: LiveAuditFinding['severity']): string {
  if (sev === 'High') return 'pill pill-danger';
  if (sev === 'Medium') return 'pill pill-warn';
  return 'pill pill-info';
}

export function AuditTab() {
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('All');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const counts = useMemo(
    () => ({
      total: FINDINGS.length,
      High: FINDINGS.filter((f) => f.severity === 'High').length,
      Medium: FINDINGS.filter((f) => f.severity === 'Medium').length,
      Low: FINDINGS.filter((f) => f.severity === 'Low').length,
    }),
    [],
  );

  const visibleFindings = useMemo(
    () =>
      severityFilter === 'All'
        ? FINDINGS
        : FINDINGS.filter((f) => f.severity === severityFilter),
    [severityFilter],
  );

  const copyFix = async (finding: LiveAuditFinding) => {
    try {
      await navigator.clipboard.writeText(finding.drop_in_fix);
      setCopiedId(finding.id);
      setTimeout(() => {
        setCopiedId((curr) => (curr === finding.id ? null : curr));
      }, 1800);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="stack-16">
      {/* Header & Summary Card */}
      <div className="card stack-12">
        <div className="space-between">
          <div>
            <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <FileSearch size={16} /> Live Public Surface Audit (polygrade.com)
            </h2>
            <p className="card-subtitle">
              Six reproducible engineering findings verified on public Polygrade marketing and interactive demo surfaces, paired with exact reproduction steps and drop-in fixes
            </p>
          </div>
          <div className="row-wrap">
            {(['All', 'High', 'Medium', 'Low'] as SeverityFilter[]).map((sev) => (
              <button
                key={sev}
                type="button"
                className={`btn btn-sm ${severityFilter === sev ? 'btn-primary' : ''}`}
                onClick={() => setSeverityFilter(sev)}
              >
                {sev} ({sev === 'All' ? counts.total : counts[sev]})
              </button>
            ))}
          </div>
        </div>

        <div className="grid-4">
          <div className="kpi-box">
            <div className="kpi-label">Verified Findings</div>
            <div className="kpi-value">{counts.total}</div>
            <div className="kpi-sub">AUD-01 through AUD-06</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">High Severity</div>
            <div className="kpi-value" style={{ color: 'var(--danger)' }}>{counts.High}</div>
            <div className="kpi-sub">Recall safety & ROI gating</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Medium Severity</div>
            <div className="kpi-value" style={{ color: 'var(--warn)' }}>{counts.Medium}</div>
            <div className="kpi-sub">Input bounds & Fast Pay math</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Low Severity</div>
            <div className="kpi-value" style={{ color: 'var(--info)' }}>{counts.Low}</div>
            <div className="kpi-sub">Brand cleanup & public sandbox</div>
          </div>
        </div>
      </div>

      {/* Findings List */}
      <div className="stack-16">
        {visibleFindings.map((finding) => (
          <div key={finding.id} className="card stack-12">
            <div className="space-between">
              <div className="row-wrap">
                <span className="pill pill-neutral mono" style={{ fontWeight: 700 }}>
                  {finding.id}
                </span>
                <span className={severityPill(finding.severity)}>{finding.severity}</span>
                <span className="pill pill-neutral mono">{finding.surface}</span>
              </div>
              <a
                href={finding.url}
                target="_blank"
                rel="noreferrer"
                className="inline-link mono"
                style={{ fontSize: 12 }}
              >
                {finding.url} <ExternalLink size={12} />
              </a>
            </div>

            <h3 className="card-title" style={{ fontSize: 16 }}>
              {finding.title}
            </h3>

            {/* Observed vs Expected */}
            <div className="grid-2">
              <div className="kpi-box" style={{ background: '#fffafa', borderColor: '#fecaca' }}>
                <div className="kpi-label" style={{ color: 'var(--danger)' }}>
                  Observed on Live Site
                </div>
                <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink)' }}>
                  {finding.observed}
                </p>
              </div>
              <div className="kpi-box" style={{ background: '#f8fdf9', borderColor: '#bbf7d0' }}>
                <div className="kpi-label" style={{ color: 'var(--accent)' }}>
                  Expected Deterministic Behavior
                </div>
                <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink)' }}>
                  {finding.expected}
                </p>
              </div>
            </div>

            {/* Reproduction Steps */}
            <div className="stack-8">
              <div className="kpi-label">Reproduction Steps</div>
              <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {finding.repro_steps.map((step, i) => (
                  <li key={`${finding.id}-step-${i}`} style={{ fontSize: 13 }}>
                    {step}
                  </li>
                ))}
              </ol>
            </div>

            {/* Drop-In Code Fix */}
            <div className="stack-8">
              <div className="space-between">
                <div className="kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Wrench size={12} /> Drop-In Fix
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void copyFix(finding)}
                >
                  {copiedId === finding.id ? (
                    <>
                      <Check size={12} /> Copied
                    </>
                  ) : (
                    <>
                      <Copy size={12} /> Copy Fix
                    </>
                  )}
                </button>
              </div>
              <pre className="code-block">{finding.drop_in_fix}</pre>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
