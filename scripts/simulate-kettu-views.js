// @ts-nocheck
"use strict";
// Exercises the real Kettu binding in sh.kettu/main.js against the real gateway, read-only.
// A stand-in `kettu` global answers settings, secrets, network.fetch and status.set the way
// Kettu's sandbox does, so the listeners registered with kettu.on are the ones under test.
const fs = require("node:fs");
const path = require("node:path");

const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "magpie-gateway.local.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugins", "magpie-gateway", "plugin.json"), "utf8"));
const ext = manifest.extensions["sh.kettu"];

const listeners = new Map();
const calls = [];
const statuses = [];
globalThis.kettu = {
  on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); return () => listeners.get(name).delete(listener); },
  async call(name, ...args) {
    calls.push({ name, args });
    if (name === "settings.get") return args[0] === "origin" ? config.origin : args[0] === "quotaDisplayMode" ? "remaining" : null;
    if (name === "settings.secret") return args[0] === "credential" ? config.gatewayKey : null;
    if (name === "status.set") { statuses.push(args[0]); return null; }
    if (name === "network.fetch") {
      const [url, init] = args;
      const response = await fetch(url, { method: init.method || "GET", headers: init.headers || {}, body: init.body, redirect: "manual", signal: AbortSignal.timeout(init.timeoutMs || 20000) });
      const headers = {};
      for (const [key, value] of response.headers.entries()) headers[key] = value;
      if (typeof response.headers.getSetCookie === "function") {
        const cookies = response.headers.getSetCookie();
        if (cookies.length) headers["set-cookie"] = cookies.join(", ");
      }
      return { status: response.status, headers, body: await response.text() };
    }
    throw new Error(`unexpected call ${name}`);
  }
};

const core = require("../plugins/magpie-gateway/sh.kettu/main.js");
const { validateView, validateActionResult } = core;

const kinds = Object.fromEntries(ext.views.map((view) => [view.id, view.kind]));
const ids = ext.views.map((view) => view.id);
const paneIds = ext.views.filter((view) => view.pane).map((view) => view.id);

function answer(name, payload) {
  const set = listeners.get(name);
  if (!set || set.size === 0) throw new Error(`no listener for ${name}`);
  return Promise.all([...set].map((listener) => listener(payload))).then((list) => list.find((item) => item !== null && item !== undefined));
}

(async () => {
  let bad = 0;
  const fail = (label, detail) => { bad += 1; console.log(`${label}: FAILED ${detail}`); };

  for (const tool of ext.tools) {
    if (tool.name === "invoke_model" && !process.argv.includes("--invoke")) { console.log("tool invoke_model: skipped (requires --invoke)"); continue; }
    const input = tool.name === "invoke_model" ? { model: "group/free-gpt", prompt: "只回复 OK" } : tool.name === "read_skill" ? { name: "magpie-api" } : tool.name === "query_memory" ? { query: "插件" } : {};
    const exported = core[tool.name];
    if (typeof exported !== "function") { fail(`tool ${tool.name}`, "not exported"); continue; }
    if (tool.name === "invoke_model") { await core.list_models(); }
    const result = await exported(input);
    console.log(`tool ${tool.name}:`, result && result.code ? `code ${result.code}` : "ok");
    if (result && result.code) fail(`tool ${tool.name}`, result.code);
  }

  for (const id of ids) {
    const params = id === "quota" ? { provider: "codex" } : id === "skill" ? { name: "magpie-api" } : id === "resource-detail" ? { type: "mcp", name: "github" } : {};
    const data = await answer("view.data", { view: id, params, locale: "zh-CN" });
    const problem = validateView(kinds[id], data, ids);
    const size = data && data.rows ? data.rows.length : data && data.fields ? data.fields.length : data && data.actions ? data.actions.length : 0;
    console.log(`view.data ${id} (${kinds[id]}):`, problem ? `DOES NOT FIT: ${problem}` : `ok (${size} items)`);
    if (problem) fail(`view.data ${id}`, problem);
  }

  for (const module of ["quotas", "models", "library", "memory", "usage"]) {
    const change = await answer("view.action", { view: "dashboard", action: `module-${module}` });
    const data = await answer("view.data", { view: "dashboard", params: {} });
    const problem = validateActionResult(change, ids) || validateView("list", data, ids);
    const failedRead = data.rows && data.rows.some((row) => row.id === "problem");
    console.log(`dashboard/${module}:`, problem || failedRead ? "FAILED" : `ok (${data.rows.length} rows)`);
    if (problem || failedRead) fail(`dashboard/${module}`, problem || "gateway read failed");
  }
  await answer("view.action", { view: "dashboard", action: "module-quotas" });
  const anonymous = await core.list_quotas();
  for (const provider of [...new Set((anonymous.entries || []).map((entry) => entry.provider))]) {
    const detail = await answer("view.data", { view: "quota", params: { provider } });
    const problem = validateView("list", detail, ids);
    console.log(`account totals/${provider}:`, problem ? `FAILED ${problem}` : `ok (${(detail.rows || []).length} accounts)`);
    if (problem || detail.body !== undefined) fail(`account totals/${provider}`, problem || "unexpected breakdown body");
    if (provider === "codex" && !JSON.stringify(detail).includes("7d")) fail("account totals/codex", "the 7-day subscription window is missing");
  }

  const mcpDetail = await answer("view.data", { view: "resource-detail", params: { type: "mcp", name: "github" }, locale: "zh-CN" });
  if (!mcpDetail || !JSON.stringify(mcpDetail).includes("MCP")) fail("resource-detail/github", "MCP detail is missing");
  if (validateView("detail", mcpDetail, ids)) fail("resource-detail/github", "the MCP detail does not fit Kettu's checks");
  const mcpTools = (mcpDetail.fields || []).find((field) => field.label === "工具");
  console.log("mcp tools/github:", mcpTools ? mcpTools.value : "MISSING", "| body chars:", (mcpDetail.body || "").length);
  if (!mcpTools || !/\d+ 个/.test(mcpTools.value)) fail("resource-detail/github", "the MCP tool count is missing");
  await answer("view.action", { view: "dashboard", action: "module-library" });
  const libraryView = await answer("view.data", { view: "dashboard", params: {} });
  const githubRow = (libraryView.rows || []).find((row) => row.id === "mcp:github");
  console.log("library mcp/github tags:", githubRow ? githubRow.badges.map((badge) => badge.text).join(" | ") : "MISSING");
  if (!githubRow || !githubRow.badges.some((badge) => /^今日调用 \d+$/.test(badge.text))) fail("library/github", "today's MCP call count tag is missing");

  const unknown = await answer("view.data", { view: "not-declared", params: {}, locale: "zh-CN" });
  console.log("view.data not-declared:", unknown === undefined ? "ok (no answer)" : "FAILED answered");
  if (unknown !== undefined) fail("view.data not-declared", "answered a view it does not declare");

  for (const id of ids) {
    const result = await answer("view.action", { view: id, params: {}, locale: "zh-CN", action: "refresh" });
    const problem = validateActionResult(result, ids);
    console.log(`view.action ${id}/refresh:`, problem ? `DOES NOT FIT: ${problem}` : `ok (${JSON.stringify(result)})`);
    if (problem) fail(`view.action ${id}`, problem);
  }

  for (const action of ext.actions || []) {
    const result = await answer("action.run", { action: action.id, locale: "zh-CN" });
    const problem = validateActionResult(result, paneIds);
    console.log(`action.run ${action.id}:`, problem ? `DOES NOT FIT: ${problem}` : `ok (${JSON.stringify(result)})`);
    if (problem) fail(`action.run ${action.id}`, problem);
  }

  const shown = JSON.stringify([...listeners.keys()]);
  console.log("listeners:", shown);
  console.log("status.set lines:", statuses.map((line) => JSON.stringify(line)).join(", "));
  for (const line of statuses) if (typeof line !== "string" || [...line].length > 120) fail("status.set", "line is not at most 120 characters");
  if (!statuses.length) fail("status.set", "never called");

  const network = calls.filter((call) => call.name === "network.fetch");
  const posts = network.filter((call) => call.args[1].method !== "GET");
  console.log("network.fetch calls:", network.length, "| non-GET:", posts.length, posts.map((call) => `${call.args[1].method} ${new URL(call.args[0]).pathname}`).join(", "));
  // Model calls are opt-in. The only other POSTs are documented read-only MCP calls:
  // hub tools/list, hub get_skill and memory_search.
  const mcpReads = posts.filter((call) => {
    const pathname = new URL(call.args[0]).pathname;
    const rpc = JSON.parse(call.args[1].body);
    const tool = rpc.method === "tools/call" && rpc.params ? rpc.params.name : "";
    return (pathname === "/mcp/magpie/hub" && (rpc.method === "tools/list" || tool === "get_skill"))
      || (pathname === "/mcp/magpie/memory" && tool === "memory_search");
  });
  if (posts.length !== mcpReads.length + (process.argv.includes("--invoke") ? 1 : 0)) fail("network", "a view or refresh made a request that is not a read");
  if (!process.argv.includes("--invoke") && posts.some((call) => new URL(call.args[0]).pathname === "/v1/chat/completions")) fail("network", "an unrequested model call was sent");
  const secrets = [config.gatewayKey];
  const leak = calls.filter((call) => call.name !== "network.fetch" && call.name !== "settings.secret").some((call) => secrets.some((secret) => JSON.stringify(call.args).includes(secret)));
  if (leak) fail("secrets", "a key was passed to a host call other than network.fetch");

  if (bad) process.exitCode = 1;
  else console.log("\nALL BINDING CHECKS PASSED");
})().catch((error) => { console.error("SIMULATION FAILED:", error.name, error.message); process.exitCode = 1; });
