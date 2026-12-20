// @ts-nocheck
"use strict";
// Contract tests for the 0.18.1 dashboard: every declared view is answered by the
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
    assert.ok(["list", "detail", "form", "actions"].includes(view.kind));
    assert.ok(!(view.pane && view.page), `${view.id} cannot be both a pane and a page`);
    assert.ok(core.VIEW_ICONS.includes(view.icon), `${view.id} uses an unknown icon`);
  }
  assert.deepEqual(ext.views.filter((view) => view.pane).map((view) => view.id), ["dashboard"]);
  assert.ok(ext.views.some((view) => view.page), "at least one page view is needed for the plugin page");
  for (const action of ext.actions || []) assert.match(action.id, /^[A-Za-z0-9_.:-]{1,64}$/);
  assert.ok(manifest.description.length > 120 && manifest.description.length <= 2000, "the manifest description carries the listing about text");
  const flatDescription = manifest.description.replace(/\s+/g, " ").trim();
  assert.ok(flatDescription.indexOf(". ") > 0 && flatDescription.indexOf(". ") + 1 <= 120, "the first sentence becomes the short listing description");
});

test("V-002 every declared view is answered, and every answer fits Kettu's checks", async () => {
  const { api } = makeViewHarness();
  for (const id of IDS) {
    const data = await api.viewData(id, id === "quota" ? { provider: "codex" } : id === "skill" ? { name: "magpie-api" } : {});
    assert.equal(validateView(KINDS[id], data, IDS), null, `${id}: ${validateView(KINDS[id], data, IDS)}`);
  }
});

test("V-003 the quota dashboard shows readable totals and native tags without fake logos", async () => {
  const { api } = makeViewHarness();
  const data = await api.viewData("dashboard");
  assert.deepEqual(data.rows.map((row) => row.id), ["quota-mode", "workbuddy", "om", "codex", "ac"]);
  const mode = data.rows.find((row) => row.id === "quota-mode");
  assert.deepEqual(mode, {
    id: "quota-mode", title: "​",
    badges: [{ text: "剩余", tone: "success" }],
    actions: [{ id: "toggle-quota-mode", label: "切换到已用" }]
  });
  const codex = data.rows.find((row) => row.id === "codex");
  assert.equal(codex.title, "ChatGPT", "a single-account provider shows its name without an account count");
  assert.match(codex.subtitle, /5h 剩余 31%/);
  assert.match(codex.subtitle, /7d 剩余 85%/);
  assert.match(codex.subtitle, /重置 \d{2}-\d{2} \d{2}:\d{2} · 距 \d+(?:小时(?:\d+分)?|分)/);
  assert.equal(codex.subtitle.includes("UTC"), false);
  assert.doesNotMatch(codex.subtitle, /[━─]/);
  assert.equal(codex.badges.length, 2);
  assert.match(codex.badges[0].text, /^5h 31% · \d+(?:小时(?:\d+分)?|分)后重置$/);
  assert.match(codex.badges[1].text, /^7d 85% · \d+(?:小时(?:\d+分)?|分)后重置$/);
  for (const badge of codex.badges) assert.ok(badge.text.length <= 24, "reset tags stay short enough to leave the provider name visible");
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
  assert.deepEqual(data.actions.map((action) => action.label), ["额度", "用量", "模型", "Skill", "MCP", "记忆"]);
  assert.equal(data.actions.some((action) => /prev|next/.test(action.id)), false, "the quota page has no pager");
  assert.equal(data.scope.includes("显示：剩余"), false, "the quota mode is shown only by the fixed top row");
  assert.equal(data.actions.some((action) => /refresh|toggle-quota-mode/.test(action.id)), false);
  assert.equal(JSON.stringify(data).includes("wb-account"), false);
  assert.equal(JSON.stringify(data).includes("Bearer secret"), false);
  assert.equal(JSON.stringify(data).includes("secret-host"), false);
});

test("V-003b reset tags show only minutes below one hour and hours above it", async () => {
  const now = Date.now();
  const { api } = makeViewHarness({ quotaData: { data: [
    { provider: "codex", name: "ChatGPT", user: "codex@example.test", windows: [
      { name: "5 hours", used: 1, remaining: 99, resetsAt: new Date(now + 30 * 60000).toISOString() },
      { name: "7 days", used: 2, remaining: 98, resetsAt: new Date(now + 90 * 60000).toISOString() }
    ] }
  ] } });
  const data = await api.viewData("dashboard");
  const badges = data.rows.find((row) => row.id === "codex").badges;
  assert.match(badges[0].text, / · \d+分后重置$/);
  assert.doesNotMatch(badges[0].text, /小时/);
  assert.match(badges[1].text, / · \d+小时(?:\d+分)?后重置$/);
});

test("V-004 a failed reading is shown as one problem row with the code and a hint", async () => {
  const { api } = makeViewHarness({ credentials: { async read() { throw new Error("unconfigured"); } } });
  const data = await api.viewData("dashboard");
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].id, "problem");
  assert.match(data.rows[0].subtitle, /CREDENTIALS_MISSING/);
  assert.match(data.rows[0].subtitle, /网关 API 密钥/);
  assert.equal(validateView("list", data, IDS), null);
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
  assert.deepEqual(data.actions, [{ id: "back", label: "返回额度", icon: "list", open: { view: "dashboard" } }]);
  const codex = await api.viewData("quota", { provider: "codex" });
  assert.equal(codex.rows.length, 1);
  assert.equal(codex.rows[0].title, "codex@example.test");
  assert.deepEqual(codex.rows[0].badges.map((badge) => badge.text), ["5h 剩余 31%", "7d 剩余 85%"]);
  assert.match(codex.rows[0].subtitle, /5h：剩余 31%/);
  assert.match(codex.rows[0].subtitle, /7d：剩余 85%/);
  assert.match(codex.rows[0].subtitle, /重置/);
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
  await used.viewAction("dashboard", "toggle-quota-mode");
  const usedView = await used.viewData("quota", { provider: "codearts" });
  assert.deepEqual(usedView.rows[0].badges, [{ text: "已用 60%", tone: "success" }]);
  assert.equal(usedView.rows[0].subtitle, "已用 600 / 总积分 1,000");
});

test("V-006 the inline dashboard switch opens usage, folded by model without account identifiers", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard", "module-usage");
  const data = await api.viewData("dashboard");
  assert.equal(validateView("list", data, IDS), null);
  assert.deepEqual(data.rows.map((row) => row.id), ["usage-summary", "workbuddy/M4", "workbuddy/K3"]);
  const m4 = data.rows.find((row) => row.id === "workbuddy/M4");
  assert.equal(m4.subtitle, "workbuddy · 55 次调用");
  assert.equal(data.actions.find((action) => action.id === "module-usage").icon, "check");
  assert.equal(JSON.stringify(data).includes("secret-host"), false);
});

test("V-006a model rows list provider, limits and capabilities as tags after the name", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard", "module-models");
  const data = await api.viewData("dashboard");
  const model = data.rows[0];
  assert.deepEqual(model.badges, [
    { text: "workbuddy", tone: "success" },
    { text: "上下文 1,048,576", tone: "info" },
    { text: "最大输出 128,000", tone: "info" },
    { text: "推理 · 工具 · 图片", tone: "neutral" }
  ]);
  assert.equal(model.badges.length <= 4, true, "Kettu holds at most four tags per row");
  assert.doesNotMatch(model.subtitle, /供应商|上下文|最大输出/);
  assert.match(model.subtitle, /^group\/china\n/);
  assert.match(model.subtitle, /推理档位 max/);
  assert.match(model.subtitle, /输入 文本\/图片/);
  assert.match(model.subtitle, /输出 文本/);
  assert.match(model.subtitle, /参数 tools\/tool_choice\/reasoning/);
});

test("V-006d a model without optional gateway fields keeps only the tags it has", async () => {
  const { api } = makeViewHarness({ modelData: { data: [{ id: "plain/model", display_name: "Plain", owned_by: "ac" }] } });
  await api.viewAction("dashboard", "module-models");
  const model = (await api.viewData("dashboard")).rows[0];
  assert.deepEqual(model.badges, [{ text: "ac", tone: "success" }]);
  assert.equal(model.subtitle, "plain/model");
});

test("V-006b usage rows keep only the amount metric tag", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard", "module-usage");
  const data = await api.viewData("dashboard");
  const m4 = data.rows.find((row) => row.id === "workbuddy/M4");
  assert.equal(m4.end, undefined);
  assert.deepEqual(m4.badges, [{ text: "$1.90", tone: "success" }]);
});

test("V-006c usage metrics are native rounded tags with actual units", async () => {
  const { api } = makeViewHarness({ usageData: {
    period: "today", calls: 1, errors: 0, cost: 0, credits: 7, input: 1000, output: 200, cache_read: 300,
    models: [{ name: "credit-model", provider: "provider", calls: 1, errors: 0, cost: 0, credits: 7, input: 1000, output: 200, cache_read: 300 }]
  } });
  await api.viewAction("dashboard", "module-usage");
  const data = await api.viewData("dashboard");
  assert.deepEqual(data.scope, ["今日 · 1 次调用", "$0.00", "1.0k 输入 / 200 输出 / 300 缓存", "1-1 / 1 个模型 · 第 1/1 页"]);
  const summary = data.rows.find((row) => row.id === "usage-summary");
  assert.deepEqual(summary.badges, [
    { text: "美元", tone: "success" },
    { text: "$0.00", tone: "success" },
    { text: "积分 7", tone: "warning" },
    { text: "Token 总数 1.5k", tone: "neutral" }
  ]);
  assert.deepEqual(summary.actions, [{ id: "toggle-currency", label: "切换到人民币" }]);
  const row = data.rows.find((item) => item.id === "provider/credit-model");
  assert.deepEqual(row.badges, [
    { text: "积分 7", tone: "warning" },
    { text: "Token 总数 1.5k", tone: "neutral" },
    { text: "输入 1.0k · 输出 200 · 缓存 300", tone: "info" }
  ]);
  assert.equal(row.end, undefined);
});

test("V-007 the inline dashboard switch opens Skill and MCP separately and reads Skill content read-only", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard", "module-skill");
  const sources = await api.viewData("dashboard");
  assert.equal(validateView("list", sources, IDS), null);
  assert.deepEqual(sources.scope, ["Skill", "1-1 / 1 个来源 · 1 个 Skill", "第 1/1 页"]);
  const source = sources.rows[0];
  assert.equal(source.id, "skill-source:magpie-community/plugins");
  assert.equal(source.title, "magpie-community/plugins");
  assert.equal(source.subtitle, "1 个 Skill");
  assert.deepEqual(source.actions, [{ id: "open", label: "查看 Skill", icon: "list", open: { view: "skill-group", params: { source: "magpie-community/plugins" } } }], "rows have one action, so no right-side menu appears");
  assert.equal(sources.rows.some((row) => row.id.startsWith("mcp:")), false, "Skill and MCP are no longer mixed");
  assert.equal(sources.actions.some((action) => action.id === "module-library"), false, "no Library button remains");
  const grouped = await api.viewData("skill-group", { source: "magpie-community/plugins" });
  assert.equal(validateView("list", grouped, IDS), null);
  assert.deepEqual(grouped.scope, ["Skill", "magpie-community/plugins · 1-1 / 1 个 Skill", "第 1/1 页"]);
  assert.deepEqual(grouped.actions.map((action) => action.id), ["back", "skill-filter", "skill-group-prev", "skill-group-next"]);
  assert.equal(grouped.actions[0].label, "返回 Skill");
  assert.equal(grouped.actions[1].label, "查找 Skill");
  assert.equal(grouped.actions[3].disabled, true);
  const skill = grouped.rows.find((row) => row.id === "skill:magpie-api");
  assert.equal(skill.badges, undefined, "Skill rows carry no redundant Skill badge");
  assert.deepEqual(skill.actions, [{ id: "open", label: "读取", icon: "file", open: { view: "skill", params: { name: "magpie-api" } } }], "Skill rows have no right-side menu");
  const missingSource = await api.viewData("skill-group", { source: "missing/source" });
  assert.equal(validateView("list", missingSource, IDS), null);
  assert.equal(missingSource.rows.length, 0);
  assert.equal(missingSource.empty.title, "没有找到来源");
  const detail = await api.viewData("skill", { name: "magpie-api" });
  assert.equal(detail.body, "# Skill\nbody", "the hub get_skill note is stripped from SKILL.md");
  assert.match(detail.subtitle, /只读/);
  assert.deepEqual(detail.actions, [{ id: "back", label: "返回 Skill", icon: "list", open: { view: "dashboard" } }]);
  await api.viewAction("dashboard", "module-mcp");
  const servers = await api.viewData("dashboard");
  assert.equal(validateView("list", servers, IDS), null);
  assert.deepEqual(servers.scope, ["MCP", "1-2 / 2 个 MCP", "第 1/1 页"]);
  const mcp = servers.rows.find((row) => row.id === "mcp:github");
  assert.deepEqual(mcp.actions, [{ id: "open", label: "查看介绍", icon: "info", open: { view: "resource-detail", params: { type: "mcp", name: "github" } } }]);
  assert.deepEqual(mcp.badges, [{ text: "今日调用 12", tone: "neutral" }], "MCP rows carry no redundant MCP badge");
  assert.equal(mcp.subtitle, "工具：2 个");
  assert.equal(servers.rows.some((row) => row.id === "mcp:magpie-memory"), true, "MCP servers come from the hub's tool list");
  assert.equal(servers.rows.some((row) => row.id.startsWith("skill:")), false);
  assert.equal(JSON.stringify(servers).includes("test-key"), false);
  const mcpDetail = await api.viewData("resource-detail", { type: "mcp", name: "github" });
  assert.equal(validateView("detail", mcpDetail, IDS), null);
  assert.match(JSON.stringify(mcpDetail), /MCP/);
  assert.match(JSON.stringify(mcpDetail), /只读/);
  assert.deepEqual(mcpDetail.actions, [{ id: "back", label: "返回 MCP", icon: "list", open: { view: "dashboard" } }]);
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
  await api.viewAction("dashboard", "module-mcp");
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
  await api.viewAction("dashboard", "module-mcp");
  const servers = await api.viewData("dashboard");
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
  await api.viewAction("dashboard", "module-skill");
  const sources = await api.viewData("dashboard");
  assert.equal(validateView("list", sources, IDS), null);
  assert.equal(sources.rows.some((row) => row.id === "skill-source:magpie-community/plugins"), true);
  assert.equal(sources.rows.some((row) => row.id.startsWith("mcp:")), false);
  const grouped = await api.viewData("skill-group", { source: "magpie-community/plugins" });
  assert.equal(grouped.rows.some((row) => row.id === "skill:magpie-api"), true);
  await api.viewAction("dashboard", "module-mcp");
  const servers = await api.viewData("dashboard");
  assert.equal(validateView("list", servers, IDS), null);
  assert.equal(servers.rows.length, 0);
  assert.equal(servers.empty.title, "没有 MCP");
  assert.equal(servers.actions.some((action) => action.id === "mcp-next" && action.disabled === true), true);
  const detail = await api.viewData("resource-detail", { type: "mcp", name: "github" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.title, "未找到资源");
});

test("V-008 the inline dashboard switch opens recent memory", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard", "module-memory");
  const data = await api.viewData("dashboard");
  assert.equal(validateView("list", data, IDS), null);
  assert.deepEqual(data.rows.map((row) => row.id), ["m_1", "m_2"]);
  assert.equal(data.rows[0].title, "why one", "the short reason is the row title");
  assert.equal(data.rows[0].subtitle, "first", "the detailed memory is the small line below");
  assert.deepEqual(data.rows[0].badges, [{ text: "偏好", tone: "info" }, { text: "全局", tone: "success" }]);
  assert.equal(data.rows[1].title, "second", "a memory without a reason falls back to its first line");
  assert.equal(data.rows[1].subtitle, undefined);
  assert.deepEqual(data.rows[1].badges, [{ text: "事实", tone: "info" }, { text: "全局", tone: "success" }]);
  const updated = new Date("2026-12-19T03:07:07Z");
  const pad2 = (/** @type {number} */ n) => (n < 10 ? "0" : "") + n;
  assert.equal(data.rows[0].end, `${pad2(updated.getMonth() + 1)}-${pad2(updated.getDate())} ${pad2(updated.getHours())}:${pad2(updated.getMinutes())}`);
  assert.equal(data.rows[0].end.includes("UTC"), false);
  assert.deepEqual(data.rows[0].actions, [{ id: "open", label: "查看完整记忆", icon: "info", open: { view: "memory-detail", params: { id: "m_1" } } }]);
  const detail = await api.viewData("memory-detail", { id: "m_1" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.body, "first");
  assert.deepEqual(detail.fields.map((field) => field.label), ["类型", "层", "更新时间", "原因"]);
  assert.equal(detail.fields[0].value, "偏好");
  assert.equal(detail.fields[1].value, "全局");
  assert.equal(detail.fields[3].value, "why one");
  assert.equal(detail.fields.some((field) => field.label === "范围"), false);
  assert.deepEqual(detail.actions, [{ id: "back", label: "返回记忆", icon: "list", open: { view: "dashboard" } }]);
});

test("V-008c memory rows show Chinese kinds, layer tags and Magpie tags after the title", async () => {
  const memoryData = { memories: [
    { id: "m_g", text: "全局正文", why: "短原因", kind: "fact", scope: "everywhere", tags: ["tagx", "配色"], updated: "2026-12-20T10:00:00Z" },
    { id: "m_p", text: "项目正文第一行\n项目正文第二行", why: "项目原因", kind: "rule", scope: "everywhere", tags: ["kettu-project-kettu-magpie", "shared", "topic"], updated: "2026-12-20T09:00:00Z" },
    { id: "m_b", text: "Bot 决定", why: "", kind: "episode", scope: "everywhere", tags: ["kettu-bot-bot1"], updated: "2026-12-20T08:00:00Z" },
    { id: "m_x", text: "跨层", why: "", kind: "mystery", scope: "everywhere", tags: ["kettu-project-a", "kettu-bot-b", "u1", "u2", "u3"], updated: "2026-12-20T07:00:00Z" }
  ] };
  const { api } = makeViewHarness({ memoryData });
  await api.viewAction("dashboard", "module-memory");
  const data = await api.viewData("dashboard");
  assert.equal(validateView("list", data, IDS), null);
  const row = (/** @type {string} */ id) => data.rows.find((item) => item.id === id);
  assert.equal(row("m_p").title, "项目原因");
  assert.equal(row("m_p").subtitle, "项目正文第一行\n项目正文第二行");
  assert.deepEqual(row("m_p").badges, [
    { text: "规则", tone: "info" }, { text: "项目", tone: "success" },
    { text: "#shared", tone: "neutral" }, { text: "#topic", tone: "neutral" }
  ]);
  assert.deepEqual(row("m_g").badges, [
    { text: "事实", tone: "info" }, { text: "全局", tone: "success" },
    { text: "#tagx", tone: "neutral" }, { text: "#配色", tone: "neutral" }
  ]);
  assert.deepEqual(row("m_b").badges, [{ text: "决定", tone: "info" }, { text: "Bot", tone: "success" }]);
  assert.equal(row("m_b").title, "Bot 决定");
  assert.equal(row("m_b").subtitle, undefined);
  assert.deepEqual(row("m_x").badges, [
    { text: "记忆", tone: "info" }, { text: "项目 + Bot", tone: "success" },
    { text: "#u1 #u2 #u3", tone: "neutral" }
  ]);
  assert.equal(JSON.stringify(data).includes("everywhere"), false, "Magpie's scope word never reaches the panel");
  const detail = await api.viewData("memory-detail", { id: "m_p" });
  assert.equal(validateView("detail", detail, IDS), null);
  assert.equal(detail.fields.find((/** @type {any} */ field) => field.label === "类型").value, "规则");
  assert.equal(detail.fields.find((/** @type {any} */ field) => field.label === "层").value, "项目");
  assert.equal(detail.fields.find((/** @type {any} */ field) => field.label === "标签").value, "#shared #topic");
});

test("V-008b memory is limited to ten rows and paged with previous/next actions", async () => {
  const memoryData = { memories: Array.from({ length: 12 }, (_, index) => ({
    id: `m_${index + 1}`, text: `memory ${index + 1}`, why: "paging", kind: "fact", scope: "global",
    updated: `2026-12-${String(19 - Math.floor(index / 2)).padStart(2, "0")}T03:07:07Z`
  })) };
  const { api } = makeViewHarness({ memoryData });
  await api.viewAction("dashboard", "module-memory");
  const first = await api.viewData("dashboard");
  assert.equal(first.rows.length, 10);
  assert.equal(first.rows[0].id, "m_1");
  assert.equal(first.rows[9].id, "m_10");
  assert.equal(first.scope[1], "1-10 / 12 条");
  assert.equal(first.actions.find((action) => action.id === "memory-prev").disabled, true);
  assert.equal(first.actions.find((action) => action.id === "memory-next").disabled, false);
  assert.equal((await api.viewAction("dashboard", "memory-next")).notice, undefined);
  const second = await api.viewData("dashboard");
  assert.deepEqual(second.rows.map((row) => row.id), ["m_11", "m_12"]);
  assert.equal(second.scope[1], "11-12 / 12 条");
  assert.equal(second.actions.find((action) => action.id === "memory-next").disabled, true);
  await api.viewAction("dashboard", "memory-prev");
  const back = await api.viewData("dashboard");
  assert.equal(back.rows[0].id, "m_1");
});

test("V-025 Skill find opens a form with a text input and filters sources and skills", async () => {
  const skills = [
    { name: "code-review", description: "Review code", repo: "cursor/plugins", check: { commit: "abcdef1234567890" } },
    { name: "redocly-lint", description: "Lint OpenAPI", repo: "cursor/plugins", check: { commit: "abcdef1234567890" } },
    { name: "magpie-api", description: "Read magpie API", repo: "magpie-community/plugins", check: { commit: "abcdef1234567890" } }
  ];
  const { api } = makeViewHarness({ libraryData: { skills } });
  await api.viewAction("dashboard", "module-skill");
  const unfiltered = await api.viewData("dashboard");
  assert.deepEqual(unfiltered.rows.map((row) => row.title), ["cursor/plugins", "magpie-community/plugins"]);
  assert.equal(unfiltered.actions.some((action) => action.id === "skill-filter" && action.label === "查找 Skill" && action.open.view === "skill-search"), true);
  assert.equal(unfiltered.actions.some((action) => action.label.includes("筛选")), false, "the UI says 查找, not 筛选");
  assert.ok(unfiltered.actions.findIndex((action) => action.id === "skill-filter") < unfiltered.actions.findIndex((action) => action.id === "skill-prev"), "find comes before previous/next");
  const form = await api.viewData("skill-search", {});
  assert.equal(validateView("form", form, IDS), null);
  assert.equal(form.fields.length, 1);
  assert.equal(form.fields[0].key, "query");
  assert.equal(form.fields[0].type, "text");
  assert.equal(form.fields[0].value, "");
  assert.equal(form.submit.id, "skill-filter-apply");
  assert.equal(form.submit.label, "查找");
  assert.equal(form.scope[2], "查找");
  const applied = await api.viewAction("skill-search", "skill-filter-apply", { values: { query: "review" }, params: {} });
  assert.equal(validateActionResult(applied, IDS), null);
  assert.deepEqual(applied, { open: { view: "dashboard", params: { skillQuery: "review" } } });
  const filtered = await api.viewData("dashboard", { skillQuery: "review" });
  assert.equal(validateView("list", filtered, IDS), null);
  assert.deepEqual(filtered.rows.map((row) => row.title), ["cursor/plugins"]);
  assert.equal(filtered.rows[0].subtitle, "1 个 Skill");
  assert.deepEqual(filtered.scope, ["Skill", "1-1 / 1 个来源 · 1 个 Skill", "第 1/1 页", "查找：review"]);
  assert.equal(filtered.actions.find((action) => action.id === "skill-filter-clear").label, "清除查找");
  assert.equal(filtered.actions.some((action) => action.id === "skill-filter-clear"), true);
  const group = await api.viewData("skill-group", { source: "cursor/plugins", skillQuery: "review" });
  assert.equal(validateView("list", group, IDS), null);
  assert.deepEqual(group.rows.map((row) => row.id), ["skill:code-review"]);
  assert.deepEqual(group.scope, ["Skill", "cursor/plugins · 1-1 / 1 个 Skill", "第 1/1 页", "查找：review"]);
  assert.equal(group.actions.some((action) => action.id === "skill-filter-clear"), true);
  assert.equal(group.actions.find((action) => action.id === "skill-filter").label, "查找 Skill");
  assert.deepEqual(group.rows[0].actions.map((action) => action.id), ["open"]);
  const sourceForm = await api.viewData("skill-search", { source: "cursor/plugins", skillQuery: "review" });
  assert.equal(validateView("form", sourceForm, IDS), null);
  assert.equal(sourceForm.fields[0].value, "review");
  assert.deepEqual(sourceForm.actions[0].open, { view: "skill-group", params: { source: "cursor/plugins", skillQuery: "review" } });
  const appliedSource = await api.viewAction("skill-search", "skill-filter-apply", { values: { query: "redocly" }, params: { source: "cursor/plugins" } });
  assert.deepEqual(appliedSource, { open: { view: "skill-group", params: { source: "cursor/plugins", skillQuery: "redocly" } } });
  const clearedGroup = await api.viewAction("skill-group", "skill-filter-clear", { params: { source: "cursor/plugins" } });
  assert.deepEqual(clearedGroup, { open: { view: "skill-group", params: { source: "cursor/plugins" } } });
  const cleared = await api.viewAction("dashboard", "skill-filter-clear", {});
  assert.deepEqual(cleared, { open: { view: "dashboard" } });
  const none = await api.viewData("dashboard", { skillQuery: "zzz-nothing" });
  assert.equal(validateView("list", none, IDS), null);
  assert.equal(none.rows.length, 0);
  assert.equal(none.empty.title, "没有匹配的 Skill");
  const cappedForm = await api.viewData("skill-search", { skillQuery: "x".repeat(150) });
  assert.equal(cappedForm.fields[0].value.length, 100);
});

test("V-027 MCP and memory modules also have a Find button and text input form", async () => {
  const { api } = makeViewHarness();
  await api.viewAction("dashboard", "module-mcp");
  const mcpList = await api.viewData("dashboard");
  assert.equal(mcpList.actions.some((action) => action.id === "mcp-filter" && action.label === "查找 MCP" && action.open.view === "mcp-search"), true);
  assert.ok(mcpList.actions.findIndex((action) => action.id === "mcp-filter") < mcpList.actions.findIndex((action) => action.id === "mcp-prev"), "find comes before previous/next");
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
  assert.deepEqual(mcpApplied, { open: { view: "dashboard", params: { mcpQuery: "memory_search" } } });
  const mcpFound = await api.viewData("dashboard", { mcpQuery: "memory_search" });
  assert.equal(validateView("list", mcpFound, IDS), null);
  assert.deepEqual(mcpFound.rows.map((row) => row.id), ["mcp:magpie-memory"], "MCP find matches tool names, not server names");
  assert.match(mcpFound.rows[0].subtitle, /匹配工具：magpie-memory__memory_search/);
  assert.deepEqual(mcpFound.scope, ["MCP", "1-1 / 1 个 MCP", "第 1/1 页", "查找：memory_search"]);
  assert.equal(mcpFound.actions.find((action) => action.id === "mcp-filter-clear").label, "清除查找");
  const mcpNone = await api.viewData("dashboard", { mcpQuery: "zzz-nothing" });
  assert.equal(validateView("list", mcpNone, IDS), null);
  assert.equal(mcpNone.empty.title, "没有匹配的 MCP");
  const mcpCleared = await api.viewAction("dashboard", "mcp-filter-clear", {});
  assert.deepEqual(mcpCleared, { open: { view: "dashboard" } });

  await api.viewAction("dashboard", "module-memory");
  const memoryList = await api.viewData("dashboard");
  assert.equal(memoryList.actions.some((action) => action.id === "memory-filter" && action.label === "查找记忆" && action.open.view === "memory-search"), true);
  assert.ok(memoryList.actions.findIndex((action) => action.id === "memory-filter") < memoryList.actions.findIndex((action) => action.id === "memory-prev"), "find comes before previous/next");
  const memoryForm = await api.viewData("memory-search", {});
  assert.equal(validateView("form", memoryForm, IDS), null);
  assert.equal(memoryForm.fields[0].key, "query");
  assert.equal(memoryForm.submit.id, "memory-filter-apply");
  assert.equal(memoryForm.submit.label, "查找");
  const memoryApplied = await api.viewAction("memory-search", "memory-filter-apply", { values: { query: "why one" }, params: {} });
  assert.deepEqual(memoryApplied, { open: { view: "dashboard", params: { memoryQuery: "why one" } } });
  const memoryFound = await api.viewData("dashboard", { memoryQuery: "why one" });
  assert.equal(validateView("list", memoryFound, IDS), null);
  assert.deepEqual(memoryFound.rows.map((row) => row.id), ["m_1"]);
  assert.deepEqual(memoryFound.scope, ["记忆", "1-1 / 1 条", "第 1/1 页", "查找：why one"]);
  assert.equal(memoryFound.actions.find((action) => action.id === "memory-filter-clear").label, "清除查找");
  const byKind = await api.viewData("dashboard", { memoryQuery: "偏好" });
  assert.deepEqual(byKind.rows.map((row) => row.id), ["m_1"]);
  const memoryNone = await api.viewData("dashboard", { memoryQuery: "zzz-nothing" });
  assert.equal(validateView("list", memoryNone, IDS), null);
  assert.equal(memoryNone.empty.title, "没有匹配的记忆");
  const memoryCleared = await api.viewAction("dashboard", "memory-filter-clear", {});
  assert.deepEqual(memoryCleared, { open: { view: "dashboard" } });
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
  const quota = await api.viewData("dashboard");
  assert.equal(quota.actions.some((action) => action.id.startsWith("quotas-")), false, "the quota page has no pager");

  await api.viewAction("dashboard", "module-models");
  const modelPage1 = await api.viewData("dashboard");
  assert.equal(modelPage1.rows.length, 10);
  assert.deepEqual(modelPage1.scope, ["模型", "1-10 / 12 个模型", "第 1/2 页"]);
  assert.equal(modelPage1.actions.find((action) => action.id === "models-prev").disabled, true);
  assert.equal(modelPage1.actions.find((action) => action.id === "models-next").disabled, false);
  await api.viewAction("dashboard", "models-next");
  const modelPage2 = await api.viewData("dashboard");
  assert.deepEqual(modelPage2.rows.map((row) => row.id), ["model-11", "model-12"]);
  assert.deepEqual(modelPage2.scope, ["模型", "11-12 / 12 个模型", "第 2/2 页"]);
  assert.equal(modelPage2.actions.find((action) => action.id === "models-next").disabled, true);
  await api.viewAction("dashboard", "models-next");
  assert.equal((await api.viewData("dashboard")).scope[1], "11-12 / 12 个模型", "a page past the end is clamped");
  await api.viewAction("dashboard", "refresh");
  assert.equal((await api.viewData("dashboard")).scope[1], "1-10 / 12 个模型", "refresh returns to the first page");

  await api.viewAction("dashboard", "module-usage");
  const usagePage1 = await api.viewData("dashboard");
  assert.equal(usagePage1.rows.length, 11, "the summary row stays above ten model rows");
  assert.equal(usagePage1.rows[0].id, "usage-summary");
  assert.equal(usagePage1.rows.filter((row) => row.id !== "usage-summary").length, 10);
  assert.equal(usagePage1.scope[3], "1-10 / 12 个模型 · 第 1/2 页");
  assert.equal(usagePage1.actions.find((action) => action.id === "usage-prev").disabled, true);
  await api.viewAction("dashboard", "usage-next");
  const usagePage2 = await api.viewData("dashboard");
  assert.equal(usagePage2.rows.length, 3);
  assert.equal(usagePage2.rows[0].id, "usage-summary");
  assert.equal(usagePage2.scope[3], "11-12 / 12 个模型 · 第 2/2 页");

  await api.viewAction("dashboard", "module-skill");
  const skillPage1 = await api.viewData("dashboard");
  assert.equal(skillPage1.rows.length, 10);
  assert.deepEqual(skillPage1.scope, ["Skill", "1-10 / 11 个来源 · 22 个 Skill", "第 1/2 页"]);
  assert.equal(skillPage1.rows[0].id, "skill-source:org/big");
  assert.equal(skillPage1.rows[0].subtitle, "12 个 Skill");
  await api.viewAction("dashboard", "skill-next");
  const skillPage2 = await api.viewData("dashboard");
  assert.deepEqual(skillPage2.rows.map((row) => row.id), ["skill-source:org/small-10"]);
  assert.equal(skillPage2.actions.find((action) => action.id === "skill-next").disabled, true);
  const groupPage1 = await api.viewData("skill-group", { source: "org/big" });
  assert.equal(validateView("list", groupPage1, IDS), null);
  assert.equal(groupPage1.rows.length, 10);
  assert.deepEqual(groupPage1.scope, ["Skill", "org/big · 1-10 / 12 个 Skill", "第 1/2 页"]);
  assert.equal(groupPage1.actions.find((action) => action.id === "skill-group-prev").disabled, true);
  assert.equal(groupPage1.actions.find((action) => action.id === "skill-group-next").disabled, false);
  await api.viewAction("skill-group", "skill-group-next");
  const groupPage2 = await api.viewData("skill-group", { source: "org/big" });
  assert.deepEqual(groupPage2.rows.map((row) => row.id), ["skill:big-11", "skill:big-12"]);
  assert.equal(groupPage2.scope[2], "第 2/2 页");
  assert.equal(groupPage2.actions.find((action) => action.id === "skill-group-next").disabled, true);
  const smallGroup = await api.viewData("skill-group", { source: "org/small-01" });
  assert.equal(smallGroup.scope[2], "第 1/1 页", "a different source starts at page 1");

  await api.viewAction("dashboard", "module-mcp");
  const mcpPage1 = await api.viewData("dashboard");
  assert.equal(mcpPage1.rows.length, 10);
  assert.deepEqual(mcpPage1.scope, ["MCP", "1-10 / 12 个 MCP", "第 1/2 页"]);
  await api.viewAction("dashboard", "mcp-next");
  const mcpPage2 = await api.viewData("dashboard");
  assert.deepEqual(mcpPage2.rows.map((row) => row.id), ["mcp:srv11", "mcp:srv12"]);

  await api.viewAction("dashboard", "module-memory");
  assert.equal((await api.viewData("dashboard")).rows.length, 10);
  await api.viewAction("dashboard", "memory-next");
  assert.equal((await api.viewData("dashboard")).rows.length, 2);

  await api.viewAction("dashboard", "module-skill");
  assert.equal((await api.viewData("dashboard")).scope[1], "1-10 / 11 个来源 · 22 个 Skill", "switching back resets the page");
  await api.viewAction("dashboard", "skill-next");
  const status = await api.viewData("status");
  assert.equal(status.rows.length, 1);
  assert.equal(status.rows[0].id, "skill-source:org/small-10");
  assert.equal(status.actions.find((action) => action.id === "skill-next").disabled, true);
  await api.viewAction("status", "skill-prev");
  const back = await api.viewData("status");
  assert.equal(back.rows.length, 10);
  assert.equal(back.rows[0].id, "skill-source:org/big");
});

test("V-009 the inline toggle switches the mode and the header reload always rereads kept quotas", async () => {
  const { api, requests } = makeViewHarness();
  const remaining = await api.viewData("dashboard");
  const before = requests.length;
  const remainingCodex = remaining.rows.find((row) => row.id === "codex");
  assert.equal(remainingCodex.badges.length, 2);
  assert.match(remainingCodex.badges[0].text, /^5h 31% · \d+(?:小时(?:\d+分)?|分)后重置$/);
  assert.match(remainingCodex.badges[1].text, /^7d 85% · \d+(?:小时(?:\d+分)?|分)后重置$/);
  assert.equal(remainingCodex.end, undefined);
  assert.equal(validateView("list", remaining, IDS), null);
  const toggled = await api.viewAction("dashboard", "toggle-quota-mode");
  assert.equal(toggled.notice, undefined);
  const used = await api.viewData("dashboard");
  assert.deepEqual(used.rows.find((row) => row.id === "quota-mode").badges, [{ text: "已用", tone: "danger" }]);
  const usedCodex = used.rows.find((row) => row.id === "codex");
  assert.match(usedCodex.badges[0].text, /^5h 69% · \d+(?:小时(?:\d+分)?|分)后重置$/);
  assert.match(usedCodex.badges[1].text, /^7d 15% · \d+(?:小时(?:\d+分)?|分)后重置$/);
  assert.equal(usedCodex.end, undefined);
  assert.match(used.rows.find((row) => row.id === "workbuddy").subtitle, /已用 1,199 \/ 总积分 4,107/);
  assert.equal(requests.length, before + 1, "the quota view rereads Magpie's kept reading after the toggle");
  const refresh = await api.viewAction("dashboard", "refresh");
  assert.equal(validateActionResult(refresh, IDS), null);
  assert.equal(refresh.notice, "额度已刷新");
  assert.equal(requests.length, before + 2);
  assert.deepEqual(ext.settings.map((item) => item.key), ["origin", "credential"]);
  assert.equal(ext.settings.some((item) => item.type === "select"), false, "the panel-only toggles replace the old settings");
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
  for (const id of IDS) answers.push(await api.viewData(id, id === "quota" ? { provider: "codex" } : id === "skill" ? { name: "magpie-api" } : id === "resource-detail" ? { type: "mcp", name: "github" } : {}));
  answers.push(await api.viewAction("status", "refresh"));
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
  const view = await api.viewData("dashboard");
  assert.equal(view.rows.length, 2);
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
  const data = await api.viewData("dashboard");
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
  const data = await api.viewData("dashboard");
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
  const dashboard = await api.viewData("dashboard");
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
  const dashboard = await api.viewData("dashboard");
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
  const view = await api.viewData("dashboard");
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
  const data = await api.viewData("dashboard");
  assert.match(data.rows.find((row) => row.id === "empty").subtitle, /剩余 0 \/ 总积分 100/);
  assert.match(data.rows.find((row) => row.id === "full").subtitle, /剩余 100 \/ 总积分 100/);
  assert.doesNotMatch(JSON.stringify(data), /[━─]/);
  assert.equal(validateView("list", data, IDS), null);
});

test("V-022 the plugin-page status opens the quota panel with the overview in the top scope", async () => {
  const { api } = makeViewHarness();
  assert.equal(KINDS.status, "list");
  const status = await api.viewData("status");
  assert.equal(validateView("list", status, IDS), null);
  assert.deepEqual(status.scope, ["1 个模型 · 5 个账号额度 · 今日 568 次调用 · 75M · 花费 $22.50"]);
  assert.equal(status.scope.join(" ").includes("192.0.2.10"), false, "the gateway address is not shown");
  assert.equal(status.scope[0].startsWith("Magpie"), false, "no hardcoded Magpie prefix");
  assert.equal(status.scope.join(" ").includes("全部正常"), false);
  assert.equal(status.rows[0].id, "quota-mode", "no extra summary or currency row is inserted on the plugin page");
  assert.equal(status.rows.some((row) => row.id === "usage-currency"), false);
  assert.equal(status.rows.some((row) => row.id === "status-summary"), false);
  assert.ok(status.rows.some((row) => row.id === "codex"));
  assert.deepEqual(status.actions.map((action) => action.id), ["module-quotas", "module-usage", "module-models", "module-skill", "module-mcp", "module-memory"]);
  assert.equal(status.actions.some((action) => action.id === "dashboard"), false, "no separate open-panel button remains");
  assert.equal(status.text, undefined);
  const toggled = await api.viewAction("status", "toggle-quota-mode");
  assert.equal(validateActionResult(toggled, IDS), null);
  const used = await api.viewData("status");
  assert.match(used.rows.find((row) => row.id === "codex").badges[0].text, /^5h 69%/);
  const switched = await api.viewAction("status", "module-usage");
  assert.equal(validateActionResult(switched, IDS), null);
  const usage = await api.viewData("status");
  assert.deepEqual(usage.rows.map((row) => row.id).slice(0, 2), ["usage-summary", "workbuddy/M4"]);
  assert.deepEqual(usage.scope, ["1 个模型 · 5 个账号额度 · 今日 568 次调用 · 75M · 花费 $22.50"]);
  const { api: partial } = makeViewHarness({ usageData: null });
  const broken = await partial.viewData("status");
  assert.equal(validateView("list", broken, IDS), null);
  assert.deepEqual(broken.scope, ["1 项读取失败"]);
  assert.equal(broken.rows[0].id, "quota-mode");
});

test("V-023 the usage summary row toggles costs between USD and CNY", async () => {
  const { api } = makeViewHarness({ fx: { rate: async () => 7.2 } });
  const status = await api.viewData("status");
  assert.match(status.scope[0], /花费 \$22\.50$/);
  assert.equal(status.rows.some((row) => row.id === "usage-currency"), false, "the plugin page has no currency row");
  await api.viewAction("dashboard", "module-usage");
  const usage = await api.viewData("dashboard");
  const summary = usage.rows.find((row) => row.id === "usage-summary");
  assert.deepEqual(summary.badges, [
    { text: "美元", tone: "success" },
    { text: "$22.50", tone: "success" },
    { text: "积分 0", tone: "warning" },
    { text: "Token 总数 75M", tone: "neutral" }
  ]);
  assert.deepEqual(summary.actions, [{ id: "toggle-currency", label: "切换到人民币" }]);
  assert.equal(usage.rows.find((row) => row.id === "workbuddy/M4").badges[0].text, "$1.90");
  assert.equal(validateView("list", usage, IDS), null);
  const toggled = await api.viewAction("dashboard", "toggle-currency");
  assert.equal(validateActionResult(toggled, IDS), null);
  const cnyUsage = await api.viewData("dashboard");
  const cnySummary = cnyUsage.rows.find((row) => row.id === "usage-summary");
  assert.deepEqual(cnySummary.badges.slice(0, 2), [{ text: "人民币", tone: "danger" }, { text: "¥162.00", tone: "danger" }]);
  assert.deepEqual(cnySummary.actions, [{ id: "toggle-currency", label: "切换到美元" }]);
  assert.equal(cnyUsage.rows.find((row) => row.id === "workbuddy/M4").badges[0].text, "¥13.68");
  assert.equal(cnyUsage.scope[1], "¥162.00");
  const cnyStatus = await api.viewData("status");
  assert.match(cnyStatus.scope[0], /花费 ¥162\.00$/);
  assert.equal(cnyStatus.rows.some((row) => row.id === "usage-currency"), false);
  const { api: fallback } = makeViewHarness({ fx: { rate: async () => null } });
  await fallback.viewAction("dashboard", "module-usage");
  await fallback.viewAction("dashboard", "toggle-currency");
  const fallbackView = await fallback.viewData("dashboard");
  assert.equal(fallbackView.scope[1], "¥162.00", "a failed rate lookup falls back to 7.2");
});
