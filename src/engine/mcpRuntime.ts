import fixtures from '../../shared/fixtures.json';
import type { ClaimInput, McpAuditEntry, PlanPolicy } from '../types';
import {
  DEFAULT_PLAN,
  evaluateClaim,
  evaluateTcpa,
  lookupCpscRecall,
  routePartsSuppliers,
} from './claimSpec';

export interface McpToolDefinition {
  name: string;
  read_only: boolean;
  description: string;
  sample_args: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_claim_state',
    read_only: true,
    description: 'Read a claim record, stage summary, and 12-rule authorization status scoped to tenant_id.',
    sample_args: { claim_id: 'SO-88412' },
  },
  {
    name: 'evaluate_claim_spec',
    read_only: true,
    description: 'Run the deterministic ClaimSpec executable specification against a claim inside tenant_id.',
    sample_args: { claim_id: 'SO-90450', autonomy_mode: 'autopilot' },
  },
  {
    name: 'lookup_cpsc_recalls',
    read_only: true,
    description: 'Check an appliance model number against active CPSC safety recalls.',
    sample_args: { model_number: 'VRS-199' },
  },
  {
    name: 'quote_parts_suppliers',
    read_only: true,
    description: 'Compare OEM-verified distributor pricing and lead times across connected suppliers.',
    sample_args: { claim_id: 'SO-86165' },
  },
  {
    name: 'verify_invoice_match',
    read_only: true,
    description: 'Inspect rules-only 4-of-4 completion and 5-of-5 invoice match checks (zero model judgment).',
    sample_args: { claim_id: 'SO-88412' },
  },
  {
    name: 'check_tcpa_eligibility',
    read_only: true,
    description: 'Verify homeowner STOP opt-out status and ZIP-code quiet hours before outbound SMS.',
    sample_args: { claim_id: 'SO-88412' },
  },
  {
    name: 'audit_log_tail',
    read_only: true,
    description: 'Return recent tenant-scoped MCP audit trail entries.',
    sample_args: { limit: 10 },
  },
];

export interface McpCallResponse {
  status: McpAuditEntry['status'];
  tenant_id: string;
  tool: string;
  payload: Record<string, unknown>;
  audit_entry: McpAuditEntry;
}

const auditLog: McpAuditEntry[] = [];
let seqCounter = 1;

function getPresetByClaimId(claimId: string): { claim: ClaimInput; plan: PlanPolicy } | null {
  const presets = fixtures.presets as Array<{
    plan_overrides?: Partial<PlanPolicy>;
    claim: ClaimInput;
  }>;
  const hit = presets.find((p) => p.claim.claim_id === claimId);
  if (!hit) return null;
  return {
    claim: hit.claim,
    plan: { ...DEFAULT_PLAN, tenant_id: hit.claim.tenant_id, ...(hit.plan_overrides || {}) },
  };
}

export function getMcpAuditLog(): McpAuditEntry[] {
  return [...auditLog];
}

/**
 * Mirrors Polygrade's scoped, tenant-isolated read-only MCP server
 * (https://polygrade.com/integrations/mcp) and matches python/claimspec_mcp.py.
 */
export function executeMcpTool(
  tenantId: string,
  tool: string,
  args: Record<string, unknown>,
  recordAudit: boolean = true,
): McpCallResponse {
  const record = (status: McpAuditEntry['status'], payload: Record<string, unknown>): McpCallResponse => {
    const entry: McpAuditEntry = {
      seq: recordAudit ? seqCounter++ : 0,
      tenant_id: tenantId,
      tool,
      args,
      status,
      latency_ms: 4,
    };
    if (recordAudit) {
      auditLog.unshift(entry);
      if (auditLog.length > 50) auditLog.pop();
    }
    return { status, tenant_id: tenantId, tool, payload, audit_entry: entry };
  };

  const readOnlyNames = new Set(MCP_TOOLS.map((t) => t.name));
  if (!readOnlyNames.has(tool)) {
    return record('DENIED_READ_ONLY', {
      error: `Tool '${tool}' is blocked: Polygrade MCP connections default to read-only scope; write actions must be explicitly enabled per deployment.`,
    });
  }

  if (tool === 'lookup_cpsc_recalls') {
    const model = String(args.model_number || '');
    const match = lookupCpscRecall(model);
    return record('OK', {
      model_number: model,
      open_recall: match !== null,
      recall: match,
    });
  }

  if (tool === 'audit_log_tail') {
    const limit = Math.max(1, Math.min(25, Number(args.limit) || 10));
    const tenantRows = auditLog.filter((e) => e.tenant_id === tenantId).slice(0, limit);
    return record('OK', { count: tenantRows.length, entries: tenantRows });
  }

  const claimId = String(args.claim_id || '');
  const found = getPresetByClaimId(claimId);
  if (!found) {
    return record('NOT_FOUND', { error: `Claim '${claimId}' not found.` });
  }

  if (found.claim.tenant_id !== tenantId) {
    return record('DENIED_TENANT_ISOLATION', {
      error: `Data-layer tenant isolation blocked access: tenant '${tenantId}' cannot query claim '${claimId}'.`,
    });
  }

  const mode = (args.autonomy_mode as 'advisor' | 'copilot' | 'autopilot') || 'autopilot';
  const evaluated = evaluateClaim(found.claim, found.plan, mode);

  if (tool === 'get_claim_state') {
    return record('OK', {
      claim_id: evaluated.claim_id,
      tenant_id: evaluated.tenant_id,
      outcome: evaluated.outcome,
      reason_code: evaluated.reason_code,
      stage_summary: evaluated.stage_summary,
      confidence_pct: evaluated.confidence_pct,
    });
  }

  if (tool === 'evaluate_claim_spec') {
    return record('OK', {
      claim_id: evaluated.claim_id,
      outcome: evaluated.outcome,
      reason_code: evaluated.reason_code,
      estimate_total_cents: evaluated.estimate_total_cents,
      net_payable_cents: evaluated.net_payable_cents,
      authorized_amount_cents: evaluated.authorized_amount_cents,
      flagged_count: evaluated.flagged_count,
      failed_count: evaluated.failed_count,
    });
  }

  if (tool === 'quote_parts_suppliers') {
    const parts = routePartsSuppliers(found.claim);
    return record('OK', {
      claim_id: found.claim.claim_id,
      job_code: found.claim.job_code,
      best_supplier: parts.best_supplier,
      best_landed_cents: parts.best_landed_cents,
      savings_cents: parts.savings_cents,
      markup_pct: parts.markup_pct,
      backorder_warning: parts.backorder_warning,
      recommendation: parts.recommendation,
    });
  }

  if (tool === 'verify_invoice_match') {
    return record('OK', {
      claim_id: evaluated.claim_id,
      payment: evaluated.payment,
    });
  }

  // check_tcpa_eligibility
  return record('OK', {
    claim_id: found.claim.claim_id,
    tcpa: evaluateTcpa(found.claim),
  });
}
