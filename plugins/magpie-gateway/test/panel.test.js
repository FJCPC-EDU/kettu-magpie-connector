// @ts-nocheck
"use strict";
// Tests for the plugin's own HTML panel and its compact status bar under the composer.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const core = require("../sh.kettu/main.js");
const { createPluginApi, createGatewayAdapters, validateView } = core;
const model = require("../sh.kettu/ui/panel-model.js");
const { FakeEvent, mountPanel } = require("./support/mini-dom.js");

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugin.json"), "utf8"));
const ext = manifest.extensions["sh.kettu"];
const IDS = ext.views.map((view) => view.id);
const UI = path.join(__dirname, "..", "sh.kettu", "ui");

/** One gateway that answers every read the panel makes. */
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
  models: [{ id: "a", name: "M4", provider: "workbuddy", calls: 30, errors: 0, cost: 1.2, input: 10, output: 20, cache_read: 30, cache_write: 0, reasoning: 0 }]
};
const MODELS = { data: [{ id: "group/china", display_name: "国产开发", owned_by: "workbuddy", context_window: 1048576, max_output_tokens: 128000, reasoning: true, supported_reasoning_levels: [{ effort: "max" }], modalities: { input: ["text", "image"], output: ["text"] }, tool_call: true }] };
const SKILLS = { skills: [{ name: "magpie-api", description: "Read magpie API", repo: "magpie-community/plugins" }, { name: "review", description: "Review code", repo: "acme/tools" }] };
const SKILL_BODY = "# Skill\nbody";
const TOOLS = { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "github__get_file_contents", description: "Read a file" }, { name: "magpie-memory__memory_search", description: "Search memory" }] } };
const MEMORY = "[m_1] fact, everywhere, #kettu, 2026-12-20T10:00+08:00: 用户偏好绿色额度 (why: 用户明确要求)\n[m_2] rule, everywhere, #kettu-project-demo, 2026-12-19T10:00+08:00: 项目规则正文\n[m_3] episode, everywhere, #kettu-bot-bot1, 2026-12-18T10:00+08:00: 管家记住了偏好\n";

function makeHarness(overrides = {}) {
  const state = { reads: 0, requests: [] };
  const quotaData = overrides.quotaData === undefined ? QUOTAS : overrides.quotaData;
  const host = {
    credentials: { async read() { return { authorization: "Bearer test-key" }; } },
    network: {
      async request(request) {
        state.reads += 1;
        state.requests.push(request);
        const p = request.url.replace(/^https?:\/\/[^/]+/, "");
        let body;
        if (p.startsWith("/v1/magpie/quotas")) body = quotaData;
        else if (p.startsWith("/v1/magpie/usage/requests")) body = /[?&]q=github__/.test(p) ? { total: 12, rows: [{ req: "github__get_file_contents" }] } : { total: 0, rows: [] };
        else if (p.startsWith("/v1/magpie/usage")) body = USAGE;
        else if (p === "/v1/models") body = MODELS;
        else if (p === "/v1/magpie/admin/library/skills") body = SKILLS;
        else if (p === "/mcp/magpie/hub") {
          const rpc = JSON.parse(request.body || "{}");
          body = rpc.method === "tools/call"
            ? { jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: `The skill ${rpc.params.arguments.name}, from magpie's Library.\n\n${SKILL_BODY}` }] } }
            : TOOLS;
        } else if (p === "/mcp/magpie/memory") body = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: MEMORY }] } };
        else body = {};
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
      }
    },
    ...(overrides.host || {})
  };
  const api = createPluginApi({ defaultOrigin: "http://192.0.2.10:3430", host });
  Object.assign(host, createGatewayAdapters(api));
  return { api, state };
}
const groupOf = (message, id) => message.groups.find((group) => group.id === id);

test("P-001 the quota module is sent every provider with its bars, accounts, switches and status preview", async () => {
  const { api, state } = makeHarness();
  const message = await api.panelMessage({ module: "quotas", mode: "used", auto: true, onlyWarn: true, opened: ["codex", 7], pinned: "provider:codex", junk: 1 }, {}, "zh-CN", { fresh: true });
  assert.equal(message.type, "panel");
  assert.equal(message.version, 1);
  assert.equal(message.ok, true);
  assert.equal(message.module, "quotas");
  assert.equal(Number.isNaN(Date.parse(message.at)), false, "the reading is stamped");
  assert.equal(state.reads, 1, "the quota module and the status line share one gateway read");
  assert.deepEqual(state.requests.map((request) => request.method), ["GET"]);
  assert.deepEqual(message.groups.map((group) => group.id), ["workbuddy", "om", "codex", "ac"], "providers keep the panel's order: problems first");
  assert.deepEqual(message.state, { module: "quotas", mode: "used", currency: "usd", auto: true, onlyWarn: true, opened: ["codex"], pinned: "provider:codex", query: { skill: "", mcp: "", memory: "" } }, "the panel's own switches survive the round trip");

  const workbuddy = groupOf(message, "workbuddy");
  assert.equal(workbuddy.kind, "count");
  assert.equal(workbuddy.accounts, 2);
  assert.equal(workbuddy.errors, 1);
  assert.equal(workbuddy.account, "", "a provider with several accounts names none of them in its header");
  assert.deepEqual(workbuddy.bars.map((bar) => [bar.name, bar.total]), [["总积分", true]]);
  assert.equal(workbuddy.bars[0].limit, 4107);
  assert.equal(workbuddy.bars[0].amount, 1199);
  assert.deepEqual(workbuddy.items.map((item) => [item.name, item.failed, item.bars.length]), [["wb-account-a", false, 1], ["wb-account-b", true, 0]]);
  assert.deepEqual(workbuddy.items[0].bars.map((bar) => [bar.name, bar.total, bar.limit, bar.amount]), [["Total credits", true, 4107, 1199]]);

  const codex = groupOf(message, "codex");
  assert.equal(codex.account, "codex@example.test", "a provider with one account is that account");
  assert.deepEqual(codex.items, [], "so its bars are not sent twice");
  assert.deepEqual(codex.bars.map((bar) => [bar.name, bar.used, bar.remaining]), [["5h", 69, 31], ["7d", 15, 85]]);
  assert.equal(codex.bars[0].resetsAt, "2026-12-19T09:00:47Z");
  const ac = groupOf(message, "ac");
  assert.equal(ac.balance, "$745.19");
  assert.deepEqual(ac.bars, []);
  assert.equal(groupOf(message, "om").errors, 1);
  const shown = JSON.stringify(message);
  assert.equal(shown.includes("test-key"), false);
  assert.equal(shown.includes("Bearer"), false);
  assert.equal(shown.includes("token estimate"), false, "a bucket the plugin never counts is not a bar");
  assert.equal(shown.includes("sign-in refused"), false, "the gateway's own error text is not shown");
  // The tooltip carries the full provider and window, one refresh time and the reset countdown,
  // never the percentages twice.
  assert.equal(message.status.text, "ChatGPT", "the line itself shows only the short provider name");
  assert.equal(message.status.value, "5h 已用 69%");
  assert.equal(message.statusSecond.text, "ChatGPT");
  assert.equal(message.statusSecond.value, "7d 已用 15%");
  assert.match(message.status.detail, /^ChatGPT · 5h · 刷新 \d{2}:\d{2} · (?:距 |已到点)/, "the first window's tooltip names the provider and window, refresh time and its own reset countdown");
  assert.match(message.statusSecond.detail, /^ChatGPT · 7d · 刷新 \d{2}:\d{2} · (?:距 |已到点)/);
  assert.equal(message.status.detail.includes("69%"), false, "the percentage is not repeated in the tooltip");
  assert.equal(message.status.detail.includes("ChatGPT"), true, "the full provider name stays in the tooltip while the line shows the short name");
  assert.equal(message.status.icon, "chart", "status lines carry the Magpie slot icon rather than a provider mark");
  assert.equal(message.status.tier, "warn");
  assert.equal(message.status.progress, 69);
  assert.equal(message.statusSecond.tier, "warn");
  assert.equal(message.statusSecond.progress, 15);
});

test("P-002 every other module is sent its own rows, and a detail route its one item", async () => {
  const { api } = makeHarness();
  const usage = await api.panelMessage({ module: "usage", currency: "cny" }, {}, "zh-CN");
  assert.equal(usage.ok, true);
  assert.equal(usage.module, "usage");
  assert.deepEqual(usage.summary, { calls: 568, errors: 26, cost: 22.5, credits: 0, input: 7326127, output: 678807, cacheRead: 66530502, cacheWrite: 0, reasoning: 514267, cacheRate: 90 });
  assert.equal(usage.rate, 7.2);
  assert.deepEqual(usage.models, [{ name: "M4", provider: "workbuddy", calls: 30, errors: 0, cost: 1.2, credits: 0, input: 10, output: 20, cacheRead: 30, cacheWrite: 0, cacheRate: 75 }]);
  assert.equal(usage.query, "", "usage and models are filtered by the panel, not by the gateway");

  const models = await api.panelMessage({ module: "models" }, {}, "zh-CN");
  assert.deepEqual(models.models, [{ id: "group/china", name: "国产开发", provider: "workbuddy", context: 1048576, output: 128000, maxInput: 0, capabilities: "推理 max · 工具 · 图片" }]);

  const skill = await api.panelMessage({ module: "skill" }, {}, "zh-CN");
  assert.deepEqual(skill.sources, [{ name: "acme/tools", count: 1 }, { name: "magpie-community/plugins", count: 1 }]);
  const source = await api.panelMessage({ module: "skill" }, { route: { module: "skill", source: "acme/tools" } }, "zh-CN");
  assert.deepEqual(source.skills, [{ name: "review", description: "Review code", version: "" }]);
  const content = await api.panelMessage({ module: "skill" }, { route: { module: "skill", source: "acme/tools", name: "review" } }, "zh-CN");
  assert.equal(content.content, SKILL_BODY, "the hub's note about the skill folder is stripped");
  assert.equal(content.cut, false);

  const mcp = await api.panelMessage({ module: "mcp" }, {}, "zh-CN");
  assert.deepEqual(mcp.servers.map((server) => [server.name, server.toolCount, server.calls]), [["github", 1, 12], ["magpie-memory", 1, 0]]);
  const found = await api.panelMessage({ module: "mcp" }, { route: { module: "mcp" }, query: "memory_search" }, "zh-CN");
  assert.deepEqual(found.servers.map((server) => [server.name, server.matched]), [["magpie-memory", ["magpie-memory__memory_search"]]], "a find matches tool names only");
  const detail = await api.panelMessage({ module: "mcp" }, { route: { module: "mcp", name: "github" } }, "zh-CN");
  assert.deepEqual(detail.tools, [{ name: "github__get_file_contents", description: "Read a file" }]);
  assert.equal(detail.calls, 12);
  const missing = await api.panelMessage({ module: "mcp" }, { route: { module: "mcp", name: "nope" } }, "zh-CN");
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "NOT_FOUND");

  const memory = await api.panelMessage({ module: "memory" }, {}, "zh-CN");
  assert.deepEqual(memory.entries.map((entry) => [entry.id, entry.title, entry.kind, entry.layer, entry.layerTone, entry.source]), [
    ["m_1", "用户明确要求", "事实", "全局", "success", true],
    ["m_2", "项目规则正文", "规则", "项目 demo", "danger", false],
    ["m_3", "管家记住了偏好", "决定", "Bot bot1", "success", false]
  ]);
  await api.memoryBackend.list({ layer: "bot", botId: "bot1", botName: "研发管家" }, {});
  const botNamed = await api.panelMessage({ module: "memory" }, { route: { module: "memory", id: "m_3" } }, "zh-CN");
  assert.equal(botNamed.entry.layer, "Bot 研发管家", "the panel names the Bot after Kettu's scope reports it");
  const botSearch = await api.panelMessage({ module: "memory" }, { query: "研发管家" }, "zh-CN");
  assert.deepEqual(botSearch.entries.map((entry) => entry.id), ["m_3"]);
  const one = await api.panelMessage({ module: "memory" }, { route: { module: "memory", id: "m_2" } }, "zh-CN");
  assert.equal(one.entry.id, "m_2");
  const none = await api.panelMessage({ module: "memory" }, { route: { module: "memory", id: "m_gone" } }, "zh-CN");
  assert.equal(none.ok, false);
  assert.equal(none.code, "NOT_FOUND");
});

test("P-003 the status line under the composer follows the pinned provider and mode", async () => {
  const { api } = makeHarness();
  const auto = await api.quotasStatus({ state: {}, locale: "zh-CN" });
  assert.equal(auto.ok, true);
  assert.equal(auto.status.text, "ChatGPT", "automatic picks the provider with the highest used share, showing only its short name");
  assert.equal(auto.status.value, "5h 剩余 31%", "the window and its percent both stay on the value line");
  assert.equal(auto.status.progress, 31, "the bar draws the remaining share in remaining mode");
  assert.equal(auto.status.tone, "success");
  assert.equal(auto.status.tier, "warn", "69% used is the yellow tier");
  assert.equal(auto.status.icon, "chart", "status lines carry the Magpie slot icon rather than a provider mark");
  assert.match(auto.status.detail, /^ChatGPT · 5h · 刷新 \d{2}:\d{2} · (?:距 |已到点)/);
  assert.equal(auto.second.text, "ChatGPT");
  assert.equal(auto.second.value, "7d 剩余 85%");
  assert.equal(auto.second.progress, 85);
  assert.equal(auto.second.tone, "success");
  assert.equal(auto.second.tier, "warn");

  const used = await api.quotasStatus({ state: { pinned: "provider:codex", mode: "used" }, locale: "en" });
  assert.deepEqual({ ...used.status, detail: "" }, { text: "ChatGPT", value: "5h used 69%", tone: "success", tier: "warn", provider: "codex", icon: "chart", detail: "", progress: 69 }, "a fixed provider stays fixed and the value switches with the mode");
  assert.match(used.status.detail, /^ChatGPT · 5h · Refreshed \d{2}:\d{2} · (?:in |due)/);
  assert.deepEqual({ ...used.second, detail: "" }, { text: "ChatGPT", value: "7d used 15%", tone: "success", tier: "warn", provider: "codex", icon: "chart", detail: "", progress: 15 });

  const wb = await api.quotasStatus({ state: { pinned: "provider:workbuddy" }, locale: "zh-CN" });
  assert.equal(wb.status.text, "WorkBuddy");
  assert.equal(wb.status.value, "总积分 剩余 70.81%", "a single total-credits window names itself in the value");
  assert.equal(wb.status.value.length <= 24, true);
  assert.equal(wb.status.progress, 71);
  assert.match(wb.status.detail, /^WorkBuddy · 总积分 · 刷新 \d{2}:\d{2}/);
  assert.match(wb.status.detail, /1 个账号异常/);
  assert.equal(wb.status.detail.includes("70.81%"), false, "the total credits percent is not repeated in the tooltip");
  assert.equal(wb.second, null, "a provider with one window shows no second line");
  const wbEn = await api.quotasStatus({ state: { pinned: "provider:workbuddy" }, locale: "en" });
  assert.equal(wbEn.status.value, "Credits left 70.81%");
  assert.equal(wbEn.status.value.length <= 24, true, "the English total-credits value still fits 24 characters");
  assert.match(wbEn.status.detail, /^WorkBuddy · Total credits · Refreshed \d{2}:\d{2}/);

  const wallet = await api.quotasStatus({ state: { pinned: "provider:ac" }, locale: "zh-CN" });
  assert.deepEqual({ ...wallet.status, detail: "" }, { text: "AC", value: "$745.19", tone: "success", tier: "ok", icon: "chart", provider: "ac", detail: "" }, "a wallet has no progress bar");
  assert.match(wallet.status.detail, /^AC · 刷新 \d{2}:\d{2}$/, "a wallet's tooltip names it and shows the refresh time");
  assert.equal(wallet.second, null);

  const failed = await api.quotasStatus({ state: { pinned: "provider:om" }, locale: "zh-CN" });
  assert.equal(failed.status.text, "OM");
  assert.equal(failed.status.value, "额度未知");
  assert.equal(failed.status.tone, "danger");
  assert.equal(failed.status.icon, "alert");
  assert.match(failed.status.detail, /^OM · 刷新 \d{2}:\d{2} · 1 个账号异常$/);
  assert.equal("progress" in failed.status, false);
  assert.equal(failed.second, null);

  const hidden = await api.quotasStatus({ state: { pinned: "none" } });
  assert.deepEqual(hidden, { version: 1, ok: true, status: null, second: null, pinned: "none" }, "choosing not to show a bar hides it");
  const missing = await api.quotasStatus({ state: { pinned: "provider:gone" }, locale: "zh-CN" });
  assert.equal(missing.status.text, "ChatGPT", "a pinned provider that vanished falls back to automatic instead of showing an empty line");
  assert.equal(missing.pinned, "auto");
});

test("P-004 the status item stays compact and carries a tone for every threshold", async () => {
  const { api } = makeHarness({ quotaData: { data: [
    { provider: "one", name: "Provider With A Very Long Display Name That Must Be Cut To Fit The Compact Status Bar", user: "u1", windows: [{ name: "5 hours", used: 95, remaining: 5 }, { name: "7 days", used: 40, remaining: 60 }, { name: "30 days", used: 20, remaining: 80 }, { name: "90 days", used: 10, remaining: 90 }] },
    { provider: "two", name: "Two", user: "u2", windows: [{ name: "5 hours", used: 70, remaining: 30 }] },
    { provider: "three", name: "Three", user: "u3", windows: [{ name: "5 hours", used: 12, remaining: 88 }] }
  ] } });
  const oneResult = await api.quotasStatus({ state: { pinned: "provider:one" }, locale: "zh-CN" });
  const one = oneResult.status;
  assert.equal(one.tone, "danger", "90% or more is danger");
  assert.equal(one.progress, 5);
  assert.equal(one.text, "Provider With A V…", "the line text is cut to fit Kettu's narrow 130px slot");
  assert.equal(one.text.length <= 18, true);
  assert.equal(one.value.length <= 24, true);
  assert.equal(one.value, "5h 剩余 5%", "each percent carries its window and used/remaining word");
  assert.equal(oneResult.second.text, "Provider With A V…", "both windows share the same short provider name");
  assert.equal(oneResult.second.value, "7d 剩余 60%", "two windows become two progress lines, each with its own window label");
  assert.equal(one.detail.length <= 200, true);
  assert.match(one.detail, /^Provider With A Very Long Display Name That Must Be Cut To Fit The Compact Statu · 5h · 刷新 \d{2}:\d{2}$/, "the tooltip keeps the full provider name and window name and the refresh time");
  assert.match(oneResult.second.detail, /· 7d · 刷新 \d{2}:\d{2}$/);
  assert.equal(one.detail.includes("5%"), false, "the percentages are not repeated in the tooltip");
  assert.equal(oneResult.second.progress, 60);
  assert.equal(oneResult.second.tone, "danger", "both lines share the provider's tone so the 5h and 7d text colors match");
  const two = (await api.quotasStatus({ state: { pinned: "provider:two" }, locale: "zh-CN" })).status;
  assert.equal(two.text, "Two");
  assert.equal(two.tone, "warning", "70% is warning");
  assert.equal(two.progress, 30);
  assert.equal(two.value, "剩余 30%", "a single window needs no window label in the value");
  const three = (await api.quotasStatus({ state: { pinned: "provider:three" }, locale: "zh-CN" })).status;
  assert.equal(three.tone, "success");
  assert.equal(three.progress, 88);
  assert.equal(three.value, "剩余 88%");
  const used = (await api.quotasStatus({ state: { pinned: "provider:two", mode: "used" }, locale: "zh-CN" })).status;
  assert.equal(used.progress, 70);
  assert.equal(used.value, "已用 70%");
});

test("P-020 long bilingual names keep a short text, a labeled value and a complete tooltip", async () => {
  const longZh = "商汤小浣熊家族企业专属长名称";
  const longEn = "Acme Enterprise Long Provider Display Name For Statusbar";
  const walletZh = "钱包供应商超长名称测试账号";
  const brokenZh = "异常供应商超长名称测试账号";
  const { api } = makeHarness({ quotaData: { data: [
    { provider: "sense", name: longZh, user: "u1", windows: [{ name: "5 hours", used: 76, remaining: 24, resetsAt: "2026-12-19T09:00:47Z" }, { name: "7 days", used: 14, remaining: 86, resetsAt: "2026-12-26T09:00:47Z" }] },
    { provider: "acme", name: longEn, user: "u2", windows: [{ name: "30 days", used: 20, remaining: 80 }] },
    { provider: "wide", name: "Wide", user: "u3", windows: [{ name: "window-number-0-with-a-long-name", used: 50, remaining: 50 }, { name: "window-number-1-with-a-long-name", used: 10, remaining: 90 }] },
    { provider: "wallet", name: walletZh, kind: "balance", balance: "$12.34", windows: [] },
    { provider: "broken", name: brokenZh, kind: "balance", error: "boom", windows: [] }
  ] } });
  const zh = await api.quotasStatus({ state: { pinned: "provider:sense" }, locale: "zh-CN" });
  assert.equal(zh.status.text, "商汤小浣熊家族企…", "a long Chinese provider name is cut to fit the 130px text slot");
  assert.equal(zh.status.text.length, 9, "8 CJK characters plus the ellipsis");
  assert.equal(zh.status.value, "5h 剩余 24%");
  assert.equal(zh.second.text, zh.status.text);
  assert.equal(zh.second.value, "7d 剩余 86%");
  for (const item of [zh.status, zh.second]) {
    assert.equal(item.value.length <= 24, true, "the value fits Kettu's 24-character value limit");
    assert.equal(item.detail.length <= 200, true);
    assert.equal(item.detail.includes(longZh), true, "the tooltip keeps the complete provider name");
  }
  assert.match(zh.status.detail, /· 5h · 刷新 \d{2}:\d{2} · (?:距 |已到点)/);
  assert.match(zh.second.detail, /· 7d · 刷新 \d{2}:\d{2} · (?:距 |已到点)/);
  const en = await api.quotasStatus({ state: { pinned: "provider:sense" }, locale: "en" });
  assert.equal(en.status.text, zh.status.text);
  assert.equal(en.status.value, "5h left 24%");
  assert.equal(en.second.value, "7d left 86%");
  assert.match(en.status.detail, new RegExp("^" + longZh.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " · 5h · Refreshed \\d{2}:\\d{2} · (?:in |due)"));
  assert.match(en.second.detail, /· 7d · Refreshed \d{2}:\d{2} · (?:in |due)/);
  assert.equal(en.status.value.length <= 24 && en.second.value.length <= 24, true);

  const acmeZh = await api.quotasStatus({ state: { pinned: "provider:acme" }, locale: "zh-CN" });
  assert.equal(acmeZh.status.text, "Acme Enterprise L…");
  assert.equal(acmeZh.status.text.length, 18);
  assert.equal(acmeZh.status.value, "剩余 80%");
  assert.equal(acmeZh.second, null);
  assert.equal(acmeZh.status.detail.includes(longEn), true);
  assert.match(acmeZh.status.detail, /· 30d · 刷新 \d{2}:\d{2}$/);
  const acmeEn = await api.quotasStatus({ state: { pinned: "provider:acme", mode: "used" }, locale: "en" });
  assert.equal(acmeEn.status.value, "used 20%");
  assert.match(acmeEn.status.detail, /· 30d · Refreshed \d{2}:\d{2}$/);

  const wide = await api.quotasStatus({ state: { pinned: "provider:wide" }, locale: "zh-CN" });
  assert.equal(wide.status.value.length, 24, "a long window name is shortened so the value stays within 24 characters");
  assert.equal(wide.status.value, "window-number-0-… 剩余 50%");
  assert.equal(wide.second.value.length <= 24, true);
  assert.match(wide.second.value, / 剩余 90%$/);

  const wallet = await api.quotasStatus({ state: { pinned: "provider:wallet" }, locale: "zh-CN" });
  assert.equal(wallet.status.text, "钱包供应商超长名…");
  assert.equal(wallet.status.value, "$12.34");
  assert.equal(wallet.status.detail.includes(walletZh), true);
  assert.match(wallet.status.detail, /^钱包供应商超长名称测试账号 · 刷新 \d{2}:\d{2}$/);
  assert.equal(wallet.second, null);
  const broken = await api.quotasStatus({ state: { pinned: "provider:broken" }, locale: "zh-CN" });
  assert.equal(broken.status.text, "异常供应商超长名…");
  assert.equal(broken.status.value, "额度未知");
  assert.equal(broken.status.tone, "danger");
  assert.equal(broken.status.detail.includes(brokenZh), true);
  assert.match(broken.status.detail, /^异常供应商超长名称测试账号 · 刷新 \d{2}:\d{2} · 1 个账号异常$/);
});

test("P-005 a budget of accounts is spread over the providers, and each says what it left out", async () => {
  const { api } = makeHarness();
  const message = await api.panelMessage({ module: "quotas" }, {}, "zh-CN");
  assert.equal(groupOf(message, "workbuddy").truncated, 0);
  const accounts = Array.from({ length: 700 }, (_, index) => ({
    provider: "big", name: "Big", user: `account-${index}`, windows: Array.from({ length: 2 }, (_, window) => ({
      name: `window-number-${window}-with-a-long-name`, used: 12.5, remaining: 87.5, resetsAt: "2026-12-26T09:00:47Z"
    }))
  }));
  assert.ok(Buffer.byteLength(JSON.stringify({ data: accounts })) < 256 * 1024, "the reading itself fits what the plugin may read from the gateway");
  const big = makeHarness({ quotaData: { data: accounts } });
  const sent = await big.api.panelMessage({ module: "quotas" }, {}, "zh-CN");
  assert.equal(big.state.reads, 1);
  const group = groupOf(sent, "big");
  assert.equal(group.accounts, 700);
  assert.equal(group.items.length, 600, "the budget is the most accounts one message carries");
  assert.equal(group.truncated, 100, "and the provider says how many it left out");
  assert.equal(group.bars.length, 2);
  assert.ok(JSON.stringify(sent).length < 1044480, "one message stays under what a page may carry");
  assert.equal(JSON.stringify(sent).includes("account-699"), false, "an account left out is not in the message at all");
});

test("P-006 a failed read tells the panel the code and what to do, and the status hides until configured", async () => {
  const { api, state } = makeHarness({ host: { credentials: { async read() { throw new Error("unconfigured"); } } } });
  const message = await api.panelMessage({ module: "quotas", pinned: "provider:codex" }, {}, "zh-CN");
  assert.equal(message.ok, false);
  assert.equal(message.module, "quotas");
  assert.equal(message.code, "CREDENTIALS_MISSING");
  assert.equal(message.hint, "检查插件设置中的网关 API 密钥");
  assert.equal(message.state.pinned, "provider:codex", "a failed read keeps the pin the user chose: there is no provider list to check it against");
  assert.equal(message.status, null, "an unconfigured gateway shows no status line in every session");
  assert.equal(state.reads, 0);
  const other = await api.panelMessage({ module: "models" }, {}, "en");
  assert.equal(other.ok, false);
  assert.equal(other.module, "models");
  assert.equal(other.hint, "Add the gateway API key in the plugin settings");
  const status = await api.quotasStatus({ state: {}, locale: "en" });
  assert.equal(status.ok, false);
  assert.equal(status.code, "CREDENTIALS_MISSING");
  assert.equal(status.status.text, "Magpie quotas", "the error line stays short enough for the statusbar");
  assert.equal(status.status.value, "Unavailable");
  assert.match(status.status.detail, /^CREDENTIALS_MISSING · /);
  assert.equal(status.status.detail.length <= 200, true);
  const statusZh = await api.quotasStatus({ state: {}, locale: "zh-CN" });
  assert.equal(statusZh.status.text, "Magpie 额度");
  assert.equal(statusZh.status.value, "读取失败");
  assert.match(statusZh.status.detail, /^CREDENTIALS_MISSING · /);
});

test("P-007 a key-looking account name is never shown as one", async () => {
  const keyLike = ["sk", "abcdefgh12345678"].join("-");
  const { api } = makeHarness({ quotaData: { data: [{ provider: "p", name: "P", user: keyLike, windows: [{ name: "5 hours", used: 1, remaining: 99 }] }] } });
  const message = await api.panelMessage({ module: "quotas" }, {}, "zh-CN");
  assert.equal(groupOf(message, "p").account, "密钥账号");
  assert.equal(JSON.stringify(message).includes(keyLike), false);
});

test("P-008 the native list stands in for the HTML panel, and its rows open the account totals", async () => {
  const { api } = makeHarness();
  const list = await api.viewData("dashboard-list");
  assert.equal(validateView("list", list, IDS), null);
  assert.deepEqual(list.rows.map((row) => row.id), ["quota-mode", "workbuddy", "om", "codex", "ac"]);
  assert.deepEqual(list.rows.find((row) => row.id === "workbuddy").actions, [{ id: "open", label: "账号总积分", icon: "info", open: { view: "quota", params: { provider: "workbuddy" } } }]);
  assert.deepEqual(list.actions.map((action) => [action.id, action.icon]), [["module-quotas", "check"], ["module-usage", "clock"], ["module-models", "code"], ["module-skill", "file"], ["module-mcp", "tool"], ["module-memory", "database"]], "the native list still switches modules from its footer");
  assert.deepEqual(await api.viewAction("dashboard-list", "refresh"), { notice: "额度已刷新" });
  const detail = await api.viewData("quota", { provider: "codex" });
  assert.equal(validateView("list", detail, IDS), null);
  assert.deepEqual(detail.actions, [{ id: "back", label: "返回额度", icon: "list", open: { view: "dashboard-list" } }]);
  const empty = makeHarness({ quotaData: { data: [] } });
  const none = await empty.api.viewData("dashboard-list");
  assert.equal(validateView("list", none, IDS), null);
  assert.deepEqual(none.rows.map((row) => row.id), ["quota-note"]);
});

test("P-009 the panel's own numbers: thresholds, shapes and clock", () => {
  assert.deepEqual([null, 0, 49.99, 50, 69.99, 70, 89.99, 90, 100, 150].map(model.toneOf), ["none", "ok", "ok", "warn", "warn", "high", "high", "bad", "bad", "bad"]);
  assert.equal(model.needsAttention({ used: 69.99 }), false);
  assert.equal(model.needsAttention({ used: 70 }), true);
  assert.equal(model.needsAttention({ used: null }), false);
  assert.equal(model.amount(1234567.891), "1,234,567.89");
  assert.equal(model.amount(4107), "4,107");
  assert.equal(model.percent(29.194), "29.19%");
  assert.equal(model.percent(120), "100%");
  assert.equal(model.percent(-5), "0%");
  assert.equal(model.clock("not a date"), "");
  assert.equal(model.tokens(1048576), "1M");
  assert.equal(model.tokens(128000), "128K");
  assert.equal(model.tokens(950), "950");
  assert.equal(model.tokens(null), "—");
  assert.equal(model.money(22.5, "usd"), "$22.50");
  assert.equal(model.money(22.5, "cny", 7.2), "¥162.00");
  assert.equal(model.money(null, "usd"), "—");
  assert.equal(model.count(1234567), "1,234,567");
});

test("P-010 the panel's wording exists in both languages, with the same keys", () => {
  assert.deepEqual(Object.keys(model.TEXT.zh).sort(), Object.keys(model.TEXT.en).sort());
  const zh = model.createModel("zh-CN");
  const en = model.createModel("en");
  assert.equal(zh.lang, "zh");
  assert.equal(en.lang, "en");
  assert.deepEqual(model.MODULES.map((id) => zh.t("tab_" + id)), ["额度", "用量", "模型", "Skill", "MCP", "记忆"]);
  assert.equal(zh.t("pinLabel"), "固定到输入框下方");
  assert.equal(en.t("pinLabel"), "Pin under the composer");
  assert.equal(zh.t("accountCount", { n: 3 }), "3 个账号");
  assert.equal(en.t("accountCount", { n: 3 }), "3 accounts");
  assert.equal(zh.t("noSuchKey"), "noSuchKey");
  assert.equal(zh.barTitle({ name: "Total credits", total: true }), "总积分");
  assert.equal(en.barTitle({ name: "Total credits", total: true }), "Total credits");
  assert.equal(zh.barTitle({ name: "5h" }), "5h");
  assert.equal(zh.barMeta({ name: "Total credits", total: true, limit: 4107, amount: 1199 }, "remaining"), "剩余 2,908 / 总积分 4,107");
  assert.equal(zh.barMeta({ name: "Total credits", total: true, limit: 4107, amount: 1199 }, "used"), "已用 1,199 / 总积分 4,107");
  assert.equal(zh.barMeta({ name: "5h", used: 69, remaining: 31 }, "remaining"), "");
  assert.deepEqual(zh.errorText("CREDENTIALS_MISSING"), { title: "读取失败", text: "在插件设置中填写网关 API 密钥", code: "CREDENTIALS_MISSING" });
  assert.deepEqual(en.errorText("SOMETHING_NEW"), { title: "Could not read", text: "", code: "SOMETHING_NEW" });
});

test("P-011 the panel's countdowns name a passed reset instead of showing zero", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const zh = model.createModel("zh-CN");
  const at = (minutes) => new Date(now + minutes * 60000).toISOString();
  const line = (minutes) => zh.barMeta({ name: "5h", resetsAt: at(minutes) }, "remaining", now);
  assert.equal(line(30), `重置 ${model.clock(at(30))} · 距 30分`);
  assert.equal(line(90), `重置 ${model.clock(at(90))} · 距 1小时30分`);
  assert.equal(line(5 * 1440 + 5 * 60), `重置 ${model.clock(at(5 * 1440 + 5 * 60))} · 距 5天5小时`);
  assert.equal(line(-1), `重置 ${model.clock(at(-1))} · 已到点`);
  assert.equal(zh.barMeta({ name: "5h", resetsAt: "nonsense" }, "remaining", now), "");
});

test("P-012 the keyword and the needs-attention switch slice what each provider shows", () => {
  const zh = model.createModel("zh-CN");
  const groups = [
    { id: "workbuddy", name: "WorkBuddy", plan: "Free plan", accounts: 2, errors: 1, known: 1,
      bars: [{ name: "总积分", total: true, used: 29.2, remaining: 70.8, limit: 4107, amount: 1199 }],
      items: [
        { name: "wb-account-a", plan: "Free plan", bars: [{ name: "Total credits", total: true, used: 29.2, remaining: 70.8, limit: 4107, amount: 1199 }] },
        { name: "wb-account-b", failed: true, bars: [] }
      ] },
    { id: "codex", name: "ChatGPT", plan: "plus", accounts: 1, account: "codex@example.test",
      bars: [{ name: "5h", used: 95, remaining: 5 }, { name: "7d", used: 15, remaining: 85 }], items: [] },
    { id: "ac", name: "AC", accounts: 1, account: "未命名账号", balance: "$745.19", bars: [], items: [] }
  ];
  const all = zh.visible(groups[0], {});
  assert.equal(all.show, true);
  assert.equal(all.named, "");
  assert.deepEqual(all.items.map((entry) => entry.item.name), ["wb-account-a", "wb-account-b"], "a failed account has no bar and is still listed");
  assert.deepEqual(zh.visible(groups[1], {}).named, "codex@example.test");
  assert.deepEqual(zh.visible(groups[2], {}), { bars: [], items: [], named: "未命名账号", show: true });
  assert.equal(zh.visible(groups[2], { onlyWarn: true }).show, false);
  assert.deepEqual(zh.visible(groups[0], { onlyWarn: true }), { bars: [], items: [], named: "", show: false });
  assert.deepEqual(zh.visible(groups[1], { onlyWarn: true }).bars.map((bar) => bar.name), ["5h"]);
  assert.deepEqual(zh.visible(groups[1], { query: "7D" }).bars.map((bar) => bar.name), ["7d"]);
  assert.deepEqual(zh.visible(groups[1], { query: "codex@" }).bars.map((bar) => bar.name), ["5h", "7d"]);
  assert.deepEqual(zh.visible(groups[0], { query: "account-b" }).items.map((entry) => entry.item.name), ["wb-account-b"]);
  assert.equal(zh.visible(groups[1], { query: "nothing here" }).show, false);
  assert.deepEqual(zh.tiles(groups), { providers: 3, accounts: 4, windows: 4, attention: 1, failed: 1 });
  assert.equal(zh.visible(groups[2], { query: "ac" }).show, true);
  assert.equal(zh.visible(groups[2], { query: "nope" }).show, false);
});

test("P-013 the usage rows carry each model's share of calls and tokens", () => {
  const zh = model.createModel("zh-CN");
  const data = { rate: 7.2, summary: { calls: 100, errors: 2, cost: 9, credits: 5, input: 400, output: 100, cacheRead: 500, cacheWrite: 0, reasoning: 0, cacheRate: 56 },
    models: [{ name: "A", provider: "p", calls: 75, errors: 1, cost: 8, credits: 0, input: 300, output: 50, cacheRead: 450, cacheWrite: 0, cacheRate: 60 }, { name: "B", provider: "q", calls: 25, errors: 0, cost: 1, credits: 5, input: 100, output: 50, cacheRead: 50, cacheWrite: 0, cacheRate: 33 }] };
  assert.deepEqual(zh.usageTiles(data, "usd").map((tile) => [tile.label, tile.value, tile.note]), [
    ["调用", "100", "错误 2"], ["花费", "$9.00", ""], ["积分", "5", ""], ["Token", "1K", ""], ["缓存命中", "56%", ""]
  ]);
  const rows = zh.usageRows(data, "cny");
  assert.deepEqual(rows.map((row) => [row.name, row.callsShare, row.tokenShare, row.cost]), [["A", 75, 80, "¥57.60"], ["B", 25, 20, "¥7.20"]]);
  assert.match(rows[0].flow, /输入 300 · 输出 50 · 缓存 450/);
  assert.equal(rows[0].cacheRate, 60);
  assert.deepEqual(zh.filterModels([{ name: "国产开发", id: "group/china", provider: "workbuddy", capabilities: "推理 max · 工具" }], "CHINA").map((m) => m.id), ["group/china"]);
  assert.equal(zh.filterModels([{ name: "国产开发", id: "group/china", provider: "workbuddy", capabilities: "推理 max · 工具" }], "工具").length, 1);
  assert.equal(zh.filterModels([{ name: "国产开发", id: "group/china", provider: "workbuddy", capabilities: "推理 max · 工具" }], "nothing").length, 0);
  assert.deepEqual(zh.memoryBadges({ kind: "规则", layer: "项目 demo", layerTone: "danger", source: true, tags: ["a", "b"] }), [
    { text: "规则", tone: "info" }, { text: "项目 demo", tone: "bad" }, { text: "kettu", tone: "warn" }, { text: "a", tone: "plain" }, { text: "b", tone: "plain" }
  ]);
});

test("P-014 the panel's files are what Kettu can draw, and hold nothing it must not", () => {
  const html = fs.readFileSync(path.join(UI, "panel.html"), "utf8");
  const page = fs.readFileSync(path.join(UI, "panel.js"), "utf8");
  const logic = fs.readFileSync(path.join(UI, "panel-model.js"), "utf8");
  assert.deepEqual([...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((match) => match[1]), ["panel-model.js", "panel.js"], "the logic loads before the page that draws with it");
  for (const name of ["panel.html", "panel.js", "panel-model.js"]) assert.ok(fs.existsSync(path.join(UI, name)), `${name} is in the package`);
  const declared = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]));
  const used = [...new Set([...page.matchAll(/\$\("([^"]+)"\)/g)].map((match) => match[1]))];
  assert.deepEqual(used.filter((id) => !declared.has(id)).sort(), ["auto", "only-bad", "search", "search-clear"], "every element the page looks up is in the page or is drawn by the page itself");
  for (const [name, text] of [["panel.js", page], ["panel-model.js", logic]]) {
    assert.doesNotMatch(text, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval|fetch|XMLHttpRequest|WebSocket|EventSource|importScripts)\b/, `${name} neither reaches the network nor writes markup`);
    const addresses = [...text.matchAll(/https?:\/\/[^\s"'`)]+/g)].map((match) => match[0]);
    assert.deepEqual(addresses, name === "panel.js" ? ["http://www.w3.org/2000/svg"] : [], `${name} names no address beyond the SVG namespace`);
    assert.doesNotMatch(text, /<\/script/i, `${name} cannot close its own script tag when Kettu inlines it`);
  }
  assert.doesNotMatch(html, /<(?:link|img|iframe|object|embed|video|audio)\b/i, "the page loads nothing but its own two scripts");
  assert.doesNotMatch(html, /<canvas\b|backdrop-filter|\bfilter:\s*blur/i, "charts are plain DOM/SVG and nothing pays for a blur layer");
  assert.doesNotMatch(html, /\sstyle="/, "static markup carries no inline style attributes");
  for (const [name, text] of [["panel.html", html], ["panel.js", page], ["panel-model.js", logic]]) assert.doesNotMatch(text, /\son[a-z]+\s*=\s*["']/i, `${name} carries no inline event handler`);
  assert.doesNotMatch(html, /\b(?:width|height|background|background-color|color|all|left|top)\s+[.\d]+m?s\b[^;}]*\btransition/i, "transitions stay on transform and opacity");
  assert.doesNotMatch(html, /transition:\s*(?:width|height|background|color|all|box-shadow)\b/, "no layout or paint transitions");
  assert.match(html, /id="tabs"/, "the header carries the module tabs");
  assert.match(html, /id="pin-select"/, "the quota module carries the provider selector for the composer status bar");
  assert.match(html, /id="preview"/, "and the preview of the same compact status bar");
  assert.doesNotMatch(html, /id="collapse"/, "the header has no expand/collapse button");
  assert.match(html, /\.card\[data-accounts="true"\]\[data-open="false"\] \.sub \{ display: none; \}/, "provider accounts start collapsed while their total bars stay visible");
  assert.doesNotMatch(html, /table-wrap|collapsed-line/, "the table view and folded-panel styles are gone");
  assert.doesNotMatch(page, /stateMark|quotaTable|tableRows|t\("state_|t\("table"|t\("bars"/, "the quota page has only bars, without state words or a view toggle");
  assert.match(html, /--ok: #2a9d5c; --warn: #d4a106; --high: #e26a12; --bad: #dc3f3a;/);
  assert.match(html, /:root\[data-theme="dark"\] \{ --ok: #3fbf86; --warn: #d9b463; --high: #f5904c; --bad: #e5605a; \}/);
  assert.equal(logic.includes("筛选"), false, "the panel says 查找, not 筛选");
  assert.equal(logic.includes("Filter"), false, "and Search, not Filter, in English");
  const zhModel = model.createModel("zh-CN");
  const enModel = model.createModel("en");
  for (const module of model.MODULES) {
    assert.match(zhModel.t("search_" + module), /查找/);
    assert.match(enModel.t("search_" + module), /^Search /);
  }
  assert.equal(zhModel.t("search"), "查找");
  assert.match(zhModel.t("noMatchHint"), /清除查找/);
});

test("P-016 the 0.21.7 dashboard draws with layered tokens and patches the page incrementally", () => {
  const html = fs.readFileSync(path.join(UI, "panel.html"), "utf8");
  const page = fs.readFileSync(path.join(UI, "panel.js"), "utf8");
  // Layered dark canvas -> surface -> raised -> hover with hairline borders, clean light layers, blue accent.
  for (const token of ["--canvas: #0e0f12", "--surface: #15171a", "--raised: #1b1e22", "--hover: #22262b", "--line: #252a30", "--accent: #4c8dff", "--accent: #3b82f6", "--surface: #ffffff", "--canvas: #f2f4f7"]) {
    assert.ok(html.includes(token), `panel.html defines ${token}`);
  }
  assert.match(html, /\.tile__value \{[^}]*font-size: 27px;[^}]*font-variant-numeric: tabular-nums;/);
  assert.match(html, /--r-lg: 14px; --r-md: 10px; --r-sm: 7px;/);
  assert.match(html, /\.spark__|\.tile__spark\b/, "KPI tiles carry mini charts");
  assert.match(html, /\.donut__seg\b/, "the usage module draws its distribution as SVG");
  // Incremental DOM patching: keyed children are reused, containers are never cleared, rows are delegated.
  assert.match(page, /function patchChildren\(parent, nextChildren\)/);
  assert.match(page, /function patchNode\(node, nv\)/);
  assert.match(page, /function createNode\(vn\)/);
  assert.match(page, /parent\.__kids = nextChildren/);
  assert.doesNotMatch(page, /(?:main|mainEl|tileBox|tiles|crumbs|preview)\s*\.\s*(?:textContent|innerHTML)\s*=/, "no container is emptied to redraw the page");
  assert.doesNotMatch(page, /\.textContent\s*=\s*""\s*;\s*\n\s*(?:tileBox|main)/, "the list is never cleared before rendering");
  assert.match(page, /main\.addEventListener\("click"/, "row clicks go through one delegated listener");
  assert.match(page, /actions\.get\(/, "rows are dispatched from the actions map rather than per-row closures");
  assert.doesNotMatch(page, /\.onclick\s*=/, "views carry no inline handler props");
  // Search: the input node is kept while typing, IME composition does not filter, local modules patch only the list.
  assert.match(page, /addEventListener\("compositionstart"/);
  assert.match(page, /addEventListener\("compositionend"/);
  assert.match(page, /isComposing/);
  assert.match(page, /window\.setTimeout\(runSearch, 300\)/);
  assert.match(page, /else renderMain\(\);/);
  // Polling stops while hidden, deferred messages render when visible again, countdowns skip hidden pages.
  assert.ok((page.match(/doc\.visibilityState/g) || []).length >= 4, "auto refresh, tick, deferred receive and visibilitychange all check visibility");
  assert.match(page, /addEventListener\("visibilitychange"/);
  assert.match(page, /if \(doc\.visibilityState === "hidden"\) \{ deferred = true; return; \}/);
  assert.match(page, /if \(doc\.visibilityState === "hidden"\) pendingSearch = true;/);
  assert.match(page, /if \(queryDirty && SERVER_SEARCH\.includes\(state\.module\) && !detail\) pendingSearch = true;/, "hiding cancels a debounce into a pending search");
  assert.match(page, /if \(sentRoute\) \{/, "replies from a superseded route are filtered");
  assert.match(page, /sentRoute\.search && normQuery\(msg\.query\) !== normQuery\(sentRoute\.query\)/);
  assert.match(page, /function refresh\(\) \{\s*if \(doc\.visibilityState === "hidden"\) return;/);
  assert.match(page, /if \(doc\.visibilityState !== "hidden"\) bootVisible\(\);/, "a hidden start waits for the first visible frame");
  assert.match(page, /if \(doc\.visibilityState === "hidden"\) \{ pendingTheme = String\(mode\); return; \}/);
  assert.match(page, /if \(doc\.visibilityState === "hidden" \|\| !booted\) \{ pendingLocale = true; return; \}/);
  assert.match(page, /busy = false;\s*refreshBusy = false;[\s\S]*?if \(doc\.visibilityState === "hidden"\) \{ deferred = true; return; \}[\s\S]*?syncRefreshBusy\(\);/, "in-flight data settles before any visible DOM sync");
  assert.match(html, /\.model-list\b|content-visibility: auto/, "long catalogues switch to a dense, paint-light list");
  assert.match(html, /@keyframes spin \{ to \{ transform: rotate\(360deg\); \} \}/, "the only keyframe animation is a transform spin");
});

const pageSource = fs.readFileSync(path.join(UI, "panel.js"), "utf8");
/** Mounts panel.js in the mini DOM with a recording host and fake timers. */
function bootPanel(options = {}) { return mountPanel(Object.assign({ model, source: pageSource }, options)); }
function panelState(module, query) {
  return { module, mode: "remaining", currency: "usd", auto: false, onlyWarn: false, opened: [], pinned: "auto", query: Object.assign({ skill: "", mcp: "", memory: "" }, query ? { [module]: query } : {}) };
}
function panelMessage(module, query, extra) {
  return Object.assign({ type: "panel", ok: true, module, query, state: panelState(module, query), status: null, statusSecond: null, at: "2026-12-25T10:00:00.000Z" }, extra || {});
}

test("P-017 a page that starts hidden sends no ready and draws nothing until it is shown", () => {
  const page = bootPanel({ visibility: "hidden", theme: "dark" });
  assert.equal(page.readies().length, 0, "no ready is sent while hidden");
  assert.equal(page.doc.stats.mutations, 0, "the hidden page performs no DOM writes");
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), null, "the initial theme waits for the first visible frame");
  assert.equal(page.doc.getElementById("tabs").childNodes.length, 0);
  assert.equal(page.doc.getElementById("main").childNodes.length, 0);
  page.show();
  assert.equal(page.readies().length, 1, "ready is sent once on first show");
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(page.doc.getElementById("tabs").childNodes.length, 6);
  assert.equal(page.doc.getElementById("main").childNodes.length, 1);
  assert.ok(page.doc.stats.mutations > 0);
  page.doc.resetMutations();
  page.doc.dispatchEvent(new FakeEvent("visibilitychange", { bubbles: false }));
  assert.equal(page.readies().length, 1);
  assert.equal(page.doc.stats.mutations, 0, "a repeated visible signal redraws nothing");
});

test("P-018 a hidden page sends no debounced search and applies theme, locale, search and busy once on resume", () => {
  const page = bootPanel();
  page.sendPanel(panelMessage("skill", "", { sources: [{ name: "acme", count: 1 }] }));
  const input = page.type("alpha");
  assert.equal(page.win.pendingTimeouts(), 1, "the server-side search is debounced");
  assert.equal(page.routes().length, 0);
  page.doc.resetMutations();
  page.hide();
  assert.equal(page.win.pendingTimeouts(), 0, "hiding turns the debounce into a pending search");
  page.win.runTimeouts();
  assert.equal(page.routes().length, 0, "no route leaves a hidden page");
  assert.equal(page.doc.stats.mutations, 0);
  page.emitTheme("dark");
  page.emitLocale("en");
  page.sendStatus({ type: "status", status: { text: "Status", value: "50%", tone: "success", tier: "ok", progress: 50, detail: "detail" }, statusSecond: null, state: panelState("skill") });
  assert.equal(page.doc.stats.mutations, 0, "theme, locale and status writes wait while hidden");
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), "light");
  assert.equal(page.doc.documentElement.getAttribute("lang"), "zh-CN");
  page.doc.resetMutations();
  page.show();
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), "dark", "the last theme applies on resume");
  assert.equal(page.doc.documentElement.getAttribute("lang"), "en", "the last locale applies on resume");
  assert.equal(page.routes().length, 1, "the suppressed search is sent exactly once");
  assert.equal(page.routes()[0].query, "alpha");
  const liveInput = page.doc.getElementById("search");
  assert.equal(liveInput.value, "alpha");
  assert.match(liveInput.getAttribute("placeholder"), /Search by name/, "the rebuilt toolbar uses the new locale");
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "true", "the resumed search shows as busy");
  assert.ok(page.doc.stats.mutations > 0);
  page.sendPanel(panelMessage("skill", "alpha", { sources: [{ name: "alpha-src", count: 1 }] }));
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "false");
  assert.equal(page.doc.querySelector("main").textContent.includes("alpha-src"), true);
  page.doc.resetMutations();
  page.doc.dispatchEvent(new FakeEvent("visibilitychange", { bubbles: false }));
  assert.equal(page.doc.stats.mutations, 0, "a second visible signal is a no-op");
  assert.equal(page.routes().length, 1);
  // A refresh reply arriving while hidden keeps its busy mark out of the hidden DOM, then clears on resume.
  const refresh = page.doc.getElementById("refresh");
  page.fire(refresh, "click", { bubbles: true });
  assert.equal(page.refreshes().length, 1);
  assert.equal(refresh.getAttribute("data-busy"), "true");
  page.hide();
  page.doc.resetMutations();
  page.sendPanel(panelMessage("skill", "alpha", { sources: [{ name: "alpha-src", count: 1 }] }));
  assert.equal(page.doc.stats.mutations, 0, "the in-flight refresh settles without touching the hidden page");
  assert.equal(refresh.getAttribute("data-busy"), "true");
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "true");
  page.show();
  assert.equal(refresh.getAttribute("data-busy"), null, "busy clears on resume");
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "false");
  assert.equal(page.doc.stats.mutations > 0, true);
});

test("P-019 in-flight search replies settle while hidden and stale ones never replace newer input or the last search", () => {
  const page = bootPanel();
  page.sendPanel(panelMessage("skill", "", { sources: [{ name: "acme", count: 1 }] }));
  page.type("first");
  page.win.runTimeouts();
  assert.equal(page.routes().length, 1);
  assert.equal(page.routes()[0].query, "first");
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "true");
  page.type("second");
  page.hide();
  page.doc.resetMutations();
  page.sendPanel(panelMessage("skill", "first", { sources: [{ name: "first-src", count: 1 }] }));
  assert.equal(page.doc.stats.mutations, 0, "the in-flight reply settles logically without redrawing the hidden page");
  assert.equal(page.doc.getElementById("search").value, "second", "newer input is kept");
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "true");
  page.show();
  assert.equal(page.routes().length, 2, "the last query is sent once on resume");
  assert.equal(page.routes()[1].query, "second");
  assert.equal(page.doc.getElementById("search").value, "second");
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "true");
  // A duplicate reply for the older query after "second" was sent is ignored.
  page.doc.resetMutations();
  page.sendPanel(panelMessage("skill", "first", { sources: [{ name: "first-late", count: 1 }] }));
  assert.equal(page.doc.stats.mutations, 0);
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "true");
  page.sendPanel(panelMessage("skill", "second", { sources: [{ name: "second-src", count: 1 }] }));
  assert.equal(page.doc.querySelector(".stack").getAttribute("data-busy"), "false");
  assert.equal(page.doc.querySelector("main").textContent.includes("second-src"), true);
  assert.equal(page.doc.getElementById("search").value, "second");
  page.doc.resetMutations();
  page.sendPanel(panelMessage("skill", "first", { sources: [{ name: "late-first", count: 1 }] }));
  assert.equal(page.doc.stats.mutations, 0, "a late older reply is ignored");
  assert.equal(page.doc.querySelector("main").textContent.includes("second-src"), true);
  // Visible and blurred: the older reply does not overwrite newer typed input or cancel its search.
  const input = page.doc.getElementById("search");
  page.type("gamma");
  page.win.runTimeouts();
  assert.equal(page.routes().length, 3);
  assert.equal(page.routes()[2].query, "gamma");
  page.type("delta");
  input.blur();
  assert.equal(page.win.pendingTimeouts(), 1);
  page.sendPanel(panelMessage("skill", "gamma", { sources: [{ name: "gamma-src", count: 1 }] }));
  assert.equal(page.doc.getElementById("search").value, "delta", "old reply does not overwrite a newer blurred input");
  assert.equal(page.win.pendingTimeouts(), 1, "the newer search stays scheduled");
  page.win.runTimeouts();
  assert.equal(page.routes().length, 4);
  assert.equal(page.routes()[3].query, "delta");
  page.sendPanel(panelMessage("skill", "delta", { sources: [{ name: "delta-src", count: 1 }] }));
  assert.equal(page.doc.querySelector("main").textContent.includes("delta-src"), true);
  assert.equal(page.doc.getElementById("search").value, "delta");
  // Leaving a module before the debounce fires keeps the typed keyword for the next return.
  page.type("epsilon");
  page.fire(page.doc.querySelector('.tab[data-module="mcp"]'), "click", { bubbles: true });
  assert.equal(page.routes()[page.routes().length - 1].route.module, "mcp");
  page.fire(page.doc.querySelector('.tab[data-module="skill"]'), "click", { bubbles: true });
  const back = page.routes()[page.routes().length - 1];
  assert.equal(back.route.module, "skill");
  assert.equal(back.query, "epsilon", "the last typed search survives a module switch");
  assert.equal(page.doc.getElementById("search").value, "epsilon");
});


test("P-015 the Kettu binding answers the panel's messages and keeps its switches", async () => {
  const listeners = new Map();
  const storage = new Map();
  const posted = [];
  const setItems = [];
  const fetches = [];
  globalThis.kettu = {
    on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); return () => listeners.get(name).delete(listener); },
    async call(name, ...args) {
      if (name === "settings.get") return "http://192.0.2.10:3430";
      if (name === "settings.secret") return "test-key";
      if (name === "storage.get") return storage.has(args[0]) ? storage.get(args[0]) : null;
      if (name === "storage.set") { storage.set(args[0], args[1]); return null; }
      if (name === "ui.postMessage") { posted.push(args); return 1; }
      if (name === "ui.setItem") { setItems.push(args); return null; }
      if (name === "network.fetch") {
        fetches.push(args[0]);
        const p = args[0].replace(/^https?:\/\/[^/]+/, "");
        let rpc = null;
        if (p === "/mcp/magpie/hub" || p === "/mcp/magpie/memory") { try { rpc = JSON.parse((args[1] && args[1].body) || "{}"); } catch {} }
        const body = p.startsWith("/v1/magpie/quotas") ? QUOTAS
          : p.startsWith("/v1/magpie/usage/requests") ? { total: 12, rows: [{ req: "github__get_file_contents" }] }
          : p.startsWith("/v1/magpie/usage") ? USAGE
          : p === "/v1/models" ? MODELS
          : p === "/v1/magpie/admin/library/skills" ? SKILLS
          : p === "/v1/magpie/admin/library/instructions" ? { instructions: { sets: [] } }
          : p === "/mcp/magpie/hub" ? (rpc && rpc.method === "tools/call"
            ? { jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: SKILL_BODY }] } }
            : TOOLS)
          : p === "/mcp/magpie/memory" ? { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: MEMORY }] } }
          : {};
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
      }
      throw new Error(`unexpected call ${name}`);
    }
  };
  const file = require.resolve("../sh.kettu/main.js");
  delete require.cache[file];
  try {
    require(file);
    const answer = (name, payload) => {
      const set = listeners.get(name);
      assert.ok(set && set.size > 0, `a listener of ${name} is registered`);
      return Promise.all([...set].map((listener) => listener(payload))).then((list) => list.find((item) => item !== null && item !== undefined));
    };
    const frame = "a".repeat(32);
    const page = (message) => answer("ui.message", { view: "dashboard", frame, message, locale: "zh-CN" });

    assert.deepEqual(await page({ type: "ready" }), { sent: true });
    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0][1], { frame }, "the answer goes to the page that asked, and to no other");
    assert.equal(posted[0][0].type, "panel");
    assert.equal(posted[0][0].module, "quotas");
    assert.equal(posted[0][0].state.pinned, "auto");
    assert.equal(posted[0][0].status.text, "ChatGPT");
    assert.equal(posted[0][0].status.value, "5h 剩余 31%");
    assert.equal(posted[0][0].statusSecond.text, "ChatGPT");
    assert.equal(posted[0][0].statusSecond.value, "7d 剩余 85%");
    assert.equal(setItems.length, 2, "opening the panel syncs both status-bar lines");
    assert.equal(setItems[0][0], "quota-status");
    assert.equal(setItems[0][1].text, "ChatGPT");
    assert.equal(setItems[0][1].value, "5h 剩余 31%");
    assert.deepEqual(setItems[0][2], { refreshSeconds: 15 });
    assert.equal(setItems[1][0], "quota-status-2");
    assert.equal(setItems[1][1].text, "ChatGPT");
    assert.equal(setItems[1][1].value, "7d 剩余 85%");
    assert.equal(setItems[1][1].progress, 85);
    assert.deepEqual(setItems[1][2], { refreshSeconds: 15 });
    const pulledSecond = await answer("slot.item", { slot: "statusbar.item", id: "quota-status-2", locale: "zh-CN" });
    assert.equal(pulledSecond.text, "ChatGPT");
    assert.equal(pulledSecond.value, "7d 剩余 85%", "the second slot reads the second window of the same stored pin");

    // A route to another module keeps the current module's keyword and stores the module.
    assert.deepEqual(await page({ type: "route", route: { module: "models" } }), { sent: true });
    assert.equal(posted[1][0].module, "models");
    assert.equal(posted[1][0].state.module, "models");
    assert.equal(storage.get("panel").module, "models");

    // Switching back to quotas with a keyword the panel filters itself.
    assert.deepEqual(await page({ type: "route", route: { module: "quotas" }, query: "codex" }), { sent: true });
    assert.equal(posted[2][0].module, "quotas");
    assert.equal(posted[2][0].query, "", "the quota keyword is the panel's own, not the gateway's");

    // Choosing a provider saves the pin, replies with the new preview and pushes the same items.
    assert.deepEqual(await page({ type: "state", state: { mode: "used", pinned: "provider:workbuddy", opened: ["codex", 7] } }), { saved: true });
    assert.deepEqual(storage.get("panel"), { module: "quotas", mode: "used", pinned: "provider:workbuddy", opened: ["codex"], query: {} }, "only what the panel sent is kept, and only what it uses");
    assert.equal(posted[3][0].type, "status");
    assert.equal(posted[3][0].status.text, "WorkBuddy");
    assert.equal(posted[3][0].status.value, "总积分 已用 29.19%");
    assert.equal(posted[3][0].status.progress, 29);
    assert.equal(posted[3][0].statusSecond, null, "a single-window provider has no second line");
    const stateItems = setItems.slice(-2);
    assert.equal(stateItems[0][0], "quota-status");
    assert.equal(stateItems[0][1].text, "WorkBuddy");
    assert.equal(stateItems[1][0], "quota-status-2");
    assert.equal(stateItems[1][1], null, "the second slot is cleared for a single-window provider");

    const pulled = await answer("slot.item", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN" });
    assert.equal(pulled.text, "WorkBuddy", "the slot reads the same stored pin");
    assert.equal(pulled.refreshSeconds, 15);
    assert.equal(await answer("slot.item", { slot: "statusbar.item", id: "quota-status-2", locale: "zh-CN" }), undefined);

    // Hiding the status bar clears both composer slots.
    assert.deepEqual(await page({ type: "state", state: { pinned: "none" } }), { saved: true });
    assert.equal(posted[posted.length - 1][0].status, null);
    assert.deepEqual(setItems.slice(-2).map((call) => call[1]), [null, null]);
    assert.equal(await answer("slot.item", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN" }), undefined, "a null item from the only listener means no line under the composer");
    assert.equal(await answer("slot.item", { slot: "statusbar.item", id: "quota-status-2", locale: "zh-CN" }), undefined);

    // The plugin page is a native detail view now; only the HTML panel talks by messages (and the sidebar page opens it).
    assert.equal(await answer("ui.message", { view: "status", frame, message: { type: "ready" }, locale: "zh-CN" }), undefined, "the plugin page no longer draws the HTML panel");
    const sidebarView = ext.slots.find((entry) => entry.slot === "sidebar.page").view;
    assert.deepEqual(await answer("ui.message", { view: sidebarView, frame, message: { type: "ready" }, locale: "zh-CN" }), { sent: true }, "the sidebar page opens the same panel as the session side panel");

    // Other inputs are answered without touching the gateway or another view's page.
    assert.deepEqual(await page({ type: "something-else" }), { ignored: true });
    assert.equal(await answer("ui.message", { view: "quota", frame, message: { type: "ready" } }), undefined);
    assert.equal(await answer("ui.message", { view: "dashboard", frame: "not-a-frame", message: { type: "ready" } }), undefined);
    assert.equal(await answer("ui.message", null), undefined);
    assert.equal(await answer("slot.item", { slot: "statusbar.item", id: "other", locale: "zh-CN" }), undefined);
    assert.equal(JSON.stringify(posted).includes("test-key"), false);
    assert.equal(JSON.stringify(setItems).includes("test-key"), false);

    // A project session's first message carries the project's Magpie memory tag hint for the agent.
    const hint = await answer("session.beforeSend", { sessionId: "sess-1", session: { projectKey: "kettu-magpie", projectName: "kettu-Magpie" }, text: "hello" });
    assert.equal(hint.attach.length, 1);
    assert.match(hint.attach[0].title, /kettu-Magpie/);
    assert.match(hint.attach[0].text, /kettu-project-kettu-magpie/);
    assert.match(hint.attach[0].text, /memory_save/);
    assert.ok(storage.get("memory-tag").sessions["sess-1"] > 0, "the hint is remembered per session");
    const hintAgain = await answer("session.beforeSend", { sessionId: "sess-1", session: { projectKey: "kettu-magpie", projectName: "kettu-Magpie" }, text: "hello again" });
    assert.deepEqual(hintAgain.attach, [], "the same session is not told again on every message");
    const noProject = await answer("session.beforeSend", { sessionId: "sess-2", session: { projectKey: null, projectName: null }, text: "记住这个" });
    assert.deepEqual(noProject.attach, [], "a session without a project adds no tag");
    const hashed = await answer("session.beforeSend", { sessionId: "sess-3", session: { projectKey: "p-063b8d90a6e2", projectName: "PTrade" }, text: "remember this" });
    assert.match(hashed.attach[0].text, /kettu-project-p-063b8d90a6e2/);

    const list = await answer("view.data", { view: "dashboard-list", params: {} });
    assert.deepEqual(list.rows.map((row) => row.id), ["quota-mode", "workbuddy", "om", "codex", "ac"]);
    assert.equal(await answer("view.data", { view: "dashboard", params: {} }), undefined, "Kettu draws the custom panel itself");
    const status = await answer("view.data", { view: "status", params: {}, locale: "zh-CN" });
    assert.equal(validateView("detail", status, IDS), null, "the plugin page is answered as a native detail view");
    assert.equal(status.title, "Magpie");
    assert.deepEqual(status.badges[0], { text: "已连接", tone: "success" });
    assert.equal(status.fields.find((field) => field.label === "额度读数").value, "4 个供应商 · 5 个账号");
    assert.equal(status.fields.find((field) => field.label === "MCP 服务").value, "2 个");
    assert.equal(status.fields.find((field) => field.label === "记忆（最近）").value, "3 条");
    assert.equal(status.fields.find((field) => field.label === "插件版本").value, "0.21.12");
    assert.equal("actions" in status, false, "the status view carries no buttons; plugin actions sit below the card");
  } finally {
    delete globalThis.kettu;
    delete require.cache[file];
    require(file);
  }
});
