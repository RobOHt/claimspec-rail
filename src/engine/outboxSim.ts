import type { LedgerEntry, OutboxFaultMode, OutboxSimResult, OutboxTraceEvent } from '../types';
import { calcFastPayFeeCents } from './claimSpec';

/**
 * Simulates CTO Eui Chung's Dec 21, 2026 event-driven Payment Orchestrator:
 *   Claim Approved (saved with ClaimApproved event in one transaction)
 *     -> Payment Orchestrator
 *        -> Validate eligibility (rules only, zero LLM calls)
 *        -> Check duplicates via idempotency key
 *        -> Initiate ACH / Kanmon Fast Pay (retry with backoff on timeouts)
 *        -> Record immutable double-entry ledger + audit trail
 *        -> Publish PaymentStatusChanged
 *        -> On hard failure -> compensating hold + manual AP queue
 */
export function runOutboxSimulation(
  mode: OutboxFaultMode,
  claimId: string,
  grossCents: number,
  feeBps: number = 420,
): OutboxSimResult {
  const idempotencyKey = `pay_${claimId}_${grossCents}_${feeBps}`;
  const feeCents = calcFastPayFeeCents(grossCents, feeBps);
  const netCents = grossCents - feeCents;

  const events: OutboxTraceEvent[] = [];
  const ledger: LedgerEntry[] = [];
  let step = 1;
  const push = (
    timestamp_ms: number,
    component: string,
    action: string,
    status: OutboxTraceEvent['status'],
    detail: string,
  ) => {
    events.push({ step: step++, timestamp_ms, component, action, status, detail });
  };

  if (mode === 'invoice_drift_blocked') {
    const billedCents = grossCents + 2500;
    push(0, 'RulesOnlyGate', 'verify_invoice_match', 'error', `Billed $${(billedCents / 100).toFixed(2)} != authorized $${(grossCents / 100).toFixed(2)} (+$25.00 drift).`);
    push(14, 'RulesOnlyGate', 'hold_invoice', 'warn', 'Payment orchestrator NOT invoked; claim routed to AP exception queue with exact line diff.');
    return {
      mode,
      claim_id: claimId,
      idempotency_key: idempotencyKey,
      final_claim_state: 'HELD_RULES_MISMATCH',
      disbursements_executed: 0,
      duplicate_payouts_prevented: 0,
      retries_performed: 0,
      gross_cents: grossCents,
      fee_cents: 0,
      net_payout_cents: 0,
      ledger_debits_cents: 0,
      ledger_credits_cents: 0,
      ledger_balanced: true,
      state_drift_detected: false,
      events,
      ledger,
    };
  }

  push(0, 'ClaimsDB', 'BEGIN TX -> save(ClaimApproved) + insert(outbox_events)', 'ok', `Atomic commit for ${claimId} ($${(grossCents / 100).toFixed(2)}) with key ${idempotencyKey}.`);

  if (mode === 'outbox_crash_comparison') {
    push(18, 'Worker-A', 'process_crash', 'error', 'Worker-A crashed immediately after DB commit before publishing to message broker.');
    push(140, 'OutboxRelayer', 'poll_unprocessed_outbox', 'ok', 'Outbox sweeper found committed ClaimApproved row with published_at=NULL; re-enqueued safely (zero drift).');
  } else {
    push(12, 'OutboxRelayer', 'publish(ClaimApproved)', 'ok', 'Event delivered to Payment Orchestrator.');
  }

  push(24, 'PaymentOrchestrator', 'validate_rules_only_eligibility', 'ok', '5/5 invoice rules + 4/4 completion checks verified deterministically (0 model calls).');
  push(31, 'IdempotencyStore', 'acquire_lock', 'ok', `Inserted unique key ${idempotencyKey} (status=IN_FLIGHT).`);

  let retries = 0;
  let dupPrevented = 0;
  let disbursements = 0;
  let finalState: OutboxSimResult['final_claim_state'] = 'PAID_CLOSED';

  if (mode === 'duplicate_event') {
    push(48, 'KanmonACH', 'initiate_payout', 'ok', `ACH transfer settled: net $${(netCents / 100).toFixed(2)}, Fast Pay fee $${(feeCents / 100).toFixed(2)}.`);
    disbursements = 1;
    push(62, 'OutboxRelayer', 'redeliver(ClaimApproved)', 'warn', `Duplicate ClaimApproved webhook arrived for ${claimId}.`);
    push(66, 'IdempotencyStore', 'check_duplicate', 'deduped', `Key ${idempotencyKey} already SETTLED -> duplicate payout blocked ($0 extra disbursed).`);
    dupPrevented = 1;
  } else if (mode === 'gateway_timeout_retry') {
    push(48, 'KanmonACH', 'initiate_payout (attempt 1)', 'warn', 'HTTP 504 Gateway Timeout after 2000ms (unclear response).');
    push(250, 'PaymentOrchestrator', 'backoff_retry (attempt 2)', 'warn', `Retrying with identical Idempotency-Key ${idempotencyKey} -> HTTP 503 Service Unavailable.`);
    push(650, 'KanmonACH', 'initiate_payout (attempt 3)', 'ok', `Attempt 3 succeeded using ${idempotencyKey}; net $${(netCents / 100).toFixed(2)} settled.`);
    retries = 2;
    disbursements = 1;
  } else if (mode === 'hard_gateway_failure') {
    push(48, 'KanmonACH', 'initiate_payout', 'error', 'HTTP 422 HARD_REJECT: R02_ACCOUNT_CLOSED on vendor routing number.');
    push(60, 'PaymentOrchestrator', 'compensating_action', 'warn', 'Marked payout FAILED_HARD, preserved ClaimApproved audit log, opened Manual AP Vendor-Bank Queue.');
    push(74, 'EventBus', 'publish(PaymentFailedCompensated)', 'ok', 'Carrier AP team & vendor notified to refresh ACH details; $0 disbursed, zero silent drift.');
    finalState = 'MANUAL_AP_QUEUE';
    disbursements = 0;
  } else {
    push(48, 'KanmonACH', 'initiate_payout', 'ok', `ACH transfer settled: net $${(netCents / 100).toFixed(2)}, fee $${(feeCents / 100).toFixed(2)}.`);
    disbursements = 1;
    if (mode === 'outbox_crash_comparison') {
      finalState = 'RECOVERED_OUTBOX_PAID';
    }
  }

  if (disbursements === 1) {
    ledger.push(
      {
        entry_id: `LED-${claimId}-1`,
        account: 'Carrier Claims Payable',
        debit_cents: grossCents,
        credit_cents: 0,
        memo: `Authorized claim payout ${claimId}`,
      },
      {
        entry_id: `LED-${claimId}-2`,
        account: 'Vendor ACH Settlement',
        debit_cents: 0,
        credit_cents: netCents,
        memo: `Net vendor disbursement (${idempotencyKey})`,
      },
    );
    if (feeCents > 0) {
      ledger.push({
        entry_id: `LED-${claimId}-3`,
        account: 'Fast Pay Fee Revenue',
        debit_cents: 0,
        credit_cents: feeCents,
        memo: `Next-day ACH acceleration fee (${(feeBps / 100).toFixed(2)}%)`,
      });
    }
    push(90, 'Ledger', 'record_double_entry', 'ok', `Debits $${(grossCents / 100).toFixed(2)} === Credits $${((netCents + feeCents) / 100).toFixed(2)}.`);
    push(104, 'EventBus', 'publish(PaymentStatusChanged)', 'ok', `Claim ${claimId} transitioned to ${finalState}; homeowner CSAT SMS enqueued.`);
  }

  const debits = ledger.reduce((acc, e) => acc + e.debit_cents, 0);
  const credits = ledger.reduce((acc, e) => acc + e.credit_cents, 0);

  return {
    mode,
    claim_id: claimId,
    idempotency_key: idempotencyKey,
    final_claim_state: finalState,
    disbursements_executed: disbursements,
    duplicate_payouts_prevented: dupPrevented,
    retries_performed: retries,
    gross_cents: grossCents,
    fee_cents: disbursements === 1 ? feeCents : 0,
    net_payout_cents: disbursements === 1 ? netCents : 0,
    ledger_debits_cents: debits,
    ledger_credits_cents: credits,
    ledger_balanced: debits === credits,
    state_drift_detected: false,
    events,
    ledger,
  };
}
