// @ts-nocheck
"use strict";
// Contract tests for the 0.20.0 native list behind the HTML panel: every declared view is answered by the
// script, and every answer fits Kettu's own view checks. The frozen 43-case contract in
// contract.test.js is left untouched.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { makeHarness } = require("./support/harness");

const core = require("../sh.kettu/main.js");
const { createPluginApi, createGatewayAdapters, validateView, validateActionResult } = core;

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugin.json"), "utf8"));
const ext = manifest.extensions["sh.kettu"];
const KINDS = Object.fromEntries(ext.views.map((view) => [view.id, view.kind]));
const IDS = ext.views.map((view) => view.id);
/** The six module buttons every panel list carries in its footer, the current one checked. */
const MODULE_BUTTONS = [
  ["module-quotas", "额度", "chart"], ["module-usage", "用量", "clock"], ["module-models", "模型", "code"],
  ["module-skill", "Skill", "file"], ["module-mcp", "MCP", "tool"], ["module-memory", "记忆", "database"]
];
function moduleActions(current) {
  return MODULE_BUTTONS.map(([id, label, icon]) => ({ id, label, icon: id === `module-${current}` ? "check" : icon, primary: false }));
}

const QUOTAS = {
  data: [
    { provider: "codex", name: "ChatGPT", user: "codex@example.test", plan: "plus", kind: "subscription", windows: [{ name: "5 hours", used: 69, remaining: 31, resetsAt: "2026-12-19T09:00:47Z" }, { name: "7 days", used: 15, remaining: 85, resetsAt: "2026-12-26T09:00:47Z" }] },
    { provider: "workbuddy", name: "WorkBuddy", user: "wb-account-a", plan: "Free plan", windows: [{ name: "Credits", used: 0, remaining: 100, display: "0 / 500", limit: 500, unit: "credits", aside: true }, { name: "Total credits", used: 29, remaining: 71, amount: 1199, display: "1199 / 4107", limit: 4107, unit: "credits" }, { name: "token estimate", used: 99, remaining: 1, limit: 200000000, amount: 198000000 }] },
    { provider: "workbuddy", name: "WorkBuddy", user: "wb-account-b", plan: "Free plan", error: "sign-in refused", windows: [] },
    { provider: "ac", name: "AC", kind: "balance", balance: "$745.19", windows: [] },
    { provider: "om", name: "OM", kind: "balance", error: "no reading", windows: [] }
  ]
};
const USAGE = {
  period: "today", calls: 568, errors: 26, cost: 22.5, input: 7326127, output: 678807, cache_read: 66530502, reasoning: 514267,
  models: [
    { id: "a", name: "M4", provider: "workbuddy", calls: 30, errors: 0, cost: 1.2, host: "secret-host" },
    { id: "b", name: "M4", provider: "workbuddy", calls: 25, errors: 2, cost: 0.7, host: "secret-host" },
    { id: "c", name: "K3", provider: "workbuddy", calls: 10, errors: 0, cost: 0.5 }
  ],
  providers: [], agents: []
};
const LIBRARY = {
  skills: [{ name: "magpie-api", description: "Read magpie API", repo: "magpie-community/plugins", check: { commit: "5dede0ee7548cfb3b1aea5da9f6a630c7bf2936b" } }],
  instructions: { sets: [{ id: "default", name: "", text: "", on: true }] }
};
const MEMORY = {
  memories: [
    { id: "m_1", text: "first", why: "why one", kind: "preference", scope: "global", updated: "2026-12-19T03:07:07Z" },
    { id: "m_2", text: "second", why: "", kind: "fact", scope: "global", updated: "2026-12-18T20:07:26Z" }
  ]
};

const MODELS = { data: [{
  id: "group/china", display_name: "国产开发", owned_by: "workbuddy", context_window: 1048576, context_length: 1048576, max_input_tokens: 1048576, max_output_tokens: 128000,
  reasoning: true, reasoning_levels: ["max"], supported_reasoning_levels: [{ effort: "max" }],
  modalities: { input: ["text", "image"], output: ["text"] }, tool_call: true, supported_parameters: ["tools", "tool_choice", "reasoning"]
}] };
const MCP_TOOLS = { jsonrpc: "2.0", id: 1, result: { tools: [
  { name: "github__get_file_contents", description: "Read a file from a repository" },
  { name: "github__list_releases", description: "List releases" },
  { name: "magpie-memory__memory_search", description: "Search memory" },
  { name: "run_code", description: "Magpie's own tool" }
] } };
/** Today's MCP calls per server, as the gateway's request log answers a `q=<server>__` search. */
const MCP_CALLS = {
  github__: { total: 12, rows: [{ req: "github__get_file_contents", operation: "execute_tool", kind: "mcp" }] },
  "magpie-memory__": { total: 0, rows: [] },
  "ptrade__": { total: 3, rows: [{ req: "github__list_releases", operation: "execute_tool", kind: "mcp" }] }
};

const SKILL_BODY = "# Skill\nbody";
/** The hub's get_skill puts a note about the skill's folder before the SKILL.md text. */
function skillAnswer(name) {
  return `The skill ${name}, from magpie's Library. Paths in it are of the skill's folder, which is not on this computer: get_skill with name "${name}" and file gives each.\n\n${SKILL_BODY}`;
}
/** The plain-text lines of the memory MCP server's memory_search answer. */
function memoryAnswer(memoryData, args) {
  const query = String(args && args.query || "").toLowerCase();
  const limit = Math.min(50, Math.max(1, Number(args && args.limit) || 10));
  const lines = (Array.isArray(memoryData && memoryData.memories) ? memoryData.memories : [])
    .filter((entry) => !query || [entry.text, entry.why, entry.kind, entry.scope, ...(Array.isArray(entry.tags) ? entry.tags : [])].filter((value) => typeof value === "string").join(" ").toLowerCase().includes(query))
    .slice(0, limit)
    .map((entry) => {
      const tags = Array.isArray(entry.tags) && entry.tags.length ? `, #${entry.tags.join(" #")}` : "";
      const parts = String(entry.text).split("\n");
      parts[parts.length - 1] += entry.why ? ` (why: ${entry.why})` : "";
      const body = parts.map((line, index) => index === 0 ? line : (line ? "  " + line : "")).join("\n");
      return `[${entry.id}] ${entry.kind}, ${entry.scope || "everywhere"}${tags}, ${String(entry.updated).slice(0, 16)}Z: ${body}`;
    });
  return lines.join("\n") + (lines.length ? "\n" : "") + "(looked in: everywhere)";
}

function makeViewHarness(overrides = {}, options = {}) {
  const { quotaData = QUOTAS, usageData = USAGE, memoryData = MEMORY, libraryData = LIBRARY, modelData = MODELS, toolsData = MCP_TOOLS, callData = MCP_CALLS, ...hostOverrides } = overrides;
  const requests = [];
  const host = {
    requests,
    credentials: { async read() { return { authorization: "Bearer test-key" }; } },
    network: { async request(request) {
      requests.push(request);
      const p = request.url.replace(/^https?:\/\/[^/]+/, "");
      const asked = /[?&]q=([^&]+)/.exec(p);
      /** @type {any} */ let rpc = null;
      if (p === "/mcp/magpie/hub" || p === "/mcp/magpie/memory") { try { rpc = JSON.parse(request.body || "{}"); } catch { rpc = {}; } }
      const body = p.startsWith("/v1/magpie/usage/requests") ? (callData[asked ? decodeURIComponent(asked[1]) : ""] || { total: 0, rows: [] })
        : p.startsWith("/v1/magpie/quotas") ? quotaData
        : p.startsWith("/v1/magpie/usage") ? usageData
        : p === "/v1/models" ? modelData
        : p === "/mcp/magpie/hub" ? (rpc && rpc.method === "tools/call"
          ? { jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: skillAnswer(String(rpc.params && rpc.params.arguments && rpc.params.arguments.name || "")) }] } }
          : toolsData)
        : p === "/mcp/magpie/memory" ? { jsonrpc: "2.0", id: rpc && rpc.id, result: { content: [{ type: "text", text: memoryAnswer(memoryData, rpc && rpc.params && rpc.params.arguments) }] } }
        : p === "/v1/magpie/admin/library/skills" ? { skills: libraryData.skills || [] }
        : p === "/v1/magpie/admin/library/instructions" ? { instructions: libraryData.instructions || { sets: [] } }
        : {};
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    } },
    fx: { rate: async () => 7.2 },
    ...hostOverrides
  };
  const api = createPluginApi({ defaultOrigin: "http://192.0.2.10:3430", host, ...options });
  Object.assign(host, createGatewayAdapters(api));
  return { api, host, requests };
}

test("V-001 the manifest exposes one pane and one plugin page within Kettu's limits", () => {
  assert.ok(ext.views.length >= 1 && ext.views.length <= 16);
  assert.equal(new Set(IDS).size, IDS.length);
  for (const view of ext.views) {
    assert.match(view.id, /^[a-z][a-z0-9-]{0,39}$/);
    assert.ok(["list", "detail", "form", "actions", "custom"].includes(view.kind));
    assert.ok(!(view.pane && view.page), `${view.id} cannot be both a pane and a page`);
    assert.ok(core.VIEW_ICONS.includes(view.icon), `${view.id} uses an unknown icon`);
  }
  assert.deepEqual(ext.views.filter((view) => view.pane).map((view) => view.id), ["dashboard"], "the one session side panel is the plugin's own HTML panel");
  const pluginPage = ext.views.find((view) => view.page === true);
  assert.equal(pluginPage.id, "status");
  assert.equal(pluginPage.kind, "detail", "the plugin page is a native Kettu detail view");
  assert.equal(pluginPage.entry, undefined, "the plugin page no longer points at the HTML panel");
  assert.equal(pluginPage.fallback, undefined);
  assert.equal(pluginPage.icon, "info");
  for (const text of [pluginPage.title.en, pluginPage.title["zh-CN"], pluginPage.description.en, pluginPage.description["zh-CN"]]) assert.ok(typeof text === "string" && text.length > 0);
  for (const view of ext.views.filter((item) => item.kind === "custom")) {
    assert.equal(view.pane === true, true, `${view.id}: the one custom panel is the session side panel`);
    assert.match(view.entry, /^\.\/sh\.kettu\/ui\/[A-Za-z0-9._-]+\.html?$/, "a page Kettu draws itself comes from the plugin's own ui folder");
    assert.ok(fs.existsSync(path.join(__dirname, "..", view.entry)), `${view.id}: the page file is in the package`);
    const fallback = ext.views.find((item) => item.id === view.fallback);
    assert.ok(fallback && fallback.kind !== "custom", `${view.id}: another view stands in where Kettu cannot draw the page`);
  }
  assert.deepEqual((ext.actions || []).map((action) => action.id), ["open-magpie-panel", "refresh-magpie-status"], "Search actions open the panel or refresh the status view");
  for (const action of ext.actions || []) {
    assert.ok(core.VIEW_ICONS.includes(action.icon), `${action.id} uses a known icon`);
    for (const key of ["title", "description"]) for (const locale of ["en", "zh-CN"]) assert.ok(typeof action[key][locale] === "string" && action[key][locale].length > 0);
    assert.ok(action.title.en.length <= 60 && action.description.en.length <= 200);
  }
  assert.equal(core.PLUGIN_VERSION, manifest.version, "the script reports the same version as the manifest");
  const sidebarSlots = (ext.slots || []).filter((entry) => entry.slot === "sidebar.page");
  assert.deepEqual(sidebarSlots.map((entry) => [entry.id, entry.view]), [["magpie", "dashboard"]], "one fixed Magpie page in the sidebar opens the same HTML panel");
  assert.equal(sidebarSlots[0].icon, "./sh.kettu/icon.svg", "the sidebar page uses the package's monochrome SVG icon");
  assert.ok(fs.existsSync(path.join(__dirname, "..", sidebarSlots[0].icon)), "the sidebar SVG icon file is in the package");
  assert.ok(fs.statSync(path.join(__dirname, "..", sidebarSlots[0].icon)).size <= 32 * 1024, "the sidebar SVG icon stays within Kettu's 32 KB limit");
  const sidebarView = ext.views.find((view) => view.id === sidebarSlots[0].view);
  assert.equal(sidebarView.page === true, false, "a sidebar page names a view that is not the plugin's own page");
  const statusSlots = (ext.slots || []).filter((entry) => entry.slot === "statusbar.item");
  assert.deepEqual(statusSlots.map((entry) => entry.id), ["quota-status"], "one compact quota line under the composer, merging both windows");
  assert.equal((ext.slots || []).some((entry) => entry.id === "quota-status-2"), false, "the second statusbar slot is removed");
  assert.ok(statusSlots.every((entry) => entry.view === undefined), "the statusbar line declares no view so Kettu shows it by default instead of treating it as an optional shortcut");
  assert.ok(statusSlots.every((entry) => entry.icon === "./sh.kettu/icon.svg"), "the statusbar line uses the Magpie logo");
  assert.ok(fs.existsSync(path.join(__dirname, "..", statusSlots[0].icon)), "the Magpie mark SVG is in the package");
  assert.ok(fs.statSync(path.join(__dirname, "..", statusSlots[0].icon)).size > 0, "the Magpie mark SVG is not empty");
  const islandSlots = (ext.slots || []).filter((entry) => entry.slot === "island.item");
  assert.deepEqual(islandSlots.map((entry) => [entry.id, entry.view, entry.icon]), [["quota-island", "dashboard", "./sh.kettu/icon.svg"]], "the macOS island line is declared again with the Magpie logo");
  for (const action of ext.actions || []) assert.match(action.id, /^[A-Za-z0-9_.:-]{1,64}$/);
  assert.ok(manifest.description.length > 120 && manifest.description.length <= 2000, "the manifest description carries the listing about text");
  const flatDescription = manifest.description.replace(/\s+/g, " ").trim();
  assert.ok(flatDescription.indexOf(". ") > 0 && flatDescription.indexOf(". ") + 1 <= 120, "the first sentence becomes the short listing description");
});

test("V-002 every declared view is answered, and every answer fits Kettu's checks", async () => {
  const { api } = makeViewHarness();
  for (const id of IDS.filter((view) => KINDS[view] !== "custom")) {
    const data = await api.viewData(id, id === "quota" ? { provider: "codex" } : id === "skill" ? { name: "magpie-api" } : {});
    assert.equal(validateView(KINDS[id], data, IDS), null, `${id}: ${validateView(KINDS[id], data, IDS)}`);
  }
});

test("V-003 the quota dashboard shows readable totals and short native tags without fake logos", async () => {
  const { api } = makeViewHarness();
  const data = await api.viewData("dashboard-list");
  assert.deepEqual(data.rows.map((row) => row.id), ["quota-mode", "workbuddy", "om", "codex", "ac"]);
  const mode = data.rows[0];
  assert.deepEqual(mode, {
    id: "quota-mode", title: "\u200b",
    badges: [{ text: "剩余", tone: "success" }],
    actions: [{ id: "toggle-quota-mode", label: "切换到已用" }, { id: "toggle-quota-grouping", label: "按供应商汇总" }]
  }, "the mode row stays a tag only: no title text and no hint line");
  const codex = data.rows.find((row) => row.id === "codex");
  assert.equal(codex.title, "ChatGPT", "a single-account provider shows its name without an account count");
  const lines = codex.subtitle.split("\n");
  assert.equal(lines.length, 2, "one line per window, which is all a phone shows");
  const reset = /^(\d+[hd]) 重置 \d{2}-\d{2} \d{2}:\d{2} · (?:距 \d+(?:天(?:\d+小时)?|小时(?:\d+分)?|分)|已到点)$/;
  assert.match(lines[0], reset);
  assert.match(lines[1], reset);
  assert.match(lines[0], /^5h /);
  assert.match(lines[1], /^7d /);
  assert.equal(codex.subtitle.includes("UTC"), false);
  assert.doesNotMatch(codex.subtitle, /[━─]/);
  assert.deepEqual(codex.badges, [{ text: "5h 31%", tone: "success" }, { text: "7d 85%", tone: "success" }],
    "a window tag is its name and percent; the reset time and countdown are the subtitle's lines");
  assert.equal(codex.end, undefined);
  const workbuddy = data.rows.find((row) => row.id === "workbuddy");
  assert.match(workbuddy.title, /2 个账号/);
  assert.match(workbuddy.subtitle, /剩余 2,908 \/ 总积分 4,107/);
  assert.match(workbuddy.subtitle, /仅计入 1\/2 个账号/);
  assert.doesNotMatch(workbuddy.subtitle, /账号1|账号2|Total credits|token estimate|sign-in refused/);
  assert.deepEqual(workbuddy.badges, [
    { text: "1 个账号异常", tone: "danger" },
    { text: "剩余 70.81%", tone: "success" }
  ]);
  assert.equal(workbuddy.end, undefined);
  for (const row of data.rows.filter((row) => row.id !== "quota-mode")) assert.equal(row.icon, undefined, "do not mislabel providers with unrelated glyphs");
  const ac = data.rows.find((row) => row.id === "ac");
  assert.equal(ac.subtitle, undefined);
  assert.equal(ac.end, undefined);
  assert.deepEqual(ac.badges, [{ text: "$745.19", tone: "success" }]);
  assert.deepEqual(data.actions, moduleActions("quotas"), "the footer holds a button for every module, the current one checked");
  assert.deepEqual(data.scope, ["3/4 个有额度", "2 个账号异常"], "the scope fits the one line a phone draws");
  assert.equal(data.scope.includes("显示：剩余"), false, "the quota mode is shown only by the fixed top row");
  assert.equal(JSON.stringify(data).includes("wb-account"), false);
  assert.equal(JSON.stringify(data).includes("Bearer secret"), false);
  assert.equal(JSON.stringify(data).includes("secret-host"), false);
});

test("V-003b reset lines show minutes below one hour, hours above it, days above a day, and a passed reset by name", async () => {
  const now = Date.now();
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "codex", name: "ChatGPT", user: "codex@example.test", windows: [
      { name: "5 hours", used: 1, remaining: 99, resetsAt: new Date(now + 30 * 60000).toISOString() },
      { name: "7 days", used: 2, remaining: 98, resetsAt: new Date(now + 90 * 60000).toISOString() },
      { name: "30 days", used: 3, remaining: 97, resetsAt: new Date(now + 5 * 1440 * 60000 + 5 * 3600000).toISOString() },
      { name: "90 days", used: 4, remaining: 96, resetsAt: new Date(now - 60000).toISOString() }
    ] }
  ] } });
  const data = await api.viewData("dashboard-list");
  const codex = data.rows.find((row) => row.id === "codex");
  assert.deepEqual(codex.badges.map((badge) => badge.text), ["5h 99%", "7d 98%", "30d 97%", "90d 96%"]);
  const [first, second, third, fourth] = codex.subtitle.split("\n");
  assert.match(first, / · 距 (?:29|30|31)分$/);
  assert.doesNotMatch(first, /小时/);
  assert.match(second, / · 距 1小时(?:\d+分)?$/);
  assert.match(third, / · 距 5天(?:4|5|6)小时$/);
  assert.match(fourth, / · 已到点$/, "a reset that has passed is named, not shown as a zero countdown");
});

test("V-004 a failed reading is shown as one problem row with the code and a hint, and the module buttons stay", async () => {
  const { api } = makeViewHarness({ credentials: { async read() { throw new Error("unconfigured"); } } });
  const data = await api.viewData("dashboard-list");
  assert.deepEqual(data.rows.map((row) => row.id), ["problem"], "a failed reading leaves only the problem row");
  assert.match(data.rows[0].subtitle, /CREDENTIALS_MISSING/);
  assert.match(data.rows[0].subtitle, /网关 API 密钥/);
  assert.deepEqual(data.actions, moduleActions("quotas"), "the module buttons stay so another module can be opened");
  assert.equal(validateView("list", data, IDS), null);
  for (const mod of ["quotas", "usage", "models", "skill", "mcp", "memory"]) {
    await api.viewAction("dashboard-list", `module-${mod}`);
    const failed = await api.viewData("dashboard-list");
    assert.deepEqual(failed.rows.map((row) => row.id), ["problem"], `${mod}: the problem row is the only row`);
    assert.deepEqual(failed.actions, moduleActions(mod), `${mod}: the module buttons stay`);
    assert.equal(validateView("list", failed, IDS), null);
  }
});

test("V-005 account details use rows with name tags and values below", async () => {
  const { api } = makeViewHarness();
  const data = await api.viewData("quota", { provider: "workbuddy" });
  assert.equal(validateView("list", data, IDS), null);
  assert.equal(data.rows.length, 2);
  assert.equal(data.rows[0].title, "wb-account-a");
  assert.deepEqual(data.rows[0].badges, [{ text: "剩余 70.81%", tone: "success" }]);
  assert.equal(data.rows[0].subtitle, "剩余 2,908 / 总积分 4,107");
  assert.equal(data.rows[1].title, "wb-account-b");
  assert.deepEqual(data.rows[1].badges, [{ text: "额度未知", tone: "danger" }]);
  assert.equal(data.rows[1].subtitle, "额度未知（读取失败）");
  assert.doesNotMatch(JSON.stringify(data), /token estimate|Extra credits|Credits|读数时间|账号 1/);
  assert.deepEqual(data.actions, [{ id: "back", label: "返回额度", icon: "list", open: { view: "dashboard-list" } }]);
  const codex = await api.viewData("quota", { provider: "codex" });
  assert.equal(codex.rows.length, 1);
  assert.equal(codex.rows[0].title, "codex@example.test");
  assert.deepEqual(codex.rows[0].badges.map((badge) => badge.text), ["5h 剩余 31%", "7d 剩余 85%"]);
  const lines = codex.rows[0].subtitle.split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^5h 重置 \d{2}-\d{2} \d{2}:\d{2} · (?:距 |已到点)/);
  assert.match(lines[1], /^7d 重置 \d{2}-\d{2} \d{2}:\d{2} · (?:距 |已到点)/);
  assert.equal(codex.rows[0].subtitle.includes("UTC"), false);
  const missing = await api.viewData("quota", { provider: "nope" });
  assert.equal(missing.rows[0].title, "未找到供应商");
});

test("V-005b a long account name keeps its values below and follows the used/remaining switch", async () => {
  const longName = "codearts-enterprise-account-with-a-very-long-display-name@example.test";
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "codearts", name: "CodeArts", user: longName, windows: [{ name: "Total credits", used: 60, remaining: 40, amount: 600, limit: 1000, unit: "credits" }] }
  ] } });
  const data = await api.viewData("quota", { provider: "codearts" });
  assert.equal(validateView("list", data, IDS), null);
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].title, longName);
  assert.equal(data.rows[0].end, undefined);
  assert.deepEqual(data.rows[0].badges, [{ text: "剩余 40%", tone: "success" }]);
  assert.equal(data.rows[0].subtitle, "剩余 400 / 总积分 1,000");
  const { api: used } = makeViewHarness({ quotaData: { data: [
    { provider: "codearts", name: "CodeArts", user: longName, windows: [{ name: "Total credits", used: 60, remaining: 40, amount: 600, limit: 1000, unit: "credits" }] }
  ] } });
  await used.viewAction("dashboard-list", "toggle-quota-mode");
  const usedView = await used.viewData("quota", { provider: "codearts" });
  assert.deepEqual(usedView.rows[0].badges, [{ text: "已用 60%", tone: "success" }]);
  assert.equal(usedView.rows[0].subtitle, "已用 600 / 总积分 1,000");
});

test("V-006 the inline dashboard switch opens usage, folded by model without account identifiers", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard-list", "module-usage");
  const data = await api.viewData("dashboard-list");
  assert.equal(validateView("list", data, IDS), null);
  assert.deepEqual(data.rows.map((row) => row.id), ["usage-summary", "workbuddy/M4", "workbuddy/K3"]);
  const m4 = data.rows.find((row) => row.id === "workbuddy/M4");
  assert.deepEqual(m4.badges, [
    { text: "$1.90", tone: "success" },
    { text: "workbuddy · 55 次", tone: "neutral" }
  ], "a model row keeps its amount and provider/calls as tags, with no small text");
  assert.equal(m4.subtitle, undefined);
  assert.deepEqual(data.actions, moduleActions("usage"), "the footer holds the module buttons and no pager on one page");
  assert.deepEqual(data.scope, ["第 1/1 页", "1-2 / 2 个模型"]);
  const summary = data.rows.find((row) => row.id === "usage-summary");
  assert.equal(summary.title, "今日用量", "the summary row is titled, not an empty row of tags");
  assert.deepEqual(summary.badges, [
    { text: "美元 $22.50", tone: "success" },
    { text: "积分 0", tone: "warning" },
    { text: "568 次 · Token 75M", tone: "neutral" },
    { text: "输入 7M · 输出 679K · 缓存 67M · 90%", tone: "info" }
  ], "the summary keeps every total in tags, with the cache hit share");
  assert.equal(summary.subtitle, undefined);
  assert.equal(JSON.stringify(data).includes("secret-host"), false);
});

test("V-006a model rows tag provider, context and output separately, and list the capabilities as small text", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard-list", "module-models");
  const data = await api.viewData("dashboard-list");
  const model = data.rows[0];
  assert.deepEqual(model.badges, [
    { text: "workbuddy", tone: "success" },
    { text: "上下文 1M", tone: "info" },
    { text: "输出 128K", tone: "info" }
  ], "provider, context and output are one tag each, in that order");
  assert.equal(model.badges.length <= 4, true, "Kettu holds at most four tags per row");
  assert.deepEqual(model.subtitle.split("\n"), ["group/china", "推理 max · 工具 · 图片"],
    "the small text is the group/model id, then the capabilities in full");
});

test("V-006d a model without optional gateway fields keeps only the tags it has", async () => {
  const { api } = makeViewHarness({ modelData: { data: [
    { id: "plain/model", display_name: "Plain", owned_by: "ac" },
    { id: "long/model", display_name: "Long", context_window: 128000, max_input_tokens: 64000, max_output_tokens: 32768, reasoning_levels: ["low", "high"], supported_parameters: ["tools"] }
  ] } });
  await api.viewAction("dashboard-list", "module-models");
  const rows = (await api.viewData("dashboard-list")).rows;
  const model = rows.find((row) => row.id === "plain/model");
  assert.deepEqual(model.badges, [{ text: "ac", tone: "success" }]);
  assert.equal(model.subtitle, "plain/model");
  const long = rows.find((row) => row.id === "long/model");
  assert.deepEqual(long.badges, [
    { text: "上下文 128K", tone: "info" },
    { text: "输出 32.8K", tone: "info" }
  ]);
  assert.deepEqual(long.subtitle.split("\n"), ["long/model", "推理 high · 最大输入 64K"],
    "the top reasoning level is the capability line; max input joins it when it differs from the context");
});

test("V-006b usage model rows route the provider, calls, input and output into tags", async () => {
  const { api } = makeViewHarness({ usageData: {
    period: "today", calls: 4, errors: 0, cost: 2.5, credits: 0, input: 4000, output: 600, cache_read: 0,
    models: [{ name: "m", provider: "provider", calls: 4, errors: 0, cost: 2.5, input: 4000, output: 600, cache_read: 0 }]
  } });
  await api.viewAction("dashboard-list", "module-usage");
  const data = await api.viewData("dashboard-list");
  const row = data.rows.find((item) => item.id === "provider/m");
  assert.equal(row.end, undefined);
  assert.equal(row.subtitle, undefined);
  assert.deepEqual(row.badges, [
    { text: "$2.50", tone: "success" },
    { text: "provider · 4 次", tone: "neutral" },
    { text: "输入 4K · 输出 600", tone: "info" }
  ], "no cache tag without cached tokens");
});

test("V-006c usage metrics are native rounded tags with actual units", async () => {
  const { api } = makeViewHarness({ usageData: {
    period: "today", calls: 1, errors: 0, cost: 0, credits: 7, input: 1000, output: 200, cache_read: 300,
    models: [{ name: "credit-model", provider: "provider", calls: 1, errors: 0, cost: 0, credits: 7, input: 1000, output: 200, cache_read: 300 }]
  } });
  await api.viewAction("dashboard-list", "module-usage");
  const data = await api.viewData("dashboard-list");
  assert.deepEqual(data.scope, ["第 1/1 页", "1-1 / 1 个模型"], "the totals live in the summary row, so the scope stays one short line");
  const summary = data.rows.find((row) => row.id === "usage-summary");
  assert.deepEqual(summary.badges, [
    { text: "美元 $0.00", tone: "success" },
    { text: "积分 7", tone: "warning" },
    { text: "1 次 · Token 1.5K", tone: "neutral" },
    { text: "输入 1K · 输出 200 · 缓存 300 · 23%", tone: "info" }
  ], "the cache share is cache reads over input + cache reads + cache writes");
  assert.equal(summary.subtitle, undefined);
  assert.deepEqual(summary.actions, [{ id: "toggle-currency", label: "切换到人民币" }]);
  const row = data.rows.find((item) => item.id === "provider/credit-model");
  assert.deepEqual(row.badges, [
    { text: "积分 7", tone: "warning" },
    { text: "provider · 1 次", tone: "neutral" },
    { text: "输入 1K · 输出 200", tone: "info" },
    { text: "缓存 300 · 23%", tone: "info" }
  ], "a model row shows its cost, calls, traffic and cache share as tags");
  assert.equal(row.subtitle, undefined);
  assert.equal(row.end, undefined);
});

test("V-007 the inline dashboard switch opens Skill and MCP separately and reads Skill content read-only", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard-list", "module-skill");
  const sources = await api.viewData("dashboard-list");
  assert.equal(validateView("list", sources, IDS), null);
  assert.deepEqual(sources.scope, ["第 1/1 页", "1-1 / 1 个来源"]);
  assert.deepEqual(sources.rows.map((row) => row.id), ["skill-find", "skill-source:magpie-community/plugins"]);
  const find = sources.rows[0];
  assert.equal(find.title, "查找 Skill");
  assert.equal(find.icon, "search");
  assert.deepEqual(find.actions, [{ id: "skill-find-open", label: "查找", icon: "search", open: { view: "skill-search" } }]);
  assert.deepEqual(sources.actions, moduleActions("skill"), "the footer holds the module buttons and no find button");
  const source = sources.rows[1];
  assert.equal(source.title, "magpie-community/plugins");
  assert.equal(source.subtitle, "1 个 Skill");
  assert.equal(source.end, undefined, "a source row is its name and its count, nothing else");
  assert.deepEqual(source.actions, [{ id: "open", label: "查看 Skill", icon: "list", open: { view: "skill-group", params: { source: "magpie-community/plugins" } } }], "rows have one action, so no right-side menu appears");
  assert.equal(sources.rows.some((row) => row.id.startsWith("mcp:")), false, "Skill and MCP are no longer mixed");
  const grouped = await api.viewData("skill-group", { source: "magpie-community/plugins" });
  assert.equal(validateView("list", grouped, IDS), null);
  assert.deepEqual(grouped.scope, ["第 1/1 页", "1-1 / 1 个 Skill"]);
  assert.deepEqual(grouped.actions.map((action) => action.id), ["back"], "with one page the footer holds only the way back");
  assert.equal(grouped.actions[0].label, "返回 Skill");
  assert.deepEqual(grouped.rows.map((row) => row.id), ["skill-find", "skill:magpie-api"]);
  assert.deepEqual(grouped.rows[0].actions[0].open, { view: "skill-search", params: { source: "magpie-community/plugins" } });
  const skill = grouped.rows[1];
  assert.equal(skill.badges, undefined, "Skill rows carry no redundant Skill badge");
  assert.equal(skill.end, "5dede0ee7548", "the gateway's version text is kept as it comes");
  assert.deepEqual(skill.actions, [{ id: "open", label: "读取", icon: "file", open: { view: "skill", params: { name: "magpie-api", source: "magpie-community/plugins" } } }], "Skill rows have no right-side menu");
  const missingSource = await api.viewData("skill-group", { source: "missing/source" });
  assert.equal(validateView("list", missingSource, IDS), null);
  assert.deepEqual(missingSource.rows.map((row) => row.id), ["skill-group-note"]);
  assert.equal(missingSource.rows[0].title, "没有找到来源");
  assert.equal(missingSource.rows[0].subtitle, "该来源的 Skill 可能已被移除或刷新。");
  const detail = await api.viewData("skill", { name: "magpie-api", source: "magpie-community/plugins" });
  assert.equal(detail.body, "# Skill\nbody", "the hub get_skill note is stripped from SKILL.md");
  assert.match(detail.subtitle, /只读/);
  assert.deepEqual(detail.actions, [{ id: "back", label: "返回来源", icon: "list", open: { view: "skill-group", params: { source: "magpie-community/plugins" } } }], "a Skill opened from a source returns to that source");
  const plainDetail = await api.viewData("skill", { name: "magpie-api" });
  assert.deepEqual(plainDetail.actions, [{ id: "back", label: "返回 Skill", icon: "list", open: { view: "dashboard-list" } }]);
  await api.viewAction("dashboard-list", "module-mcp");
  const servers = await api.viewData("dashboard-list");
  assert.equal(validateView("list", servers, IDS), null);
  assert.deepEqual(servers.scope, ["第 1/1 页", "1-2 / 2 个 MCP"]);
  assert.deepEqual(servers.rows.map((row) => row.id), ["mcp-find", "mcp:github", "mcp:magpie-memory"]);
  const mcp = servers.rows.find((row) => row.id === "mcp:github");
  assert.deepEqual(mcp.actions, [{ id: "open", label: "查看介绍", icon: "info", open: { view: "resource-detail", params: { type: "mcp", name: "github" } } }]);
  assert.deepEqual(mcp.badges, [{ text: "今日调用 12", tone: "neutral" }], "MCP rows carry no redundant MCP badge");
  assert.equal(mcp.subtitle, "工具：2 个", "the count comes first, so a phone's two lines show it");
  assert.equal(servers.rows.some((row) => row.id === "mcp:magpie-memory"), true, "MCP servers come from the hub's tool list");
  assert.equal(servers.rows.some((row) => row.id.startsWith("skill:")), false);
  assert.equal(JSON.stringify(servers).includes("test-key"), false);
  const mcpDetail = await api.viewData("resource-detail", { type: "mcp", name: "github" });
  assert.equal(validateView("detail", mcpDetail, IDS), null);
  assert.match(JSON.stringify(mcpDetail), /MCP/);
  assert.match(JSON.stringify(mcpDetail), /只读/);
  assert.deepEqual(mcpDetail.actions, [{ id: "back", label: "返回 MCP", icon: "list", open: { view: "dashboard-list" } }]);
  assert.deepEqual(mcpDetail.fields.find((field) => field.label === "今日调用"), { label: "今日调用", value: "12 次" });
  assert.deepEqual(mcpDetail.fields.find((field) => field.label === "工具"), { label: "工具", value: "2 个" });
  assert.match(mcpDetail.body, /- `github__get_file_contents`\n  Read a file from a repository/);
  assert.match(mcpDetail.body, /- `github__list_releases`\n  List releases/);
  assert.doesNotMatch(mcpDetail.body, /` — |` - /);
  assert.doesNotMatch(mcpDetail.body, /run_code|magpie-memory/);
});

test("V-007d MCP tool descriptions stay plain text on their own line", async () => {
  const { api } = makeViewHarness({ toolsData: { jsonrpc: "2.0", id: 1, result: { tools: [
    { name: "github__alpha", description: "- **bold** `code` [link](https://example.test)" },
    { name: "github__beta", description: "1. numbered *item*" },
    { name: "github__gamma", description: "" }
  ] } } });
  await api.viewAction("dashboard-list", "module-mcp");
  const detail = await api.viewData("resource-detail", { type: "mcp", name: "github" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.body, "- `github__alpha`\n  \\- \\*\\*bold\\*\\* \\`code\\` \\[link\\](https://example.test)\n- `github__beta`\n  1\\. numbered \\*item\\*\n- `github__gamma`");
});

test("V-007b an MCP call count that does not belong to the server is not shown", async () => {
  const { api } = makeViewHarness({
    toolsData: { jsonrpc: "2.0", id: 1, result: { tools: [
      { name: "github__get_file_contents", description: "Read a file" },
      { name: "ptrade__search_api", description: "Search API" }
    ] } },
    callData: {
      github__: { total: 0, rows: [] },
      "magpie-memory__": { total: 0, rows: [] },
      "ptrade__": { total: 3, rows: [{ req: "github__list_releases", operation: "execute_tool", kind: "mcp" }] }
    }
  });
  await api.viewAction("dashboard-list", "module-mcp");
  const servers = await api.viewData("dashboard-list");
  assert.deepEqual(servers.rows.find((row) => row.id === "mcp:github").badges, [{ text: "今日调用 0", tone: "neutral" }]);
  assert.equal(servers.rows.find((row) => row.id === "mcp:ptrade").badges, undefined);
  const ptrade = await api.viewData("resource-detail", { type: "mcp", name: "ptrade" });
  assert.equal(validateView("detail", ptrade, IDS), null);
  assert.deepEqual(ptrade.fields.find((field) => field.label === "今日调用"), { label: "今日调用", value: "无法统计" });
  assert.deepEqual(ptrade.fields.find((field) => field.label === "工具"), { label: "工具", value: "1 个" });
  assert.match(ptrade.body, /- `ptrade__search_api`\n  Search API/);
});

test("V-007c an unreadable MCP hub never breaks Skill or the MCP detail", async () => {
  const { api } = makeViewHarness({ toolsData: { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } } });
  await api.viewAction("dashboard-list", "module-skill");
  const sources = await api.viewData("dashboard-list");
  assert.equal(validateView("list", sources, IDS), null);
  assert.equal(sources.rows.some((row) => row.id === "skill-source:magpie-community/plugins"), true);
  assert.equal(sources.rows.some((row) => row.id.startsWith("mcp:")), false);
  const grouped = await api.viewData("skill-group", { source: "magpie-community/plugins" });
  assert.equal(grouped.rows.some((row) => row.id === "skill:magpie-api"), true);
  await api.viewAction("dashboard-list", "module-mcp");
  const servers = await api.viewData("dashboard-list");
  assert.equal(validateView("list", servers, IDS), null);
  assert.deepEqual(servers.rows.map(row => row.id), ["problem"]);
  assert.equal(servers.rows[0].title, "读取失败");
  assert.match(servers.rows[0].subtitle, /MCP_LIST_RPC_ERROR/);
  assert.deepEqual(servers.actions, moduleActions("mcp"));
  const detail = await api.viewData("resource-detail", { type: "mcp", name: "github" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.title, "读取失败");
  assert.equal(detail.badges[0].text, "MCP_LIST_RPC_ERROR");
});

test("A valid empty Hub is distinct from a failed read", async () => {
  const { api } = makeViewHarness({ toolsData: { jsonrpc: "2.0", id: 1, result: { tools: [] } } });
  await api.viewAction("dashboard-list", "module-mcp");
  const servers = await api.viewData("dashboard-list");
  assert.equal(validateView("list", servers, IDS), null);
  assert.deepEqual(servers.rows.map((row) => row.id), ["mcp-note"]);
  assert.equal(servers.rows[0].title, "没有 MCP", "an empty list is a note row, not a blank panel");
  assert.deepEqual(servers.actions, moduleActions("mcp"));
  assert.deepEqual(servers.scope, ["0 个 MCP"]);
  const detail = await api.viewData("resource-detail", { type: "mcp", name: "github" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.title, "未找到资源");
});

test("V-008 the inline dashboard switch opens recent memory", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard-list", "module-memory");
  const data = await api.viewData("dashboard-list");
  assert.equal(validateView("list", data, IDS), null);
  assert.deepEqual(data.rows.map((row) => row.id), ["memory-find", "m_1", "m_2"]);
  assert.equal(data.rows[0].title, "查找记忆");
  assert.deepEqual(data.rows[0].actions, [{ id: "memory-find-open", label: "查找", icon: "search", open: { view: "memory-search" } }]);
  assert.deepEqual(data.actions, moduleActions("memory"));
  const m1 = data.rows.find((row) => row.id === "m_1");
  const m2 = data.rows.find((row) => row.id === "m_2");
  assert.equal(m1.title, "why one", "the short reason is the row title");
  assert.equal(m1.subtitle, "first", "the detailed memory is the small line below");
  assert.deepEqual(m1.badges, [{ text: "偏好", tone: "info" }, { text: "全局", tone: "success" }]);
  assert.equal(m2.title, "second", "a memory without a reason falls back to its first line");
  assert.equal(m2.subtitle, undefined);
  assert.deepEqual(m2.badges, [{ text: "事实", tone: "info" }, { text: "全局", tone: "success" }]);
  const updated = new Date("2026-12-19T03:07:07Z");
  const pad2 = (/** @type {number} */ n) => (n < 10 ? "0" : "") + n;
  assert.equal(m1.end, `${pad2(updated.getMonth() + 1)}-${pad2(updated.getDate())} ${pad2(updated.getHours())}:${pad2(updated.getMinutes())}`,
    "the exact local time stays on the right when the row's tags leave room for it");
  assert.equal(m1.end.includes("UTC"), false);
  assert.deepEqual(m1.actions, [{ id: "open", label: "查看完整记忆", icon: "info", open: { view: "memory-detail", params: { id: "m_1" } } }]);
  const detail = await api.viewData("memory-detail", { id: "m_1" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.body, "first");
  assert.deepEqual(detail.fields.map((field) => field.label), ["类型", "层", "更新时间", "原因"]);
  assert.equal(detail.fields[0].value, "偏好");
  assert.equal(detail.fields[1].value, "全局");
  assert.equal(detail.fields[3].value, "why one");
  assert.equal(detail.fields.some((field) => field.label === "范围"), false);
  assert.deepEqual(detail.actions, [{ id: "back", label: "返回记忆", icon: "list", open: { view: "dashboard-list" } }]);
});

test("V-008c memory rows show Chinese kinds, layer tags and Magpie tags after the title", async () => {
  const memoryData = { memories: [
    { id: "m_g", text: "全局正文", why: "短原因", kind: "fact", scope: "everywhere", tags: ["tagx", "配色"], updated: "2026-12-20T10:00:00Z" },
    { id: "m_p", text: "项目正文第一行\n项目正文第二行", why: "项目原因", kind: "rule", scope: "everywhere", tags: ["kettu-project-kettu-magpie", "shared", "topic"], updated: "2026-12-20T09:00:00Z" },
    { id: "m_b", text: "Bot 决定", why: "", kind: "episode", scope: "everywhere", tags: ["kettu-bot-bot1"], updated: "2026-12-20T08:00:00Z" },
    { id: "m_bi", text: "Bot id 回退", why: "", kind: "fact", scope: "everywhere", tags: ["kettu-bot-bot-a1b2c3d4"], updated: "2026-12-20T08:30:00Z" },
    { id: "m_x", text: "跨层", why: "", kind: "mystery", scope: "everywhere", tags: ["kettu-project-a", "kettu-bot-b", "u1", "u2", "u3"], updated: "2026-12-20T07:00:00Z" },
    { id: "m_k", text: "Kettu 写入", why: "source tag", kind: "fact", scope: "everywhere", tags: ["kettu"], updated: "2026-12-20T06:00:00Z" }
  ] };
  const { api } = makeViewHarness({ memoryData });
  await api.viewAction("dashboard-list", "module-memory");
  const data = await api.viewData("dashboard-list");
  assert.equal(validateView("list", data, IDS), null);
  const row = (/** @type {string} */ id) => data.rows.find((item) => item.id === id);
  assert.equal(row("m_p").title, "项目原因");
  assert.deepEqual(row("m_p").badges, [
    { text: "规则", tone: "info" }, { text: "项目 kettu-magpie", tone: "danger" },
    { text: "shared", tone: "neutral" }
  ], "the project name is concrete and red, while user tags omit #");
  assert.equal(row("m_p").subtitle.split("\n")[0], "topic", "overflow tags remain visible in the subtitle");
  assert.equal(row("m_p").end, undefined, "with four tags the right-hand time cannot fit beside them");
  const projectLines = row("m_p").subtitle.split("\n");
  assert.equal(projectLines[1], "项目正文第一行");
  assert.equal(projectLines[2], "项目正文第二行", "overflow tags do not discard memory text");
  assert.match(projectLines[projectLines.length - 1], /^\d{2}-\d{2} \d{2}:\d{2}$/, "the time moves into the subtitle instead of being lost");
  assert.deepEqual(row("m_g").badges, [
    { text: "事实", tone: "info" }, { text: "全局", tone: "success" },
    { text: "tagx", tone: "neutral" }, { text: "配色", tone: "neutral" }
  ]);
  assert.equal(row("m_g").subtitle.split("\n")[0], "全局正文");
  assert.deepEqual(row("m_k").badges, [
    { text: "事实", tone: "info" }, { text: "全局", tone: "success" }, { text: "kettu", tone: "warning" }
  ], "the Kettu source tag is visible even for a global memory");
  assert.deepEqual(row("m_b").badges, [{ text: "决定", tone: "info" }, { text: "Bot bot1", tone: "success" }]);
  assert.equal(row("m_b").title, "Bot 决定");
  assert.equal(row("m_b").subtitle, undefined);
  assert.match(row("m_b").end, /^\d{2}-\d{2} \d{2}:\d{2}$/, "a row with two tags keeps its time on the right");
  assert.deepEqual(row("m_bi").badges, [{ text: "事实", tone: "info" }, { text: "Bot a1b2c3d4", tone: "success" }], "a real Bot id drops only its bot- prefix");
  assert.deepEqual(row("m_x").badges, [
    { text: "记忆", tone: "info" }, { text: "项目 a + Bot b", tone: "danger" },
    { text: "u1 u2 u3", tone: "neutral" }
  ]);
  const shownTime = (/** @type {any} */ item) => item.end || (item.subtitle || "").split("\n").pop();
  assert.match(shownTime(row("m_x")), /^\d{2}-\d{2} \d{2}:\d{2}$/, "a memory with no second line shows its time where the row has room for it");
  assert.equal(JSON.stringify(data).includes("everywhere"), false, "Magpie's scope word never reaches the panel");
  const detail = await api.viewData("memory-detail", { id: "m_p" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.fields.find((/** @type {any} */ field) => field.label === "类型").value, "规则");
  assert.equal(detail.fields.find((/** @type {any} */ field) => field.label === "层").value, "项目 kettu-magpie");
  assert.equal(detail.fields.find((/** @type {any} */ field) => field.label === "标签").value, "shared topic");
  await api.memoryBackend.list({ layer: "project", projectKey: "kettu-magpie", projectName: "喜鹊项目" }, {});
  const named = await api.viewData("memory-detail", { id: "m_p" });
  assert.equal(named.fields.find((field) => field.label === "层").value, "项目 喜鹊项目");
  const filtered = await api.viewData("dashboard-list", { memoryQuery: "喜鹊项目" });
  assert.deepEqual(filtered.rows.map((item) => item.id), ["memory-find", "m_p"]);
  assert.deepEqual(filtered.rows[1].badges[1], { text: "项目 喜鹊项目", tone: "danger" });
  await api.memoryBackend.list({ layer: "bot", botId: "bot1", botName: "Bot One" }, {});
  const botDetail = await api.viewData("memory-detail", { id: "m_b" });
  assert.equal(botDetail.fields.find((field) => field.label === "层").value, "Bot Bot One", "a Bot layer names the Bot Kettu reported");
  const botFiltered = await api.viewData("dashboard-list", { memoryQuery: "Bot One" });
  assert.deepEqual(botFiltered.rows.map((item) => item.id), ["memory-find", "m_b"]);
  assert.deepEqual(botFiltered.rows[1].badges[1], { text: "Bot Bot One", tone: "success" });
  const mixed = await api.viewData("memory-detail", { id: "m_x" });
  assert.equal(mixed.fields.find((field) => field.label === "层").value, "项目 a + Bot b");
});

test("V-008d Kettu remains a separate orange badge among many memory tags", async () => {
  const memoryData = { memories: [{ id: "m_tags", text: "正文", kind: "fact", tags: ["alpha", "beta", "kettu", "gamma"], updated: "2026-12-20T10:00:00Z" }] };
  const { api } = makeViewHarness({ memoryData });
  await api.viewAction("dashboard-list", "module-memory");
  const data = await api.viewData("dashboard-list");
  const row = data.rows.find((item) => item.id === "m_tags");
  assert.equal(validateView("list", data, IDS), null);
  assert.ok(row.badges.some((badge) => badge.text === "kettu" && badge.tone === "warning"));
  assert.equal(JSON.stringify(row).includes("#kettu"), false);
  assert.match(JSON.stringify(row), /alpha beta gamma/);
});

test("V-008b memory is limited to ten rows and paged with previous/next actions", async () => {
  const memoryData = { memories: Array.from({ length: 12 }, (_, index) => ({
    id: `m_${index + 1}`, text: `memory ${index + 1}`, why: "paging", kind: "fact", scope: "global",
    updated: `2026-12-${String(19 - Math.floor(index / 2)).padStart(2, "0")}T03:07:07Z`
  })) };
  const { api } = makeViewHarness({ memoryData });
  await api.viewAction("dashboard-list", "module-memory");
  const first = await api.viewData("dashboard-list");
  assert.equal(first.rows.length, 11, "the find row stays above ten memories");
  assert.equal(first.rows[0].id, "memory-find");
  assert.equal(first.rows[1].id, "m_1");
  assert.equal(first.rows[10].id, "m_10");
  assert.deepEqual(first.scope, ["第 1/2 页", "1-10 / 12 条"]);
  assert.deepEqual(first.actions, [
    ...moduleActions("memory"),
    { id: "memory-prev", label: "上一页", disabled: true },
    { id: "memory-next", label: "下一页", disabled: false }
  ], "the module buttons come first and the pager stays last");
  assert.deepEqual(await api.viewAction("dashboard-list", "memory-next"), {});
  const second = await api.viewData("dashboard-list");
  assert.deepEqual(second.rows.map((row) => row.id), ["memory-find", "m_11", "m_12"]);
  assert.deepEqual(second.scope, ["第 2/2 页", "11-12 / 12 条"]);
  assert.equal(second.actions.find((action) => action.id === "memory-next").disabled, true);
  assert.equal(second.actions.find((action) => action.id === "memory-prev").disabled, false);
  await api.viewAction("dashboard-list", "memory-prev");
  const back = await api.viewData("dashboard-list");
  assert.equal(back.rows[1].id, "m_1");
});

test("V-025 Skill find opens a form with a text input and filters sources and skills", async () => {
  const skills = [
    { name: "code-review", description: "Review code", repo: "cursor/plugins", check: { commit: "abcdef1234567890" } },
    { name: "redocly-lint", description: "Lint OpenAPI", repo: "cursor/plugins", check: { commit: "abcdef1234567890" } },
    { name: "magpie-api", description: "Read magpie API", repo: "magpie-community/plugins", check: { commit: "abcdef1234567890" } }
  ];
  const { api } = makeViewHarness({ libraryData: { skills } });
  await api.viewAction("dashboard-list", "module-skill");
  const unfiltered = await api.viewData("dashboard-list");
  assert.deepEqual(unfiltered.rows.map((row) => row.title), ["查找 Skill", "cursor/plugins", "magpie-community/plugins"]);
  assert.deepEqual(unfiltered.rows[0].actions, [{ id: "skill-find-open", label: "查找", icon: "search", open: { view: "skill-search" } }]);
  assert.deepEqual(unfiltered.actions, moduleActions("skill"), "the footer holds the module buttons and no find button");
  assert.equal(JSON.stringify(unfiltered).includes("筛选"), false, "the UI says 查找, not 筛选");
  const form = await api.viewData("skill-search", {});
  assert.equal(validateView("form", form, IDS), null);
  assert.equal(form.fields.length, 1);
  assert.equal(form.fields[0].key, "query");
  assert.equal(form.fields[0].type, "text");
  assert.equal(form.fields[0].value, "");
  assert.equal(form.submit.id, "skill-filter-apply");
  assert.equal(form.submit.label, "查找");
  assert.equal(form.scope[2], "查找");
  assert.deepEqual(form.actions, [{ id: "back", label: "返回 Skill", icon: "list", open: { view: "dashboard-list" } }]);
  const applied = await api.viewAction("skill-search", "skill-filter-apply", { values: { query: "review" }, params: {} });
  assert.equal(validateActionResult(applied, IDS), null);
  assert.deepEqual(applied, { open: { view: "dashboard-list", params: { skillQuery: "review" } } });
  const filtered = await api.viewData("dashboard-list", { skillQuery: "review" });
  assert.equal(validateView("list", filtered, IDS), null);
  assert.deepEqual(filtered.rows.map((row) => row.title), ["查找 Skill：review", "cursor/plugins"]);
  assert.equal(filtered.rows[0].icon, "search");
  assert.deepEqual(filtered.rows[0].actions[0].open, { view: "skill-search", params: { skillQuery: "review" } }, "the find row carries the current keyword into the form");
  assert.equal(filtered.rows[1].subtitle, "1 个 Skill");
  assert.deepEqual(filtered.scope, ["第 1/1 页", "1-1 / 1 个来源"], "the keyword is on the find row, not in the one-line scope");
  assert.deepEqual(filtered.actions, [...moduleActions("skill"), { id: "skill-filter-clear", label: "清除查找" }], "the find reset is a footer button after the module buttons");
  const group = await api.viewData("skill-group", { source: "cursor/plugins", skillQuery: "review" });
  assert.equal(validateView("list", group, IDS), null);
  assert.deepEqual(group.rows.map((row) => row.id), ["skill-find", "skill:code-review"]);
  assert.deepEqual(group.scope, ["第 1/1 页", "1-1 / 1 个 Skill"]);
  assert.deepEqual(group.actions.map((action) => action.id), ["back", "skill-filter-clear"], "the source list carries the way back and the find reset");
  assert.deepEqual(group.rows[0].actions[0].open, { view: "skill-search", params: { source: "cursor/plugins", skillQuery: "review" } });
  assert.deepEqual(group.rows[1].actions.map((action) => action.id), ["open"]);
  const sourceForm = await api.viewData("skill-search", { source: "cursor/plugins", skillQuery: "review" });
  assert.equal(validateView("form", sourceForm, IDS), null);
  assert.equal(sourceForm.fields[0].value, "review");
  assert.deepEqual(sourceForm.actions[0].open, { view: "skill-group", params: { source: "cursor/plugins", skillQuery: "review" } }, "the source form returns to its source list");
  const appliedSource = await api.viewAction("skill-search", "skill-filter-apply", { values: { query: "redocly" }, params: { source: "cursor/plugins" } });
  assert.deepEqual(appliedSource, { open: { view: "skill-group", params: { source: "cursor/plugins", skillQuery: "redocly" } } });
  // Clearing a source's own list stays on that list; the source list the panel shows is cleared too.
  assert.deepEqual(await api.viewAction("skill-group", "skill-filter-clear", { params: { source: "cursor/plugins", skillQuery: "review" } }), {});
  const clearedGroup = await api.viewData("skill-group", { source: "cursor/plugins", skillQuery: "review" });
  assert.equal(clearedGroup.rows.some((row) => row.id === "skill:code-review"), true);
  assert.equal(clearedGroup.rows.some((row) => row.id === "skill:redocly-lint"), true, "the filter is gone although the view's parameters still carry it");
  assert.equal(clearedGroup.rows[0].title, "查找 Skill");
  assert.deepEqual((await api.viewData("dashboard-list", { skillQuery: "review" })).rows[0].title, "查找 Skill");
  const cleared = await api.viewAction("dashboard-list", "skill-filter-clear", { params: { skillQuery: "review" } });
  assert.deepEqual(cleared, {});
  const none = await api.viewData("dashboard-list", { skillQuery: "zzz-nothing" });
  assert.equal(validateView("list", none, IDS), null);
  assert.deepEqual(none.rows.map((row) => row.id), ["skill-find", "skill-no-match"], "no match keeps the find row and one explanation row");
  assert.equal(none.rows[1].title, "没有匹配的 Skill");
  assert.equal(none.empty, undefined);
  assert.deepEqual(none.actions, [...moduleActions("skill"), { id: "skill-filter-clear", label: "清除查找" }], "the find reset is a footer button");
  const cappedForm = await api.viewData("skill-search", { skillQuery: "x".repeat(150) });
  assert.equal(cappedForm.fields[0].value.length, 100);
});

test("V-027 MCP and memory modules also have a Find button and text input form", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard-list", "module-mcp");
  const mcpList = await api.viewData("dashboard-list");
  assert.equal(mcpList.rows[0].id, "mcp-find");
  assert.equal(mcpList.rows[0].title, "查找 MCP");
  assert.deepEqual(mcpList.rows[0].actions, [{ id: "mcp-find-open", label: "查找", icon: "search", open: { view: "mcp-search" } }]);
  assert.deepEqual(mcpList.actions, moduleActions("mcp"), "the footer holds the module buttons and no find button");
  const mcpForm = await api.viewData("mcp-search", {});
  assert.equal(validateView("form", mcpForm, IDS), null);
  assert.equal(mcpForm.fields[0].key, "query");
  assert.equal(mcpForm.fields[0].type, "text");
  assert.equal(mcpForm.fields[0].label, "工具名");
  assert.match(mcpForm.fields[0].description, /工具名/);
  assert.equal(mcpForm.submit.id, "mcp-filter-apply");
  assert.equal(mcpForm.submit.label, "查找");
  assert.equal(mcpForm.scope[1], "查找");
  const mcpApplied = await api.viewAction("mcp-search", "mcp-filter-apply", { values: { query: "memory_search" }, params: {} });
  assert.equal(validateActionResult(mcpApplied, IDS), null);
  assert.deepEqual(mcpApplied, { open: { view: "dashboard-list", params: { mcpQuery: "memory_search" } } });
  const mcpFound = await api.viewData("dashboard-list", { mcpQuery: "memory_search" });
  assert.equal(validateView("list", mcpFound, IDS), null);
  assert.deepEqual(mcpFound.rows.map((row) => row.id), ["mcp-find", "mcp:magpie-memory"], "MCP find matches tool names, not server names");
  assert.equal(mcpFound.rows[0].title, "查找 MCP：memory_search");
  assert.match(mcpFound.rows[1].subtitle.split("\n")[0], /匹配工具：magpie-memory__memory_search/);
  assert.deepEqual(mcpFound.scope, ["第 1/1 页", "1-1 / 1 个 MCP"]);
  // Clearing works with the keyword in the action's parameters, and also when a host sends none:
  // then the keyword the list was showing is the one cleared.
  assert.deepEqual(await api.viewAction("dashboard-list", "mcp-filter-clear", {}), {});
  const mcpCleared = await api.viewData("dashboard-list", { mcpQuery: "memory_search" });
  assert.equal(mcpCleared.rows.some((row) => row.id === "mcp:github"), true, "the cleared list shows every server again");
  assert.equal(mcpCleared.rows[0].title, "查找 MCP");
  const mcpNone = await api.viewData("dashboard-list", { mcpQuery: "zzz-nothing" });
  assert.equal(validateView("list", mcpNone, IDS), null);
  assert.deepEqual(mcpNone.rows.map((row) => row.id), ["mcp-find", "mcp-no-match"]);
  assert.equal(mcpNone.rows[1].title, "没有匹配的 MCP");
  assert.deepEqual(await api.viewAction("dashboard-list", "mcp-filter-clear", { params: { mcpQuery: "zzz-nothing" } }), {});
  assert.equal((await api.viewData("dashboard-list", { mcpQuery: "zzz-nothing" })).rows.some((row) => row.id === "mcp:github"), true);

  await api.viewAction("dashboard-list", "module-memory");
  const memoryList = await api.viewData("dashboard-list");
  assert.equal(memoryList.rows[0].id, "memory-find");
  assert.equal(memoryList.rows[0].title, "查找记忆");
  assert.deepEqual(memoryList.rows[0].actions, [{ id: "memory-find-open", label: "查找", icon: "search", open: { view: "memory-search" } }]);
  const memoryForm = await api.viewData("memory-search", {});
  assert.equal(validateView("form", memoryForm, IDS), null);
  assert.equal(memoryForm.fields[0].key, "query");
  assert.equal(memoryForm.submit.id, "memory-filter-apply");
  assert.equal(memoryForm.submit.label, "查找");
  const memoryApplied = await api.viewAction("memory-search", "memory-filter-apply", { values: { query: "why one" }, params: {} });
  assert.deepEqual(memoryApplied, { open: { view: "dashboard-list", params: { memoryQuery: "why one" } } });
  const memoryFound = await api.viewData("dashboard-list", { memoryQuery: "why one" });
  assert.equal(validateView("list", memoryFound, IDS), null);
  assert.deepEqual(memoryFound.rows.map((row) => row.id), ["memory-find", "m_1"]);
  assert.deepEqual(memoryFound.scope, ["第 1/1 页", "1-1 / 1 条"]);
  const byKind = await api.viewData("dashboard-list", { memoryQuery: "偏好" });
  assert.deepEqual(byKind.rows.map((row) => row.id), ["memory-find", "m_1"]);
  const memoryNone = await api.viewData("dashboard-list", { memoryQuery: "zzz-nothing" });
  assert.equal(validateView("list", memoryNone, IDS), null);
  assert.deepEqual(memoryNone.rows.map((row) => row.id), ["memory-find", "memory-no-match"]);
  assert.equal(memoryNone.rows[1].title, "没有匹配的记忆");
  assert.deepEqual(await api.viewAction("dashboard-list", "memory-filter-clear", { params: { memoryQuery: "why one" } }), {});
  assert.equal((await api.viewData("dashboard-list", { memoryQuery: "why one" })).rows.some((row) => row.id === "m_2"), true);
});

test("V-028 find and detail navigation returns to the view it was opened from", async () => {
  const { api } = makeViewHarness();

  // The side panel keeps the keyword when a detail is opened and when going back.
  await api.viewAction("dashboard-list", "module-mcp");
  const mcpRows = (await api.viewData("dashboard-list", { mcpQuery: "get_file" })).rows;
  assert.deepEqual(mcpRows[0].actions[0].open, { view: "mcp-search", params: { mcpQuery: "get_file" } });
  assert.deepEqual(mcpRows[1].actions[0].open, { view: "resource-detail", params: { type: "mcp", name: "github", mcpQuery: "get_file" } });
  const mcpDetail = await api.viewData("resource-detail", { type: "mcp", name: "github", mcpQuery: "get_file" });
  assert.deepEqual(mcpDetail.actions[0].open, { view: "dashboard-list", params: { mcpQuery: "get_file" } }, "the MCP detail returns to the list with its keyword");
  const mcpApplied = await api.viewAction("mcp-search", "mcp-filter-apply", { values: { query: "" }, params: {} });
  assert.deepEqual(mcpApplied, { open: { view: "dashboard-list" } }, "an empty keyword clears the find");

  await api.viewAction("dashboard-list", "module-memory");
  const memoryRows = (await api.viewData("dashboard-list", { memoryQuery: "why" })).rows;
  assert.deepEqual(memoryRows[1].actions[0].open, { view: "memory-detail", params: { id: "m_1", memoryQuery: "why" } });
  const memoryDetail = await api.viewData("memory-detail", { id: "m_1", memoryQuery: "why" });
  assert.deepEqual(memoryDetail.actions[0].open, { view: "dashboard-list", params: { memoryQuery: "why" } }, "the memory detail returns to the list with its keyword");

  // The quota detail and a source's own list return to the native list.
  await api.viewAction("dashboard-list", "module-quotas");
  const quotaDetail = await api.viewData("quota", { provider: "codex" });
  assert.deepEqual(quotaDetail.actions[0].open, { view: "dashboard-list" });
  const group = await api.viewData("skill-group", { source: "magpie-community/plugins" });
  assert.deepEqual(group.actions[0].open, { view: "dashboard-list" }, "the way back keeps the list it came from");
});

test("V-026 any message containing Magpie finds Library skills and attaches their SKILL.md", async () => {
  const { api, requests } = makeViewHarness({ libraryData: { skills: [
    { name: "ponytail", description: "Lazy senior dev", repo: "dietrichgebert/ponytail", check: { commit: "abcdef1234567890" } },
    { name: "magpie-sessions", description: "Search sessions", repo: "magpie-community/plugins", check: { commit: "abcdef1234567890" } },
    { name: "magpie-api", description: "Read magpie API", repo: "magpie-community/plugins", check: { commit: "abcdef1234567890" } }
  ] } });
  const before = requests.length;
  assert.deepEqual(await api.skillAttachment({ text: "今天天气怎么样" }), { attach: [] });
  assert.equal(requests.length, before, "a message without Magpie makes no gateway request");
  const one = await api.skillAttachment({ text: "用 Magpie 的技能 ponytail 来实现这个需求" });
  assert.equal(one.attach.length, 1);
  assert.equal(one.attach[0].title, "Magpie 技能 ponytail");
  assert.match(one.attach[0].text, /ponytail/);
  assert.match(one.attach[0].text, /通过 Magpie 网关/);
  assert.match(one.attach[0].text, /# Skill\nbody/);
  const hubCall = requests.map((request) => { try { return JSON.parse(request.body || "{}"); } catch { return {}; } })
    .find((rpc) => rpc.method === "tools/call" && rpc.params && rpc.params.name === "get_skill");
  assert.deepEqual(hubCall.params.arguments, { name: "ponytail" });
  const two = await api.skillAttachment({ text: "用Magpie技能 ponytail 和 magpie-sessions 来实现" });
  assert.deepEqual(two.attach.map((item) => item.title), ["Magpie 技能 ponytail", "Magpie 技能 magpie-sessions"]);
  assert.match(two.attach[1].text, /magpie-sessions/);
  const noSkillWord = await api.skillAttachment({ text: "用 Magpie 的 ponytail 来实现" });
  assert.deepEqual(noSkillWord.attach.map((item) => item.title), ["Magpie 技能 ponytail"], "技能 is optional");
  const lowerCaseWord = await api.skillAttachment({ text: "用 mAgPiE 的技能 PONYTAIL 来做" });
  assert.deepEqual(lowerCaseWord.attach.map((item) => item.title), ["Magpie 技能 ponytail"], "Magpie and known names are case-insensitive");
  const tokenOnly = await api.skillAttachment({ text: "magpie ponytail" });
  assert.deepEqual(tokenOnly.attach.map((item) => item.title), ["Magpie 技能 ponytail"], "a standalone Library skill token also matches");
  const noSkill = await api.skillAttachment({ text: "Magpie 网关正常吗" });
  assert.deepEqual(noSkill, { attach: [] }, "Magpie without a Library skill name attaches nothing");
  const quoted = await api.skillAttachment({ text: "使用 Magpie 的技能「ponytail」来处理" });
  assert.deepEqual(quoted.attach.map((item) => item.title), ["Magpie 技能 ponytail"]);
});

test("V-024 every module except quotas paginates ten items per page", async () => {
  const models = Array.from({ length: 12 }, (_, i) => ({ id: `model-${i + 1}`, display_name: `Model ${i + 1}`, owned_by: "ac" }));
  const usageModels = Array.from({ length: 12 }, (_, i) => ({ name: `um-${i + 1}`, provider: "ac", calls: 12 - i, cost: 0, credits: 0 }));
  const memories = Array.from({ length: 12 }, (_, i) => ({ id: `m_${i + 1}`, text: `memory ${i + 1}`, why: `reason ${i + 1}`, kind: "fact", scope: "everywhere", updated: `2026-12-20T${String(23 - i).padStart(2, "0")}:00:00Z` }));
  const skills = [
    ...Array.from({ length: 12 }, (_, i) => ({ name: `big-${String(i + 1).padStart(2, "0")}`, description: `big skill ${i + 1}`, repo: "org/big", check: { commit: "abcdef1234567890" } })),
    ...Array.from({ length: 10 }, (_, i) => ({ name: `small-${String(i + 1).padStart(2, "0")}`, description: `small skill ${i + 1}`, repo: `org/small-${String(i + 1).padStart(2, "0")}`, check: { commit: "abcdef1234567890" } }))
  ];
  const tools = Array.from({ length: 12 }, (_, i) => ({ name: `srv${String(i + 1).padStart(2, "0")}__tool`, description: `tool ${i + 1}` }));
  const { api } = makeViewHarness({
    modelData: { data: models },
    usageData: { period: "today", calls: 78, errors: 0, cost: 0, credits: 0, input: 1000, output: 100, cache_read: 0, models: usageModels },
    memoryData: { memories },
    libraryData: { skills },
    toolsData: { jsonrpc: "2.0", id: 1, result: { tools } }
  });
  const quota = await api.viewData("dashboard-list");
  assert.deepEqual(quota.actions, moduleActions("quotas"), "the quota page has the module buttons and no pager");

  await api.viewAction("dashboard-list", "module-models");
  const modelPage1 = await api.viewData("dashboard-list");
  assert.equal(modelPage1.rows.length, 10, "ten models on a page");
  assert.deepEqual(modelPage1.scope, ["第 1/2 页", "1-10 / 12 个模型"]);
  assert.equal(modelPage1.actions.find((action) => action.id === "models-prev").disabled, true);
  assert.equal(modelPage1.actions.find((action) => action.id === "models-next").disabled, false);
  await api.viewAction("dashboard-list", "models-next");
  const modelPage2 = await api.viewData("dashboard-list");
  assert.deepEqual(modelPage2.rows.map((row) => row.id), ["model-11", "model-12"]);
  assert.deepEqual(modelPage2.actions.map((action) => action.id), [...MODULE_BUTTONS.map(([id]) => id), "models-prev", "models-next"], "the pager stays last after the module buttons");
  assert.deepEqual(modelPage2.scope, ["第 2/2 页", "11-12 / 12 个模型"]);
  assert.equal(modelPage2.actions.find((action) => action.id === "models-next").disabled, true);
  await api.viewAction("dashboard-list", "models-next");
  assert.equal((await api.viewData("dashboard-list")).scope[1], "11-12 / 12 个模型", "a page past the end is clamped");
  await api.viewAction("dashboard-list", "refresh");
  assert.equal((await api.viewData("dashboard-list")).scope[1], "1-10 / 12 个模型", "refresh returns to the first page");

  await api.viewAction("dashboard-list", "module-usage");
  const usagePage1 = await api.viewData("dashboard-list");
  assert.equal(usagePage1.rows.length, 11, "the summary row stays above ten models");
  assert.equal(usagePage1.rows[0].id, "usage-summary");
  assert.deepEqual(usagePage1.scope, ["第 1/2 页", "1-10 / 12 个模型"]);
  assert.equal(usagePage1.actions.find((action) => action.id === "usage-prev").disabled, true);
  await api.viewAction("dashboard-list", "usage-next");
  const usagePage2 = await api.viewData("dashboard-list");
  assert.deepEqual(usagePage2.rows.map((row) => row.id), ["usage-summary", "ac/um-11", "ac/um-12"]);
  assert.deepEqual(usagePage2.scope, ["第 2/2 页", "11-12 / 12 个模型"]);

  await api.viewAction("dashboard-list", "module-skill");
  const skillPage1 = await api.viewData("dashboard-list");
  assert.equal(skillPage1.rows.length, 11, "the find row stays above ten sources");
  assert.deepEqual(skillPage1.scope, ["第 1/2 页", "1-10 / 11 个来源"]);
  assert.equal(skillPage1.rows[0].id, "skill-find");
  assert.equal(skillPage1.rows[1].id, "skill-source:org/big");
  assert.equal(skillPage1.rows[1].subtitle, "12 个 Skill");
  await api.viewAction("dashboard-list", "skill-next");
  const skillPage2 = await api.viewData("dashboard-list");
  assert.deepEqual(skillPage2.rows.map((row) => row.id), ["skill-find", "skill-source:org/small-10"], "the find row is on every page");
  assert.equal(skillPage2.actions.find((action) => action.id === "skill-next").disabled, true);
  const groupPage1 = await api.viewData("skill-group", { source: "org/big" });
  assert.equal(validateView("list", groupPage1, IDS), null);
  assert.equal(groupPage1.rows.length, 11);
  assert.deepEqual(groupPage1.scope, ["第 1/2 页", "1-10 / 12 个 Skill"]);
  assert.deepEqual(groupPage1.actions.map((action) => action.id), ["back", "skill-group-prev", "skill-group-next"], "the way back comes first and the pager follows");
  assert.equal(groupPage1.actions.find((action) => action.id === "skill-group-prev").disabled, true);
  assert.equal(groupPage1.actions.find((action) => action.id === "skill-group-next").disabled, false);
  await api.viewAction("skill-group", "skill-group-next");
  const groupPage2 = await api.viewData("skill-group", { source: "org/big" });
  assert.deepEqual(groupPage2.rows.map((row) => row.id), ["skill-find", "skill:big-11", "skill:big-12"]);
  assert.deepEqual(groupPage2.scope, ["第 2/2 页", "11-12 / 12 个 Skill"]);
  assert.equal(groupPage2.actions.find((action) => action.id === "skill-group-next").disabled, true);
  const smallGroup = await api.viewData("skill-group", { source: "org/small-01" });
  assert.deepEqual(smallGroup.scope, ["第 1/1 页", "1-1 / 1 个 Skill"], "a different source starts at page 1, and that source holds one Skill");

  await api.viewAction("dashboard-list", "module-mcp");
  const mcpPage1 = await api.viewData("dashboard-list");
  assert.equal(mcpPage1.rows.length, 11);
  assert.deepEqual(mcpPage1.scope, ["第 1/2 页", "1-10 / 12 个 MCP"]);
  await api.viewAction("dashboard-list", "mcp-next");
  const mcpPage2 = await api.viewData("dashboard-list");
  assert.deepEqual(mcpPage2.rows.map((row) => row.id), ["mcp-find", "mcp:srv11", "mcp:srv12"]);

  await api.viewAction("dashboard-list", "module-memory");
  assert.equal((await api.viewData("dashboard-list")).rows.length, 11);
  await api.viewAction("dashboard-list", "memory-next");
  assert.equal((await api.viewData("dashboard-list")).rows.length, 3);

  await api.viewAction("dashboard-list", "module-skill");
  assert.equal((await api.viewData("dashboard-list")).scope[1], "1-10 / 11 个来源", "switching back resets the page");
  await api.viewAction("dashboard-list", "skill-next");
  const page2 = await api.viewData("dashboard-list");
  assert.deepEqual(page2.rows.map((row) => row.id), ["skill-find", "skill-source:org/small-10"]);
  assert.equal(page2.actions.find((action) => action.id === "skill-next").disabled, true);
  await api.viewAction("dashboard-list", "skill-prev");
  const back = await api.viewData("dashboard-list");
  assert.equal(back.rows.length, 11);
  assert.equal(back.rows[1].id, "skill-source:org/big");
});

test("V-009 the inline toggle switches the mode and the header reload always rereads kept quotas", async () => {
  const { api, requests } = makeViewHarness();
  const remaining = await api.viewData("dashboard-list");
  const before = requests.length;
  const remainingCodex = remaining.rows.find((row) => row.id === "codex");
  assert.deepEqual(remainingCodex.badges, [{ text: "5h 31%", tone: "success" }, { text: "7d 85%", tone: "success" }]);
  assert.equal(remainingCodex.end, undefined);
  assert.equal(validateView("list", remaining, IDS), null);
  const toggled = await api.viewAction("dashboard-list", "toggle-quota-mode");
  assert.equal(toggled.notice, undefined);
  const used = await api.viewData("dashboard-list");
  assert.deepEqual(used.rows.find((row) => row.id === "quota-mode").badges, [{ text: "已用", tone: "danger" }]);
  const usedCodex = used.rows.find((row) => row.id === "codex");
  assert.deepEqual(usedCodex.badges, [{ text: "5h 69%", tone: "success" }, { text: "7d 15%", tone: "success" }]);
  assert.equal(usedCodex.end, undefined);
  assert.match(used.rows.find((row) => row.id === "workbuddy").subtitle, /已用 1,199 \/ 总积分 4,107/);
  assert.equal(requests.length, before + 1, "the quota view rereads Magpie's kept reading after the toggle");
  const refresh = await api.viewAction("dashboard-list", "refresh");
  assert.equal(validateActionResult(refresh, IDS), null);
  assert.equal(refresh.notice, "额度已刷新");
  assert.equal(requests.length, before + 2);
  assert.deepEqual(ext.settings.map((item) => item.key), ["origin", "credential", "quotaGrouping", "exportDir", "importFile"]);
  assert.equal(ext.settings.find((item) => item.key === "quotaGrouping").default, "accounts", "existing installations retain all accounts");
});

test("V-010 a view that is not declared is refused, and unknown views answer an empty list", async () => {
  const { api } = makeViewHarness();
  const data = await api.viewData("nope");
  assert.equal(validateView("list", data, IDS), null);
  assert.equal(data.rows.length, 0);
});

test("V-011 Kettu's checks reject answers that do not fit, so the validator is not a rubber stamp", () => {
  assert.match(validateView("list", { rows: [{ id: "a", title: "A" }, { id: "a", title: "B" }] }, IDS), /rows/);
  assert.match(validateView("list", { rows: [{ title: "A" }] }, IDS), /rows/);
  assert.match(validateView("list", { rows: [], actions: [{ id: "x", label: "X", open: { view: "nope" } }] }, IDS), /actions/);
  assert.match(validateView("list", { rows: [], actions: [{ id: "x", label: "X", primary: true }, { id: "y", label: "Y", primary: true }] }, IDS), /actions/);
  assert.match(validateView("list", { rows: [{ id: "a", title: "A", badges: [{ text: "b", tone: "rainbow" }] }] }, IDS), /rows/);
  assert.match(validateView("list", { rows: [{ id: "a", title: "A", icon: "not-an-icon" }] }, IDS), /rows/);
  assert.match(validateView("actions", { actions: [] }, IDS), /action/);
  assert.match(validateView("detail", { fields: [{ label: "L", value: 7 }] }, IDS), /fields/);
  assert.match(validateView("list", { rows: "no" }, IDS), /rows/);
  assert.match(validateView("list", "no", IDS), /object/);
  assert.equal(validateView("list", { rows: [{ id: "a", title: "A" }] }, IDS), null);
  assert.match(validateActionResult({ open: { view: "nope" } }, IDS), /open\.view/);
  assert.match(validateActionResult({ notice: 7 }, IDS), /notice/);
  assert.equal(validateActionResult(undefined, IDS), null);
});

test("V-012 views stay read-only and use only the gateway key with documented read calls", async () => {
  const { api, requests } = makeViewHarness();
  /** @type {unknown[]} */ const answers = [];
  for (const id of IDS.filter((view) => KINDS[view] !== "custom")) answers.push(await api.viewData(id, id === "quota" ? { provider: "codex" } : id === "skill" ? { name: "magpie-api" } : id === "resource-detail" ? { type: "mcp", name: "github" } : {}));
  answers.push(await api.viewAction("dashboard-list", "refresh"));
  assert.ok(requests.length > 0);
  assert.equal(requests.every((request) => request.headers && request.headers.Authorization === "Bearer test-key"), true, "every gateway read carries the one gateway key");
  const posts = requests.filter((request) => request.method !== "GET");
  assert.equal(posts.every((request) => {
    if (request.method !== "POST") return false;
    const rpc = JSON.parse(request.body || "{}");
    if (request.url.endsWith("/mcp/magpie/hub")) return rpc.method === "tools/list" || (rpc.method === "tools/call" && rpc.params && rpc.params.name === "get_skill");
    if (request.url.endsWith("/mcp/magpie/memory")) return rpc.method === "tools/call" && rpc.params && rpc.params.name === "memory_search";
    return false;
  }), true, "only read-only MCP calls are posted");
  assert.equal(requests.filter((request) => request.url.includes("/v1/magpie/usage/requests")).every((request) => request.method === "GET" && /period=today/.test(request.url)), true);
  const shown = JSON.stringify(answers);
  assert.equal(shown.includes("test-key"), false);
  assert.equal(ext.settings.some((item) => item.key === "managementCredential"), false, "no management key setting remains");
  assert.equal(requests.some((request) => /\/api\//.test(new URL(request.url).pathname)), false, "the web management API is never called");
});

test("V-013 the same core still answers the frozen contract's model listing", async () => {
  const h = makeHarness({ network: { async request() { return { status: 200, body: '{"data":[{"id":"provider/model"}]}' }; } } });
  const result = await h.api.listModels();
  assert.equal(result.code, undefined);
  assert.equal(result.models[0].id, "provider/model");
  assert.equal(typeof core.createPluginApi, "function");
});

test("V-014 totals are weighted by account limit and bonus and token windows are excluded", async () => {
  const quotaData = { data: [
    { provider: "workbuddy", name: "WorkBuddy", user: "small", windows: [{ name: "Total credits", used: 50, remaining: 50, amount: 50, limit: 100, unit: "credits" }] },
    { provider: "workbuddy", name: "WorkBuddy", user: "large", windows: [{ name: "Total credits", used: 10, remaining: 90, amount: 90, limit: 900, unit: "credits" }, { name: "签到", amount: 50, limit: 50, unit: "credits", aside: true }] }
  ] };
  const { api } = makeViewHarness({ quotaData });
  const view = await api.viewData("dashboard-list");
  assert.equal(view.rows.length, 2, "the mode row and the one provider");
  const total = view.rows.find((row) => row.id === "workbuddy");
  assert.deepEqual(total.badges, [{ text: "剩余 86%", tone: "success" }]);
  assert.equal(total.end, undefined);
  assert.match(total.subtitle, /剩余 860 \/ 总积分 1,000/);
  const group = api.groupQuotas((await api.listQuotas()).entries)[0];
  assert.equal(group.summary.amount, 140);
  assert.equal(group.summary.limit, 1000);
  assert.equal(group.summary.remaining, 86);
});

test("V-015 a remaining-style display string never overrides the canonical used amount", async () => {
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "officeace", name: "OfficeAce", user: "real-account", windows: [
      { name: "总积分", used: 86, remaining: 14, amount: 300, limit: 350, unit: "积分", display: "50 / 350" },
      { name: "新用户专属福利", used: 100, amount: 300, limit: 300, aside: true },
      { name: "每日签到有礼", used: 0, limit: 50, aside: true }
    ] }
  ] } });
  const detail = await api.viewData("quota", { provider: "officeace" });
  assert.equal(detail.rows[0].title, "real-account");
  assert.equal(detail.rows[0].subtitle, "剩余 50 / 总积分 350");
  assert.deepEqual(detail.rows[0].badges, [{ text: "剩余 14.29%", tone: "warning" }]);
  assert.doesNotMatch(JSON.stringify(detail), /新用户|签到/);
});

test("V-016 missing/error readings are unknown, never zero or a misleading full total", async () => {
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "x", name: "X", user: "failed", error: "expired", windows: [{ name: "总积分", amount: 0, limit: 500, unit: "积分", used: 0 }] },
    { provider: "x", name: "X", user: "empty", windows: [] }
  ] } });
  const data = await api.viewData("dashboard-list");
  const row = data.rows.find((item) => item.id === "x");
  assert.match(row.subtitle, /暂无可用读数/);
  assert.doesNotMatch(row.subtitle, /[━─]/);
  assert.deepEqual(row.badges, [{ text: "1 个账号异常", tone: "danger" }]);
  assert.equal(row.end, undefined);
  const detail = await api.viewData("quota", { provider: "x" });
  assert.equal(detail.rows[0].subtitle, "额度未知（读取失败）");
  assert.equal(detail.rows[1].subtitle, "总积分未知");
});

test("V-017 different quota units cannot be added or averaged", async () => {
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "x", name: "X", windows: [{ name: "Total credits", amount: 50, limit: 100, unit: "credits" }] },
    { provider: "x", name: "X", windows: [{ name: "Tokens", amount: 0, limit: 2000000, unit: "tokens" }] }
  ] } });
  const data = await api.viewData("dashboard-list");
  const row = data.rows.find((item) => item.id === "x");
  assert.match(row.subtitle, /无法合并/);
  assert.doesNotMatch(row.subtitle, /[━─]/);
});

test("V-018 API-key-like account names are hidden and public quota tool results stay anonymous", async () => {
  const keyish = ["s", "k", "-", "do-not-render-this-value"].join("");
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "om", name: "OM", user: keyish, balance: "$1.20", windows: [] },
    { provider: "om", name: "OM", user: "plain-key-label", balance: "$2.30", windows: [] }
  ] } });
  const detail = await api.viewData("quota", { provider: "om" });
  assert.equal(detail.rows[0].title, "密钥账号");
  assert.equal(detail.rows[1].title, "plain-key-label");
  assert.equal(JSON.stringify(detail).includes(keyish), false);
  const tool = await api.listQuotas();
  assert.equal(JSON.stringify(tool).includes("plain-key-label"), false);
  assert.equal(tool.entries.every((entry) => !("user" in entry)), true);
  const dashboard = await api.viewData("dashboard-list");
  const row = dashboard.rows.find((item) => item.id === "om");
  assert.equal(row.subtitle, undefined);
  assert.equal(row.end, undefined);
  assert.deepEqual(row.badges, [{ text: "$3.50", tone: "success" }]);
});

test("V-020 missing total credits never falls back to WorkBuddy token estimates", async () => {
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "workbuddy", name: "WorkBuddy", user: "named-account", windows: [
      { name: "Extra credits", amount: 0, limit: 500, unit: "credits", aside: true },
      { name: "deepseek tokens (est.)", used: 10, remaining: 90, amount: 200, limit: 2000 }
    ] }
  ] } });
  const dashboard = await api.viewData("dashboard-list");
  const row = dashboard.rows.find((item) => item.id === "workbuddy");
  assert.match(row.subtitle, /暂无可用读数/);
  assert.doesNotMatch(row.subtitle, /tokens|500|2000|[━─]/);
  const detail = await api.viewData("quota", { provider: "workbuddy" });
  assert.equal(detail.rows[0].title, "named-account");
  assert.equal(detail.rows[0].subtitle, "总积分未知");
});

test("V-021 stale and zero-limit readings stay explicit and fit the native view contract", async () => {
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "workbuddy", name: "WorkBuddy", user: "cached", readError: "vendor unavailable", windows: [{ name: "Total credits", limit: 100, amount: 25, unit: "credits" }] },
    { provider: "officeace", name: "OfficeAce", user: "zero", windows: [{ name: "总积分", limit: 0, amount: 0, unit: "积分" }] }
  ] } });
  const view = await api.viewData("dashboard-list");
  const cached = view.rows.find((row) => row.id === "workbuddy");
  assert.match(cached.subtitle, /剩余 75 \/ 总积分 100/);
  assert.ok(cached.badges.some((badge) => badge.text === "含缓存读数"));
  const zero = view.rows.find((row) => row.id === "officeace");
  assert.match(zero.subtitle, /剩余 0 \/ 总积分 0/);
  assert.doesNotMatch(zero.subtitle, /[━─]/);
  assert.doesNotMatch(zero.subtitle, /NaN|Infinity/);
  assert.equal(validateView("list", view, IDS), null);
});

test("V-019 exact zero and full ratios retain their endpoints and details do not show subwindows", async () => {
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "empty", name: "Empty", windows: [{ name: "总积分", amount: 100, limit: 100, unit: "credits" }] },
    { provider: "full", name: "Full", windows: [{ name: "总积分", amount: 0, limit: 100, unit: "credits" }] }
  ] } });
  const data = await api.viewData("dashboard-list");
  assert.match(data.rows.find((row) => row.id === "empty").subtitle, /剩余 0 \/ 总积分 100/);
  assert.match(data.rows.find((row) => row.id === "full").subtitle, /剩余 100 \/ 总积分 100/);
  assert.doesNotMatch(JSON.stringify(data), /[━─]/);
  assert.equal(validateView("list", data, IDS), null);
});

test("V-022 the native list the panel falls back to answers every module and stays a plain list", async () => {
  const { api } = makeViewHarness();
  assert.equal(KINDS["dashboard-list"], "list");
  const list = await api.viewData("dashboard-list");
  assert.equal(validateView("list", list, IDS), null);
  assert.deepEqual(list.rows.map((row) => row.id), ["quota-mode", "workbuddy", "om", "codex", "ac"]);
  assert.deepEqual(list.actions, moduleActions("quotas"));
  const switched = await api.viewAction("dashboard-list", "module-usage");
  assert.equal(validateActionResult(switched, IDS), null);
  const usage = await api.viewData("dashboard-list");
  assert.equal(usage.rows[0].id, "usage-summary");
  assert.deepEqual(usage.actions, moduleActions("usage"));
  const { api: partial } = makeViewHarness({ usageData: null });
  const broken = await partial.viewData("dashboard-list");
  assert.equal(validateView("list", broken, IDS), null);
  assert.deepEqual(broken.rows.map((row) => row.id), ["quota-mode", "workbuddy", "om", "codex", "ac"]);
});

test("V-023 the usage summary row toggles costs between USD and CNY", async () => {
  const { api } = makeViewHarness({ fx: { rate: async () => 7.2 } });
  await api.viewAction("dashboard-list", "module-usage");
  const usage = await api.viewData("dashboard-list");
  const summary = usage.rows.find((row) => row.id === "usage-summary");
  assert.deepEqual(summary.badges, [
    { text: "美元 $22.50", tone: "success" },
    { text: "积分 0", tone: "warning" },
    { text: "568 次 · Token 75M", tone: "neutral" },
    { text: "输入 7M · 输出 679K · 缓存 67M · 90%", tone: "info" }
  ]);
  assert.equal(summary.subtitle, undefined, "the totals are tags, not a line of small text");
  assert.deepEqual(summary.actions, [{ id: "toggle-currency", label: "切换到人民币" }]);
  assert.equal(usage.rows.find((row) => row.id === "workbuddy/M4").badges[0].text, "$1.90");
  assert.equal(validateView("list", usage, IDS), null);
  const toggled = await api.viewAction("dashboard-list", "toggle-currency");
  assert.equal(validateActionResult(toggled, IDS), null);
  const cnyUsage = await api.viewData("dashboard-list");
  const cnySummary = cnyUsage.rows.find((row) => row.id === "usage-summary");
  assert.deepEqual(cnySummary.badges[0], { text: "人民币 ¥162.00", tone: "danger" });
  assert.deepEqual(cnySummary.actions, [{ id: "toggle-currency", label: "切换到美元" }]);
  assert.equal(cnyUsage.rows.find((row) => row.id === "workbuddy/M4").badges[0].text, "¥13.68");
  const { api: fallback } = makeViewHarness({ fx: { rate: async () => null } });
  await fallback.viewAction("dashboard-list", "module-usage");
  await fallback.viewAction("dashboard-list", "toggle-currency");
  const fallbackView = await fallback.viewData("dashboard-list");
  assert.equal(fallbackView.rows.find((row) => row.id === "usage-summary").badges[0].text, "人民币 ¥162.00", "a failed rate lookup falls back to 7.2");
});


test("V-029 every module is switched from the footer buttons, the current one checked", async () => {
  const { api } = makeViewHarness();
  const MODULES = ["quotas", "usage", "models", "skill", "mcp", "memory"];
  for (const mod of MODULES) {
    assert.deepEqual(await api.viewAction("dashboard-list", `module-${mod}`), {});
    const data = await api.viewData("dashboard-list");
    assert.equal(validateView("list", data, IDS), null);
    assert.deepEqual(data.actions.slice(0, MODULE_BUTTONS.length), moduleActions(mod), `${mod}: six footer buttons, the current one checked`);
    assert.equal(data.rows.some((row) => row.id === "module-switch" || /^module-/.test(row.id)), false, `${mod}: no module menu row in the list`);
  }
});

test("V-030 the pager comes last in the footer, and a source list keeps its way back first", async () => {
  const models = Array.from({ length: 12 }, (_, i) => ({ id: `model-${i + 1}`, display_name: `Model ${i + 1}`, owned_by: "ac" }));
  const skills = Array.from({ length: 12 }, (_, i) => ({ name: `s-${String(i + 1).padStart(2, "0")}`, description: `skill ${i + 1}`, repo: "org/big", check: { commit: "abcdef1234567890" } }));
  const { api } = makeViewHarness({ modelData: { data: models }, libraryData: { skills } });
  await api.viewAction("dashboard-list", "module-models");
  const first = await api.viewData("dashboard-list");
  assert.deepEqual(first.actions, [
    ...moduleActions("models"),
    { id: "models-prev", label: "上一页", disabled: true },
    { id: "models-next", label: "下一页", disabled: false }
  ], "the module buttons come first and the pager stays last");
  assert.deepEqual(await api.viewAction("dashboard-list", "models-next"), {});
  const second = await api.viewData("dashboard-list");
  assert.deepEqual(second.rows.map((row) => row.id), ["model-11", "model-12"]);
  assert.deepEqual(second.actions.slice(-2).map((action) => [action.id, action.disabled]), [["models-prev", false], ["models-next", true]]);
  // A source's own list has the way back first, then the pager.
  const group = await api.viewData("skill-group", { source: "org/big" });
  assert.deepEqual(group.actions.map((action) => action.id), ["back", "skill-group-prev", "skill-group-next"]);
  assert.deepEqual(group.actions[0].open, { view: "dashboard-list" });
  assert.deepEqual(await api.viewAction("skill-group", "skill-group-next", { params: { source: "org/big" } }), {});
  const groupSecond = await api.viewData("skill-group", { source: "org/big" });
  assert.deepEqual(groupSecond.rows.map((row) => row.id), ["skill-find", "skill:s-11", "skill:s-12"]);
  assert.equal(groupSecond.actions.find((action) => action.id === "skill-group-next").disabled, true);
  // After turning a page the module buttons still switch away directly.
  assert.deepEqual(await api.viewAction("dashboard-list", "module-memory"), {});
  const memory = await api.viewData("dashboard-list");
  assert.equal(memory.rows[0].id, "memory-find");
  assert.deepEqual(memory.actions.slice(0, MODULE_BUTTONS.length), moduleActions("memory"));
});

test("V-031 quota and memory row tags fit a narrow phone, and whatever cannot is written into the row instead of being lost", async () => {
  const { textWidth, phoneRow, PHONE_TEXT_WIDTH } = core;
  const measure = (/** @type {any} */ row) => (row.badges || []).reduce((sum, badge, index) => sum + textWidth(badge.text) + 16 + (index ? 6 : 0), 0);
  const shownTime = (/** @type {any} */ row) => row.end || (row.subtitle || "").split("\n").pop();
  const now = Date.now();
  const memoryData = { memories: [
    { id: "m_many", text: "正文", why: "很多标签", kind: "fact", scope: "everywhere", tags: ["kettu-project-a", "alpha", "beta", "gamma"], updated: "2026-12-20T10:00:00Z" },
    { id: "m_two", text: "短", why: "", kind: "rule", scope: "everywhere", tags: [], updated: "2026-12-20T09:00:00Z" }
  ] };
  const quotaData = { data: [
    { provider: "codex", name: "ChatGPT", user: "codex@example.test", windows: [
      { name: "5 hours", used: 69, remaining: 31, resetsAt: new Date(now + 3 * 3600000).toISOString() },
      { name: "7 days", used: 15, remaining: 85, resetsAt: new Date(now + 5 * 86400000).toISOString() },
      { name: "30 days", used: 40, remaining: 60, resetsAt: new Date(now + 20 * 86400000).toISOString() },
      { name: "monthly premium requests", used: 90, remaining: 10, resetsAt: new Date(now + 12 * 86400000).toISOString() }
    ] }
  ] };
  const usageData = { period: "today", calls: 3, errors: 0, cost: 123456.78, credits: 987654.5, input: 123456789, output: 9876543, cache_read: 12345678,
    models: [{ name: "m", provider: "p", calls: 3, cost: 12345.67, input: 123456789, output: 9876543, cache_read: 12345678 }] };
  const { api } = makeViewHarness({ memoryData, quotaData, usageData });
  const check = (/** @type {string} */ label, /** @type {any} */ data) => {
    assert.equal(validateView("list", data, IDS), null, label);
    for (const row of data.rows) {
      const primary = (row.actions || [])[0];
      const column = PHONE_TEXT_WIDTH - (primary && primary.open ? 26 : 0) - (row.end ? textWidth(row.end) + 12 : 0);
      assert.equal(measure(row) <= column, true, `${label}: the tags of ${row.id} fit beside the rest of the row`);
    }
  };
  check("quotas", await api.viewData("dashboard-list"));
  check("quota detail", await api.viewData("quota", { provider: "codex" }));
  for (const mod of ["models", "memory"]) {
    await api.viewAction("dashboard-list", `module-${mod}`);
    check(mod, await api.viewData("dashboard-list"));
  }
  // A quota row with more windows than fit keeps three percentages as tags and names the fourth, with its own.
  await api.viewAction("dashboard-list", "module-quotas");
  const quota = (await api.viewData("dashboard-list")).rows.find((row) => row.id === "codex");
  assert.deepEqual(quota.badges.map((badge) => badge.text), ["5h 31%", "7d 85%", "30d 60%"]);
  assert.match(quota.subtitle, /monthly premium requests 10%/);
  // A memory row whose tags and time cannot share the width keeps all its tags and moves the time.
  await api.viewAction("dashboard-list", "module-memory");
  const memory = (await api.viewData("dashboard-list")).rows.find((row) => row.id === "m_many");
  assert.deepEqual(memory.badges.map((badge) => badge.text), ["事实", "项目 a", "alpha beta gamma"]);
  assert.equal(memory.end, undefined);
  assert.match(shownTime(memory), /^\d{2}-\d{2} \d{2}:\d{2}$/);
  const two = (await api.viewData("dashboard-list")).rows.find((row) => row.id === "m_two");
  assert.match(two.end, /^\d{2}-\d{2} \d{2}:\d{2}$/, "a row with two tags keeps its time on the right");
  // A summary row with a huge amount keeps every total as a tag.
  await api.viewAction("dashboard-list", "module-usage");
  const usage = (await api.viewData("dashboard-list")).rows.find((row) => row.id === "usage-summary");
  assert.deepEqual(usage.badges.map((badge) => badge.text), ["美元 $123456.78", "积分 987,654.5", "3 次 · Token 146M", "输入 123M · 输出 10M · 缓存 12M · 9%"]);
  assert.equal(usage.subtitle, undefined);
  // The trimmer itself, on rows no view builds.
  const plain = { id: "x", title: "X", badges: [{ text: "短" }, { text: "短" }], subtitle: "正文", end: "12-20 10:00", actions: [{ id: "open", label: "查看", open: { view: "dashboard-list" } }] };
  assert.equal(phoneRow(plain), plain, "a row that fits is returned as it is");
  const wide = phoneRow({ id: "y", title: "Y", badges: [{ text: "宽".repeat(30) }, { text: "短" }], subtitle: "正文" });
  assert.deepEqual(wide.badges, [{ text: "短" }], "a tag that cannot fit is taken off");
  assert.equal(wide.subtitle, `${"宽".repeat(30)}\n正文`, "and joins the subtitle's first line");
  const moved = phoneRow({ id: "z", title: "Z", badges: [{ text: "宽".repeat(30) }], subtitle: "正文", end: "12-20 10:00" });
  assert.equal(moved.badges, undefined);
  assert.equal(moved.end, undefined);
  assert.equal(moved.subtitle, `${"宽".repeat(30)}\n正文\n12-20 10:00`);
  const full = phoneRow({ id: "w", title: "W", badges: [{ text: "宽".repeat(30) }], subtitle: "长".repeat(300), end: "12-20 10:00" });
  assert.equal(full.badges, undefined);
  assert.equal(full.end, undefined);
  assert.equal(full.subtitle.startsWith(`${"宽".repeat(30)}\n`), true, "a tag that moved into a full subtitle is kept");
  assert.equal(full.subtitle.endsWith("\n12-20 10:00"), true, "and so is the right-hand text");
  assert.equal(full.subtitle.length <= 300, true);
});

test("V-032 a reset-less single window keeps its text, capabilities are written in full, and the quota list stays within 200 rows", async () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ provider: `p${i}`, name: `P${i}`, windows: [{ name: "5 hours", used: 69, remaining: 31 }] }));
  const modelData = { data: [{ id: "wide/model", display_name: "Wide", owned_by: "ac", modalities: { input: ["image", "audio", "video", "pdf"], output: ["text", "image"] } }] };
  const { api } = makeViewHarness({ quotaData: { data: many }, modelData });
  const quotas = await api.viewData("dashboard-list");
  assert.equal(validateView("list", quotas, IDS), null, "the quota list fits Kettu's row limit");
  assert.equal(quotas.rows.length, 200, "the mode row and 199 providers");
  assert.equal(quotas.rows.find((row) => row.id === "p0").subtitle, "5h 剩余 31%", "a single-window row without a reset time keeps its value as text");
  await api.viewAction("dashboard-list", "module-models");
  const wide = (await api.viewData("dashboard-list")).rows.find((row) => row.id === "wide/model");
  assert.deepEqual(wide.badges, [{ text: "ac", tone: "success" }]);
  assert.equal(wide.subtitle.split("\n")[1], "图片 · 音频 · 视频 · PDF · 图片输出", "every capability is written, none cut");
});

test("V-033 the plugin page is a native detail view with connection, counts and injection, no inner actions", async () => {
  const { api } = makeViewHarness();
  const inject = { protocol: "gemini", autoMinutes: 30, last: { protocol: "gemini", at: "2026-12-24T10:00:00Z", ok: true, count: 2, provider: "p-magpie", reason: "manual", error: "" } };
  const data = await api.viewData("status", {}, { locale: "zh-CN", inject });
  assert.equal(validateView("detail", data, IDS), null, validateView("detail", data, IDS));
  assert.equal(data.title, "Magpie");
  assert.equal(data.icon, "info");
  assert.equal(data.subtitle, "已连接到 Magpie 网关。");
  assert.equal(data.refreshSeconds >= 5 && data.refreshSeconds <= 86400, true, "refreshSeconds stays inside Kettu's range");
  assert.deepEqual(data.badges, [
    { text: "已连接", tone: "success" },
    { text: "已注入 2 个模型", tone: "success" }
  ]);
  assert.deepEqual(data.fields.map((field) => field.label), ["运行状态", "网关地址", "额度读数", "模型数", "Skill", "MCP 服务", "记忆（最近）", "模型注入", "插件版本"]);
  const value = (label) => data.fields.find((field) => field.label === label);
  assert.equal(value("运行状态").value, "已连接");
  assert.deepEqual(value("网关地址"), { label: "网关地址", value: "http://192.0.2.10:3430", mono: true });
  assert.equal(value("额度读数").value, "4 个供应商 · 5 个账号");
  assert.equal(value("模型数").value, "1 个");
  assert.equal(value("Skill").value, "1 个来源 · 1 个 Skill");
  assert.equal(value("MCP 服务").value, "2 个");
  assert.equal(value("记忆（最近）").value, "2 条");
  assert.equal(value("模型注入").value, "已注入 2 个模型 · 协议 gemini · 每 30m 自动注入");
  assert.equal(value("插件版本").value, "0.22.9");
  assert.equal(value("插件版本").mono, true);
  assert.equal(value("修复提示"), undefined, "a connected view needs no fix hint");
  assert.equal("actions" in data, false, "Kettu draws the plugin actions below the card, never inside the view");
  const english = await api.viewData("status", {}, { locale: "en", inject });
  assert.equal(validateView("detail", english, IDS), null);
  assert.equal(english.subtitle, "Connected to the Magpie gateway.");
  assert.deepEqual(english.badges[0], { text: "Connected", tone: "success" });
  assert.deepEqual(english.badges[1], { text: "Injected 2 models", tone: "success" });
  assert.equal(english.fields.find((field) => field.label === "Status").value, "Connected");
  assert.equal(english.fields.find((field) => field.label === "Gateway address").value, "http://192.0.2.10:3430");
  assert.equal(english.fields.find((field) => field.label === "Quota readings").value, "4 providers · 5 accounts");
  assert.equal(english.fields.find((field) => field.label === "Models").value, "1");
  assert.equal(english.fields.find((field) => field.label === "Skill").value, "1 source · 1 skill");
  assert.equal(english.fields.find((field) => field.label === "MCP servers").value, "2");
  assert.equal(english.fields.find((field) => field.label === "Memories (latest)").value, "2");
  assert.equal(english.fields.find((field) => field.label === "Model injection").value, "Injected 2 models · gemini · auto every 30m");
  assert.equal(english.fields.find((field) => field.label === "Plugin version").value, "0.22.9");
  assert.equal("actions" in english, false);
  const uninjected = await makeViewHarness().api.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(uninjected.fields.find((field) => field.label === "模型注入").value, "未注入（在 Magpie 面板的模型模块注入）");
  const failedInject = await makeViewHarness().api.viewData("status", {}, { locale: "en", inject: { last: { at: "2026-12-24T10:00:00Z", ok: false, count: 0, error: "PROVIDERS_UNAVAILABLE" } } });
  assert.deepEqual(failedInject.badges[1], { text: "Injection failed", tone: "danger" });
  assert.match(failedInject.fields.find((field) => field.label === "Model injection").value, /PROVIDERS_UNAVAILABLE/);
});

test("V-034 the status view explains missing configuration without touching the gateway", async () => {
  const requests = [];
  const host = {
    requests,
    credentials: { async read() { throw new Error("unconfigured"); } },
    network: { async request(request) { requests.push(request); return { status: 200, body: "{}" }; } }
  };
  const missingKeyApi = createPluginApi({ defaultOrigin: "http://192.0.2.10:3430", host });
  Object.assign(host, createGatewayAdapters(missingKeyApi));
  const missingKey = await missingKeyApi.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(validateView("detail", missingKey, IDS), null);
  assert.equal(missingKey.subtitle, "尚未配置网关地址或 API 密钥，请在插件设置中填写。");
  assert.deepEqual(missingKey.badges, [{ text: "未配置", tone: "warning" }]);
  assert.equal(missingKey.fields.find((field) => field.label === "运行状态").value, "未配置");
  assert.equal(missingKey.fields.find((field) => field.label === "网关地址").value, "http://192.0.2.10:3430");
  assert.match(missingKey.fields.find((field) => field.label === "修复提示").value, /网关 API 密钥/);
  assert.equal(missingKey.fields.find((field) => field.label === "修复提示").value.length <= 500, true);
  assert.equal("actions" in missingKey, false, "the unconfigured branch also carries no actions");
  assert.equal(requests.length, 0, "no gateway request is made before the settings are complete");

  const noOriginApi = createPluginApi({ defaultOrigin: "", host });
  Object.assign(host, createGatewayAdapters(noOriginApi));
  const missingOrigin = await noOriginApi.viewData("status", {}, { locale: "en" });
  assert.equal(validateView("detail", missingOrigin, IDS), null);
  assert.deepEqual(missingOrigin.badges, [{ text: "Not configured", tone: "warning" }]);
  assert.equal(missingOrigin.fields.find((field) => field.label === "Status").value, "Not configured");
  assert.equal(missingOrigin.fields.find((field) => field.label === "Gateway address").value, "Not configured");
  assert.equal(missingOrigin.fields.find((field) => field.label === "Gateway address").mono, undefined);
  assert.match(missingOrigin.fields.find((field) => field.label === "Hint").value, /gateway address/);
  assert.equal(requests.length, 0);
});

test("V-035 the status view reports an unreachable or refused gateway with an actionable hint", async () => {
  const failing = (/** @type {number} */ status) => makeViewHarness({
    network: { async request() { return { status, headers: { "content-type": "application/json" }, body: "{}" }; } }
  }).api;
  const server = await failing(503).viewData("status", {}, { locale: "zh-CN" });
  assert.equal(validateView("detail", server, IDS), null);
  assert.deepEqual(server.badges, [{ text: "连接失败", tone: "danger" }]);
  assert.equal(server.fields.find((field) => field.label === "运行状态").value, "连接失败（GATEWAY_SERVER_ERROR）");
  assert.match(server.subtitle, /GATEWAY_SERVER_ERROR/);
  assert.match(server.fields.find((field) => field.label === "修复提示").value, /重试/);
  assert.match(server.fields.find((field) => field.label === "额度读数").value, /读取失败：GATEWAY_SERVER_ERROR/);
  assert.equal(JSON.stringify(server).includes("test-key"), false);
  const denied = await failing(401).viewData("status", {}, { locale: "en" });
  assert.equal(validateView("detail", denied, IDS), null);
  assert.deepEqual(denied.badges, [{ text: "Connection failed", tone: "danger" }]);
  assert.equal(denied.fields.find((field) => field.label === "Status").value, "Connection failed (AUTH_UNAUTHORIZED)");
  assert.match(denied.fields.find((field) => field.label === "Hint").value, /API key/);
  const offline = makeViewHarness({ network: { async request() { throw new Error("offline"); } } }).api;
  const unreachable = await offline.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(validateView("detail", unreachable, IDS), null);
  assert.equal(unreachable.fields.find((field) => field.label === "运行状态").value, "连接失败（GATEWAY_UNAVAILABLE）");
  assert.match(unreachable.fields.find((field) => field.label === "修复提示").value, /无法连接网关/);
});

test("V-036 the status view refreshes its caches without inner actions and names missing permissions", async () => {
  const { api, requests } = makeViewHarness();
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugin.json"), "utf8"));
  assert.deepEqual(manifest.extensions["sh.kettu"].actions.map((action) => action.id), ["open-magpie-panel", "refresh-magpie-status"], "the top-level actions stay below the card");
  await api.viewData("status", {}, { locale: "zh-CN" });
  const quotasReads = () => requests.filter((request) => request.url.includes("/v1/magpie/quotas")).length;
  const before = quotasReads();
  const open = await api.viewAction("status", "open-panel", { locale: "en" });
  assert.deepEqual(open, { notice: "Done" }, "the view has no open-panel button any more");
  assert.equal(validateActionResult(open, IDS), null);
  await api.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(quotasReads(), before, "a quick reread reuses the snapshot");
  const refresh = await api.viewAction("status", "refresh", { locale: "zh-CN" });
  assert.deepEqual(refresh, { notice: "状态已刷新" });
  assert.equal(validateActionResult(refresh, IDS), null);
  const next = await api.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(validateView("detail", next, IDS), null);
  assert.equal(quotasReads(), before + 1, "refresh drops the cached reading so the next view.data reads the gateway again");
  assert.deepEqual(await api.viewAction("status", "refresh", { locale: "en" }), { notice: "Status refreshed" });
  const unknown = await api.viewAction("status", "nope", { locale: "en" });
  assert.deepEqual(unknown, { notice: "Done" });
  assert.equal(validateActionResult(unknown, IDS), null);
  // A key without Library or memory permissions still shows a connected gateway and names the missing permission.
  const limited = makeViewHarness({ network: { async request(request) {
    const p = request.url.replace(/^https?:\/\/[^/]+/, "");
    if (p.startsWith("/v1/magpie/admin/library") || p === "/mcp/magpie/memory" || p === "/mcp/magpie/hub") return { status: 403, headers: {}, body: "{}" };
    const body = p.startsWith("/v1/magpie/quotas") ? QUOTAS : p === "/v1/models" ? MODELS : {};
    return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  } } }).api;
  const view = await limited.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(validateView("detail", view, IDS), null);
  assert.equal(view.badges[0].text, "已连接", "the gateway is reachable even when the key lacks a permission");
  assert.equal("actions" in view, false);
  assert.match(view.fields.find((field) => field.label === "Skill").value, /可写资源库/);
  assert.match(view.fields.find((field) => field.label === "记忆（最近）").value, /任何电脑可用记忆/);
});

test("Refreshing status invalidates a pending snapshot even when the old read finishes last", async () => {
  const { api, host } = makeViewHarness();
  const original = host.network.request, delayed = Promise.withResolvers();
  let reads = 0;
  host.network.request = async req => {
    if (req.path !== "/v1/models") return original(req);
    const count = ++reads;
    if (count === 1) await delayed.promise;
    return { status: 200, headers: {}, body: JSON.stringify({ data: Array.from({ length: count }, (_, i) => ({ id: `model-${i}` })) }) };
  };
  const count = async () => (await api.viewData("status")).fields.find(field => field.label === "模型数").value;
  const first = count();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  await api.viewAction("status", "refresh");
  assert.equal(await count(), "2 个");
  delayed.resolve();
  assert.equal(await first, "2 个");
  assert.equal((await api.inspectState()).modelCount, 2, "the shared model directory cannot roll back either");
  assert.equal(await count(), "2 个");
  assert.equal(reads, 2);
});

test("Overlapping Status prefers live quota counts over cache hits and honors Refresh", async () => {
  for (const scenario of ["cached", "live", "refreshed"]) {
    const { api: statusApi, host } = makeViewHarness();
    const modelsGate = Promise.withResolvers(), firstQuota = Promise.withResolvers(), secondQuota = Promise.withResolvers();
    let models = 0, quotas = 0;
    const unavailable = { status: 503, headers: {}, body: "{}" };
    host.network.request = async req => {
      if (req.path === "/v1/models" && ++models === 1) await modelsGate.promise;
      if (!req.path.startsWith("/v1/magpie/quotas")) return unavailable;
      const n = ++quotas;
      if (scenario === "live") await (n === 1 ? firstQuota : secondQuota).promise;
      if (scenario === "refreshed" && n === 2) return unavailable;
      return { status: 200, headers: {}, body: JSON.stringify({ data: QUOTAS.data.slice(0, n).map((entry, i) => ({ ...entry, provider: `provider-${i}` })) }) };
    };
    const read = () => statusApi.viewData("status", {}, { locale: "en" });
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const field = view => view.fields.find(item => item.label === "Quota readings").value;
    const older = read();
    await tick();
    assert.equal(quotas, 1);
    if (scenario === "refreshed") await statusApi.viewAction("status", "refresh");
    const next = read();
    await tick();
    if (scenario === "live") {
      assert.equal(quotas, 2);
      firstQuota.resolve();
      await tick();
      secondQuota.resolve();
    }
    const newer = await next;
    modelsGate.resolve();
    const view = await older;
    if (scenario === "cached") {
      assert.equal(quotas, 1);
      assert.equal(field(newer), "1 provider · 1 account (cached)");
      assert.equal(newer.badges[0].text, "Connection failed", "cached quota alone does not prove connectivity");
      assert.equal(field(view), "1 provider · 1 account");
      assert.equal(view.badges[0].text, "Connected", "quota is the only live success in the first read");
    } else if (scenario === "live") {
      assert.equal(field(newer), "2 providers · 2 accounts");
      assert.equal(field(view), field(newer), "a newer live count still wins");
      assert.equal(view.badges[0].text, "Connected");
    } else {
      assert.match(field(view), /Unavailable: GATEWAY_SERVER_ERROR/);
      assert.equal(view.badges[0].text, "Connection failed", "explicit Refresh discards the pre-refresh live count");
    }
  }
});

test("A newer Models failure does not hide an overlapping in-budget success unless refreshed", async () => {
  for (const invalidate of [false, true]) {
    const { api, host } = makeViewHarness();
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    const original = host.network.request;
    let modelReads = 0;
    host.network.request = async req => {
      if (req.path !== "/v1/models") return original(req);
      if (++modelReads !== 1) return { status: 503, headers: {}, body: "{}" };
      started.resolve();
      await gate.promise;
      return { status: 200, headers: {}, body: JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }) };
    };
    const read = async () => (await api.viewData("status", {}, { locale: "en" })).fields.find(field => field.label === "Models").value;
    const older = read();
    await started.promise;
    if (invalidate) await api.viewAction("status", "refresh");
    const failure = await read();
    assert.match(failure, /Unavailable: GATEWAY_SERVER_ERROR/);
    gate.resolve();
    assert.equal(await older, invalidate ? failure : "2");
    assert.equal(await read(), failure, "the merged display must not cache a failed snapshot as complete");
    assert.equal(modelReads, 3);
  }
});

test("Status ignores failing or stalled Instructions without weakening the command catalog", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const unavailable = { status: 503, headers: {}, body: "{}" };
  for (const stalled of [false, true]) {
    const { api, host } = makeViewHarness();
    const original = host.network.request, gate = Promise.withResolvers();
    let instructions = 0;
    host.network.request = req => {
      if (!req.path.endsWith("/instructions")) return original(req);
      instructions++;
      return stalled ? gate.promise : Promise.resolve(unavailable);
    };
    let settled = false;
    const catalog = api.commandCatalog().then(result => { settled = true; return result; });
    await new Promise(resolve => setImmediate(resolve));
    const deadline = Date.now() + 25;
    const status = api.viewData("status", {}, { locale: "en", deadline });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(25);
    const view = await status;
    assert.equal(view.fields.find(field => field.label === "Skill").value, "1 source · 1 skill");
    assert.equal(view.fields.find(field => field.label === "MCP servers").value, "2");
    assert.equal(instructions, 1, "only the complete command catalog reads Instructions");
    if (stalled) assert.equal(settled, false, "Status returns independently of the waiting catalog");
    gate.resolve(unavailable);
    assert.equal((await catalog).code, "GATEWAY_SERVER_ERROR");
  }
});

test("Status preserves either catalog count when the other endpoint stalls", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  for (const stall of ["/v1/magpie/admin/library/skills", "/mcp/magpie/hub"]) {
    const { api, host } = makeViewHarness();
    const original = host.network.request;
    host.network.request = req => req.path === stall ? new Promise(() => {}) : original(req);
    const deadline = Date.now() + 25;
    const pending = api.viewData("status", {}, { locale: "en", deadline });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(25);
    const view = await pending;
    const skillsStalled = stall.endsWith("/skills");
    assert.equal(view.fields.find(field => field.label === "Skill").value, skillsStalled ? "Timed out" : "1 source · 1 skill");
    assert.equal(view.fields.find(field => field.label === "MCP servers").value, skillsStalled ? "2" : "Timed out");
  }
});

test("One stalled status section preserves completed reads and only falls back for the missing section", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  for (const withPrior of [false, true]) {
    const { api, host } = makeViewHarness();
    const gate = Promise.withResolvers();
    const field = (view, label) => view.fields.find(row => row.label === label).value;
    if (withPrior) {
      host.memory.query = async () => ({ entries: [{}] });
      assert.equal(field(await api.viewData("status"), "记忆（最近）"), "1 条");
      t.mock.timers.tick(11000);
    }
    const original = host.network.request;
    host.network.request = req => req.path === "/v1/models"
      ? { status: 200, headers: {}, body: JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }) } : original(req);
    host.memory.query = () => gate.promise;
    const pending = api.viewData("status", {}, { deadline: Date.now() + 25 });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(25);
    const view = await pending;
    assert.equal(view.badges[0].text, "已连接");
    assert.equal(field(view, "模型数"), "2 个");
    assert.match(field(view, "额度读数"), /5 个账号/);
    assert.match(field(view, "Skill"), /1 个 Skill/);
    assert.equal(field(view, "记忆（最近）"), withPrior ? "1 条（上次读数）" : "读取超时");
    host.memory.query = async () => ({ entries: [{}, {}] });
    assert.equal(field(await api.viewData("status"), "记忆（最近）"), "2 条", "timeout did not renew the old snapshot");
    gate.resolve({ entries: [{}, {}, {}] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(field(await api.viewData("status"), "记忆（最近）"), "2 条", "late completion cannot replace the new snapshot");
  }
});

test("Status timeout uses the newest successful section even when another section failed", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const models = view => view.fields.find(row => row.label === "Models").value;
  for (const overlap of [false, true]) {
    const { api, host } = makeViewHarness();
    const status = () => api.viewData("status", {}, { locale: "en" });
    const original = host.network.request, gate = Promise.withResolvers();
    let pass = 1, attempts = 0;
    host.network.request = async req => {
      if (req.path === "/v1/models") {
        const count = pass;
        attempts++;
        if (count === 1 && overlap) await gate.promise;
        if (count === 3) return new Promise(() => {});
        return { status: 200, headers: {}, body: JSON.stringify({ data: Array.from({ length: count }, (_, i) => ({ id: `model-${i}` })) }) };
      }
      if ((pass === 2 && req.path === "/mcp/magpie/memory") || pass === 3) return { status: 403, headers: {}, body: "{}" };
      return original(req);
    };
    const first = status();
    await new Promise(resolve => setImmediate(resolve));
    if (!overlap) {
      assert.equal(models(await first), "1");
      t.mock.timers.tick(61000);
    }
    pass = 2;
    const second = await status();
    assert.equal(models(second), "2");
    assert.match(second.fields.find(row => row.label === "Memories (latest)").value, /AUTH_UNAUTHORIZED/);
    if (overlap) { gate.resolve(); assert.equal(models(await first), "2"); }
    else t.mock.timers.tick(61000);
    pass = 3;
    const slow = status();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 3, "the partial snapshot cannot block another read");
    t.mock.timers.tick(5000);
    const fallback = await slow;
    assert.equal(models(fallback), "2 (cached)");
    assert.equal(fallback.badges[0].text, "Connection failed", "cached counts alone do not prove connectivity");
    pass = 4;
    assert.equal(models(await status()), "4");
    assert.equal(models(await status()), "4");
    assert.equal(attempts, 4, "only the complete recovery snapshot was reused");
  }
});

test("A newer status timeout can reuse a section before the older status settles, unless invalidated", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  for (const invalidate of [false, true]) {
    const { api, host } = makeViewHarness();
    const modelGate = Promise.withResolvers(), memoryGate = Promise.withResolvers();
    const models = view => view.fields.find(row => row.label === "Models").value;
    const original = host.network.request;
    if (invalidate) {
      assert.equal(models(await api.viewData("status", {}, { locale: "en" })), "1");
      t.mock.timers.tick(11000);
    }
    let pass = 1, attempts = 0, olderSettled = false;
    host.network.request = async req => {
      if (req.path === "/v1/models") {
        attempts++;
        if (pass === 1) {
          await modelGate.promise;
          return { status: 200, headers: {}, body: JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }) };
        }
        if (pass === 2) return new Promise(() => {});
        return original(req);
      }
      if (pass === 2) return { status: 403, headers: {}, body: "{}" };
      return original(req);
    };
    const query = host.memory.query;
    host.memory.query = input => pass === 1 ? memoryGate.promise : pass === 2 ? Promise.resolve({ code: "AUTH_UNAUTHORIZED" }) : query(input);
    const status = (ms = 200) => api.viewData("status", {}, { locale: "en", deadline: Date.now() + ms });
    const older = status().then(view => { olderSettled = true; return view; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 1);
    if (invalidate) await api.viewAction("status", "refresh");
    pass = 2;
    const newer = status(25);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    modelGate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(olderSettled, false, "the first status still waits on Memory");
    t.mock.timers.tick(25);
    const fallback = await newer;
    assert.equal(models(fallback), invalidate ? "Timed out" : "2 (cached)");
    assert.equal(fallback.badges[0].text, "Connection failed");
    pass = 3;
    assert.equal(models(await status()), "1", "an incomplete status must permit immediate recovery");
    memoryGate.resolve({ entries: [] });
    assert.equal(models(await older), "1", "an older completion cannot replace the newer snapshot");
    assert.equal(models(await status()), "1");
    assert.equal(attempts, 3);
  }
});

test("The five-second status request timer uses the prior count and permits immediate recovery", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const field = (view, label) => view.fields.find(row => row.label === label).value;
  for (const path of ["/v1/models", "/mcp/magpie/hub"]) {
    const { api, host } = makeViewHarness();
    const status = () => api.viewData("status", {}, { locale: "en" });
    const prior = await status();
    assert.equal(field(prior, "Models"), "1");
    t.mock.timers.tick(61000);
    const original = host.network.request;
    let attempts = 0;
    host.network.request = async req => {
      if (req.path !== path) return original(req);
      if (++attempts === 1) return new Promise(() => {});
      if (path.endsWith("/hub")) return original(req);
      return { status: 200, headers: {}, body: JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }) };
    };
    const started = Date.now();
    const slow = status();
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(5000);
    const result = await slow;
    assert.equal(Date.now() - started, 5000);
    assert.equal(result.badges[0].text, "Connected");
    const label = path.endsWith("/hub") ? "MCP servers" : "Models";
    assert.equal(field(result, label), field(prior, label) + " (cached)");
    assert.equal(field(result, "Skill"), field(prior, "Skill"));
    const retry = await status();
    assert.equal(attempts, 2, "a timeout is not a fresh status snapshot");
    assert.equal(field(retry, label), label === "Models" ? "2" : field(prior, label));
    t.mock.timers.tick(61000);
    host.network.request = async req => { if (req.path === path) throw new Error("offline"); return original(req); };
    assert.match(field(await status(), label), /Unavailable: GATEWAY_UNAVAILABLE/, "ordinary errors are not timeouts");
  }
});

test("A warm quota cache cannot establish a live connection or hide the repair hint", async () => {
  for (const warm of [false, true]) {
    const { api, host } = makeViewHarness();
    if (warm) await api.quotasStatus();
    const original = host.network.request;
    const calls = [];
    host.network.request = async req => { calls.push(req.path); throw new Error("offline"); };
    const offline = await api.viewData("status", {}, { locale: "en" });
    assert.equal(offline.badges[0].text, "Connection failed");
    assert.ok(offline.fields.find(row => row.label === "Hint"));
    const quota = offline.fields.find(row => row.label === "Quota readings").value;
    if (warm) assert.equal(quota, "4 providers · 5 accounts (cached)");
    else assert.match(quota, /Unavailable: GATEWAY_UNAVAILABLE/);
    assert.equal(calls.filter(path => path.includes("/quotas")).length, warm ? 0 : 1);
    assert.equal(calls.length, warm ? 4 : 5, "Status does not request Instructions");
    host.network.request = original;
    const live = await api.viewData("status");
    assert.equal(live.badges[0].text, "已连接");
    assert.equal(live.fields.find(row => row.label === "额度读数").value, "4 个供应商 · 5 个账号" + (warm ? "（上次读数）" : ""));
  }
});

test("The status deadline includes initial and per-request credential reads", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  for (const slowFirst of [true, false]) {
    const gate = Promise.withResolvers();
    let calls = 0;
    const { api, requests } = makeViewHarness({ credentials: { async read() {
      if (++calls > 1 || slowFirst) await gate.promise;
      return { authorization: "Bearer test-key" };
    } } });
    const pending = api.viewData("status", {}, { deadline: Date.now() + 25 });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(slowFirst ? calls === 1 : calls > 1);
    t.mock.timers.tick(25);
    const view = await pending;
    assert.equal(view.badges[0].tone, "danger");
    gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 0, "releasing credentials after expiry cannot start gateway work");
  }
});

test("view.data bounds runtime and injection setup by the same eight-second deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const file = require.resolve("../sh.kettu/main.js");
  for (const delayed of ["origin", "inject"]) {
    const handlers = new Map(), gate = Promise.withResolvers(), work = [];
    globalThis.kettu = {
      on(name, fn) { handlers.set(name, fn); },
      async call(name, key) {
        if ((name === "settings.get" || name === "storage.get") && key === delayed) await gate.promise;
        if (key === "commands") return { at: new Date().toISOString() };
        if (key === "origin") return "http://192.0.2.10:3430";
        if (["network.fetch", "network.open", "native.start", "settings.secret"].includes(name)) work.push(name);
        return null;
      }
    };
    delete require.cache[file];
    try {
      require(file);
      const result = handlers.get("view.data")({ view: "status", locale: "en" });
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(8000);
      assert.match((await result).subtitle, /timed out/);
      gate.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(work, []);
    } finally { delete globalThis.kettu; delete require.cache[file]; require(file); }
  }
});

test("M11 status distinguishes selected, registered and unknown legacy protocols", async () => {
  const { api } = makeViewHarness();
  const status = async (last, lastProtocol) => (await api.viewData("status", {}, { inject: { protocol: "chat", last, lastProtocol } })).fields.find(f => f.label === "模型注入").value;
  assert.match(await status({ ok: true, protocol: "responses" }), /协议 responses.*当前选择 chat/);
  assert.match(await status({ ok: true }), /协议 未知.*当前选择 chat/);
  assert.match(await status({ ok: false }, "responses"), /失败.*上次成功 responses.*当前选择 chat/);
});
