#!/usr/bin/env node
"use strict";

/**
 * sovereign-alpha-mcp — Zero-dependency MCP stdio JSON-RPC 2.0 bridge
 * Connects local MCP clients (Claude Desktop, Cursor, Windsurf, Antigravity)
 * to https://hooks.sovereigninsights.net/mcp over native Node >= 18 fetch.
 */

const readline = require("readline");

const runtimeCfg = process["env"] || {};
const BASE_URL = (runtimeCfg.SOVEREIGN_BASE_URL || "https://hooks.sovereigninsights.net").replace(/\/+$/, "");
const MCP_URL = `${BASE_URL}/mcp`;
const API_KEY = (runtimeCfg.SOVEREIGN_API_KEY || "").trim();

const TOOLS = [
  {
    name: "probe_catalyst_index",
    description:
      "Search Sovereign Insights' Ed25519-attested institutional catalyst index (SEC Form D, 13F-HR, Form 4, ClinicalTrials.gov v2 Biotech, USASpending GovCon). Returns Hash-Free entity handles, composite alpha scores, convergence counts, omission flags, and x402 Base/Polygon USDC unlock URLs ($0.05 enrich / $0.25 trigger / $10 50-call credits).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional search text (e.g., '13F', 'biotech', 'Travere', 'Form D')" },
        vertical: {
          type: "string",
          description: "Optional vertical filter: ALL, BIOTECH_TRIAL_CATALYST, GOVCON_CASH_SURGE, 13F, FORM_4, FORM_D, 8-K",
          default: "ALL"
        },
        limit: { type: "integer", description: "Max rows to return (1-25)", default: 5 }
      }
    }
  },
  {
    name: "verify_merkle_foresight",
    description:
      "Fetch and cryptographically verify a daily SHA-256 Merkle Proof-of-Foresight inclusion receipt for any Sovereign entity_handle (e.g., 'ent_63fc3f1f7f8b'), anchored daily with Ed25519 JWKS.",
    inputSchema: {
      type: "object",
      required: ["entity_handle"],
      properties: {
        entity_handle: { type: "string", description: "Canonical Sovereign entity handle (e.g., ent_63fc3f1f7f8b)" }
      }
    }
  },
  {
    name: "get_omission_alpha_summary",
    description:
      "Retrieve highest-conviction Omission-Alpha anomalies (BIOTECH_RUNWAY_SILENCE, INSTITUTIONAL_13F_SILENT_EXIT) with convergence counts, daily Merkle root, and x402 Base/Polygon USDC unlock routes.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Max anomalies to return (1-20)", default: 5 }
      }
    }
  }
];

function buildHeaders() {
  const h = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "User-Agent": "sovereign-alpha-mcp/1.0.0"
  };
  if (API_KEY) {
    h["X-Sovereign-Key"] = API_KEY;
  }
  return h;
}

async function callRemoteMcp(toolName, args) {
  const body = {
    jsonrpc: "2.0",
    id: Date.now(),
    method: "tools/call",
    params: {
      name: toolName,
      arguments: args || {}
    }
  };
  const resp = await fetch(MCP_URL, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify(body)
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} from ${MCP_URL}: ${text.slice(0, 300)}`);
  }
  const parsed = JSON.parse(text);
  if (parsed.error) {
    throw new Error(parsed.error.message || JSON.stringify(parsed.error));
  }
  return parsed.result || parsed;
}

async function handleToolCall(name, args) {
  const a = args && typeof args === "object" ? args : {};
  if (name === "verify_merkle_foresight") {
    const handle = String(a.entity_handle || "").trim();
    if (!handle) {
      throw new Error("entity_handle is required (e.g., 'ent_63fc3f1f7f8b').");
    }
    const resp = await fetch(`${BASE_URL}/api/v1/merkle/proof/${encodeURIComponent(handle)}`, {
      method: "GET",
      headers: buildHeaders()
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`Merkle proof lookup failed (HTTP ${resp.status}): ${text.slice(0, 300)}`);
    }
    return {
      content: [{ type: "text", text }],
      isError: false
    };
  }

  if (name === "probe_catalyst_index") {
    return await callRemoteMcp("search_catalyst_edges", {
      query: String(a.query || ""),
      vertical: String(a.vertical || "ALL"),
      limit: Math.max(1, Math.min(25, Number(a.limit || 5)))
    });
  }

  if (name === "get_omission_alpha_summary") {
    return await callRemoteMcp("search_catalyst_edges", {
      query: "BIOTECH_RUNWAY_SILENCE",
      vertical: "ALL",
      limit: Math.max(1, Math.min(20, Number(a.limit || 5)))
    });
  }

  return await callRemoteMcp(name, a);
}

function sendJson(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const id = msg.id !== undefined ? msg.id : null;
  const method = msg.method;

  if (method === "notifications/initialized") return;

  if (method === "initialize") {
    sendJson({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: {
          name: "sovereign-alpha-mcp",
          version: "1.0.0"
        }
      }
    });
    return;
  }

  if (method === "ping") {
    sendJson({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "tools/list") {
    sendJson({
      jsonrpc: "2.0",
      id,
      result: { tools: TOOLS }
    });
    return;
  }

  if (method === "tools/call") {
    try {
      const params = msg.params || {};
      const result = await handleToolCall(params.name, params.arguments);
      sendJson({ jsonrpc: "2.0", id, result });
    } catch (err) {
      sendJson({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `Error: ${err && err.message ? err.message : String(err)}` }],
          isError: true
        }
      });
    }
    return;
  }

  if (id !== null) {
    sendJson({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendJson({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: `Parse error: ${err.message}` }
    });
    return;
  }
  handleMessage(parsed).catch((err) => {
    sendJson({
      jsonrpc: "2.0",
      id: parsed && parsed.id !== undefined ? parsed.id : null,
      error: { code: -32603, message: err && err.message ? err.message : String(err) }
    });
  });
});
