import { useCallback, useEffect, useState } from 'react';
import {
  Bug,
  CheckCircle2,
  ExternalLink,
  FileSearch,
  ShieldCheck,
  Terminal,
  TrendingUp,
  Workflow,
} from 'lucide-react';
import specVersion from '../shared/spec_version.json';
import { runEvalSuite } from './engine/evalRunner';
import { LifecycleTab } from './components/LifecycleTab';
import { OutboxTab } from './components/OutboxTab';
import { PropertyRedTeamTab } from './components/PropertyRedTeamTab';
import { CohortRoiTab } from './components/CohortRoiTab';
import { AuditTab } from './components/AuditTab';
import { EvalMcpTab } from './components/EvalMcpTab';
import type { EvalSuiteSummary } from './types';

type TabId = 'lifecycle' | 'outbox' | 'fuzzer' | 'cohort' | 'audit' | 'eval';

interface NavTabItem {
  id: TabId;
  label: string;
  icon: typeof ShieldCheck;
}

const TABS: NavTabItem[] = [
  { id: 'lifecycle', label: 'Claim Lifecycle & Spec', icon: ShieldCheck },
  { id: 'outbox', label: 'Payment Outbox Lab', icon: Workflow },
  { id: 'fuzzer', label: 'Fuzzer & Red-Team', icon: Bug },
  { id: 'cohort', label: 'Claims Cohort & ROI', icon: TrendingUp },
  { id: 'audit', label: 'Live Public Audit', icon: FileSearch },
  { id: 'eval', label: '64-Case Eval & MCP', icon: Terminal },
];

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>('lifecycle');
  const [evalSummary, setEvalSummary] = useState<EvalSuiteSummary | null>(null);
  const [evalLoading, setEvalLoading] = useState<boolean>(true);

  const executeEval = useCallback(() => {
    setEvalLoading(true);
    void runEvalSuite()
      .then((summary) => {
        setEvalSummary(summary);
      })
      .finally(() => {
        setEvalLoading(false);
      });
  }, []);

  useEffect(() => {
    executeEval();
  }, [executeEval]);

  const shaShort = evalSummary ? evalSummary.sha256.slice(0, 8) : '........';

  return (
    <div className="app-shell">
      {/* Editorial-Industrial Topbar */}
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-lockup">
            <div className="brand-mark mono">CS</div>
            <div>
              <div className="brand-title">ClaimSpec Rail</div>
              <div className="brand-sub">
                Executable Claims Spec & Multi-Agent Workbench for Polygrade
              </div>
            </div>
          </div>

          <div className="topbar-badges">
            <button
              type="button"
              className="pill pill-mint mono"
              style={{ cursor: 'pointer' }}
              onClick={() => setActiveTab('eval')}
              title="Inspect full 64-case TS/Python parity suite"
            >
              <CheckCircle2 size={13} />
              {evalSummary
                ? `${evalSummary.passed}/${evalSummary.total} Parity · SHA-256 ${shaShort}`
                : 'Verifying 64/64 Parity...'}
            </button>

            <span className="pill pill-dark mono">{specVersion.spec_id}</span>

            <a
              href="https://github.com/RobOHt/claimspec-rail"
              target="_blank"
              rel="noreferrer"
              className="pill pill-dark topbar-link"
            >
              GitHub <ExternalLink size={12} />
            </a>
          </div>
        </div>
      </header>

      {/* 6-Tab Navigation */}
      <nav className="nav-bar" aria-label="Workbench sections">
        <div className="nav-inner">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                className={`nav-tab ${isActive ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                <Icon size={15} />
                {tab.label}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Active Workspace Panel */}
      <main className="main-container">
        {activeTab === 'lifecycle' && <LifecycleTab />}
        {activeTab === 'outbox' && <OutboxTab />}
        {activeTab === 'fuzzer' && <PropertyRedTeamTab />}
        {activeTab === 'cohort' && <CohortRoiTab />}
        {activeTab === 'audit' && <AuditTab />}
        {activeTab === 'eval' && (
          <EvalMcpTab
            evalSummary={evalSummary}
            evalLoading={evalLoading}
            onRerunEval={executeEval}
          />
        )}
      </main>

      {/* Compact Spec & Reference Footer */}
      <footer className="footer">
        <div className="footer-inner">
          <div className="mono">
            Spec {specVersion.spec_id} · Schema v{specVersion.schema_version} · Zero-PII Synthetic Sandbox
          </div>
          <div className="row-wrap">
            <span>
              Public surface audit & architecture references:{' '}
              <a href="https://polygrade.com" target="_blank" rel="noreferrer">
                polygrade.com
              </a>
            </span>
            <span>·</span>
            <a
              href="https://github.com/RobOHt/claimspec-rail"
              target="_blank"
              rel="noreferrer"
            >
              github.com/RobOHt/claimspec-rail
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default App;
