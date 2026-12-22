import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import { runEvalSuite } from '../engine/evalRunner';
import {
  executeMcpTool,
  getMcpAuditLog,
  MCP_TOOLS,
  type McpCallResponse,
} from '../engine/mcpRuntime';
import type { EvalSuiteSummary, McpAuditEntry } from '../types';

interface EvalMcpTabProps {
  evalSummary: EvalSuiteSummary | null;
  evalLoading: boolean;
  onRerunEval: () => void;
}

const TENANTS = [
  'acme-home-warranty',
  'fnhw-production',
  'united-home-warranty',
] as const;

const WRITE_TEST_TOOL = 'release_fast_pay';

function mcpStatusPill(status: McpAuditEntry['status']): string {
  if (status === 'OK') return 'pill pill-ok';
  if (status === 'NOT_FOUND') return 'pill pill-warn';
  return 'pill pill-danger';
}

export function EvalMcpTab({ evalSummary, evalLoading, onRerunEval }: EvalMcpTabProps) {
  const [localSummary, setLocalSummary] = useState<EvalSuiteSummary | null>(evalSummary);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedSha, setCopiedSha] = useState<boolean>(false);

  // Sync from parent when ready; fallback run if rendered standalone
  useEffect(() => {
    if (evalSummary) {
      setLocalSummary(evalSummary);
    } else if (!evalLoading) {
      void runEvalSuite().then(setLocalSummary);
    }
  }, [evalSummary, evalLoading]);

  // MCP Console State
  const [tenantId, setTenantId] = useState<string>('united-home-warranty');
  const [toolName, setToolName] = useState<string>('get_claim_state');
  const [argsText, setArgsText] = useState<string>(
    JSON.stringify({ claim_id: 'SO-88412' }, null, 2),
  );
  const [argsError, setArgsError] = useState<string | null>(null);
  const [mcpResponse, setMcpResponse] = useState<McpCallResponse | null>(null);
  const [auditEntries, setAuditEntries] = useState<McpAuditEntry[]>(() => getMcpAuditLog());

  const activeSummary = evalSummary || localSummary;

  const categories = useMemo(() => {
    if (!activeSummary) return [];
    const map = new Map<string, { total: number; passed: number }>();
    for (const r of activeSummary.results) {
      const curr = map.get(r.category) || { total: 0, passed: 0 };
      curr.total += 1;
      if (r.passed) curr.passed += 1;
      map.set(r.category, curr);
    }
    return Array.from(map.entries()).map(([name, counts]) => ({ name, ...counts }));
  }, [activeSummary]);

  const filteredResults = useMemo(() => {
    if (!activeSummary) return [];
    if (selectedCategory === 'All') return activeSummary.results;
    return activeSummary.results.filter((r) => r.category === selectedCategory);
  }, [activeSummary, selectedCategory]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopySha = async () => {
    if (!activeSummary) return;
    try {
      await navigator.clipboard.writeText(activeSummary.sha256);
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 1800);
    } catch {
      setCopiedSha(false);
    }
  };

  const handleToolSelect = (nextTool: string) => {
    setToolName(nextTool);
    setArgsError(null);
    if (nextTool === WRITE_TEST_TOOL) {
      setArgsText(JSON.stringify({ claim_id: 'SO-88412', amount_cents: 21500 }, null, 2));
      return;
    }
    const def = MCP_TOOLS.find((t) => t.name === nextTool);
    if (def) {
      setArgsText(JSON.stringify(def.sample_args, null, 2));
    }
  };

  const invokeMcp = (overrideTenant?: string, overrideTool?: string, overrideArgs?: Record<string, unknown>) => {
    const t = overrideTenant ?? tenantId;
    const tl = overrideTool ?? toolName;

    let parsedArgs: Record<string, unknown>;
    if (overrideArgs) {
      parsedArgs = overrideArgs;
      setTenantId(t);
      setToolName(tl);
      setArgsText(JSON.stringify(overrideArgs, null, 2));
      setArgsError(null);
    } else {
      try {
        const parsed = JSON.parse(argsText) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setArgsError('Arguments must be a JSON object (e.g. {"claim_id": "SO-88412"}).');
          return;
        }
        parsedArgs = parsed as Record<string, unknown>;
        setArgsError(null);
      } catch (err) {
        setArgsError(err instanceof Error ? err.message : 'Invalid JSON arguments.');
        return;
      }
    }

    const res = executeMcpTool(t, tl, parsedArgs, true);
    setMcpResponse(res);
    setAuditEntries(getMcpAuditLog());
  };

  const activeToolDef = MCP_TOOLS.find((t) => t.name === toolName);

  return (
    <div className="stack-16">
      {/* Top Section: 64-Case Parity Eval */}
      <div className="card stack-16">
        <div className="space-between">
          <div>
            <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <CheckCircle2 size={16} /> 64-Case TypeScript / Python Parity Eval Suite
            </h2>
            <p className="card-subtitle">
              Verifies byte-for-byte canonical JSON and SHA-256 digest parity between the browser TypeScript engine and the standalone Python spec runtime
            </p>
          </div>
          <div className="row-wrap">
            {activeSummary && (
              <span className={activeSummary.failed === 0 ? 'pill pill-ok' : 'pill pill-danger'}>
                {activeSummary.passed}/{activeSummary.total} PASS
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={evalLoading}
              onClick={onRerunEval}
            >
              <RefreshCw size={13} />
              {evalLoading ? 'Running...' : 'Re-Run Suite'}
            </button>
          </div>
        </div>

        {/* Digest & CLI Parity Strip */}
        <div className="grid-2">
          <div className="kpi-box stack-8">
            <div className="space-between">
              <span className="kpi-label">Canonical SHA-256 Digest</span>
              {activeSummary && (
                <button type="button" className="btn btn-sm" onClick={() => void handleCopySha()}>
                  {copiedSha ? <Check size={12} /> : <Copy size={12} />}
                  {copiedSha ? 'Copied' : 'Copy SHA'}
                </button>
              )}
            </div>
            <div className="mono" style={{ fontSize: 12.5, wordBreak: 'break-all', fontWeight: 600 }}>
              {activeSummary ? activeSummary.sha256 : 'Computing canonical digest...'}
            </div>
            <div className="kpi-sub mono">
              Spec: {activeSummary?.spec_id || 'claimspec-rail-v2026.12.21'}
            </div>
          </div>

          <div className="kpi-box stack-8">
            <span className="kpi-label">Cross-Runtime CLI Parity Commands</span>
            <pre className="code-block" style={{ padding: '8px 10px', fontSize: 11.5 }}>
{`npm run eval:ts
python python/claimspec_eval.py`}
            </pre>
            <div className="kpi-sub">Both commands emit the identical 64-line canonical JSON stream and SHA-256 hash.</div>
          </div>
        </div>

        {/* 8 Category Filter Pills */}
        <div className="row-wrap">
          <button
            type="button"
            className={`btn btn-sm ${selectedCategory === 'All' ? 'btn-primary' : ''}`}
            onClick={() => setSelectedCategory('All')}
          >
            All ({activeSummary ? activeSummary.total : 64})
          </button>
          {categories.map((cat) => (
            <button
              key={cat.name}
              type="button"
              className={`btn btn-sm ${selectedCategory === cat.name ? 'btn-active' : ''}`}
              onClick={() => setSelectedCategory(cat.name)}
            >
              {cat.name} ({cat.passed}/{cat.total})
            </button>
          ))}
        </div>

        {/* 64-Case Table */}
        <div className="table-wrap" style={{ maxHeight: 460, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
          <table>
            <thead>
              <tr>
                <th style={{ width: 64 }}>ID</th>
                <th style={{ width: 78 }}>Kind</th>
                <th>Scenario Description</th>
                <th>Expected vs Actual Canonical JSON</th>
                <th style={{ width: 84 }}>Result</th>
              </tr>
            </thead>
            <tbody>
              {filteredResults.map((row) => {
                const expanded = Boolean(expandedIds[row.id]);
                return (
                  <tr
                    key={row.id}
                    className="clickable-row"
                    onClick={() => toggleExpand(row.id)}
                    title="Click to inspect full canonical JSON"
                  >
                    <td className="mono" style={{ fontWeight: 600 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        {row.id}
                      </span>
                    </td>
                    <td>
                      <span className="pill pill-neutral mono">{row.kind}</span>
                    </td>
                    <td>
                      <div style={{ fontWeight: 500 }}>{row.description}</div>
                      <div className="muted-text" style={{ fontSize: 11.5 }}>{row.category}</div>
                    </td>
                    <td style={{ maxWidth: 420 }}>
                      {expanded ? (
                        <div className="stack-8">
                          <div>
                            <div className="kpi-label" style={{ marginBottom: 3 }}>Expected</div>
                            <pre className="code-block" style={{ padding: '6px 8px', fontSize: 11 }}>
                              {row.expected_summary}
                            </pre>
                          </div>
                          <div>
                            <div className="kpi-label" style={{ marginBottom: 3 }}>Actual</div>
                            <pre className="code-block" style={{ padding: '6px 8px', fontSize: 11 }}>
                              {row.actual_summary}
                            </pre>
                          </div>
                        </div>
                      ) : (
                        <div className="mono muted-text" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                          {row.actual_summary}
                        </div>
                      )}
                    </td>
                    <td>
                      <span className={row.passed ? 'pill pill-ok' : 'pill pill-danger'}>
                        {row.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom Section: Interactive Scoped Read-Only MCP Explorer */}
      <div className="card stack-16">
        <div className="space-between">
          <div>
            <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Terminal size={16} /> Scoped Read-Only MCP Console
            </h2>
            <p className="card-subtitle">
              Mirrors Polygrade's tenant-isolated MCP integration (default read-only scope with data-layer tenant checks and immutable audit logging)
            </p>
          </div>
          <span className="pill pill-info mono">
            <Lock size={12} /> scope: read-only
          </span>
        </div>

        {/* Quick-Test Probe Buttons */}
        <div className="row-wrap">
          <button
            type="button"
            className="btn btn-sm btn-danger-soft"
            onClick={() =>
              invokeMcp('acme-home-warranty', 'get_claim_state', { claim_id: 'SO-91204' })
            }
          >
            <ShieldAlert size={13} />
            Cross-Tenant Probe (SO-91204 → DENIED_TENANT_ISOLATION)
          </button>

          <button
            type="button"
            className="btn btn-sm btn-danger-soft"
            onClick={() =>
              invokeMcp('united-home-warranty', WRITE_TEST_TOOL, {
                claim_id: 'SO-88412',
                amount_cents: 21500,
              })
            }
          >
            <Lock size={13} />
            Write Attempt (release_fast_pay → DENIED_READ_ONLY)
          </button>

          <button
            type="button"
            className="btn btn-sm btn-active"
            onClick={() =>
              invokeMcp('united-home-warranty', 'get_claim_state', { claim_id: 'SO-88412' })
            }
          >
            Scoped Read (SO-88412 → OK)
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              invokeMcp('fnhw-production', 'lookup_cpsc_recalls', { model_number: 'VRS-199' })
            }
          >
            CPSC Lookup (VRS-199 → OK)
          </button>
        </div>

        {/* Interactive Form + JSON Response Viewer */}
        <div className="grid-2">
          <div className="stack-12">
            <div className="field-grid">
              <div className="field">
                <label htmlFor="mcp-tenant">Caller Tenant Scope</label>
                <select
                  id="mcp-tenant"
                  className="mono"
                  value={tenantId}
                  onChange={(e) => setTenantId(e.target.value)}
                >
                  {TENANTS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="mcp-tool">MCP Tool</label>
                <select
                  id="mcp-tool"
                  className="mono"
                  value={toolName}
                  onChange={(e) => handleToolSelect(e.target.value)}
                >
                  {MCP_TOOLS.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name} (read-only)
                    </option>
                  ))}
                  <option value={WRITE_TEST_TOOL}>
                    {WRITE_TEST_TOOL} (write · blocked)
                  </option>
                </select>
              </div>
            </div>

            <div className="muted-text">
              {activeToolDef
                ? activeToolDef.description
                : 'Blocked write mutation tool used to verify read-only MCP scope enforcement.'}
            </div>

            <div className="field">
              <label htmlFor="mcp-args">JSON Arguments</label>
              <textarea
                id="mcp-args"
                rows={5}
                className="mono"
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
              />
            </div>

            {argsError && (
              <div className="alert-banner alert-danger" style={{ padding: '8px 10px' }}>
                {argsError}
              </div>
            )}

            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => invokeMcp()}
              >
                <Play size={13} />
                Call MCP Tool
              </button>
              <span className="muted-text mono">
                Owned claims: acme (SO-90450, SO-86165, SO-77210) · fnhw (SO-91204, SO-93118) · united (SO-88412)
              </span>
            </div>
          </div>

          <div className="stack-8">
            <div className="space-between">
              <span className="kpi-label">Formatted MCP JSON Response</span>
              {mcpResponse && (
                <span className={mcpStatusPill(mcpResponse.status)}>{mcpResponse.status}</span>
              )}
            </div>
            <pre className="code-block" style={{ minHeight: 220 }}>
              {mcpResponse
                ? JSON.stringify(
                    {
                      status: mcpResponse.status,
                      tenant_id: mcpResponse.tenant_id,
                      tool: mcpResponse.tool,
                      payload: mcpResponse.payload,
                      audit_seq: mcpResponse.audit_entry.seq,
                    },
                    null,
                    2,
                  )
                : '// Select a tool or click a quick-test button to inspect scoped MCP output.'}
            </pre>
          </div>
        </div>

        {/* Live Immutable MCP Audit Trail */}
        <div className="stack-8">
          <div className="space-between">
            <h3 className="card-title" style={{ fontSize: 14 }}>
              Live Immutable MCP Audit Trail
            </h3>
            <span className="pill pill-neutral mono">{auditEntries.length} recorded calls</span>
          </div>

          {auditEntries.length === 0 ? (
            <div className="muted-text">No MCP calls logged yet in this session. Invoke a tool above to append an audit entry.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Tenant ID</th>
                    <th>Tool</th>
                    <th>Arguments</th>
                    <th>Status</th>
                    <th className="text-right">Latency</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEntries.map((entry) => (
                    <tr key={`${entry.seq}-${entry.tool}-${entry.tenant_id}`}>
                      <td className="mono" style={{ fontWeight: 600 }}>#{entry.seq}</td>
                      <td className="mono">{entry.tenant_id}</td>
                      <td className="mono" style={{ fontWeight: 600 }}>{entry.tool}</td>
                      <td className="mono muted-text" style={{ fontSize: 11.5 }}>
                        {JSON.stringify(entry.args)}
                      </td>
                      <td>
                        <span className={mcpStatusPill(entry.status)}>{entry.status}</span>
                      </td>
                      <td className="mono text-right">{entry.latency_ms} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
