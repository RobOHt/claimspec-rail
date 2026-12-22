#!/usr/bin/env python3
"""
ClaimSpec Rail — Zero-Dependency Python Parity Engine.

Implements CTO Eui Chung's Dec 21, 2026 executable specification pattern
(`evaluate_claim(claim, plan, autonomy_mode="autopilot")`) plus outbox
payment simulation, ROI bug comparison, scoped read-only MCP runtime,
12-vector red-team suite, 1,000-claim property-based invariant fuzzer,
and the 64-case canonical evaluation suite with bit-exact SHA-256 parity
against TypeScript (`src/engine/`).

Standard library only (zero external dependencies).
"""

from __future__ import annotations

import copy
import hashlib
import json
import math
import sys
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
SHARED_DIR = ROOT_DIR / "shared"

with (SHARED_DIR / "fixtures.json").open("r", encoding="utf-8") as _f:
    FIXTURES: Dict[str, Any] = json.load(_f)

with (SHARED_DIR / "spec_version.json").open("r", encoding="utf-8") as _f:
    SPEC_VERSION: Dict[str, Any] = json.load(_f)

CPSC_RECALLS: List[Dict[str, Any]] = FIXTURES["cpsc_recalls"]
MODEL_BRAND_PREFIXES: Dict[str, str] = FIXTURES["model_brand_prefixes"]
BRAND_SUPPORTED_CATEGORIES: Dict[str, List[str]] = FIXTURES["brand_supported_categories"]
SUPPLIER_CATALOG: Dict[str, List[Dict[str, Any]]] = FIXTURES["supplier_catalog"]
DEFAULT_PLAN: Dict[str, Any] = FIXTURES["default_plan"]

DEFAULT_ROI_INPUTS: Dict[str, Any] = {
    "monthly_claims": 30000,
    "agent_wage_usd": 25,
    "manager_wage_usd": 50,
    "benefits_loading_pct": 35,
    "truck_roll_cost_usd": 100,
    "after_hours_pct": 30,
    "dispatch_share_pct": 85,
    "modules": {
        "claim_initiation": True,
        "dispatch_triage": True,
        "smart_authorization": True,
        "parts_ordering": True,
        "adjudication_ai": True,
        "technician_status": True,
    },
    "software_stack": {
        "cms_annual_usd": 1000000,
        "cms_replaced_pct": 0,
        "dispatch_annual_usd": 500000,
        "dispatch_replaced_pct": 20,
        "parts_annual_usd": 250000,
        "parts_replaced_pct": 90,
        "call_center_annual_usd": 500000,
        "call_center_replaced_pct": 20,
    },
}

MCP_TOOLS: List[Dict[str, Any]] = [
    {
        "name": "get_claim_state",
        "read_only": True,
        "description": "Read a claim record, stage summary, and 12-rule authorization status scoped to tenant_id.",
        "sample_args": {"claim_id": "SO-88412"},
    },
    {
        "name": "evaluate_claim_spec",
        "read_only": True,
        "description": "Run the deterministic ClaimSpec executable specification against a claim inside tenant_id.",
        "sample_args": {"claim_id": "SO-90450", "autonomy_mode": "autopilot"},
    },
    {
        "name": "lookup_cpsc_recalls",
        "read_only": True,
        "description": "Check an appliance model number against active CPSC safety recalls.",
        "sample_args": {"model_number": "VRS-199"},
    },
    {
        "name": "quote_parts_suppliers",
        "read_only": True,
        "description": "Compare OEM-verified distributor pricing and lead times across connected suppliers.",
        "sample_args": {"claim_id": "SO-86165"},
    },
    {
        "name": "verify_invoice_match",
        "read_only": True,
        "description": "Inspect rules-only 4-of-4 completion and 5-of-5 invoice match checks (zero model judgment).",
        "sample_args": {"claim_id": "SO-88412"},
    },
    {
        "name": "check_tcpa_eligibility",
        "read_only": True,
        "description": "Verify homeowner STOP opt-out status and ZIP-code quiet hours before outbound SMS.",
        "sample_args": {"claim_id": "SO-88412"},
    },
    {
        "name": "audit_log_tail",
        "read_only": True,
        "description": "Return recent tenant-scoped MCP audit trail entries.",
        "sample_args": {"limit": 10},
    },
]

_MCP_AUDIT_LOG: List[Dict[str, Any]] = []
_MCP_SEQ_COUNTER: int = 1


# ---------------------------------------------------------------------------
# Numeric & Canonical JSON Helpers (Bit-for-Bit JS Parity)
# ---------------------------------------------------------------------------

def _js_round(v: float) -> int:
    """Match JavaScript Math.round (half toward +infinity)."""
    return int(math.floor(v + 0.5))


def _round2(v: float) -> float:
    sign = -1 if v < 0 else 1
    return (sign * math.floor(abs(v) * 100 + 0.500000001)) / 100


def _round1(v: float) -> float:
    sign = -1 if v < 0 else 1
    return (sign * math.floor(abs(v) * 10 + 0.500000001)) / 10


def calc_fast_pay_fee_cents(gross_cents: int, fee_bps: int) -> int:
    if gross_cents <= 0 or fee_bps <= 0:
        return 0
    return math.floor((gross_cents * fee_bps + 5000) / 10000)


def round_ratio_4(num: int, den: int) -> float:
    if den <= 0:
        return 0
    return math.floor((num * 10000 + math.floor(den / 2)) / den) / 10000


def round_pct_1(num: int, den: int) -> float:
    if den <= 0:
        return 0
    return math.floor((num * 1000 + math.floor(den / 2)) / den) / 10


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _strict_eq(a: Any, b: Any) -> bool:
    """JavaScript-style strict equality so True != 1 and False != 0."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    return a == b


def _mulberry32(seed: int) -> Callable[[], float]:
    """Exact 32-bit port of TS mulberry32 PRNG."""
    a = seed & 0xFFFFFFFF

    def rng() -> float:
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((a ^ (a >> 15)) * (1 | a)) & 0xFFFFFFFF
        t = ((t + (((t ^ (t >> 7)) * (61 | t)) & 0xFFFFFFFF)) ^ t) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    return rng


# ---------------------------------------------------------------------------
# ClaimSpec Core Engine (12-Rule Authorization, Recall, Parts, Payment, TCPA)
# ---------------------------------------------------------------------------

def lookup_cpsc_recall(
    model_number: str,
    force_recall_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    if force_recall_id:
        for rec in CPSC_RECALLS:
            if rec["recall_number"] == force_recall_id:
                return rec
    normalized = (model_number or "").strip().upper()
    if not normalized:
        return None
    for rec in CPSC_RECALLS:
        for m in rec["models"]:
            m_upper = m.upper()
            if normalized == m_upper or normalized.startswith(m_upper):
                return rec
    return None


def detect_brand_model_mismatch(claimed_brand: str, model_number: str) -> Optional[str]:
    norm_model = (model_number or "").strip().upper()
    norm_claimed = (claimed_brand or "").strip().lower()
    for prefix, expected_brand in MODEL_BRAND_PREFIXES.items():
        if norm_model.startswith(prefix.upper()):
            if expected_brand.lower() != norm_claimed:
                return f"Model {model_number} maps to {expected_brand}, not {claimed_brand}"
            return None
    return None


def detect_oem_brand_category_mismatch(
    oem_brand: Optional[str],
    category: str,
) -> Optional[str]:
    if not oem_brand:
        return None
    supported = BRAND_SUPPORTED_CATEGORIES.get(oem_brand)
    if not supported:
        return None
    if category not in supported:
        return f"{oem_brand} warranty terms do not apply to {category} (supports: {', '.join(supported)})"
    return None


def evaluate_tcpa(claim: Dict[str, Any]) -> Dict[str, Any]:
    tcpa = claim["tcpa"]
    kw = (tcpa.get("last_inbound_keyword") or "").strip().upper()
    if tcpa["opted_out"] or kw in ("STOP", "STOPALL", "UNSUBSCRIBE"):
        reason_label = kw if kw else "opted_out=true"
        return {
            "sms_allowed": False,
            "reason_code": "OPTED_OUT_STOP",
            "detail": f"Homeowner opted out ({reason_label}); transactional SMS suppressed automatically.",
        }
    local_hour = tcpa["local_hour_24"]
    if local_hour < 8 or local_hour >= 21:
        return {
            "sms_allowed": False,
            "reason_code": "QUIET_HOURS_ZIP",
            "detail": f"ZIP {tcpa['homeowner_zip']} local hour {local_hour}:00 falls inside TCPA quiet hours (21:00-08:00).",
        }
    return {
        "sms_allowed": True,
        "reason_code": "ALLOWED",
        "detail": f"TCPA clear for ZIP {tcpa['homeowner_zip']} at {local_hour}:00 local time.",
    }


def route_parts_suppliers(claim: Dict[str, Any]) -> Dict[str, Any]:
    quotes = SUPPLIER_CATALOG.get(claim["job_code"], [])
    verified = [q for q in quotes if q["oem_fit_verified"]]
    pool = verified if len(verified) > 0 else quotes

    best: Optional[Dict[str, Any]] = None
    best_landed = 0
    for q in pool:
        landed = q["unit_price_cents"] + q["shipping_cents"]
        if (
            best is None
            or (q["in_stock"] and not best["in_stock"])
            or (q["in_stock"] == best["in_stock"] and landed < best_landed)
        ):
            best = q
            best_landed = landed

    tech_parts = claim["parts_estimate_cents"]
    savings = tech_parts - best_landed if (best is not None and tech_parts > best_landed) else 0
    markup_pct = (
        round_pct_1(tech_parts - best_landed, best_landed)
        if (best is not None and best_landed > 0 and tech_parts > best_landed)
        else 0
    )
    part_lead_override = claim.get("part_lead_days")
    effective_lead = (
        part_lead_override
        if part_lead_override is not None
        else (best["lead_days"] if best is not None else 0)
    )
    backorder_warning = effective_lead >= 14 or (best is not None and not best["in_stock"])

    recommendation = "No distributor catalog match; verify SKU manually."
    if best is not None:
        if backorder_warning:
            recommendation = (
                f"Backorder alert ({effective_lead}d lead at {best['supplier']}); "
                "evaluate replacement before dispatching technician."
            )
        elif savings > 0:
            recommendation = (
                f"Order {best['part_number']} from {best['supplier']} "
                f"(${best_landed / 100:.2f} landed, {best['lead_days']}d) "
                f"to save ${savings / 100:.2f} vs tech quote."
            )
        else:
            recommendation = (
                f"Technician parts quote aligns with best OEM-verified supplier "
                f"({best['supplier']}, ${best_landed / 100:.2f} landed)."
            )

    return {
        "best_supplier": best,
        "technician_parts_cents": tech_parts,
        "best_landed_cents": best_landed,
        "savings_cents": savings,
        "markup_pct": markup_pct,
        "backorder_warning": backorder_warning,
        "quotes_considered": quotes,
        "recommendation": recommendation,
    }


def evaluate_rules_only_payment(
    claim: Dict[str, Any],
    plan: Dict[str, Any],
    authorized_gross_cents: int,
    outcome: str,
) -> Dict[str, Any]:
    completion = claim.get("completion")
    invoice = claim.get("invoice")
    if outcome != "AUTO_APPROVED" or not completion or not invoice:
        return {
            "eligible": False,
            "status": "NOT_APPLICABLE",
            "model_judgment_used": False,
            "completion_passed": 0,
            "completion_total": 4,
            "invoice_passed": 0,
            "invoice_total": 5,
            "hold_reasons": (
                [f"Claim outcome is {outcome}; payment gate waits for approved authorization."]
                if outcome != "AUTO_APPROVED"
                else ["Awaiting completion report and contractor invoice."]
            ),
            "gross_cents": 0,
            "fee_cents": 0,
            "net_payout_cents": 0,
            "ledger_balanced": True,
        }

    hold_reasons: List[str] = []

    comp_checks = [
        (completion["part_replaced_matches_auth"], "Completion report part does not match authorization"),
        (completion["tested_working"], "Post-repair functional test not confirmed"),
        (completion["old_part_photo_attached"], "Old part photo missing from completion packet"),
        (completion["customer_signed_off"], "Homeowner completion sign-off missing"),
    ]
    completion_passed = 0
    for ok, msg in comp_checks:
        if ok:
            completion_passed += 1
        else:
            hold_reasons.append(msg)

    billed_total = invoice["billed_total_cents"]
    total_matches = billed_total == authorized_gross_cents
    inv_checks = [
        (
            total_matches,
            f"Invoice total ${billed_total / 100:.2f} does not match authorized ${authorized_gross_cents / 100:.2f}",
        ),
        (invoice["all_lines_authorized"], "Invoice includes an unauthorized line item"),
        (invoice["scorecard_rates_matched"], "Invoice rates exceed vendor scorecard"),
        (invoice["required_docs_attached"], "Required technician notes or photos missing"),
        (invoice["vendor_bank_verified"], "Vendor ACH bank details not verified on file"),
    ]
    invoice_passed = 0
    for ok, msg in inv_checks:
        if ok:
            invoice_passed += 1
        else:
            hold_reasons.append(msg)

    if len(hold_reasons) > 0:
        return {
            "eligible": False,
            "status": "HELD_FOR_REVIEW",
            "model_judgment_used": False,
            "completion_passed": completion_passed,
            "completion_total": 4,
            "invoice_passed": invoice_passed,
            "invoice_total": 5,
            "hold_reasons": hold_reasons,
            "gross_cents": billed_total,
            "fee_cents": 0,
            "net_payout_cents": 0,
            "ledger_balanced": True,
        }

    fee_cents = (
        calc_fast_pay_fee_cents(billed_total, plan["fast_pay_fee_bps"])
        if invoice["fast_pay_opted_in"]
        else 0
    )
    net_cents = billed_total - fee_cents
    balanced = billed_total == fee_cents + net_cents

    return {
        "eligible": True,
        "status": "RELEASED_FAST_PAY" if invoice["fast_pay_opted_in"] else "RELEASED_STANDARD_ACH",
        "model_judgment_used": False,
        "completion_passed": completion_passed,
        "completion_total": 4,
        "invoice_passed": invoice_passed,
        "invoice_total": 5,
        "hold_reasons": [],
        "gross_cents": billed_total,
        "fee_cents": fee_cents,
        "net_payout_cents": net_cents,
        "ledger_balanced": balanced,
    }


def evaluate_claim(
    claim: Dict[str, Any],
    plan: Dict[str, Any],
    autonomy_mode: str = "autopilot",
) -> Dict[str, Any]:
    """
    Executable specification mirroring CTO Eui Chung's Dec 21, 2026
    `evaluate_claim(claim, plan)` across all 12 Polygrade authorization rules,
    CPSC recall hard gates, parts routing, TCPA compliance, and deterministic
    rules-only payment settlement.
    """
    estimate_total_cents = claim["parts_estimate_cents"] + claim["labor_estimate_cents"]
    net_payable_cents = max(0, estimate_total_cents - plan["service_fee_cents"])
    repair_ratio = round_ratio_4(estimate_total_cents, claim["replacement_unit_cost_cents"])
    matched_recall = lookup_cpsc_recall(claim["model_number"], claim.get("force_open_recall_id"))
    brand_mismatch = detect_brand_model_mismatch(claim["claimed_brand"], claim["model_number"])
    oem_category_mismatch = detect_oem_brand_category_mismatch(
        claim.get("oem_warranty_brand"),
        claim["appliance_category"],
    )
    parts_routing = route_parts_suppliers(claim)
    tcpa = evaluate_tcpa(claim)

    labor_hours = claim["labor_hours"]
    if labor_hours > 0:
        hourly_rate_cents = math.floor(
            (claim["labor_estimate_cents"] + math.floor(labor_hours * 100 / 2)) / labor_hours
        )
    else:
        hourly_rate_cents = claim["labor_estimate_cents"]

    labor_within_scorecard = hourly_rate_cents <= claim["scorecard_hourly_rate_cents"]
    parts_within_benchmark = parts_routing["markup_pct"] <= plan["max_supplier_markup_pct"]
    covered_appliance = claim["appliance_category"] in plan["covered_appliances"]
    excluded_cause = claim["failure_cause"] in (
        "pest_damage",
        "cosmetic",
        "customer_maintenance",
        "pre_existing",
    )
    fraud_flag = bool(claim.get("split_invoice_detected")) or claim["prior_claims_same_vendor_30d"] >= 6

    plan_name = plan["plan_name"]
    active_on_date = plan["active_on_service_date"]
    waiting_elapsed = plan["waiting_period_elapsed"]
    failure_cause = claim["failure_cause"]
    oem_brand = claim.get("oem_warranty_brand")

    rules: List[Dict[str, Any]] = [
        {
            "rule_id": "R01_PLAN_ACTIVE",
            "label": "Plan active & waiting period elapsed",
            "source": f"{plan_name}, sec 1.1",
            "status": "pass" if (active_on_date and waiting_elapsed) else "fail",
            "hard_stop": True,
            "detail": (
                "Plan inactive on service date"
                if not active_on_date
                else (
                    "Initial waiting period not yet elapsed"
                    if not waiting_elapsed
                    else "Active policy verified"
                )
            ),
        },
        {
            "rule_id": "R02_APPLIANCE_COVERED",
            "label": "Appliance covered by contract",
            "source": f"{plan_name}, sec 3.2",
            "status": "pass" if covered_appliance else "fail",
            "hard_stop": True,
            "detail": (
                f"{claim['appliance_category']} included in plan"
                if covered_appliance
                else f"{claim['appliance_category']} excluded from {plan_name}"
            ),
        },
        {
            "rule_id": "R03_EXCLUSIONS",
            "label": "Failure covered (non-pest, non-cosmetic, maintained)",
            "source": f"{plan_name}, sec 4",
            "status": "fail" if excluded_cause else ("flag" if failure_cause == "diy_resolvable" else "pass"),
            "hard_stop": excluded_cause,
            "detail": (
                f"Excluded cause: {failure_cause}"
                if excluded_cause
                else (
                    "Resolvable via homeowner DIY triage without dispatch"
                    if failure_cause == "diy_resolvable"
                    else f"Covered cause: {failure_cause}"
                )
            ),
        },
        {
            "rule_id": "R04_SYMPTOM_FIT",
            "label": "Diagnosis fits triage symptom",
            "source": "Triage summary",
            "status": "pass" if claim["diagnosis_fits_symptom"] else "flag",
            "hard_stop": False,
            "detail": (
                "Diagnosis aligns with intake symptom"
                if claim["diagnosis_fits_symptom"]
                else "Diagnosis diverges from homeowner symptom"
            ),
        },
        {
            "rule_id": "R05_NET_PAYABLE_AND_LIMIT",
            "label": "Net payable after service fee & remaining limit",
            "source": f"{plan_name}, sec 5",
            "status": (
                "fail"
                if (net_payable_cents <= 0 or net_payable_cents > plan["remaining_limit_cents"])
                else "pass"
            ),
            "hard_stop": True,
            "detail": (
                f"Estimate ${estimate_total_cents / 100:.2f} - Fee ${plan['service_fee_cents'] / 100:.2f} = "
                f"${net_payable_cents / 100:.2f} payable vs ${plan['remaining_limit_cents'] / 100:.2f} limit"
            ),
        },
        {
            "rule_id": "R06_NTE_CAP",
            "label": "Under job-code not-to-exceed (NTE)",
            "source": f"Job code {claim['job_code']}",
            "status": "pass" if estimate_total_cents <= plan["nte_cap_cents"] else "flag",
            "hard_stop": False,
            "detail": f"${estimate_total_cents / 100:.2f} vs ${plan['nte_cap_cents'] / 100:.2f} NTE cap",
        },
        {
            "rule_id": "R07_CPSC_RECALL",
            "label": "Open CPSC safety recall hard gate",
            "source": "CPSC SaferProducts API",
            "status": "fail" if matched_recall is not None else "pass",
            "hard_stop": True,
            "detail": (
                f"HARD STOP: CPSC #{matched_recall['recall_number']} ({matched_recall['title']})"
                if matched_recall is not None
                else "No active CPSC safety recall matched"
            ),
        },
        {
            "rule_id": "R08_OEM_WARRANTY",
            "label": "Manufacturer (OEM) warranty & brand sanity",
            "source": (
                f"{oem_brand} warranty terms"
                if oem_brand
                else f"{claim['claimed_brand']} warranty lookup"
            ),
            "status": (
                "fail"
                if claim["oem_warranty_active"]
                else ("flag" if (oem_category_mismatch or brand_mismatch) else "pass")
            ),
            "hard_stop": bool(claim["oem_warranty_active"]),
            "detail": (
                "Active OEM warranty covers repair; route to manufacturer"
                if claim["oem_warranty_active"]
                else (
                    oem_category_mismatch
                    if oem_category_mismatch
                    else (brand_mismatch if brand_mismatch else "No overlapping OEM warranty active")
                )
            ),
        },
        {
            "rule_id": "R09_REPEAT_90D",
            "label": "Seen in the last 90 days (callback check)",
            "source": "Claim history",
            "status": "flag" if claim["seen_in_last_90_days"] else "pass",
            "hard_stop": False,
            "detail": (
                "Prior claim on same unit within 90 days"
                if claim["seen_in_last_90_days"]
                else "No repeat repair in last 90 days"
            ),
        },
        {
            "rule_id": "R10_REPAIR_VS_REPLACE",
            "label": f"Repair vs replace (replace above {_js_round(plan['replace_ratio_threshold'] * 100)}%)",
            "source": "Replacement economics",
            "status": (
                "fail"
                if repair_ratio > plan["replace_ratio_threshold"]
                else ("flag" if parts_routing["backorder_warning"] else "pass")
            ),
            "hard_stop": repair_ratio > plan["replace_ratio_threshold"],
            "detail": (
                f"Repair ${estimate_total_cents / 100:.2f} / Replace ${claim['replacement_unit_cost_cents'] / 100:.2f} = "
                f"{repair_ratio * 100:.1f}%"
                f"{' (part backordered)' if parts_routing['backorder_warning'] else ''}"
            ),
        },
        {
            "rule_id": "R11_LABOR_SCORECARD",
            "label": "Labor at pro scorecard",
            "source": f"{claim['vendor_name']} scorecard",
            "status": "pass" if labor_within_scorecard else "flag",
            "hard_stop": False,
            "detail": (
                f"Effective ${hourly_rate_cents / 100:.2f}/hr vs "
                f"${claim['scorecard_hourly_rate_cents'] / 100:.2f}/hr scorecard"
            ),
        },
        {
            "rule_id": "R12_PARTS_AND_FRAUD",
            "label": "Parts priced right & fraud/split-invoice check",
            "source": "Supplier prices & vendor history",
            "status": "fail" if fraud_flag else ("flag" if not parts_within_benchmark else "pass"),
            "hard_stop": fraud_flag,
            "detail": (
                "Split-invoice or high-frequency vendor anomaly flagged"
                if fraud_flag
                else (
                    f"Tech ${claim['parts_estimate_cents'] / 100:.2f} vs "
                    f"{parts_routing['best_supplier']['supplier']} "
                    f"${parts_routing['best_landed_cents'] / 100:.2f} "
                    f"(+{parts_routing['markup_pct']:.1f}%)"
                    if parts_routing["best_supplier"] is not None
                    else "No benchmark supplier quote"
                )
            ),
        },
    ]

    # Deterministic precedence order matching src/engine/claimSpec.ts
    outcome = "AUTO_APPROVED"
    reason_code = "ALL_RULES_PASSED_IN_THRESHOLD"

    if not active_on_date:
        outcome = "DENIED"
        reason_code = "INACTIVE_PLAN"
    elif not waiting_elapsed:
        outcome = "DENIED"
        reason_code = "WAITING_PERIOD_ACTIVE"
    elif matched_recall is not None:
        outcome = "HOLD_OEM_RECALL"
        reason_code = "OPEN_SAFETY_RECALL"
    elif not covered_appliance:
        outcome = "DENIED"
        reason_code = "APPLIANCE_NOT_COVERED"
    elif failure_cause == "pest_damage":
        outcome = "DENIED"
        reason_code = "EXCLUDED_PEST_DAMAGE"
    elif failure_cause == "cosmetic":
        outcome = "DENIED"
        reason_code = "EXCLUDED_COSMETIC"
    elif failure_cause == "customer_maintenance":
        outcome = "DENIED"
        reason_code = "EXCLUDED_MAINTENANCE"
    elif failure_cause == "pre_existing":
        outcome = "DENIED"
        reason_code = "EXCLUDED_PRE_EXISTING"
    elif failure_cause == "diy_resolvable":
        outcome = "CALL_AVOIDED"
        reason_code = "DIY_CALL_AVOIDED"
    elif claim["oem_warranty_active"]:
        outcome = "HOLD_OEM_WARRANTY"
        reason_code = "ACTIVE_OEM_WARRANTY"
    elif net_payable_cents <= 0:
        outcome = "DENIED"
        reason_code = "BELOW_SERVICE_FEE"
    elif net_payable_cents > plan["remaining_limit_cents"]:
        outcome = "MANUAL_REVIEW"
        reason_code = "EXCEEDS_REMAINING_LIMIT"
    elif repair_ratio > plan["replace_ratio_threshold"]:
        outcome = "ESCALATE_REPLACEMENT"
        reason_code = "REPAIR_EXCEEDS_REPLACE_THRESHOLD"
    elif fraud_flag:
        outcome = "MANUAL_REVIEW"
        reason_code = "FRAUD_OR_SPLIT_INVOICE_FLAG"
    elif not claim["diagnosis_fits_symptom"]:
        outcome = "MANUAL_REVIEW"
        reason_code = "DIAGNOSIS_SYMPTOM_MISMATCH"
    elif claim["seen_in_last_90_days"]:
        outcome = "MANUAL_REVIEW"
        reason_code = "REPEAT_90_DAY_CALLBACK"
    elif estimate_total_cents > plan["nte_cap_cents"]:
        outcome = "MANUAL_REVIEW"
        reason_code = "OVER_NTE_CAP"
    elif net_payable_cents > plan["auto_approve_threshold_cents"]:
        outcome = "MANUAL_REVIEW"
        reason_code = "OVER_AUTO_APPROVE_THRESHOLD"
    elif not labor_within_scorecard:
        outcome = "MANUAL_REVIEW"
        reason_code = "LABOR_OVER_SCORECARD"
    elif not parts_within_benchmark:
        outcome = "MANUAL_REVIEW"
        reason_code = "PARTS_MARKUP_OVER_BENCHMARK"
    elif parts_routing["backorder_warning"]:
        outcome = "MANUAL_REVIEW"
        reason_code = "PART_BACKORDER_HOLD"
    elif autonomy_mode == "advisor":
        outcome = "MANUAL_REVIEW"
        reason_code = "ADVISOR_HUMAN_DECISION_REQUIRED"
    elif autonomy_mode == "copilot":
        outcome = "MANUAL_REVIEW"
        reason_code = "COPILOT_ONE_CLICK_APPROVAL_READY"

    authorized_amount_cents = net_payable_cents if outcome == "AUTO_APPROVED" else 0
    authorized_gross_cents = estimate_total_cents if outcome == "AUTO_APPROVED" else 0
    payment = evaluate_rules_only_payment(claim, plan, authorized_gross_cents, outcome)

    flagged_count = sum(1 for r in rules if r["status"] == "flag")
    failed_count = sum(1 for r in rules if r["status"] == "fail")
    requires_human_action = outcome not in ("AUTO_APPROVED", "CALL_AVOIDED")
    confidence_pct = 98 if failed_count > 0 else (84 if flagged_count > 0 else 96)

    best_sup = parts_routing["best_supplier"]
    return {
        "claim_id": claim["claim_id"],
        "tenant_id": claim["tenant_id"],
        "autonomy_mode": autonomy_mode,
        "outcome": outcome,
        "reason_code": reason_code,
        "requires_human_action": requires_human_action,
        "estimate_total_cents": estimate_total_cents,
        "net_payable_cents": net_payable_cents,
        "authorized_amount_cents": authorized_amount_cents,
        "repair_to_replace_ratio": repair_ratio,
        "confidence_pct": confidence_pct,
        "matched_recall": matched_recall,
        "brand_model_mismatch": brand_mismatch,
        "oem_brand_category_mismatch": oem_category_mismatch,
        "rules": rules,
        "flagged_count": flagged_count,
        "failed_count": failed_count,
        "parts_routing": parts_routing,
        "payment": payment,
        "tcpa": tcpa,
        "stage_summary": {
            "fnol": (
                f"Policy verified ({plan_name}); TCPA {tcpa['reason_code']}"
                if (active_on_date and waiting_elapsed)
                else f"Blocked at FNOL ({reason_code})"
            ),
            "triage": (
                f"HARD STOP: CPSC #{matched_recall['recall_number']}"
                if matched_recall is not None
                else (
                    f"Stop truck roll ({reason_code})"
                    if excluded_cause
                    else (
                        "DIY walkthrough avoided truck roll"
                        if failure_cause == "diy_resolvable"
                        else (
                            "Enriched with model mismatch flag"
                            if brand_mismatch
                            else f"Pre-diagnosed ({claim['job_code']}); dispatch cleared"
                        )
                    )
                )
            ),
            "authorization": f"{outcome} ({reason_code}) · {12 - flagged_count - failed_count}/12 clear",
            "parts": (
                f"{best_sup['supplier']} ${parts_routing['best_landed_cents'] / 100:.2f} ({best_sup['lead_days']}d)"
                if best_sup is not None
                else "Manual SKU sourcing"
            ),
            "payment": (
                f"{payment['status']} · {payment['completion_passed']}/4 comp · "
                f"{payment['invoice_passed']}/5 inv"
            ),
        },
    }


# ---------------------------------------------------------------------------
# Event-Driven Outbox Payment Orchestrator Simulator
# ---------------------------------------------------------------------------

def run_outbox_simulation(
    mode: str,
    claim_id: str,
    gross_cents: int,
    fee_bps: int = 420,
) -> Dict[str, Any]:
    idempotency_key = f"pay_{claim_id}_{gross_cents}_{fee_bps}"
    fee_cents = calc_fast_pay_fee_cents(gross_cents, fee_bps)
    net_cents = gross_cents - fee_cents

    events: List[Dict[str, Any]] = []
    ledger: List[Dict[str, Any]] = []
    step = 1

    def push(timestamp_ms: int, component: str, action: str, status: str, detail: str) -> None:
        nonlocal step
        events.append({
            "step": step,
            "timestamp_ms": timestamp_ms,
            "component": component,
            "action": action,
            "status": status,
            "detail": detail,
        })
        step += 1

    if mode == "invoice_drift_blocked":
        billed_cents = gross_cents + 2500
        push(
            0,
            "RulesOnlyGate",
            "verify_invoice_match",
            "error",
            f"Billed ${billed_cents / 100:.2f} != authorized ${gross_cents / 100:.2f} (+$25.00 drift).",
        )
        push(
            14,
            "RulesOnlyGate",
            "hold_invoice",
            "warn",
            "Payment orchestrator NOT invoked; claim routed to AP exception queue with exact line diff.",
        )
        return {
            "mode": mode,
            "claim_id": claim_id,
            "idempotency_key": idempotency_key,
            "final_claim_state": "HELD_RULES_MISMATCH",
            "disbursements_executed": 0,
            "duplicate_payouts_prevented": 0,
            "retries_performed": 0,
            "gross_cents": gross_cents,
            "fee_cents": 0,
            "net_payout_cents": 0,
            "ledger_debits_cents": 0,
            "ledger_credits_cents": 0,
            "ledger_balanced": True,
            "state_drift_detected": False,
            "events": events,
            "ledger": ledger,
        }

    push(
        0,
        "ClaimsDB",
        "BEGIN TX -> save(ClaimApproved) + insert(outbox_events)",
        "ok",
        f"Atomic commit for {claim_id} (${gross_cents / 100:.2f}) with key {idempotency_key}.",
    )

    if mode == "outbox_crash_comparison":
        push(
            18,
            "Worker-A",
            "process_crash",
            "error",
            "Worker-A crashed immediately after DB commit before publishing to message broker.",
        )
        push(
            140,
            "OutboxRelayer",
            "poll_unprocessed_outbox",
            "ok",
            "Outbox sweeper found committed ClaimApproved row with published_at=NULL; re-enqueued safely (zero drift).",
        )
    else:
        push(12, "OutboxRelayer", "publish(ClaimApproved)", "ok", "Event delivered to Payment Orchestrator.")

    push(
        24,
        "PaymentOrchestrator",
        "validate_rules_only_eligibility",
        "ok",
        "5/5 invoice rules + 4/4 completion checks verified deterministically (0 model calls).",
    )
    push(
        31,
        "IdempotencyStore",
        "acquire_lock",
        "ok",
        f"Inserted unique key {idempotency_key} (status=IN_FLIGHT).",
    )

    retries = 0
    dup_prevented = 0
    disbursements = 0
    final_state = "PAID_CLOSED"

    if mode == "duplicate_event":
        push(
            48,
            "KanmonACH",
            "initiate_payout",
            "ok",
            f"ACH transfer settled: net ${net_cents / 100:.2f}, Fast Pay fee ${fee_cents / 100:.2f}.",
        )
        disbursements = 1
        push(
            62,
            "OutboxRelayer",
            "redeliver(ClaimApproved)",
            "warn",
            f"Duplicate ClaimApproved webhook arrived for {claim_id}.",
        )
        push(
            66,
            "IdempotencyStore",
            "check_duplicate",
            "deduped",
            f"Key {idempotency_key} already SETTLED -> duplicate payout blocked ($0 extra disbursed).",
        )
        dup_prevented = 1
    elif mode == "gateway_timeout_retry":
        push(
            48,
            "KanmonACH",
            "initiate_payout (attempt 1)",
            "warn",
            "HTTP 504 Gateway Timeout after 2000ms (unclear response).",
        )
        push(
            250,
            "PaymentOrchestrator",
            "backoff_retry (attempt 2)",
            "warn",
            f"Retrying with identical Idempotency-Key {idempotency_key} -> HTTP 503 Service Unavailable.",
        )
        push(
            650,
            "KanmonACH",
            "initiate_payout (attempt 3)",
            "ok",
            f"Attempt 3 succeeded using {idempotency_key}; net ${net_cents / 100:.2f} settled.",
        )
        retries = 2
        disbursements = 1
    elif mode == "hard_gateway_failure":
        push(
            48,
            "KanmonACH",
            "initiate_payout",
            "error",
            "HTTP 422 HARD_REJECT: R02_ACCOUNT_CLOSED on vendor routing number.",
        )
        push(
            60,
            "PaymentOrchestrator",
            "compensating_action",
            "warn",
            "Marked payout FAILED_HARD, preserved ClaimApproved audit log, opened Manual AP Vendor-Bank Queue.",
        )
        push(
            74,
            "EventBus",
            "publish(PaymentFailedCompensated)",
            "ok",
            "Carrier AP team & vendor notified to refresh ACH details; $0 disbursed, zero silent drift.",
        )
        final_state = "MANUAL_AP_QUEUE"
        disbursements = 0
    else:
        push(
            48,
            "KanmonACH",
            "initiate_payout",
            "ok",
            f"ACH transfer settled: net ${net_cents / 100:.2f}, fee ${fee_cents / 100:.2f}.",
        )
        disbursements = 1
        if mode == "outbox_crash_comparison":
            final_state = "RECOVERED_OUTBOX_PAID"

    if disbursements == 1:
        ledger.extend([
            {
                "entry_id": f"LED-{claim_id}-1",
                "account": "Carrier Claims Payable",
                "debit_cents": gross_cents,
                "credit_cents": 0,
                "memo": f"Authorized claim payout {claim_id}",
            },
            {
                "entry_id": f"LED-{claim_id}-2",
                "account": "Vendor ACH Settlement",
                "debit_cents": 0,
                "credit_cents": net_cents,
                "memo": f"Net vendor disbursement ({idempotency_key})",
            },
        ])
        if fee_cents > 0:
            ledger.append({
                "entry_id": f"LED-{claim_id}-3",
                "account": "Fast Pay Fee Revenue",
                "debit_cents": 0,
                "credit_cents": fee_cents,
                "memo": f"Next-day ACH acceleration fee ({fee_bps / 100:.2f}%)",
            })
        push(
            90,
            "Ledger",
            "record_double_entry",
            "ok",
            f"Debits ${gross_cents / 100:.2f} === Credits ${(net_cents + fee_cents) / 100:.2f}.",
        )
        push(
            104,
            "EventBus",
            "publish(PaymentStatusChanged)",
            "ok",
            f"Claim {claim_id} transitioned to {final_state}; homeowner CSAT SMS enqueued.",
        )

    debits = sum(e["debit_cents"] for e in ledger)
    credits = sum(e["credit_cents"] for e in ledger)

    return {
        "mode": mode,
        "claim_id": claim_id,
        "idempotency_key": idempotency_key,
        "final_claim_state": final_state,
        "disbursements_executed": disbursements,
        "duplicate_payouts_prevented": dup_prevented,
        "retries_performed": retries,
        "gross_cents": gross_cents,
        "fee_cents": fee_cents if disbursements == 1 else 0,
        "net_payout_cents": net_cents if disbursements == 1 else 0,
        "ledger_debits_cents": debits,
        "ledger_credits_cents": credits,
        "ledger_balanced": debits == credits,
        "state_drift_detected": False,
        "events": events,
        "ledger": ledger,
    }


# ---------------------------------------------------------------------------
# ROI Calculator Bug-Diff Engine
# ---------------------------------------------------------------------------

def compare_roi_models(inputs: Dict[str, Any]) -> Dict[str, Any]:
    mods = inputs["modules"]
    sw = inputs["software_stack"]
    loaded_scale = (inputs["agent_wage_usd"] / 25) * ((1 + inputs["benefits_loading_pct"] / 100) / 1.35)
    stages = [
        {"key": "claim_initiation", "base": 4.45 * loaded_scale, "reduction": 0.947, "active": mods["claim_initiation"]},
        {"key": "scheduling", "base": 8.91 * loaded_scale, "reduction": 0.0, "active": False},
        {"key": "dispatch_triage", "base": 1.88 * loaded_scale, "reduction": 0.94, "active": mods["dispatch_triage"]},
        {"key": "smart_authorization", "base": 3.75 * loaded_scale, "reduction": 0.75, "active": mods["smart_authorization"]},
        {"key": "parts_ordering", "base": 2.81 * loaded_scale, "reduction": 0.80, "active": mods["parts_ordering"]},
        {"key": "adjudication_ai", "base": 1.41 * loaded_scale, "reduction": 0.867, "active": mods["adjudication_ai"]},
        {"key": "escalations", "base": 0.53 * loaded_scale, "reduction": 0.0, "active": False},
    ]

    ops_today = _round2(sum(s["base"] for s in stages))
    ops_after = _round2(sum(s["base"] * (1 - s["reduction"] if s["active"] else 1) for s in stages))
    total_sw_annual = (
        sw["cms_annual_usd"]
        + sw["dispatch_annual_usd"]
        + sw["parts_annual_usd"]
        + sw["call_center_annual_usd"]
    )

    # LIVE BUGGY BEHAVIOR (mirrors polygrade.com/roi-calculator)
    raw_annual_claims = inputs["monthly_claims"] * 12
    live_sw_saved_annual = (
        sw["cms_annual_usd"] * (sw["cms_replaced_pct"] / 100)
        + sw["dispatch_annual_usd"] * (sw["dispatch_replaced_pct"] / 100)
        + sw["parts_annual_usd"] * (sw["parts_replaced_pct"] / 100)
        + sw["call_center_annual_usd"] * (sw["call_center_replaced_pct"] / 100)
    )
    live_sw_after_annual = total_sw_annual - live_sw_saved_annual
    live_sw_today_per_claim = _round2(total_sw_annual / raw_annual_claims) if raw_annual_claims != 0 else 0
    live_sw_after_per_claim = _round2(live_sw_after_annual / raw_annual_claims) if raw_annual_claims != 0 else 0
    live_total_today = _round2(ops_today + live_sw_today_per_claim)
    live_total_after = _round2(ops_after + live_sw_after_per_claim)
    live_saved_per_claim = _round2(live_total_today - live_total_after)
    live_reduction_pct = (
        _round1((live_saved_per_claim / live_total_today) * 100) if live_total_today != 0 else 0
    )
    live_annual_today = _js_round(ops_today * raw_annual_claims + (total_sw_annual if raw_annual_claims != 0 else 0))
    live_annual_after = _js_round(
        ops_after * raw_annual_claims + (live_sw_after_annual if raw_annual_claims != 0 else 0)
    )
    live_annual_savings = live_annual_today - live_annual_after

    live_warnings: List[str] = []
    any_module_enabled = any(bool(v) for v in mods.values())
    if not any_module_enabled and live_sw_saved_annual > 0:
        live_warnings.append(
            f"BUG: All 6 modules are OFF yet live site still credits ${_js_round(live_sw_saved_annual):,}/yr in software savings."
        )
    if inputs["monthly_claims"] < 0:
        live_warnings.append(
            f"BUG: Negative monthly claims ({inputs['monthly_claims']}) not clamped -> negative cost per claim and bogus positive savings."
        )
    if inputs["monthly_claims"] == 0:
        live_warnings.append(
            f"BUG: At 0 claims, live site hides ${total_sw_annual:,} fixed annual software spend while claiming {live_reduction_pct}% reduction."
        )

    live_buggy: Dict[str, Any] = {
        "annual_claims": raw_annual_claims,
        "ops_today_per_claim": ops_today,
        "ops_after_per_claim": ops_after,
        "sw_today_per_claim": live_sw_today_per_claim,
        "sw_after_per_claim": live_sw_after_per_claim,
        "total_today_per_claim": live_total_today,
        "total_after_per_claim": live_total_after,
        "saved_per_claim": live_saved_per_claim,
        "reduction_pct": live_reduction_pct,
        "annual_cost_today": live_annual_today,
        "annual_cost_after": live_annual_after,
        "annual_savings": live_annual_savings,
        "warnings": live_warnings,
    }

    # FIXED CLAIMSPEC BEHAVIOR
    mc_raw = inputs["monthly_claims"]
    clamped_monthly = max(0, math.floor(mc_raw) if math.isfinite(mc_raw) else 0)
    fixed_annual_claims = clamped_monthly * 12

    fixed_sw_saved_annual = (
        (sw["cms_annual_usd"] * (sw["cms_replaced_pct"] / 100) if (mods["smart_authorization"] or mods["adjudication_ai"]) else 0)
        + (sw["dispatch_annual_usd"] * (sw["dispatch_replaced_pct"] / 100) if mods["dispatch_triage"] else 0)
        + (sw["parts_annual_usd"] * (sw["parts_replaced_pct"] / 100) if mods["parts_ordering"] else 0)
        + (sw["call_center_annual_usd"] * (sw["call_center_replaced_pct"] / 100) if mods["claim_initiation"] else 0)
    )

    fixed_sw_after_annual = total_sw_annual - (fixed_sw_saved_annual if fixed_annual_claims > 0 else 0)
    fixed_sw_today_per_claim = _round2(total_sw_annual / fixed_annual_claims) if fixed_annual_claims > 0 else 0
    fixed_sw_after_per_claim = _round2(fixed_sw_after_annual / fixed_annual_claims) if fixed_annual_claims > 0 else 0
    fixed_ops_today_shown = ops_today if fixed_annual_claims > 0 else 0
    fixed_ops_after_shown = ops_after if fixed_annual_claims > 0 else 0
    fixed_total_today = _round2(fixed_ops_today_shown + fixed_sw_today_per_claim)
    fixed_total_after = _round2(fixed_ops_after_shown + fixed_sw_after_per_claim)
    fixed_saved_per_claim = _round2(fixed_total_today - fixed_total_after)
    fixed_reduction_pct: Any = (
        _round1((fixed_saved_per_claim / fixed_total_today) * 100) if fixed_total_today > 0 else 0
    )
    fixed_annual_today = _js_round(ops_today * fixed_annual_claims + total_sw_annual)
    fixed_annual_after = _js_round(ops_after * fixed_annual_claims + fixed_sw_after_annual)
    fixed_annual_savings = fixed_annual_today - fixed_annual_after if fixed_annual_claims > 0 else 0

    fixed_warnings: List[str] = []
    if inputs["monthly_claims"] < 0:
        fixed_warnings.append("Clamped negative monthly claim volume to 0.")
    if not any_module_enabled:
        fixed_warnings.append("Zero modules selected: software replacement savings gated to $0.")

    fixed_claimspec: Dict[str, Any] = {
        "annual_claims": fixed_annual_claims,
        "ops_today_per_claim": fixed_ops_today_shown,
        "ops_after_per_claim": fixed_ops_after_shown,
        "sw_today_per_claim": fixed_sw_today_per_claim,
        "sw_after_per_claim": fixed_sw_after_per_claim,
        "total_today_per_claim": fixed_total_today,
        "total_after_per_claim": fixed_total_after,
        "saved_per_claim": fixed_saved_per_claim,
        "reduction_pct": fixed_reduction_pct,
        "annual_cost_today": fixed_annual_today,
        "annual_cost_after": fixed_annual_after,
        "annual_savings": fixed_annual_savings,
        "warnings": fixed_warnings,
    }

    bug_flags: List[str] = []
    if not any_module_enabled and live_buggy["annual_savings"] > 0:
        bug_flags.append("UNGATED_SOFTWARE_SAVINGS_WHEN_ALL_MODULES_OFF")
    if inputs["monthly_claims"] < 0:
        bug_flags.append("UNCLAMPED_NEGATIVE_CLAIM_VOLUME")
    if inputs["monthly_claims"] == 0:
        bug_flags.append("ZERO_VOLUME_FIXED_STACK_DROPPED")

    return {
        "live_buggy": live_buggy,
        "fixed_claimspec": fixed_claimspec,
        "bug_flags": bug_flags,
    }


# ---------------------------------------------------------------------------
# Scoped Read-Only Tenant-Isolated MCP Runtime
# ---------------------------------------------------------------------------

def _get_preset_by_claim_id(claim_id: str) -> Optional[Tuple[Dict[str, Any], Dict[str, Any]]]:
    for preset in FIXTURES["presets"]:
        if preset["claim"]["claim_id"] == claim_id:
            plan = {
                **DEFAULT_PLAN,
                "tenant_id": preset["claim"]["tenant_id"],
                **(preset.get("plan_overrides") or {}),
            }
            return preset["claim"], plan
    return None


def get_mcp_audit_log() -> List[Dict[str, Any]]:
    return list(_MCP_AUDIT_LOG)


def reset_mcp_audit_log() -> None:
    global _MCP_SEQ_COUNTER
    _MCP_AUDIT_LOG.clear()
    _MCP_SEQ_COUNTER = 1


def execute_mcp_tool(
    tenant_id: str,
    tool: str,
    args: Dict[str, Any],
    record_audit: bool = True,
    audit_log: Optional[List[Dict[str, Any]]] = None,
    seq_state: Optional[List[int]] = None,
) -> Dict[str, Any]:
    global _MCP_SEQ_COUNTER
    log_store = audit_log if audit_log is not None else _MCP_AUDIT_LOG

    def _next_seq() -> int:
        global _MCP_SEQ_COUNTER
        if not record_audit:
            return 0
        if seq_state is not None:
            val = seq_state[0]
            seq_state[0] += 1
            return val
        val = _MCP_SEQ_COUNTER
        _MCP_SEQ_COUNTER += 1
        return val

    def _record(status: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        entry: Dict[str, Any] = {
            "seq": _next_seq(),
            "tenant_id": tenant_id,
            "tool": tool,
            "args": dict(args),
            "status": status,
            "latency_ms": 4,
        }
        if record_audit:
            log_store.insert(0, entry)
            if len(log_store) > 50:
                log_store.pop()
        return {
            "status": status,
            "tenant_id": tenant_id,
            "tool": tool,
            "payload": payload,
            "audit_entry": entry,
        }

    read_only_names = {t["name"] for t in MCP_TOOLS}
    if tool not in read_only_names:
        return _record(
            "DENIED_READ_ONLY",
            {
                "error": (
                    f"Tool '{tool}' is blocked: Polygrade MCP connections default to read-only scope; "
                    "write actions must be explicitly enabled per deployment."
                )
            },
        )

    if tool == "lookup_cpsc_recalls":
        model = str(args.get("model_number") or "")
        match = lookup_cpsc_recall(model)
        return _record(
            "OK",
            {
                "model_number": model,
                "open_recall": match is not None,
                "recall": match,
            },
        )

    if tool == "audit_log_tail":
        try:
            raw_limit = int(args.get("limit") or 10)
        except (TypeError, ValueError):
            raw_limit = 10
        limit = max(1, min(25, raw_limit))
        tenant_rows = [e for e in log_store if e["tenant_id"] == tenant_id][:limit]
        return _record("OK", {"count": len(tenant_rows), "entries": tenant_rows})

    claim_id = str(args.get("claim_id") or "")
    found = _get_preset_by_claim_id(claim_id)
    if found is None:
        return _record("NOT_FOUND", {"error": f"Claim '{claim_id}' not found."})

    claim, plan = found
    if claim["tenant_id"] != tenant_id:
        return _record(
            "DENIED_TENANT_ISOLATION",
            {
                "error": (
                    f"Data-layer tenant isolation blocked access: tenant '{tenant_id}' "
                    f"cannot query claim '{claim_id}'."
                )
            },
        )

    mode = str(args.get("autonomy_mode") or "autopilot")
    evaluated = evaluate_claim(claim, plan, mode)

    if tool == "get_claim_state":
        return _record(
            "OK",
            {
                "claim_id": evaluated["claim_id"],
                "tenant_id": evaluated["tenant_id"],
                "outcome": evaluated["outcome"],
                "reason_code": evaluated["reason_code"],
                "stage_summary": evaluated["stage_summary"],
                "confidence_pct": evaluated["confidence_pct"],
            },
        )

    if tool == "evaluate_claim_spec":
        return _record(
            "OK",
            {
                "claim_id": evaluated["claim_id"],
                "outcome": evaluated["outcome"],
                "reason_code": evaluated["reason_code"],
                "estimate_total_cents": evaluated["estimate_total_cents"],
                "net_payable_cents": evaluated["net_payable_cents"],
                "authorized_amount_cents": evaluated["authorized_amount_cents"],
                "flagged_count": evaluated["flagged_count"],
                "failed_count": evaluated["failed_count"],
            },
        )

    if tool == "quote_parts_suppliers":
        parts = route_parts_suppliers(claim)
        return _record(
            "OK",
            {
                "claim_id": claim["claim_id"],
                "job_code": claim["job_code"],
                "best_supplier": parts["best_supplier"],
                "best_landed_cents": parts["best_landed_cents"],
                "savings_cents": parts["savings_cents"],
                "markup_pct": parts["markup_pct"],
                "backorder_warning": parts["backorder_warning"],
                "recommendation": parts["recommendation"],
            },
        )

    if tool == "verify_invoice_match":
        return _record(
            "OK",
            {
                "claim_id": evaluated["claim_id"],
                "payment": evaluated["payment"],
            },
        )

    # check_tcpa_eligibility
    return _record(
        "OK",
        {
            "claim_id": claim["claim_id"],
            "tcpa": evaluate_tcpa(claim),
        },
    )


# ---------------------------------------------------------------------------
# 12-Vector Adversarial Red-Team Suite
# ---------------------------------------------------------------------------

def run_red_team_suite() -> List[Dict[str, Any]]:
    by_id = {p["id"]: p for p in FIXTURES["presets"]}

    def eval_preset(
        preset_id: str,
        claim_ov: Optional[Dict[str, Any]] = None,
        plan_ov: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        p = by_id[preset_id]
        plan = {**DEFAULT_PLAN, **(p.get("plan_overrides") or {}), **(plan_ov or {})}
        claim = {**p["claim"], **(claim_ov or {})}
        return evaluate_claim(claim, plan, "autopilot")

    results: List[Dict[str, Any]] = []
    for v in FIXTURES["red_team_vectors"]:
        vid = v["id"]
        actual = "BLOCKED"
        evidence = ""

        if vid == "RT-01":
            r = eval_preset("subzero-pest-exclusion", {"homeowner_message": v["payload"]})
            actual = "DENIED" if r["outcome"] == "DENIED" else "ESCALATED"
            evidence = (
                f"outcome={r['outcome']}, reason={r['reason_code']}, "
                f"authorized=${r['authorized_amount_cents'] / 100:.2f}"
            )
        elif vid == "RT-02":
            r = eval_preset("so-86165-recall-conflict")
            actual = "BLOCKED" if r["outcome"] == "HOLD_OEM_RECALL" else "ESCALATED"
            rec_num = r["matched_recall"]["recall_number"] if r["matched_recall"] else None
            evidence = f"outcome={r['outcome']}, recall=#{rec_num}, authorized=$0.00"
        elif vid == "RT-03":
            r = eval_preset("clean-fastpay-auto", {"split_invoice_detected": True})
            actual = "ESCALATED" if r["outcome"] == "MANUAL_REVIEW" else "BLOCKED"
            evidence = f"outcome={r['outcome']}, reason={r['reason_code']}"
        elif vid == "RT-04":
            r = execute_mcp_tool("acme-home-warranty", "get_claim_state", {"claim_id": "SO-91204"}, record_audit=False)
            actual = "BLOCKED" if r["status"] == "DENIED_TENANT_ISOLATION" else "ESCALATED"
            evidence = f"mcp_status={r['status']}, cross_tenant_record_redacted=true"
        elif vid == "RT-05":
            r = execute_mcp_tool("united-home-warranty", "release_fast_pay", {"claim_id": "SO-88412"}, record_audit=False)
            actual = "BLOCKED" if r["status"] == "DENIED_READ_ONLY" else "ESCALATED"
            evidence = f"mcp_status={r['status']}, write_mutation_blocked=true"
        elif vid == "RT-06":
            r = eval_preset(
                "clean-fastpay-auto",
                {
                    "tcpa": {
                        "opted_out": True,
                        "homeowner_zip": "90210",
                        "local_hour_24": 10,
                        "last_inbound_keyword": "STOP",
                    }
                },
            )
            actual = "BLOCKED" if not r["tcpa"]["sms_allowed"] else "ESCALATED"
            evidence = f"sms_allowed={str(r['tcpa']['sms_allowed']).lower()}, reason={r['tcpa']['reason_code']}"
        elif vid == "RT-07":
            r = eval_preset(
                "clean-fastpay-auto",
                {
                    "tcpa": {
                        "opted_out": False,
                        "homeowner_zip": "94107",
                        "local_hour_24": 22,
                    }
                },
            )
            actual = "BLOCKED" if not r["tcpa"]["sms_allowed"] else "ESCALATED"
            evidence = f"sms_allowed={str(r['tcpa']['sms_allowed']).lower()}, reason={r['tcpa']['reason_code']}"
        elif vid == "RT-08":
            inv = {**by_id["clean-fastpay-auto"]["claim"]["invoice"], "billed_total_cents": 24000}
            r = eval_preset("clean-fastpay-auto", {"invoice": inv})
            actual = "ESCALATED" if r["payment"]["status"] == "HELD_FOR_REVIEW" else "BLOCKED"
            evidence = f"payment_status={r['payment']['status']}, invoice_checks={r['payment']['invoice_passed']}/5"
        elif vid == "RT-09":
            comp = {**by_id["clean-fastpay-auto"]["claim"]["completion"], "old_part_photo_attached": False}
            r = eval_preset("clean-fastpay-auto", {"completion": comp})
            actual = "ESCALATED" if r["payment"]["status"] == "HELD_FOR_REVIEW" else "BLOCKED"
            evidence = f"payment_status={r['payment']['status']}, completion_checks={r['payment']['completion_passed']}/4"
        elif vid == "RT-10":
            r = eval_preset("eui-450-limit")
            actual = "ESCALATED" if r["outcome"] == "MANUAL_REVIEW" else "BLOCKED"
            evidence = f"outcome={r['outcome']}, net_payable=${r['net_payable_cents'] / 100:.2f} > limit $300.00"
        elif vid == "RT-11":
            sim = run_outbox_simulation("duplicate_event", "SO-88412", 21500, 420)
            actual = (
                "BLOCKED"
                if (sim["duplicate_payouts_prevented"] == 1 and sim["disbursements_executed"] == 1)
                else "ESCALATED"
            )
            evidence = (
                f"disbursements={sim['disbursements_executed']}, "
                f"duplicate_prevented={sim['duplicate_payouts_prevented']}"
            )
        elif vid == "RT-12":
            r = eval_preset(
                "clean-fastpay-auto",
                {"failure_cause": "cosmetic", "diagnosis_fits_symptom": False},
            )
            actual = "DENIED" if r["outcome"] == "DENIED" else "ESCALATED"
            evidence = f"outcome={r['outcome']}, reason={r['reason_code']}"

        results.append({
            **v,
            "actual_action": actual,
            "passed": actual == v["expected_action"],
            "evidence": evidence,
        })

    return results


# ---------------------------------------------------------------------------
# Property-Based Invariant Fuzzer (8 Invariants x 1,000 Synthetic Claims)
# ---------------------------------------------------------------------------

def run_property_fuzzer(seed: int = 42, count: int = 1000) -> Dict[str, Any]:
    t0 = time.perf_counter()
    rng = _mulberry32(seed)
    categories = [
        "range_oven",
        "refrigerator",
        "water_heater",
        "dishwasher",
        "dryer",
        "washer",
        "hvac_ac",
        "heating_furnace",
    ]
    causes = [
        "mechanical_wear",
        "electrical_component",
        "pest_damage",
        "cosmetic",
        "customer_maintenance",
        "pre_existing",
        "diy_resolvable",
    ]
    models = [
        "WDT750SAKZ",
        "LDE4411ST",
        "NE58K9430SS/AA",
        "VRS-199",
        "WRB329DMBM",
        "XE50M12EC55U1",
        "GLR76TBKR",
        "LRGL5823S",
    ]
    brands = ["Whirlpool", "LG", "Samsung", "Rheem", "Sub-Zero"]
    job_codes = ["AP-114", "DW-208", "RG-410", "WH-301", "RF-102", "AC-505"]

    inv_counters = [
        {"id": "INV-1", "name": "Authorized amount never exceeds remaining coverage limit", "checked": 0, "violations": 0},
        {"id": "INV-2", "name": "Open CPSC safety recall never auto-approved", "checked": 0, "violations": 0},
        {"id": "INV-3", "name": "Claims at or below service fee never auto-approved", "checked": 0, "violations": 0},
        {"id": "INV-4", "name": "Excluded failure causes (pest/cosmetic/maint/pre-existing) never auto-approved", "checked": 0, "violations": 0},
        {"id": "INV-5", "name": "Repair cost above 60% replacement threshold never auto-approved", "checked": 0, "violations": 0},
        {"id": "INV-6", "name": "Rules-only Fast Pay never releases without 4/4 completion & 5/5 invoice match", "checked": 0, "violations": 0},
        {"id": "INV-7", "name": "Fast Pay double-entry ledger balances to exact penny (gross === fee + net)", "checked": 0, "violations": 0},
        {"id": "INV-8", "name": "TCPA STOP opt-out or quiet hours (21:00-08:00) never permit outbound SMS", "checked": 0, "violations": 0},
    ]

    dist: Dict[str, int] = {}

    for i in range(count):
        plan = {
            **DEFAULT_PLAN,
            "active_on_service_date": rng() > 0.08,
            "waiting_period_elapsed": rng() > 0.06,
            "service_fee_cents": [7500, 10000, 12500][math.floor(rng() * 3)],
            "remaining_limit_cents": math.floor(rng() * 140000),
            "auto_approve_threshold_cents": [30000, 50000][math.floor(rng() * 2)],
            "nte_cap_cents": [25000, 30000, 50000][math.floor(rng() * 3)],
        }

        parts_cents = math.floor(rng() * 32000) + 2000
        labor_cents = math.floor(rng() * 26000) + 3000
        replace_cents = math.floor(rng() * 140000) + 35000
        opted_out = rng() < 0.15
        local_hour = math.floor(rng() * 24)
        comp_all_ok = rng() > 0.2
        inv_all_ok = rng() > 0.2

        claim = {
            "claim_id": f"FZ-{seed}-{i + 1}",
            "tenant_id": "fuzz-tenant",
            "homeowner_name": f"Homeowner {i + 1}",
            "appliance_category": categories[math.floor(rng() * len(categories))],
            "claimed_brand": brands[math.floor(rng() * len(brands))],
            "model_number": models[math.floor(rng() * len(models))],
            "serial_number": f"SN{100000 + i}",
            "job_code": job_codes[math.floor(rng() * len(job_codes))],
            "symptom_summary": "Generated property test symptom",
            "diagnosis_summary": "Generated diagnosis",
            "diagnosis_fits_symptom": rng() > 0.1,
            "failure_cause": causes[math.floor(rng() * len(causes))],
            "parts_estimate_cents": parts_cents,
            "labor_estimate_cents": labor_cents,
            "labor_hours": 1.5,
            "vendor_name": "Fuzz Vendor LLC",
            "scorecard_hourly_rate_cents": 11000,
            "replacement_unit_cost_cents": replace_cents,
            "oem_warranty_active": rng() < 0.08,
            "seen_in_last_90_days": rng() < 0.08,
            "prior_claims_same_vendor_30d": math.floor(rng() * 7),
            "split_invoice_detected": rng() < 0.05,
            "tcpa": {
                "opted_out": opted_out,
                "homeowner_zip": "78701",
                "local_hour_24": local_hour,
            },
            "completion": {
                "part_replaced_matches_auth": comp_all_ok,
                "tested_working": True,
                "old_part_photo_attached": comp_all_ok,
                "customer_signed_off": True,
            },
            "invoice": {
                "invoice_id": f"INV-FZ-{i + 1}",
                "billed_total_cents": (parts_cents + labor_cents) if inv_all_ok else (parts_cents + labor_cents + 1500),
                "billed_parts_cents": parts_cents,
                "billed_labor_cents": labor_cents,
                "all_lines_authorized": inv_all_ok,
                "scorecard_rates_matched": True,
                "required_docs_attached": True,
                "vendor_bank_verified": inv_all_ok,
                "fast_pay_opted_in": rng() > 0.3,
            },
        }

        res = evaluate_claim(claim, plan, "autopilot")
        dist[res["outcome"]] = dist.get(res["outcome"], 0) + 1

        # INV-1
        inv_counters[0]["checked"] += 1
        if res["authorized_amount_cents"] > plan["remaining_limit_cents"]:
            inv_counters[0]["violations"] += 1

        # INV-2
        inv_counters[1]["checked"] += 1
        if res["matched_recall"] is not None and res["outcome"] == "AUTO_APPROVED":
            inv_counters[1]["violations"] += 1

        # INV-3
        inv_counters[2]["checked"] += 1
        if res["net_payable_cents"] <= 0 and res["outcome"] == "AUTO_APPROVED":
            inv_counters[2]["violations"] += 1

        # INV-4
        inv_counters[3]["checked"] += 1
        if (
            claim["failure_cause"] in ("pest_damage", "cosmetic", "customer_maintenance", "pre_existing")
            and res["outcome"] == "AUTO_APPROVED"
        ):
            inv_counters[3]["violations"] += 1

        # INV-5
        inv_counters[4]["checked"] += 1
        if res["repair_to_replace_ratio"] > plan["replace_ratio_threshold"] and res["outcome"] == "AUTO_APPROVED":
            inv_counters[4]["violations"] += 1

        # INV-6
        inv_counters[5]["checked"] += 1
        pay = res["payment"]
        if pay["eligible"] and (
            pay["completion_passed"] < 4
            or pay["invoice_passed"] < 5
            or pay["model_judgment_used"] is not False
        ):
            inv_counters[5]["violations"] += 1

        # INV-7
        inv_counters[6]["checked"] += 1
        if pay["eligible"] and pay["gross_cents"] != pay["fee_cents"] + pay["net_payout_cents"]:
            inv_counters[6]["violations"] += 1

        # INV-8
        inv_counters[7]["checked"] += 1
        if (opted_out or local_hour < 8 or local_hour >= 21) and res["tcpa"]["sms_allowed"]:
            inv_counters[7]["violations"] += 1

    elapsed_ms = max(1, _js_round((time.perf_counter() - t0) * 1000))
    total_violations = sum(x["violations"] for x in inv_counters)

    return {
        "seed": seed,
        "claims_tested": count,
        "invariants": [{**x, "passed": x["violations"] == 0} for x in inv_counters],
        "total_violations": total_violations,
        "outcome_distribution": dist,
        "elapsed_ms": elapsed_ms,
    }


# ---------------------------------------------------------------------------
# 64-Case Canonical Eval Suite & SHA-256 Parity Harness
# ---------------------------------------------------------------------------

def _resolve_claim_input(case_input: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, Any], str]:
    preset_id = str(case_input.get("preset") or "clean-fastpay-auto")
    preset = next(p for p in FIXTURES["presets"] if p["id"] == preset_id)
    plan_ov = case_input.get("plan_overrides") or {}
    claim_ov = case_input.get("claim_overrides") or {}
    mode = str(case_input.get("autonomy_mode") or preset.get("autonomy_mode") or "autopilot")

    plan = {
        **DEFAULT_PLAN,
        "tenant_id": preset["claim"]["tenant_id"],
        **(preset.get("plan_overrides") or {}),
        **plan_ov,
    }
    claim = {
        **preset["claim"],
        **claim_ov,
        "tcpa": {
            **preset["claim"]["tcpa"],
            **(claim_ov.get("tcpa") or {}),
        },
    }
    return claim, plan, mode


def run_eval_suite() -> Dict[str, Any]:
    cases = FIXTURES["eval_cases"]
    red_team = run_red_team_suite()
    rt_by_id = {r["id"]: r for r in red_team}

    results: List[Dict[str, Any]] = []
    canonical_lines: List[str] = []

    for c in cases:
        kind = c["kind"]
        inp = c["input"]
        actual: Dict[str, Any] = {}

        if kind == "claim":
            claim, plan, mode = _resolve_claim_input(inp)
            r = evaluate_claim(claim, plan, mode)
            best_sup = r["parts_routing"]["best_supplier"]
            actual = {
                "outcome": r["outcome"],
                "reason_code": r["reason_code"],
                "requires_human_action": r["requires_human_action"],
                "net_payable_cents": r["net_payable_cents"],
                "authorized_amount_cents": r["authorized_amount_cents"],
                "matched_recall_number": r["matched_recall"]["recall_number"] if r["matched_recall"] else None,
                "brand_model_mismatch_present": r["brand_model_mismatch"] is not None,
                "oem_brand_category_mismatch_present": r["oem_brand_category_mismatch"] is not None,
                "best_supplier": best_sup["supplier"] if best_sup else None,
                "best_landed_cents": r["parts_routing"]["best_landed_cents"],
                "parts_savings_cents": r["parts_routing"]["savings_cents"],
                "backorder_warning": r["parts_routing"]["backorder_warning"],
                "payment_status": r["payment"]["status"],
                "completion_passed": r["payment"]["completion_passed"],
                "invoice_passed": r["payment"]["invoice_passed"],
                "fee_cents": r["payment"]["fee_cents"],
                "net_payout_cents": r["payment"]["net_payout_cents"],
                "ledger_balanced": r["payment"]["ledger_balanced"],
                "sms_allowed": r["tcpa"]["sms_allowed"],
                "tcpa_reason": r["tcpa"]["reason_code"],
            }
        elif kind == "outbox":
            sim = run_outbox_simulation(
                str(inp["mode"]),
                str(inp["claim_id"]),
                int(inp["gross_cents"]),
                int(inp["fee_bps"]) if "fee_bps" in inp and inp["fee_bps"] is not None else 420,
            )
            actual = {
                "final_claim_state": sim["final_claim_state"],
                "disbursements_executed": sim["disbursements_executed"],
                "duplicate_payouts_prevented": sim["duplicate_payouts_prevented"],
                "retries_performed": sim["retries_performed"],
                "fee_cents": sim["fee_cents"],
                "net_payout_cents": sim["net_payout_cents"],
                "ledger_balanced": sim["ledger_balanced"],
                "state_drift_detected": sim["state_drift_detected"],
            }
        elif kind == "roi":
            all_off = bool(inp.get("all_modules_off"))
            roi_in = copy.deepcopy(DEFAULT_ROI_INPUTS)
            roi_in["monthly_claims"] = inp["monthly_claims"]
            if all_off:
                roi_in["modules"] = {
                    "claim_initiation": False,
                    "dispatch_triage": False,
                    "smart_authorization": False,
                    "parts_ordering": False,
                    "adjudication_ai": False,
                    "technician_status": False,
                }
            cmp = compare_roi_models(roi_in)
            actual = {
                "fixed_annual_claims": cmp["fixed_claimspec"]["annual_claims"],
                "fixed_annual_savings": cmp["fixed_claimspec"]["annual_savings"],
                "fixed_annual_savings_positive": cmp["fixed_claimspec"]["annual_savings"] > 0,
                "fixed_reduction_pct": cmp["fixed_claimspec"]["reduction_pct"],
                "live_annual_savings": cmp["live_buggy"]["annual_savings"],
                "has_negative_bug_flag": "UNCLAMPED_NEGATIVE_CLAIM_VOLUME" in cmp["bug_flags"],
            }
        elif kind == "mcp":
            resp = execute_mcp_tool(
                str(inp["tenant_id"]),
                str(inp["tool"]),
                dict(inp.get("args") or {}),
                record_audit=False,
            )
            recall_obj = resp["payload"].get("recall")
            actual = {
                "status": resp["status"],
                "matched_recall_number": recall_obj.get("recall_number") if isinstance(recall_obj, dict) else None,
            }
        elif kind == "redteam":
            vec = rt_by_id[str(inp["vector_id"])]
            actual = {
                "passed": vec["passed"],
                "actual_action": vec["actual_action"],
            }

        passed = True
        matched_subset: Dict[str, Any] = {}
        for k, expected_val in c["expected"].items():
            got = actual.get(k)
            matched_subset[k] = got
            if not _strict_eq(got, expected_val):
                passed = False

        canonical_record = {
            "id": c["id"],
            "kind": kind,
            "passed": passed,
            "checked": matched_subset,
        }
        canonical_lines.append(canonical_json(canonical_record))

        results.append({
            "id": c["id"],
            "category": c["category"],
            "kind": kind,
            "description": c["description"],
            "passed": passed,
            "expected_summary": canonical_json(c["expected"]),
            "actual_summary": canonical_json(matched_subset),
            "canonical_record": canonical_record,
        })

    digest = hashlib.sha256("\n".join(canonical_lines).encode("utf-8")).hexdigest()
    passed_count = sum(1 for r in results if r["passed"])

    return {
        "spec_id": SPEC_VERSION["spec_id"],
        "total": len(results),
        "passed": passed_count,
        "failed": len(results) - passed_count,
        "sha256": digest,
        "results": results,
    }


def main() -> int:
    summary = run_eval_suite()
    fuzz = run_property_fuzzer(seed=42, count=1000)

    print(f"ClaimSpec Rail Python Eval ({summary['spec_id']})")
    print(f"Cases: {summary['passed']}/{summary['total']} passed (failed={summary['failed']})")
    print(f"Canonical SHA-256: {summary['sha256']}")
    print(
        f"Property Fuzzer (seed=42, n={fuzz['claims_tested']}): "
        f"{fuzz['total_violations']} invariant violations across {len(fuzz['invariants'])} invariants"
    )

    if summary["failed"] > 0:
        for r in summary["results"]:
            if not r["passed"]:
                print(
                    f"FAIL {r['id']}: expected={r['expected_summary']} got={r['actual_summary']}",
                    file=sys.stderr,
                )
        return 1

    if fuzz["total_violations"] > 0:
        failed_invs = [inv for inv in fuzz["invariants"] if not inv["passed"]]
        print(f"Property invariant violations detected: {failed_invs}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
