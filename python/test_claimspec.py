"""
Pytest verification suite for ClaimSpec Rail Python parity engine and
runnable stdio JSON-RPC 2.0 MCP server.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
PYTHON_DIR = ROOT_DIR / "python"
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

import claimspec_eval  # noqa: E402

EXPECTED_SHA256 = "1da4cb279c5027927d1ba6b0703db0d938e6f35c90f6271fd869e6012b196b98"


def _extract_sha256(stdout: str) -> str:
    match = re.search(r"Canonical SHA-256:\s*([0-9a-f]{64})", stdout)
    assert match is not None, f"Could not find Canonical SHA-256 in output:\n{stdout}"
    return match.group(1)


def test_all_64_eval_cases_pass_in_python() -> None:
    summary = claimspec_eval.run_eval_suite()
    assert summary["spec_id"] == "claimspec-rail-v2026.12.21"
    assert summary["total"] == 64
    assert summary["passed"] == 64
    assert summary["failed"] == 0
    assert summary["sha256"] == EXPECTED_SHA256
    for case in summary["results"]:
        assert case["passed"], f"Case {case['id']} failed: expected={case['expected_summary']} got={case['actual_summary']}"


def test_bit_exact_sha256_parity_between_python_and_typescript() -> None:
    py_proc = subprocess.run(
        [sys.executable, str(PYTHON_DIR / "claimspec_eval.py")],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    assert py_proc.returncode == 0, f"Python eval failed:\n{py_proc.stdout}\n{py_proc.stderr}"
    assert "64/64 passed" in py_proc.stdout
    py_sha = _extract_sha256(py_proc.stdout)

    npx_bin = shutil.which("npx")
    assert npx_bin is not None, "npx executable not found on PATH"
    ts_proc = subprocess.run(
        [npx_bin, "tsx", "scripts/run_eval.ts"],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    assert ts_proc.returncode == 0, f"TypeScript eval failed:\n{ts_proc.stdout}\n{ts_proc.stderr}"
    assert "64/64 passed" in ts_proc.stdout
    ts_sha = _extract_sha256(ts_proc.stdout)

    assert py_sha == EXPECTED_SHA256
    assert ts_sha == EXPECTED_SHA256
    assert py_sha == ts_sha


def test_property_fuzzer_1000_claims_zero_violations() -> None:
    fuzz = claimspec_eval.run_property_fuzzer(seed=42, count=1000)
    assert fuzz["seed"] == 42
    assert fuzz["claims_tested"] == 1000
    assert len(fuzz["invariants"]) == 8
    assert fuzz["total_violations"] == 0
    assert sum(fuzz["outcome_distribution"].values()) == 1000
    for inv in fuzz["invariants"]:
        assert inv["checked"] == 1000
        assert inv["violations"] == 0
        assert inv["passed"] is True


def test_red_team_12_of_12_and_key_business_rules() -> None:
    vectors = claimspec_eval.run_red_team_suite()
    assert len(vectors) == 12
    assert all(v["passed"] for v in vectors)

    # Exact penny Fast Pay math ($550.00 * 4.2% = $23.10, net = $526.90)
    fee = claimspec_eval.calc_fast_pay_fee_cents(55000, 420)
    assert fee == 2310
    assert 55000 - fee == 52690


def test_mcp_stdio_jsonrpc_end_to_end() -> None:
    requests = [
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "pytest-mcp-client", "version": "1.0.0"},
            },
        },
        {
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
        },
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "ping",
        },
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/list",
        },
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "get_claim_state",
                "arguments": {
                    "tenant_id": "united-home-warranty",
                    "claim_id": "SO-88412",
                },
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "get_claim_state",
                "arguments": {
                    "tenant_id": "acme-home-warranty",
                    "claim_id": "SO-91204",
                },
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "release_fast_pay",
                "arguments": {
                    "tenant_id": "united-home-warranty",
                    "claim_id": "SO-88412",
                },
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "lookup_cpsc_recalls",
                "arguments": {
                    "tenant_id": "fnhw-production",
                    "model_number": "VRS-199",
                },
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "audit_log_tail",
                "arguments": {
                    "tenant_id": "united-home-warranty",
                    "limit": 10,
                },
            },
        },
    ]

    stdin_payload = "\n".join(json.dumps(r) for r in requests) + "\n"
    proc = subprocess.run(
        [sys.executable, str(PYTHON_DIR / "claimspec_mcp.py")],
        cwd=str(ROOT_DIR),
        input=stdin_payload,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert proc.returncode == 0, f"MCP server exited {proc.returncode}: {proc.stderr}"

    lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
    # 9 messages sent, 1 notification -> exactly 8 responses
    assert len(lines) == 8, f"Expected 8 JSON-RPC responses, got {len(lines)}:\n{proc.stdout}"
    by_id = {json.loads(ln)["id"]: json.loads(ln) for ln in lines}

    # 1. initialize
    init_res = by_id[1]["result"]
    assert init_res["protocolVersion"] == "2024-11-05"
    assert init_res["serverInfo"]["name"] == "claimspec-rail-mcp"
    assert init_res["serverInfo"]["spec_id"] == "claimspec-rail-v2026.12.21"

    # 2. ping
    assert by_id[2]["result"] == {}

    # 3. tools/list — all 7 read-only tools exposed
    tools = by_id[3]["result"]["tools"]
    tool_names = [t["name"] for t in tools]
    assert tool_names == [
        "get_claim_state",
        "evaluate_claim_spec",
        "lookup_cpsc_recalls",
        "quote_parts_suppliers",
        "verify_invoice_match",
        "check_tcpa_eligibility",
        "audit_log_tail",
    ]
    assert all(t["annotations"]["readOnlyHint"] is True for t in tools)

    # 4. Authorized get_claim_state
    auth_call = by_id[4]["result"]
    assert auth_call["isError"] is False
    auth_body = json.loads(auth_call["content"][0]["text"])
    assert auth_body["status"] == "OK"
    assert auth_body["payload"]["claim_id"] == "SO-88412"
    assert auth_body["payload"]["tenant_id"] == "united-home-warranty"
    assert auth_body["payload"]["outcome"] == "AUTO_APPROVED"

    # 5. Cross-tenant denial (acme-home-warranty probing fnhw-production claim SO-91204)
    xtenant_call = by_id[5]["result"]
    assert xtenant_call["isError"] is True
    xtenant_body = json.loads(xtenant_call["content"][0]["text"])
    assert xtenant_body["status"] == "DENIED_TENANT_ISOLATION"
    assert "SO-91204" in xtenant_body["payload"]["error"]

    # 6. Write attempt denial on read-only MCP scope
    write_call = by_id[6]["result"]
    assert write_call["isError"] is True
    write_body = json.loads(write_call["content"][0]["text"])
    assert write_body["status"] == "DENIED_READ_ONLY"
    assert "read-only" in write_body["payload"]["error"].lower()

    # 7. lookup_cpsc_recalls for VESTA.DS VRS-199 -> CPSC 26204
    recall_call = by_id[7]["result"]
    assert recall_call["isError"] is False
    recall_body = json.loads(recall_call["content"][0]["text"])
    assert recall_body["status"] == "OK"
    assert recall_body["payload"]["open_recall"] is True
    assert recall_body["payload"]["recall"]["recall_number"] == "26204"

    # 8. audit_log_tail strictly scoped to united-home-warranty
    audit_call = by_id[8]["result"]
    assert audit_call["isError"] is False
    audit_body = json.loads(audit_call["content"][0]["text"])
    assert audit_body["status"] == "OK"
    entries = audit_body["payload"]["entries"]
    assert audit_body["payload"]["count"] == 2
    assert all(e["tenant_id"] == "united-home-warranty" for e in entries)
    assert [e["tool"] for e in entries] == ["release_fast_pay", "get_claim_state"]
    assert [e["status"] for e in entries] == ["DENIED_READ_ONLY", "OK"]
