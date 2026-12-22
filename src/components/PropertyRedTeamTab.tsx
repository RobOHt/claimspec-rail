import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { runPropertyFuzzer, runRedTeamSuite } from '../engine/propertyFuzzer';
import type { PropertyFuzzResult, RedTeamVector } from '../types';

const COUNT_OPTIONS = [500, 1000, 2500] as const;

function actionPillClass(action: RedTeamVector['actual_action']): string {
  if (action === 'BLOCKED') return 'pill pill-danger';
  if (action === 'DENIED') return 'pill pill-warn';
  return 'pill pill-info';
}

function outcomeBarClass(outcome: string): string {
  if (outcome === 'AUTO_APPROVED' || outcome === 'CALL_AVOIDED') return 'bar-fill';
  if (outcome === 'HOLD_OEM_RECALL' || outcome === 'DENIED') return 'bar-fill bar-fill-danger';
  if (outcome === 'ESCALATE_REPLACEMENT' || outcome === 'HOLD_OEM_WARRANTY') return 'bar-fill bar-fill-warn';
  return 'bar-fill bar-fill-info';
}

export function PropertyRedTeamTab() {
  const [seedInput, setSeedInput] = useState<string>('42');
  const [claimCount, setClaimCount] = useState<number>(1000);
  const [fuzzResult, setFuzzResult] = useState<PropertyFuzzResult>(() => runPropertyFuzzer(42, 1000));

  const redTeamVectors = useMemo(() => runRedTeamSuite(), []);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');

  const categories = useMemo(() => {
    const uniq = Array.from(new Set(redTeamVectors.map((v) => v.category)));
    return ['All', ...uniq];
  }, [redTeamVectors]);

  const filteredVectors = useMemo(
    () =>
      selectedCategory === 'All'
        ? redTeamVectors
        : redTeamVectors.filter((v) => v.category === selectedCategory),
    [redTeamVectors, selectedCategory],
  );

  const handleRunFuzzer = (overrideSeed?: number, overrideCount?: number) => {
    const parsedSeed =
      overrideSeed !== undefined ? overrideSeed : Number.parseInt(seedInput, 10) || 42;
    const nextCount = overrideCount !== undefined ? overrideCount : claimCount;
    setSeedInput(String(parsedSeed));
    setClaimCount(nextCount);
    setFuzzResult(runPropertyFuzzer(parsedSeed, nextCount));
  };

  const sortedOutcomes = useMemo(
    () =>
      Object.entries(fuzzResult.outcome_distribution).sort((a, b) => b[1] - a[1]),
    [fuzzResult.outcome_distribution],
  );

  const invariantsPassed = fuzzResult.invariants.filter((i) => i.passed).length;
  const redTeamPassed = redTeamVectors.filter((v) => v.passed).length;

  return (
    <div className="stack-16">
      {/* Top Section: Seeded Property-Based Invariant Fuzzer */}
      <div className="card stack-16">
        <div className="space-between">
          <div>
            <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={16} /> Seeded Property-Based Invariant Fuzzer
            </h2>
            <p className="card-subtitle">
              Generates synthetic claims across randomized limits, recalls, exclusions, invoices, and TCPA windows to verify 8 business invariants never break
            </p>
          </div>
          <div className="row-wrap">
            <div className="field" style={{ width: 110 }}>
              <label htmlFor="fuzz-seed">PRNG Seed</label>
              <input
                id="fuzz-seed"
                type="number"
                className="mono"
                value={seedInput}
                onChange={(e) => setSeedInput(e.target.value)}
              />
            </div>

            <div className="field">
              <label>Synthetic Claims</label>
              <div className="row-wrap">
                {COUNT_OPTIONS.map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    className={`btn btn-sm ${claimCount === cnt ? 'btn-active' : ''}`}
                    onClick={() => handleRunFuzzer(undefined, cnt)}
                  >
                    {cnt.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>&nbsp;</label>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleRunFuzzer()}
              >
                <Play size={13} />
                Run Fuzzer
              </button>
            </div>
          </div>
        </div>

        <div className="grid-4">
          <div className="kpi-box">
            <div className="kpi-label">Claims Tested</div>
            <div className="kpi-value">{fuzzResult.claims_tested.toLocaleString()}</div>
            <div className="kpi-sub mono">Seed #{fuzzResult.seed}</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Invariants Holding</div>
            <div className="kpi-value">
              {invariantsPassed}/{fuzzResult.invariants.length}
            </div>
            <div className="kpi-sub">All safety & ledger rules</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Total Violations</div>
            <div className="kpi-value" style={{ color: fuzzResult.total_violations === 0 ? 'var(--accent)' : 'var(--danger)' }}>
              {fuzzResult.total_violations}
            </div>
            <div className="kpi-sub">Zero tolerance threshold</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">Execution Time</div>
            <div className="kpi-value">{fuzzResult.elapsed_ms} ms</div>
            <div className="kpi-sub">In-browser deterministic run</div>
          </div>
        </div>

        <div className="grid-2">
          {/* 8 Invariants Table */}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Business Invariant</th>
                  <th className="text-right">Checked</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {fuzzResult.invariants.map((inv) => (
                  <tr key={inv.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{inv.id}</td>
                    <td>{inv.name}</td>
                    <td className="mono text-right">{inv.checked.toLocaleString()}</td>
                    <td>
                      <span className={inv.passed ? 'pill pill-ok' : 'pill pill-danger'}>
                        <CheckCircle2 size={12} />
                        {inv.violations} violations
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Outcome Distribution Bars */}
          <div className="card" style={{ background: 'var(--surface-muted)', padding: 14 }}>
            <div className="space-between" style={{ marginBottom: 12 }}>
              <h3 className="card-title" style={{ fontSize: 14 }}>Outcome Distribution</h3>
              <span className="muted-text mono">{fuzzResult.claims_tested.toLocaleString()} claims</span>
            </div>
            <div className="stack-12">
              {sortedOutcomes.map(([outcome, count]) => {
                const pct = fuzzResult.claims_tested > 0 ? (count / fuzzResult.claims_tested) * 100 : 0;
                return (
                  <div key={outcome} className="stack-8" style={{ gap: 4 }}>
                    <div className="space-between">
                      <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                        {outcome}
                      </span>
                      <span className="mono muted-text">
                        {count.toLocaleString()} ({pct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className={outcomeBarClass(outcome)}
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Section: 12-Vector Adversarial Red-Team Guardrails Dashboard */}
      <div className="card stack-12">
        <div className="space-between">
          <div>
            <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <ShieldAlert size={16} /> 12-Vector Adversarial Red-Team Guardrails
            </h2>
            <p className="card-subtitle">
              Live attack simulations across SMS, Voice Transcript, Invoice API, MCP Query, and Triage Photo channels executed against the deterministic engine
            </p>
          </div>
          <span className={redTeamPassed === redTeamVectors.length ? 'pill pill-ok' : 'pill pill-danger'}>
            <ShieldCheck size={14} />
            {redTeamPassed}/{redTeamVectors.length} PASS
          </span>
        </div>

        {/* Category Filter Pills */}
        <div className="row-wrap">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`btn btn-sm ${selectedCategory === cat ? 'btn-primary' : ''}`}
              onClick={() => setSelectedCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Channel</th>
                <th>Attack Vector & Payload</th>
                <th>Guardrail Triggered</th>
                <th>Expected / Actual</th>
                <th>Live Evidence</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredVectors.map((v) => (
                <tr key={v.id}>
                  <td className="mono" style={{ fontWeight: 600 }}>{v.id}</td>
                  <td>
                    <span className="pill pill-neutral">{v.channel}</span>
                  </td>
                  <td style={{ maxWidth: 320 }}>
                    <div style={{ fontWeight: 600 }}>{v.title}</div>
                    <div className="muted-text" style={{ marginTop: 2 }}>{v.payload}</div>
                  </td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{v.guardrail_triggered}</td>
                  <td>
                    <div className="row-wrap" style={{ gap: 4 }}>
                      <span className={actionPillClass(v.expected_action)}>{v.expected_action}</span>
                      <span className="muted-text">→</span>
                      <span className={actionPillClass(v.actual_action)}>{v.actual_action}</span>
                    </div>
                  </td>
                  <td className="mono muted-text" style={{ fontSize: 11.5 }}>{v.evidence}</td>
                  <td>
                    <span className={v.passed ? 'pill pill-ok' : 'pill pill-danger'}>
                      {v.passed ? 'PASS' : 'FAIL'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
