import { runEvalSuite } from '../src/engine/evalRunner';
import { runPropertyFuzzer } from '../src/engine/propertyFuzzer';

async function main() {
  const summary = await runEvalSuite();
  const fuzz = runPropertyFuzzer(42, 1000);

  console.log(`ClaimSpec Rail Eval (${summary.spec_id})`);
  console.log(`Cases: ${summary.passed}/${summary.total} passed (failed=${summary.failed})`);
  console.log(`Canonical SHA-256: ${summary.sha256}`);
  console.log(`Property Fuzzer (seed=42, n=${fuzz.claims_tested}): ${fuzz.total_violations} invariant violations across 8 invariants`);

  if (summary.failed > 0) {
    for (const r of summary.results.filter((x) => !x.passed)) {
      console.error(`FAIL ${r.id}: expected=${r.expected_summary} got=${r.actual_summary}`);
    }
    process.exit(1);
  }
  if (fuzz.total_violations > 0) {
    console.error('Property invariant violations detected!', fuzz.invariants.filter((i) => !i.passed));
    process.exit(1);
  }
}

main();
