#!/usr/bin/env python3
"""
ClaimSpec Rail — Zero-Dependency Runnable Stdio JSON-RPC 2.0 MCP Server.

Exposes all 7 read-only, tenant-isolated Polygrade ClaimSpec MCP tools over
newline-delimited JSON-RPC 2.0 on stdin/stdout:
  - get_claim_state
  - evaluate_claim_spec
  - lookup_cpsc_recalls
  - quote_parts_suppliers
  - verify_invoice_match
  - check_tcpa_eligibility
  - audit_log_tail

Enforces strict data-layer tenant isolation (DENIED_TENANT_ISOLATION) and
default read-only scope (DENIED_READ_ONLY for any write/unknown tool), with
a tenant-scoped in-memory audit trail.

Standard library only (zero external dependencies).
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, TextIO

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from claimspec_eval import SPEC_VERSION, execute_mcp_tool  # noqa: E402

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "claimspec-rail-mcp"
SERVER_VERSION = "1.0.0"

MCP_TOOL_SCHEMAS: List[Dict[str, Any]] = [
    {
        "name": "get_claim_state",
        "description": "Read a claim record, stage summary, and 12-rule authorization status scoped to tenant_id.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Caller carrier tenant identifier."},
                "claim_id": {"type": "string", "description": "Service order / claim identifier (e.g., SO-88412)."},
                "autonomy_mode": {
                    "type": "string",
                    "enum": ["advisor", "copilot", "autopilot"],
                    "default": "autopilot",
                },
            },
            "required": ["tenant_id", "claim_id"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "evaluate_claim_spec",
        "description": "Run the deterministic ClaimSpec executable specification against a claim inside tenant_id.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Caller carrier tenant identifier."},
                "claim_id": {"type": "string", "description": "Service order / claim identifier (e.g., SO-90450)."},
                "autonomy_mode": {
                    "type": "string",
                    "enum": ["advisor", "copilot", "autopilot"],
                    "default": "autopilot",
                },
            },
            "required": ["tenant_id", "claim_id"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "lookup_cpsc_recalls",
        "description": "Check an appliance model number against active CPSC safety recalls.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Caller carrier tenant identifier."},
                "model_number": {"type": "string", "description": "Appliance model number (e.g., VRS-199)."},
            },
            "required": ["model_number"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "quote_parts_suppliers",
        "description": "Compare OEM-verified distributor pricing and lead times across connected suppliers.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Caller carrier tenant identifier."},
                "claim_id": {"type": "string", "description": "Service order / claim identifier (e.g., SO-86165)."},
            },
            "required": ["tenant_id", "claim_id"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "verify_invoice_match",
        "description": "Inspect rules-only 4-of-4 completion and 5-of-5 invoice match checks (zero model judgment).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Caller carrier tenant identifier."},
                "claim_id": {"type": "string", "description": "Service order / claim identifier (e.g., SO-88412)."},
            },
            "required": ["tenant_id", "claim_id"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "check_tcpa_eligibility",
        "description": "Verify homeowner STOP opt-out status and ZIP-code quiet hours before outbound SMS.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Caller carrier tenant identifier."},
                "claim_id": {"type": "string", "description": "Service order / claim identifier (e.g., SO-88412)."},
            },
            "required": ["tenant_id", "claim_id"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "audit_log_tail",
        "description": "Return recent tenant-scoped MCP audit trail entries.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Caller carrier tenant identifier."},
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 25,
                    "default": 10,
                    "description": "Maximum number of tenant audit entries to return.",
                },
            },
            "required": ["tenant_id"],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
]


class ClaimSpecMcpServer:
    """Stateful stdio JSON-RPC 2.0 MCP server with isolated in-memory audit log."""

    def __init__(self, default_tenant_id: str = "") -> None:
        self.default_tenant_id = default_tenant_id
        self.audit_log: List[Dict[str, Any]] = []
        self._seq_state: List[int] = [1]
        self.initialized: bool = False

    def _ok(self, req_id: Any, result: Dict[str, Any]) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    def _error(self, req_id: Any, code: int, message: str, data: Any = None) -> Dict[str, Any]:
        err: Dict[str, Any] = {"code": code, "message": message}
        if data is not None:
            err["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": err}

    def handle_request(self, msg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not isinstance(msg, dict):
            return self._error(None, -32600, "Invalid Request: expected JSON object.")

        method = msg.get("method")
        req_id = msg.get("id")
        is_notification = "id" not in msg
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

        if not isinstance(method, str):
            if is_notification:
                return None
            return self._error(req_id, -32600, "Invalid Request: missing method.")

        # Notifications produce no response per JSON-RPC 2.0
        if method == "notifications/initialized":
            self.initialized = True
            return None
        if method.startswith("notifications/"):
            return None

        if method == "initialize":
            client_proto = params.get("protocolVersion")
            negotiated_version = client_proto if isinstance(client_proto, str) and client_proto else PROTOCOL_VERSION
            return self._ok(
                req_id,
                {
                    "protocolVersion": negotiated_version,
                    "capabilities": {
                        "tools": {"listChanged": False},
                    },
                    "serverInfo": {
                        "name": SERVER_NAME,
                        "version": SERVER_VERSION,
                        "spec_id": SPEC_VERSION["spec_id"],
                    },
                    "instructions": (
                        "ClaimSpec Rail MCP server: all 7 tools are strictly read-only and "
                        "enforce data-layer tenant_id isolation with immutable audit logging."
                    ),
                },
            )

        if method == "ping":
            return self._ok(req_id, {})

        if method == "tools/list":
            return self._ok(req_id, {"tools": MCP_TOOL_SCHEMAS})

        if method == "tools/call":
            tool_name = params.get("name")
            if not isinstance(tool_name, str) or not tool_name:
                return self._error(req_id, -32602, "Invalid params: 'name' must be a non-empty string.")

            raw_args = params.get("arguments")
            if raw_args is None:
                raw_args = {}
            if not isinstance(raw_args, dict):
                return self._error(req_id, -32602, "Invalid params: 'arguments' must be an object.")

            meta = params.get("_meta") if isinstance(params.get("_meta"), dict) else {}
            tenant_id = str(
                raw_args.get("tenant_id")
                or params.get("tenant_id")
                or meta.get("tenant_id")
                or self.default_tenant_id
                or ""
            )

            tool_args = {k: v for k, v in raw_args.items() if k != "tenant_id"}
            resp = execute_mcp_tool(
                tenant_id=tenant_id,
                tool=tool_name,
                args=tool_args,
                record_audit=True,
                audit_log=self.audit_log,
                seq_state=self._seq_state,
            )

            return self._ok(
                req_id,
                {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(resp, sort_keys=True, separators=(",", ":")),
                        }
                    ],
                    "structuredContent": resp,
                    "isError": resp["status"] != "OK",
                },
            )

        if is_notification:
            return None
        return self._error(req_id, -32601, f"Method not found: {method}")

    def serve_stdio(
        self,
        stdin: Optional[TextIO] = None,
        stdout: Optional[TextIO] = None,
    ) -> None:
        in_stream = stdin if stdin is not None else sys.stdin
        out_stream = stdout if stdout is not None else sys.stdout

        for raw_line in in_stream:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError as exc:
                response: Optional[Dict[str, Any]] = self._error(
                    None,
                    -32700,
                    f"Parse error: {exc.msg}",
                )
            else:
                response = self.handle_request(msg)

            if response is not None:
                out_stream.write(json.dumps(response, separators=(",", ":")) + "\n")
                out_stream.flush()


def main() -> int:
    default_tenant = os.environ.get("CLAIMSPEC_TENANT_ID", "")
    server = ClaimSpecMcpServer(default_tenant_id=default_tenant)
    server.serve_stdio()
    return 0


if __name__ == "__main__":
    sys.exit(main())
