// @ts-nocheck
"use strict";
// Read-only structure inspection of the gateway-key APIs the plugin uses. Secrets are redacted.
const fs = require("node:fs");
const path = require("node:path");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "magpie-gateway.local.json"), "utf8"));
const BASE = config.origin.replace(/\/$/, "");
const HEADERS = { Authorization: "Bearer " + config.gatewayKey };

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (/authorization|token|secret|password|key|headers|env|cookie/i.test(key)) {
      out[key] = "<redacted>";
    } else if (typeof item === "object" && item !== null) {
      out[key] = redact(item);
    } else if (typeof item === "string" && item.length > 300) {
      out[key] = item.slice(0, 300) + "…";
    } else {
      out[key] = item;
    }
  }
  return out;
}

function shape(value, depth = 0) {
  if (Array.isArray(value)) {
    return { type: "array", length: value.length, sample: value.length && depth < 2 ? shape(value[0], depth + 1) : undefined };
  }
  if (value && typeof value === "object") {
    return { type: "object", keys: Object.keys(value) };
  }
  return { type: typeof value };
}

async function getJson(pathname) {
  const res = await fetch(BASE + pathname, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
  return res.json();
}

(async () => {
  for (const pathname of ["/v1/magpie/admin/library/skills", "/v1/magpie/admin/library/instructions", "/v1/magpie/usage/requests?period=today&limit=1"]) {
    const json = await getJson(pathname);
    console.log(`\n=== ${pathname} ===`);
    console.log("keys:", Object.keys(json));
    for (const [key, value] of Object.entries(json)) {
      console.log(`- ${key}:`, JSON.stringify(shape(value)));
      if (Array.isArray(value) && value.length) {
        console.log(`  first item:`, JSON.stringify(redact(value[0]), null, 2).slice(0, 1200));
      }
    }
  }
  const memory = await fetch(BASE + "/mcp/magpie/memory", {
    method: "POST",
    headers: { ...HEADERS, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    signal: AbortSignal.timeout(15000)
  });
  const memoryJson = await memory.json();
  console.log("\n=== /mcp/magpie/memory tools/list ===");
  console.log((memoryJson.result && memoryJson.result.tools || []).map((tool) => tool.name).join(", "));
})().catch((error) => { console.error(error.name, error.message); process.exitCode = 1; });
