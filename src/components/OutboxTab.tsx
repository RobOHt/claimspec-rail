import { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Database,
  Scale,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { runOutboxSimulation } from '../engine/outboxSim';
import type { OutboxFaultMode, OutboxTraceEvent } from '../types';

interface FaultModeOption {
  mode: OutboxFaultMode;
  label: string;
  summary: string;
}

const FAULT_MODES: FaultModeOption[] = [
  {
    mode: 'happy_path',
    label: 'Happy Path',
    summary: 'Atomic ClaimApproved outbox commit -> single ACH settlement -> balanced double-entry ledger.',
  },
  {
    mode: 'duplicate_event',
    label: 'Duplicate Event',
    summary: 'Replayed ClaimApproved webhook blocked by idempotency store; 0 duplicate disbursements.',
  },
  {
    mode: 'gateway_timeout_retry',
    label: 'Gateway Timeout + Retry',
    summary: 'HTTP 504/503 retries with identical Idempotency-Key settle cleanly on attempt 3.',
  },
  {
    mode: 'hard_gateway_failure',
    label: 'Hard Gateway Failure',
    summary: 'HTTP 422 R02_ACCOUNT_CLOSED triggers compensating hold and Manual AP Vendor-Bank Queue.',
  },
  {
    mode: 'outbox_crash_comparison',
    label: 'Outbox Crash Recovery',
    summary: 'Worker crashes after DB commit; OutboxRelayer sweeps unpublished row with zero drift.',
  },
  {
    mode: 'invoice_drift_blocked',
    label: 'Invoice Drift Blocked',
    summary: 'Rules-only gate detects +$25.00 invoice variance and halts before orchestrator invocation.',
  },
];

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function traceStatusPill(status: OutboxTraceEvent['status']): string {
  switch (status) {
    case 'ok':
      return 'pill pill-ok';
    case 'warn':
      return 'pill pill-warn';
    case 'error':
      return 'pill pill-danger';
    case 'deduped':
      return 'pill pill-info';
  }
}

export function OutboxTab() {
  const [mode, setMode] = useState<OutboxFaultMode>('happy_path');
  const [claimId, setClaimId] = useState<string>('SO-55000');
  const [grossDollars, setGrossDollars] = useState<string>('550.00');
  const [feeBps, setFeeBps] = useState<number>(420);

  const grossCents = useMemo(() => {
    const parsed = Number.parseFloat(grossDollars);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.round(parsed * 100);
  }, [grossDollars]);

  const sim = useMemo(
    () => runOutboxSimulation(mode, claimId.trim() || 'SO-55000', grossCents, feeBps),
    [mode, claimId, grossCents, feeBps],
  );

  const activeModeInfo = FAULT_MODES.find((f) => f.mode === mode) || FAULT_MODES[0];

  const applyQuickScenario = (nextClaim: string, dollars: string, bps: number) => {
    setClaimId(nextClaim);
    setGrossDollars(dollars);
    setFeeBps(bps);
  };

  return (
    <div className="stack-16">
      {/* Control Card */}
      <div className="card stack-12">
        <div className="space-between">
          <div>
            <h2 className="card-title">Event-Driven Payment Outbox Chaos Lab</h2>
            <p className="card-subtitle">
              Implements CTO Eui Chung's Dec 21 transactional outbox orchestrator with idempotency keys, exponential backoff retries, compensating holds, and penny-exact ledger math
            </p>
          </div>
          <span className="pill pill-neutral mono">Key: {sim.idempotency_key}</span>
        </div>

        {/* Fault Mode Buttons */}
        <div className="row-wrap">
          {FAULT_MODES.map((opt) => (
            <button
              key={opt.mode}
              type="button"
              className={`btn btn-sm ${mode === opt.mode ? 'btn-primary' : ''}`}
              onClick={() => setMode(opt.mode)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="alert-banner alert-info" style={{ padding: '9px 12px' }}>
          <Activity size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>{activeModeInfo.label}:</strong> {activeModeInfo.summary}
          </div>
        </div>

        {/* Amount & Fast Pay Inputs + Quick Math Presets */}
        <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ width: 150 }}>
            <label htmlFor="outbox-claim-id">Claim ID</label>
            <input
              id="outbox-claim-id"
              type="text"
              className="mono"
              value={claimId}
              onChange={(e) => setClaimId(e.target.value)}
            />
          </div>

          <div className="field" style={{ width: 160 }}>
            <label htmlFor="outbox-gross">Gross Payout ($)</label>
            <input
              id="outbox-gross"
              type="number"
              min={0}
              step={1}
              className="mono"
              value={grossDollars}
              onChange={(e) => setGrossDollars(e.target.value)}
            />
          </div>

          <div className="field" style={{ width: 170 }}>
            <label htmlFor="outbox-bps">Fast Pay Fee (bps · {(feeBps / 100).toFixed(2)}%)</label>
            <input
              id="outbox-bps"
              type="number"
              min={0}
              max={1500}
              step={10}
              className="mono"
              value={feeBps}
              onChange={(e) => setFeeBps(Math.max(0, Number.parseInt(e.target.value, 10) || 0))}
            />
          </div>

          <div className="row-wrap" style={{ marginBottom: 2 }}>
            <button
              type="button"
              className="btn btn-sm btn-active"
              onClick={() => applyQuickScenario('SO-55000', '550.00', 420)}
            >
              <Zap size={13} />
              $550.00 @ 4.20% ($23.10 fee / $526.90 net)
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => applyQuickScenario('SO-88412', '215.00', 420)}
            >
              $215.00 @ 4.20%
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => applyQuickScenario('SO-86165', '243.00', 0)}
            >
              $243.00 @ 0% Std ACH
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => applyQuickScenario('SO-19999', '199.99', 420)}
            >
              $199.99 Odd-Cent
            </button>
          </div>
        </div>
      </div>

      {/* 6-Metric KPI Strip */}
      <div className="grid-6">
        <div className="kpi-box">
          <div className="kpi-label">Final Claim State</div>
          <div className="kpi-value" style={{ fontSize: 14, marginTop: 8 }}>
            <span
              className={
                sim.final_claim_state === 'PAID_CLOSED' || sim.final_claim_state === 'RECOVERED_OUTBOX_PAID'
                  ? 'pill pill-ok'
                  : 'pill pill-warn'
              }
            >
              {sim.final_claim_state}
            </span>
          </div>
          <div className="kpi-sub">Deterministic terminal state</div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Disbursements</div>
          <div className="kpi-value">{sim.disbursements_executed}</div>
          <div className="kpi-sub">
            Net {formatMoney(sim.net_payout_cents)} · Fee {formatMoney(sim.fee_cents)}
          </div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Duplicates Prevented</div>
          <div className="kpi-value">{sim.duplicate_payouts_prevented}</div>
          <div className="kpi-sub">Idempotency key guard</div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Gateway Retries</div>
          <div className="kpi-value">{sim.retries_performed}</div>
          <div className="kpi-sub">Safe backoff replay</div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Double-Entry Ledger</div>
          <div className="kpi-value" style={{ fontSize: 15, marginTop: 7 }}>
            <span className={sim.ledger_balanced ? 'pill pill-ok' : 'pill pill-danger'}>
              {sim.ledger_balanced ? 'BALANCED' : 'UNBALANCED'}
            </span>
          </div>
          <div className="kpi-sub mono">
            {formatMoney(sim.ledger_debits_cents)} === {formatMoney(sim.ledger_credits_cents)}
          </div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Zero State Drift</div>
          <div className="kpi-value" style={{ fontSize: 15, marginTop: 7 }}>
            <span className={!sim.state_drift_detected ? 'pill pill-ok' : 'pill pill-danger'}>
              {!sim.state_drift_detected ? 'ZERO DRIFT' : 'DRIFT'}
            </span>
          </div>
          <div className="kpi-sub">DB + Outbox atomic</div>
        </div>
      </div>

      {/* Step-by-Step Execution Trace Timeline */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Database size={15} /> Execution Trace Timeline
            </h3>
            <p className="card-subtitle">
              Ordered event sequence across ClaimsDB, OutboxRelayer, RulesOnlyGate, IdempotencyStore, KanmonACH, and Ledger
            </p>
          </div>
          <span className="pill pill-neutral mono">{sim.events.length} events</span>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Step</th>
                <th>T+ms</th>
                <th>Component</th>
                <th>Action</th>
                <th>Status</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {sim.events.map((ev) => (
                <tr key={ev.step}>
                  <td className="mono" style={{ fontWeight: 600 }}>#{ev.step}</td>
                  <td className="mono muted-text">{ev.timestamp_ms} ms</td>
                  <td className="mono" style={{ fontWeight: 600 }}>{ev.component}</td>
                  <td className="mono">{ev.action}</td>
                  <td>
                    <span className={traceStatusPill(ev.status)}>{ev.status.toUpperCase()}</span>
                  </td>
                  <td>{ev.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Double-Entry Accounting Ledger Table */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Scale size={15} /> Double-Entry Accounting Ledger
            </h3>
            <p className="card-subtitle">
              Integer-cent fee rounding <span className="mono">floor((grossCents * feeBps + 5000) / 10000)</span> guarantees exact penny balance
            </p>
          </div>
          <span className="pill pill-ok mono">
            <ShieldCheck size={13} />
            Debits {formatMoney(sim.ledger_debits_cents)} = Credits {formatMoney(sim.ledger_credits_cents)}
          </span>
        </div>

        {sim.ledger.length === 0 ? (
          <div className="alert-banner alert-ok">
            <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>Zero Funds Disbursed:</strong> No ACH transfer occurred under <span className="mono">{sim.final_claim_state}</span>; ledger remains cleanly balanced at $0.00 debits and $0.00 credits.
            </div>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Entry ID</th>
                  <th>Ledger Account</th>
                  <th className="text-right">Debit</th>
                  <th className="text-right">Credit</th>
                  <th>Memo</th>
                </tr>
              </thead>
              <tbody>
                {sim.ledger.map((row) => (
                  <tr key={row.entry_id}>
                    <td className="mono muted-text">{row.entry_id}</td>
                    <td style={{ fontWeight: 600 }}>{row.account}</td>
                    <td className="mono text-right">
                      {row.debit_cents > 0 ? formatMoney(row.debit_cents) : '—'}
                    </td>
                    <td className="mono text-right">
                      {row.credit_cents > 0 ? formatMoney(row.credit_cents) : '—'}
                    </td>
                    <td className="muted-text">{row.memo}</td>
                  </tr>
                ))}
                <tr style={{ background: 'var(--surface-muted)', fontWeight: 700 }}>
                  <td className="mono">TOTAL</td>
                  <td>Invariant Check (Debits === Credits)</td>
                  <td className="mono text-right">{formatMoney(sim.ledger_debits_cents)}</td>
                  <td className="mono text-right">{formatMoney(sim.ledger_credits_cents)}</td>
                  <td>
                    <span className="pill pill-ok">PENNY-EXACT BALANCED</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
