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
const { withStreams } = require("./support/streams.js");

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
  assert.deepEqual(message.state, { module: "quotas", mode: "used", grouping: "accounts", currency: "usd", auto: true, onlyWarn: true, opened: ["codex"], pinned: "provider:codex", query: { skill: "", mcp: "", memory: "" } }, "the panel's own switches survive the round trip");

  const workbuddy = groupOf(message, "workbuddy");
  assert.equal(workbuddy.kind, "windows");
  assert.equal(workbuddy.accounts, 2);
  assert.equal(workbuddy.errors, 1);
  assert.equal(workbuddy.account, "", "a provider with several accounts names none of them in its header");
  assert.deepEqual(workbuddy.bars.map((bar) => [bar.name, bar.unit]), [["Total credits · 合计", "credits"]]);
  assert.equal(workbuddy.bars[0].limit, 4107);
  assert.equal(workbuddy.bars[0].amount, 1199);
  assert.deepEqual(workbuddy.items.map((item) => [item.name, item.failed, item.bars.length]), [["wb-account-a", false, 1], ["wb-account-b", true, 0]]);
  assert.deepEqual(workbuddy.items[0].bars.map((bar) => [bar.name, bar.total, bar.limit, bar.amount]), [["Total credits", true, 4107, 1199]]);

  const codex = groupOf(message, "codex");
  assert.equal(codex.account, "", "account details stay inside the expandable card");
  assert.equal(codex.items[0].name, "codex@example.test");
  assert.deepEqual(codex.bars.map((bar) => [bar.name, bar.used, bar.remaining]), [["5h #1 · 账号窗口", 69, 31], ["7d #1 · 账号窗口", 15, 85]]);
  assert.equal(codex.bars[0].resetsAt, null, "an expired reset is omitted from the aggregate");
  const ac = groupOf(message, "ac");
  assert.equal(ac.balance, "745.19 USD");
  assert.deepEqual(ac.bars, []);
  assert.equal(groupOf(message, "om").errors, 1);
  const shown = JSON.stringify(message);
  assert.equal(shown.includes("test-key"), false);
  assert.equal(shown.includes("Bearer"), false);
  assert.equal(shown.includes("token estimate"), false, "a bucket the plugin never counts is not a bar");
  assert.equal(shown.includes("sign-in refused"), false, "the gateway's own error text is not shown");
  // The one composer line merges both windows; its tooltip carries only the refresh time and each
  // window's reset countdown, and the item leaves the icon to the manifest slot's Magpie mark.
  assert.equal(message.status.text, "ChatGPT", "the line itself shows only the short provider name");
  assert.equal(message.status.value, "5h 已用 69% · 7d 已用 15%", "both windows share one value line within 24 characters");
  assert.equal(message.status.value.length <= 24, true);
  assert.equal("statusSecond" in message, false, "the composer has only one quota status item");
  assert.match(message.status.detail, /^刷新 \d{2}:\d{2} · 5h (?:距 [^·]+|已到点) · 7d (?:距 [^·]+|已到点)$/, "the merged tooltip names the refresh time and each window's reset countdown");
  assert.equal(message.status.detail.includes("69%"), false, "the percentage is not repeated in the tooltip");
  assert.equal(message.status.detail.includes("ChatGPT"), false, "the tooltip carries only refresh and reset information");
  assert.equal("icon" in message.status, false, "status items leave the icon to the slot's Magpie mark");
  assert.equal(message.status.tier, "warn");
  assert.equal(message.status.progress, 69, "the single progress follows the most used window (5h, 69% used)");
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
  assert.equal("second" in auto, false, "the status answer carries a single item");
  assert.equal(auto.status.text, "ChatGPT", "automatic picks the provider with the highest used share, showing only its short name");
  assert.equal(auto.status.value, "5h 剩余 31% · 7d 剩余 85%", "both windows stay on one value line within 24 characters");
  assert.equal(auto.status.value.length <= 24, true);
  assert.equal(auto.status.progress, 31, "the bar draws the remaining share of the most used window (5h) in remaining mode");
  assert.equal(auto.status.tone, "success");
  assert.equal(auto.status.tier, "warn", "69% used is the yellow tier");
  assert.equal("icon" in auto.status, false, "status items leave the icon to the slot's Magpie mark");
  assert.match(auto.status.detail, /^刷新 \d{2}:\d{2} · 5h (?:距 [^·]+|已到点) · 7d (?:距 [^·]+|已到点)$/);

  const used = await api.quotasStatus({ state: { pinned: "provider:codex", mode: "used" }, locale: "en" });
  assert.deepEqual({ ...used.status, detail: "" }, { text: "ChatGPT", value: "5h 69% · 7d 15%", tone: "success", tier: "warn", provider: "codex", detail: "", progress: 69 }, "a fixed provider stays fixed and the value switches with the mode; English uses the compact form to fit 24 characters");
  assert.match(used.status.detail, /^Refreshed \d{2}:\d{2} · 5h (?:in [^·]+|due) · 7d (?:in [^·]+|due)$/);

  const wb = await api.quotasStatus({ state: { pinned: "provider:workbuddy" }, locale: "zh-CN" });
  assert.equal(wb.status.text, "WorkBuddy");
  assert.equal(wb.status.value, "总积分 剩余 70.81%", "a single total-credits window names itself in the value");
  assert.equal(wb.status.value.length <= 24, true);
  assert.equal(wb.status.progress, 71);
  assert.equal("detail" in wb.status, false, "a total-credits window has no reset time, so the plugin adds no tooltip");
  assert.equal("icon" in wb.status, false);
  const wbEn = await api.quotasStatus({ state: { pinned: "provider:workbuddy" }, locale: "en" });
  assert.equal(wbEn.status.value, "Credits left 70.81%");
  const longest = makeHarness({ quotaData: { data: [{ ...QUOTAS.data[1], windows: [{ name: "Total credits", used: 0.01, remaining: 99.99, limit: 10000, amount: 1, unit: "credits" }] }] } });
  assert.equal((await longest.api.quotasStatus({ locale: "en" })).status.value, "Credits left 99.99%");
  assert.equal(wbEn.status.value.length <= 24, true, "the English total-credits value still fits 24 characters");
  assert.equal("detail" in wbEn.status, false);

  const wallet = await api.quotasStatus({ state: { pinned: "provider:ac" }, locale: "zh-CN" });
  assert.deepEqual(wallet.status, { text: "AC", value: "$745.19", tone: "success", tier: "ok", provider: "ac" }, "a wallet has no progress bar, no reset time and therefore no plugin tooltip");
  assert.equal("detail" in wallet.status, false);
  assert.equal("icon" in wallet.status, false);

  const failed = await api.quotasStatus({ state: { pinned: "provider:om" }, locale: "zh-CN" });
  assert.equal(failed.status.text, "OM");
  assert.equal(failed.status.value, "额度未知");
  assert.equal(failed.status.tone, "danger");
  assert.equal("icon" in failed.status, false);
  assert.equal("detail" in failed.status, false, "an unknown quota has no reset time and no plugin tooltip");
  assert.equal("progress" in failed.status, false);

  const hidden = await api.quotasStatus({ state: { pinned: "none" } });
  assert.deepEqual(hidden, { version: 1, ok: true, status: null, pinned: "none" }, "choosing not to show a bar hides it");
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
  assert.equal("second" in oneResult, false, "a multi-window provider still returns one status item");
  assert.equal(one.tone, "danger", "90% or more is danger");
  assert.equal(one.progress, 5, "the single progress follows the most used window (5h, 5% remaining)");
  assert.equal(one.text, "Provider With A V…", "the line text is cut to fit Kettu's narrow 130px slot");
  assert.equal(one.text.length <= 18, true);
  assert.equal(one.value.length <= 24, true);
  assert.equal(one.value, "5h 剩余 5% · 7d 剩余 60%", "the two most used windows merge into one value line, in the provider's order");
  assert.equal("detail" in one, false, "no window has a reset time, so the plugin adds no tooltip");
  assert.equal("icon" in one, false);
  const two = (await api.quotasStatus({ state: { pinned: "provider:two" }, locale: "zh-CN" })).status;
  assert.equal(two.text, "Two");
  assert.equal(two.tone, "warning", "70% is warning");
  assert.equal(two.progress, 30);
  assert.equal(two.value, "剩余 30%", "a single window needs no window label in the value");
  assert.equal("detail" in two, false, "a single window without a reset time has no plugin tooltip");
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
  assert.equal("second" in zh, false);
  assert.equal(zh.status.value, "5h 剩余 24% · 7d 剩余 86%", "both windows merge into one line");
  assert.equal(zh.status.value.length <= 24, true, "the value fits Kettu's 24-character value limit");
  assert.equal(zh.status.detail.length <= 200, true);
  assert.equal(zh.status.detail.includes(longZh), false, "the tooltip carries only refresh and reset information");
  assert.match(zh.status.detail, /^刷新 \d{2}:\d{2} · 5h (?:距 [^·]+|已到点) · 7d (?:距 [^·]+|已到点)$/);
  const en = await api.quotasStatus({ state: { pinned: "provider:sense" }, locale: "en" });
  assert.equal(en.status.text, zh.status.text);
  assert.equal(en.status.value, "5h 24% · 7d 86%", "the English merged line uses compact percentages to stay within 24 characters");
  assert.match(en.status.detail, /^Refreshed \d{2}:\d{2} · 5h (?:in [^·]+|due) · 7d (?:in [^·]+|due)$/);
  assert.equal(en.status.value.length <= 24, true);
  assert.equal("icon" in zh.status && "icon" in en.status, false);

  const acmeZh = await api.quotasStatus({ state: { pinned: "provider:acme" }, locale: "zh-CN" });
  assert.equal(acmeZh.status.text, "Acme Enterprise L…");
  assert.equal(acmeZh.status.text.length, 18);
  assert.equal(acmeZh.status.value, "剩余 80%");
  assert.equal("detail" in acmeZh.status, false, "a window without a reset time adds no plugin tooltip");
  const acmeEn = await api.quotasStatus({ state: { pinned: "provider:acme", mode: "used" }, locale: "en" });
  assert.equal(acmeEn.status.value, "used 20%");
  assert.equal("detail" in acmeEn.status, false);

  const wide = await api.quotasStatus({ state: { pinned: "provider:wide" }, locale: "zh-CN" });
  assert.equal(wide.status.value.length, 24, "long window names are shortened so both windows fit within 24 characters");
  assert.equal(wide.status.value, "windo… 50% · window… 90%");
  assert.equal("detail" in wide.status, false);

  const wallet = await api.quotasStatus({ state: { pinned: "provider:wallet" }, locale: "zh-CN" });
  assert.equal(wallet.status.text, "钱包供应商超长名…");
  assert.equal(wallet.status.value, "$12.34");
  assert.equal("detail" in wallet.status, false, "a wallet balance has no reset time and no plugin tooltip");
  assert.equal("icon" in wallet.status, false);
  const broken = await api.quotasStatus({ state: { pinned: "provider:broken" }, locale: "zh-CN" });
  assert.equal(broken.status.text, "异常供应商超长名…");
  assert.equal(broken.status.value, "额度未知");
  assert.equal(broken.status.tone, "danger");
  assert.equal("detail" in broken.status, false, "an unknown quota has no reset time and no plugin tooltip");
  assert.equal("icon" in broken.status, false);
});

test("P-021 hover detail appears only for windows with a reset time and lists each window's countdown", async () => {
  const { api } = makeHarness({ quotaData: { data: [
    { provider: "partial", name: "Partial", user: "u1", windows: [{ name: "5 hours", used: 80, remaining: 20 }, { name: "7 days", used: 20, remaining: 80, resetsAt: new Date(Date.now() + 86400000).toISOString() }] },
    { provider: "none", name: "None", user: "u2", windows: [{ name: "5 hours", used: 30, remaining: 70 }, { name: "7 days", used: 10, remaining: 90 }] },
    { provider: "single", name: "Single", user: "u3", windows: [{ name: "5 hours", used: 40, remaining: 60, resetsAt: "2020-01-01T00:00:00Z" }] }
  ] } });
  const partialZh = await api.quotasStatus({ state: { pinned: "provider:partial" }, locale: "zh-CN" });
  assert.equal(partialZh.status.value, "5h 剩余 20% · 7d 剩余 80%");
  assert.equal(partialZh.status.progress, 20, "the single progress follows the most used window (5h, 20% remaining)");
  assert.match(partialZh.status.detail, /^刷新 \d{2}:\d{2} · 7d 距 [^·]+$/, "only the window with a reset time contributes a countdown");
  assert.equal(partialZh.status.detail.includes("5h 距"), false, "a window without a reset time adds nothing to the tooltip");
  assert.equal(partialZh.status.detail.length <= 200, true);
  const partialEn = await api.quotasStatus({ state: { pinned: "provider:partial", mode: "used" }, locale: "en" });
  assert.equal(partialEn.status.value, "5h 80% · 7d 20%");
  assert.match(partialEn.status.detail, /^Refreshed \d{2}:\d{2} · 7d in [^·]+$/);
  assert.equal(partialEn.status.detail.includes("Partial"), false, "the tooltip carries no provider name");

  const none = await api.quotasStatus({ state: { pinned: "provider:none" }, locale: "zh-CN" });
  assert.equal(none.status.value, "5h 剩余 70% · 7d 剩余 90%");
  assert.equal("detail" in none.status, false, "two windows without any reset time add no plugin tooltip");

  const singleZh = await api.quotasStatus({ state: { pinned: "provider:single" }, locale: "zh-CN" });
  assert.equal(singleZh.status.value, "剩余 60%");
  assert.match(singleZh.status.detail, /^刷新 \d{2}:\d{2} · 已到点$/);
  const singleEn = await api.quotasStatus({ state: { pinned: "provider:single" }, locale: "en" });
  assert.equal(singleEn.status.value, "left 60%");
  assert.match(singleEn.status.detail, /^Refreshed \d{2}:\d{2} · due$/);
});

test("P-005 all accounts can be expanded without the former 600-account truncation", async () => {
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
  assert.equal(group.items.length, 700);
  assert.equal(group.truncated, 0);
  assert.equal(group.bars.length, 16, "native schema caps only the summary windows");
  assert.ok(JSON.stringify(sent).length < 1044480, "one message stays under what a page may carry");
  assert.equal(JSON.stringify(sent).includes("account-699"), true);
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
  assert.equal(status.status.tone, "danger");
  assert.equal("detail" in status.status, false, "an error line without a reset time adds no plugin tooltip");
  assert.equal("icon" in status.status, false, "the slot's Magpie mark stays the icon");
  const statusZh = await api.quotasStatus({ state: {}, locale: "zh-CN" });
  assert.equal(statusZh.status.text, "Magpie 额度");
  assert.equal(statusZh.status.value, "读取失败");
  assert.equal("detail" in statusZh.status, false);
});

test("P-007 a key-looking account name is never shown as one", async () => {
  const keyLike = ["sk", "abcdefgh12345678"].join("-");
  const { api } = makeHarness({ quotaData: { data: [{ provider: "p", name: "P", user: keyLike, windows: [{ name: "5 hours", used: 1, remaining: 99 }] }] } });
  const message = await api.panelMessage({ module: "quotas" }, {}, "zh-CN");
  assert.equal(groupOf(message, "p").items[0].name, "密钥账号");
  assert.equal(JSON.stringify(message).includes(keyLike), false);
});

test("P-008 the native list stands in for the HTML panel, and its rows open the account totals", async () => {
  const { api } = makeHarness();
  const list = await api.viewData("dashboard-list");
  assert.equal(validateView("list", list, IDS), null);
  assert.deepEqual(list.rows.map((row) => row.id), ["quota-mode", "workbuddy", "om", "codex", "ac"]);
  assert.deepEqual(list.rows.find((row) => row.id === "workbuddy").actions, [{ id: "open", label: "账号总积分", icon: "info", open: { view: "quota", params: { provider: "workbuddy" } } }]);
  assert.deepEqual(list.actions.map((action) => [action.id, action.icon]), [["module-quotas", "check"], ["module-accounts", "user"], ["module-usage", "clock"], ["module-models", "code"], ["module-skill", "file"], ["module-mcp", "tool"], ["module-memory", "database"]], "the native list still switches modules from its footer");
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
  assert.deepEqual(model.MODULES.map((id) => zh.t("tab_" + id)), ["额度", "账号", "用量", "模型", "Skill", "MCP", "记忆"]);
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
  assert.match(html, /--ok: var\(--success, #2e7550\); --warn: var\(--warning, #936600\); --high: var\(--attention, #c2410c\); --bad: var\(--danger, #ac3b2d\);/);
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

test("P-016 the page follows Kettu's theme tokens, fills the window and patches incrementally", () => {
  const html = fs.readFileSync(path.join(UI, "panel.html"), "utf8");
  const page = fs.readFileSync(path.join(UI, "panel.js"), "utf8");
  // No self-made light / dark palette: every surface, border, text, accent and state colour aliases a
  // Kettu theme token (set on the root element) with a light fallback for a plain browser.
  for (const token of [
    "--page: var(--bg-app, #ffffff)", "--surface: var(--bg-surface, #ffffff)", "--raised: var(--bg-subtle, #f4f4f5)",
    "--hover: var(--bg-hover, rgba(0, 0, 0, .04))", "--line: var(--border-default, rgba(0, 0, 0, .1))",
    "--line-strong: var(--border-strong, rgba(0, 0, 0, .16))", "--ink: var(--text-primary, #383838)",
    "--ink2: var(--text-secondary, #5c5c5c)", "--ink3: var(--text-tertiary, #686868)", "--ink4: var(--text-placeholder, #686868)",
    "--accent: var(--focus, #0060e2)", "--accent-strong: var(--primary-foreground, #0a59cc)", "--accent-soft: var(--primary-from, rgba(0, 96, 226, .09))",
    "--ok: var(--success, #2e7550)", "--warn: var(--warning, #936600)", "--high: var(--attention, #c2410c)", "--bad: var(--danger, #ac3b2d)",
    "--ok-soft: var(--success-tint, #eaf1ed)", "--warn-soft: var(--warning-tint, #f9f6f0)", "--bad-soft: var(--danger-tint, #faf3f2)"
  ]) {
    assert.ok(html.includes(token), `panel.html aliases ${token}`);
  }
  // No self-made palette or theme switch anywhere: the page paints no own canvas, keeps no dark
  // override and does not look at the colour scheme itself (Kettu updates the root variables live).
  for (const stale of ["#0e0f12", "#15171a", "#1b1e22", "#22262b", "#252a30", "#f2f4f7", "#f7f8fa", "#edf0f4", "#e3e7ed", "#4c8dff", "#3b82f6", "#2a9d5c", "#d4a106", "#e26a12", "#dc3f3a", "#3fbf86", "#f5904c", "#e5605a", "var(--canvas)", "--on-accent"]) {
    assert.equal(html.includes(stale), false, `panel.html no longer defines the old palette value ${stale}`);
  }
  assert.doesNotMatch(html, /:root\[data-theme/, "panel.html has no dark theme override block");
  assert.doesNotMatch(html, /prefers-color-scheme|color-scheme\s*:/, "panel.html leaves the colour scheme to Kettu");
  assert.doesNotMatch(page, /data-theme|prefers-color-scheme|matchMedia|onTheme|pendingTheme/, "panel.js does not override or listen for the theme; Kettu updates the root tokens");
  // The whole window is filled: body is transparent over --bg-app, and both html and body are full height.
  assert.match(html, /html, body \{ margin: 0; height: 100%; min-height: 100vh; \}/);
  assert.match(html, /html \{ background: var\(--page\); \}/);
  assert.match(html, /body \{\s*background: transparent;/);
  assert.doesNotMatch(html, /\bbody\s*\{[^}]*background:\s*var\(/, "body paints no background colour of its own");
  assert.match(html, /\.app \{ max-width: 1120px; margin: 0 auto; \}/, "the content column stays centred within 1120px");
  // Cards, tiles, pills and tooltips keep their semantic surfaces on Kettu's tokens.
  assert.match(html, /\.card \{[^}]*background: var\(--surface\);/);
  assert.match(html, /\.tile \{[^}]*background: var\(--surface\);/);
  assert.match(html, /\.chip \{[^}]*background: var\(--raised\);/);
  assert.match(html, /\.top \{[^}]*background: var\(--page\);/);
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
  assert.doesNotMatch(page, /pendingTheme|setThemeMode|applyThemeMode/, "theme is pure CSS from Kettu's root tokens, so no script state waits for it");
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
  return Object.assign({ type: "panel", ok: true, module, query, state: panelState(module, query), status: null, at: "2026-12-25T10:00:00.000Z" }, extra || {});
}

test("account column controls only Kettu usage and ring; both custom columns always aggregate and start collapsed", async () => {
  const { api } = makeHarness(), page = bootPanel();
  assert.ok(!ext.settings.some(setting => setting.key === "quotaGrouping"), "one entry, in the account column");
  const quotas = await api.panelMessage({ module: "quotas", grouping: "providers" });
  page.sendPanel(quotas);
  assert.equal(page.doc.querySelector('[data-value="accounts"]'), null);
  const message = await api.panelMessage({ module: "accounts", grouping: "providers", opened: ["workbuddy"] });
  page.sendPanel(message);
  assert.match(page.doc.querySelector(".grouping-note").textContent, /仅控制 Kettu/);
  assert.match(page.doc.querySelector(".grouping-note").textContent, /当前模型.*可用限额/);
  assert.ok(page.doc.querySelector('[aria-label="Kettu用量与圆环"]'));
  const provider = () => page.doc.querySelector('[data-accounts="true"]');
  assert.equal(provider().getAttribute("data-open"), "false", "old saved expansion never changes the initial overview");
  const groups = structuredClone(message.groups);
  const accounts = page.doc.querySelector('[data-value="accounts"]');
  page.fire(accounts, "click", { bubbles: true });
  assert.equal(provider().getAttribute("data-open"), "false");
  assert.equal(accounts.getAttribute("aria-pressed"), "true");
  assert.equal(page.posted.at(-1).state.grouping, "accounts");
  page.fire(page.doc.querySelector('[data-group="workbuddy"]'), "click", { bubbles: true });
  assert.equal(provider().getAttribute("data-open"), "true");
  page.fire(page.doc.querySelector('[data-value="providers"]'), "click", { bubbles: true });
  assert.equal(provider().getAttribute("data-open"), "true", "native mode never collapses an open provider");
  page.fire(page.doc.querySelector('[data-group="workbuddy"]'), "click", { bubbles: true });
  assert.equal(provider().getAttribute("data-open"), "false");
  for (const module of ["accounts", "quotas"]) for (const grouping of ["accounts", "providers"]) {
    const next = await api.panelMessage({ module, grouping });
    assert.deepEqual(next.groups, groups, "custom grouping, totals and all accounts are independent of native mode");
    const fresh = bootPanel(); fresh.sendPanel(next);
    assert.equal(fresh.doc.querySelector('[data-accounts="true"]').getAttribute("data-open"), "false");
  }
  assert.equal(message.groups.find(g => g.provider === "workbuddy").bars[0].amount, 1199);
  const native = await api.viewData("dashboard-list", {}, { grouping: "providers" });
  assert.equal(validateView("list", native, IDS), null);
  assert.deepEqual(native, await api.viewData("dashboard-list", {}, { grouping: "accounts" }), "native display preference does not control the plugin fallback page");
});

test("P-017 a page that starts hidden sends no ready and draws nothing until it is shown", () => {
  const page = bootPanel({ visibility: "hidden", theme: "dark" });
  assert.equal(page.readies().length, 0, "no ready is sent while hidden");
  assert.equal(page.doc.stats.mutations, 0, "the hidden page performs no DOM writes");
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), null, "the page adds no theme attribute of its own; Kettu's tokens style it");
  assert.equal(page.doc.getElementById("tabs").childNodes.length, 0);
  assert.equal(page.doc.getElementById("main").childNodes.length, 0);
  page.show();
  assert.equal(page.readies().length, 1, "ready is sent once on first show");
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), null, "the host theme mode never becomes an attribute of the page");
  assert.equal(page.doc.getElementById("tabs").childNodes.length, 7);
  assert.equal(page.doc.getElementById("main").childNodes.length, 1);
  assert.ok(page.doc.stats.mutations > 0);
  page.doc.resetMutations();
  page.doc.dispatchEvent(new FakeEvent("visibilitychange", { bubbles: false }));
  assert.equal(page.readies().length, 1);
  assert.equal(page.doc.stats.mutations, 0, "a repeated visible signal redraws nothing");
});

test("P-018 a hidden page sends no debounced search and applies locale, search and busy once on resume", () => {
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
  page.sendStatus({ type: "status", status: { text: "Status", value: "50%", tone: "success", tier: "ok", progress: 50, detail: "detail" }, state: panelState("skill") });
  assert.equal(page.doc.stats.mutations, 0, "locale, status and theme signals write nothing while hidden");
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), null, "a theme change is only new CSS variables from the host, never a DOM write");
  assert.equal(page.doc.documentElement.getAttribute("lang"), "zh-CN");
  page.doc.resetMutations();
  page.show();
  assert.equal(page.doc.documentElement.getAttribute("data-theme"), null, "resume keeps the page free of a theme attribute");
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

test("All panel modules ignore inline and delayed companion data in both locales", () => {
  const native = { available: true, lan: { hostname: "fixture-pc", ipv4: "192.0.2.1" }, health: { reachable: false } };
  for (const locale of ["zh-CN", "en"]) {
    for (const module of ["quotas", "usage", "models", "skill", "mcp", "memory"]) {
      const page = bootPanel({ locale });
      const seq = page.readies()[0].seq;
      page.sendPanel(panelMessage(module, "", { seq, native, groups: [], models: [], entries: [], items: [] }));
      const main = page.doc.querySelector("main");
      assert.ok(main.textContent, module);
      assert.equal(page.doc.querySelector(".native-card"), null);
      assert.doesNotMatch(main.textContent, /本机|This computer|Local address|fixture-pc|网关探测|Gateway probe|端口探测|Port check|导出 Markdown|Export Markdown|导入文本|Import text/);
      const before = main.textContent;
      page.sendPanel({ type: "nativeStatus", seq, native });
      assert.equal(main.textContent, before);
    }
  }
});

test("The preview echoes Models request numbers so Fetch unlocks the controls and Refresh still runs", async (t) => {
  // Exercise the actual generated preview script without opening a listening socket.
  let html;
  const listen = t.mock.method(require("node:http").Server.prototype, "listen", function () {
    this.emit("request", { url: "/panel.html" }, { writeHead() {}, end(body) { html = body; } });
    return this;
  });
  await import("../../../scripts/preview-panel.mjs");
  listen.mock.restore();
  const window = {};
  require("node:vm").runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    window, document: { documentElement: { dataset: {}, style: { setProperty() {} } } },
    location: { search: "?module=models" }, URLSearchParams, setTimeout: fn => fn()
  });
  const page = bootPanel();
  const preview = window.kettu;
  const replies = [];
  preview.onMessage(msg => { replies.push(msg); page.sendPanel(msg); });
  preview.postMessage(page.readies()[0]);
  const fetch = () => page.doc.querySelector('[data-op="read"]');
  page.fire(fetch(), "click", { bubbles: true });
  const read = page.posted.at(-1);
  assert.equal(read.op, "read");
  assert.equal(fetch().disabled, true);
  preview.postMessage(read);
  assert.equal(replies.at(-1).seq, read.seq);
  assert.equal(fetch().disabled, false);
  page.fire(page.doc.getElementById("refresh"), "click", { bubbles: true });
  assert.equal(page.refreshes().length, 1);
  preview.postMessage(page.refreshes()[0]);
  assert.equal(replies.at(-1).seq, page.refreshes()[0].seq);
  assert.equal(fetch().disabled, false);

  page.fire(page.doc.querySelector('.tab[data-module="usage"]'), "click", { bubbles: true });
  preview.postMessage(page.routes().at(-1));
  const costs = () => page.doc.querySelector("main").textContent;
  assert.match(costs(), /\$6\.12/);
  page.fire(page.doc.querySelector('[data-value="cny"]'), "click", { bubbles: true });
  const currency = page.routes().at(-1);
  assert.equal(currency.state.currency, "cny");
  preview.postMessage(currency);
  assert.equal(replies.at(-1).seq, currency.seq);
  assert.equal(replies.at(-1).state.currency, "cny");
  assert.equal(page.doc.querySelector('[data-value="cny"]').getAttribute("aria-pressed"), "true");
  assert.match(costs(), /¥44\.06/);
  assert.doesNotMatch(costs(), /\$6\.12/);
  preview.postMessage({ ...currency, state: { currency: "invalid" } });
  assert.equal(replies.at(-1).state.currency, "cny");
});

test("A Models refresh waits for registration and shows success or failure without duplicate writes", () => {
  for (const ok of [true, false]) {
    const page = bootPanel({ locale: "en" });
    const models = (seq, last) => page.sendPanel(panelMessage("models", "", { seq, models: [], inject: { protocol: "chat", last } }));
    models(page.readies()[0].seq, null);
    const click = selector => page.fire(page.doc.querySelector(selector), "click", { bubbles: true });
    const button = '[data-op="inject"]';
    click(button);
    const action = page.posted.at(-1);
    assert.equal(action.type, "inject");
    click("#refresh");
    click("#refresh");
    click(button);
    assert.equal(page.refreshes().length, 0);
    assert.equal(page.posted.filter(item => item.type === "inject").length, 1);
    assert.equal(page.doc.querySelector(button).disabled, true);
    const last = { ok, count: ok ? 3 : 0, error: ok ? "" : "fixture refusal", at: "2026-12-25T10:00:00Z" };
    models(action.seq, last);
    const report = () => page.doc.querySelector(".inject").textContent;
    assert.match(report(), ok ? /Injected 3 models/ : /fixture refusal/);
    assert.equal(page.refreshes().length, 1, "repeated clicks coalesce after the write");
    models(page.refreshes()[0].seq, last);
    assert.match(report(), ok ? /Injected 3 models/ : /fixture refusal/);
    assert.equal(page.doc.querySelector(button).disabled, false);
  }
});

test("Leaving Models drops the queued refresh and a late write cannot navigate back", () => {
  const page = bootPanel();
  const click = selector => page.fire(page.doc.querySelector(selector), "click", { bubbles: true });
  const models = seq => page.sendPanel(panelMessage("models", "", { seq, models: [] }));
  models(page.readies()[0].seq);
  click('[data-op="inject"]');
  const action = page.posted.at(-1);
  click("#refresh");
  click('.tab[data-module="memory"]');
  page.sendPanel(panelMessage("memory", "", { seq: page.routes().at(-1).seq, entries: [{ id: "m", text: "stay here" }] }));
  models(action.seq);
  assert.equal(page.refreshes().length, 0);
  assert.match(page.doc.querySelector("main").textContent, /stay here/);
  assert.equal(page.doc.querySelector(".inject"), null);
});

test("A module switch removes stale injection controls while Memory loads", () => {
  const page = bootPanel();
  page.sendPanel(panelMessage("models", "", { models: [], inject: { protocol: "chat" } }));
  const inject = page.doc.querySelector('[data-op="inject"]');
  assert.ok(inject);
  page.fire(page.doc.querySelector('.tab[data-module="memory"]'), "click", { bubbles: true });
  const next = page.routes().at(-1);
  assert.equal(next.route.module, "memory");
  assert.equal(page.doc.querySelector('[data-op="inject"]'), null);
  page.fire(inject, "click", { bubbles: true });
  assert.equal(page.posted.at(-1), next);
  page.sendPanel(panelMessage("memory", "", { seq: next.seq, entries: [{ id: "m_ok", text: "current memory" }] }));
  assert.match(page.doc.querySelector("main").textContent, /current memory/);
});

test("Gateway errors keep Retry without local diagnostics", () => {
  const page = bootPanel();
  const seq = page.readies()[0].seq;
  const button = act => page.doc.querySelector(`button[data-act="${act}"]`);
  page.sendPanel(panelMessage("quotas", "", { seq, ok: false, code: "GATEWAY_UNAVAILABLE" }));
  assert.ok(button("retry"));
  assert.equal(page.doc.querySelector(".native-card"), null);
  page.sendPanel({ type: "nativeStatus", seq, native: { available: true, health: { reachable: false } } });
  assert.equal(page.doc.querySelector(".native-card"), null);
  page.fire(button("retry"), "click", { bubbles: true });
  const retry = page.refreshes().at(-1);
  assert.equal(retry.route.module, "quotas");
  page.sendPanel(panelMessage("quotas", "", { seq: retry.seq, groups: [] }));
  assert.equal(button("retry"), null);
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
  let attachmentBody = SKILL_BODY, library = SKILLS;
  let rejectPanelRead = false, rejectPanelWrite = false, panelWrites = 0, usageGate, fxGate;
  globalThis.kettu = {
    on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); return () => listeners.get(name).delete(listener); },
    async call(name, ...args) {
      if (name === "settings.get") return "http://192.0.2.10:3430";
      if (name === "settings.secret") return "test-key";
      if (name === "storage.get") {
        if (args[0] === "panel" && rejectPanelRead) {
          rejectPanelRead = false;
          throw new Error("Synthetic storage read rejection");
        }
        return storage.has(args[0]) ? storage.get(args[0]) : null;
      }
      if (name === "storage.set") {
        if (args[0] === "panel") panelWrites++;
        if (args[0] === "panel" && rejectPanelWrite) {
          rejectPanelWrite = false;
          throw new Error("Synthetic storage rejection");
        }
        storage.set(args[0], args[1]);
        return null;
      }
      if (name === "ui.postMessage") { posted.push(args); return 1; }
      if (name === "ui.setItem") { setItems.push(args); return null; }
      if (name === "network.fetch" || name === "network.open") {
        fetches.push(args[0]);
        if (args[0] === "https://open.er-api.com/v6/latest/USD") {
          assert.equal(args[1].timeoutMs, 8000);
          if (fxGate) await fxGate.promise;
          return { status: 200, body: JSON.stringify({ rates: { CNY: 6.8 } }) };
        }
        const p = args[0].replace(/^https?:\/\/[^/]+/, "");
        if (usageGate && p.startsWith("/v1/magpie/usage")) {
          const gate = usageGate;
          usageGate = null;
          gate.started.resolve();
          await gate.release.promise;
        }
        let rpc = null;
        if (p === "/mcp/magpie/hub" || p === "/mcp/magpie/memory") { try { rpc = JSON.parse((args[1] && args[1].body) || "{}"); } catch {} }
        const body = p.startsWith("/v1/magpie/quotas") ? QUOTAS
          : p.startsWith("/v1/magpie/usage/requests") ? { total: 12, rows: [{ req: "github__get_file_contents" }] }
          : p.startsWith("/v1/magpie/usage") ? USAGE
          : p === "/v1/models" ? MODELS
          : p === "/v1/magpie/admin/library/skills" ? library
          : p === "/v1/magpie/admin/library/instructions" ? { instructions: { sets: [] } }
          : p === "/mcp/magpie/hub" ? (rpc && rpc.method === "tools/call"
            ? { jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: attachmentBody }] } }
            : TOOLS)
          : p === "/mcp/magpie/memory" ? { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: MEMORY }] } }
          : {};
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
      }
      throw new Error(`unexpected call ${name}`);
    }
  };
  withStreams(globalThis.kettu);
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
    assert.equal(posted[0][0].status.value, "5h 剩余 31% · 7d 剩余 85%");
    assert.equal("statusSecond" in posted[0][0], false, "the panel message carries one status item");
    assert.equal(setItems.length, 1, "opening the panel syncs the one composer status line");
    assert.equal(setItems[0][0], "quota-status");
    assert.equal(setItems[0][1].text, "ChatGPT");
    assert.equal(setItems[0][1].value, "5h 剩余 31% · 7d 剩余 85%");
    assert.equal(setItems[0][1].progress, 31, "the single progress follows the most used window (5h)");
    assert.equal("icon" in setItems[0][1], false, "the status item leaves the icon to the manifest slot");
    assert.deepEqual(setItems[0][2], { refreshSeconds: 15 });
    const pulled = await answer("slot.item", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN" });
    assert.equal(pulled.text, "ChatGPT");
    assert.equal(pulled.value, "5h 剩余 31% · 7d 剩余 85%", "the one composer slot reads the pinned provider's merged line");
    assert.equal(await answer("slot.item", { slot: "statusbar.item", id: "quota-status-2", locale: "zh-CN" }), undefined, "the removed second slot is no longer answered");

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
    assert.deepEqual(storage.get("panel"), { module: "quotas", mode: "used", grouping: "accounts", pinned: "provider:workbuddy", opened: ["codex"], query: {} }, "only what the panel sent is kept, and only what it uses");
    assert.equal(posted[3][0].type, "status");
    assert.equal(posted[3][0].status.text, "WorkBuddy");
    assert.equal(posted[3][0].status.value, "总积分 已用 29.19%");
    assert.equal(posted[3][0].status.progress, 29);
    assert.equal("statusSecond" in posted[3][0], false, "the status message has no second item");
    const stateItems = setItems.slice(-1);
    assert.equal(stateItems.length, 1, "only the one composer slot is updated");
    assert.equal(stateItems[0][0], "quota-status");
    assert.equal(stateItems[0][1].text, "WorkBuddy");

    const pulledPinned = await answer("slot.item", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN" });
    assert.equal(pulledPinned.text, "WorkBuddy", "the slot reads the same stored pin");
    assert.equal(pulledPinned.refreshSeconds, 15);

    // Hiding the status bar clears the composer slot.
    assert.deepEqual(await page({ type: "state", state: { pinned: "none" } }), { saved: true });
    assert.equal(posted[posted.length - 1][0].status, null);
    assert.deepEqual(setItems.slice(-1).map((call) => call[1]), [null]);
    assert.equal(await answer("slot.item", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN" }), undefined, "a null item from the only listener means no line under the composer");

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
    assert.equal(status.fields.find((field) => field.label === "额度读数").value, "4 个供应商 · 5 个账号（上次读数）");
    assert.equal(status.fields.find((field) => field.label === "MCP 服务").value, "2 个");
    assert.equal(status.fields.find((field) => field.label === "记忆（最近）").value, "3 条");
    assert.equal(status.fields.find((field) => field.label === "插件版本").value, "0.22.12");
    assert.equal("actions" in status, false, "the status view carries no buttons; plugin actions sit below the card");

    // M20: the hint must not consume a slot or a notification when the skills fill the budget.
    const names = ["alpha", "bravo", "charlie", "delta", "echo"];
    library = { skills: names.map(name => ({ name })) };
    const attach = (id, text) => answer("session.beforeSend", { sessionId: id, session: { projectKey: "fixture" }, text });
    const full = await attach("five", "Magpie " + names.join(" "));
    assert.equal(full.attach.length, 5);
    assert.ok(full.attach.every(item => item.title.startsWith("Magpie 技能")));
    assert.match((await attach("five", "next")).attach[0].title, /项目标签/);
    attachmentBody = "字".repeat(18000);
    const large = await attach("long", "Magpie alpha bravo charlie");
    assert.deepEqual(large.attach.map(item => item.text.length), [16000, 16000]);
    assert.match((await attach("long", "next")).attach[0].title, /项目标签/);
    assert.deepEqual((await attach("long", "next")).attach, []);
    attachmentBody = "x".repeat(15890);
    const little = await attach("little", "Magpie alpha bravo");
    assert.equal(little.attach.length, 2);
    assert.match((await attach("little", "next")).attach[0].title, /项目标签/);

    // Drive two independent pages through the real binding, including their stale local switches.
    storage.set("panel", { module: "quotas", pinned: "auto", mode: "remaining", currency: "usd" });
    const a = bootPanel(), b = bootPanel();
    const capture = async (panel, key) => {
      const message = panel.posted.at(-1);
      const frame = (panel === a ? "c" : panel === b ? "d" : "e").repeat(32);
      if (key) assert.deepEqual(Object.keys(message.state), [key]);
      const start = posted.length;
      await answer("ui.message", { view: "dashboard", frame, message, locale: "zh-CN" });
      const [reply, target] = posted.slice(start).findLast(([reply, target]) => reply.prefSeq === message.prefSeq && target.frame === frame) || [];
      assert.ok(reply, "the originating frame received an acknowledgement");
      assert.equal(target.frame, frame);
      assert.equal(reply.prefSeq, message.prefSeq);
      return reply;
    };
    const deliver = async (panel, key) => panel.sendPanel(await capture(panel, key));
    const pin = panel => panel.doc.getElementById("pin-select").value;
    await deliver(a);
    await deliver(b);
    const change = (panel, selector, props) => {
      const el = panel.doc.querySelector(selector);
      if (props) Object.assign(el, props);
      panel.fire(el, props ? "change" : "click", { bubbles: true });
    };
    change(a, "#pin-select", { value: "none" });
    await deliver(a, "pinned");
    assert.equal(setItems.at(-1)[1], null);
    change(b, "#auto", { checked: true });
    await deliver(b, "auto");
    assert.equal(storage.get("panel").pinned, "none");
    assert.equal(setItems.at(-1)[1], null);
    assert.equal(pin(a), "none");
    assert.equal(pin(b), "none", "the Auto acknowledgement also updates the untouched pin");
    change(b, "#refresh");
    await deliver(b);
    assert.equal(pin(b), "none");
    change(a, '[data-value="used"]');
    await deliver(a, "mode");
    change(b, "#refresh");
    await deliver(b);
    change(b, '[data-group="workbuddy"]');
    assert.equal(b.doc.querySelector('[data-group="workbuddy"]').getAttribute("aria-expanded"), "true");
    assert.equal(b.doc.querySelector('[data-value="used"]').getAttribute("aria-pressed"), "true");
    assert.equal(a.doc.getElementById("auto").checked, true);
    for (const panel of [a, b]) {
      change(panel, '.tab[data-module="usage"]');
      await deliver(panel);
      assert.match(panel.doc.getElementById("tiles").textContent, /\$22\.50/);
    }
    const fxReads = () => fetches.filter(url => url === "https://open.er-api.com/v6/latest/USD").length;
    assert.equal(fxReads(), 0, "USD views never fetch a CNY rate");
    const usage = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    usageGate = usage;
    change(a, "#refresh");
    let aSettled = false;
    const aRefresh = capture(a).then(reply => { aSettled = true; return reply; });
    await usage.started.promise;
    change(a, "#auto", { checked: false });
    const laterAuto = await capture(a, "auto");
    assert.equal(laterAuto.state.currency, "usd");
    a.sendPanel(laterAuto);
    fxGate = Promise.withResolvers();
    change(b, '[data-value="cny"]');
    const bSwitch = deliver(b, "currency");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fxReads(), 1);
    usage.release.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(aSettled, false, "A waits for B's rate instead of showing the fallback");
    fxGate.resolve();
    const [freshUsage] = await Promise.all([aRefresh, bSwitch]);
    assert.ok(freshUsage.prefSeq < laterAuto.prefSeq);
    a.sendPanel(freshUsage);
    a.sendPanel(laterAuto);
    for (const panel of [a, b]) {
      assert.equal(panel.doc.querySelector('[data-value="cny"]').getAttribute("aria-pressed"), "true");
      assert.match(panel.doc.getElementById("tiles").textContent, /¥153\.00/);
    }
    assert.ok(freshUsage.prefRevision > laterAuto.prefRevision);
    assert.equal(fxReads(), 1, "both responses share one bounded rate request");
    change(a, "#refresh");
    await deliver(a);
    assert.equal(fxReads(), 1, "a later CNY refresh reuses the cached rate");
    change(a, "#auto", { checked: true });
    await deliver(a, "auto");
    change(b, '.tab[data-module="quotas"]');
    await deliver(b);
    change(b, "#only-bad", { checked: true });
    await deliver(b, "onlyWarn");
    const saved = storage.get("panel");
    assert.deepEqual([saved.pinned, saved.mode, saved.currency, saved.auto, saved.onlyWarn], ["none", "used", "cny", true, true]);
    assert.equal(setItems.at(-1)[1], null);
    assert.equal(b.doc.querySelector('.tab[data-module="quotas"]').getAttribute("aria-selected"), "true", "A's saved Usage route cannot move B");
    assert.equal(a.doc.querySelector('.tab[data-module="usage"]').getAttribute("aria-selected"), "true");

    // A refresh already read the stored settings when B selects a new pin.
    change(a, "#auto", { checked: false });
    await deliver(a, "auto");
    change(b, "#refresh");
    const oldRefresh = await capture(b);
    change(b, "#pin-select", { value: "auto" });
    b.sendPanel(oldRefresh);
    assert.equal(pin(b), "auto", "the pending pin survives an older refresh");
    assert.equal(b.doc.getElementById("auto").checked, false, "unrelated fields still synchronize");
    const olderAck = await capture(b, "pinned");
    change(b, "#pin-select", { value: "provider:codex" });
    await deliver(b, "pinned");
    b.sendPanel(olderAck);
    assert.equal(pin(b), "provider:codex", "an older acknowledgement cannot roll back a newer edit");
    change(a, '.tab[data-module="quotas"]');
    await deliver(a);
    assert.equal(pin(a), "provider:codex", "acknowledged local choices do not stay locked");
    change(a, "#pin-select", { value: "none" });
    await deliver(a, "pinned");
    change(b, "#refresh");
    await deliver(b);
    assert.equal(pin(b), "none");
    assert.equal(setItems.at(-1)[1], null);

    change(b, "#pin-select", { value: "auto" });
    await deliver(b, "pinned");
    change(b, "#refresh");
    await deliver(b);
    rejectPanelWrite = true;
    change(b, "#pin-select", { value: "none" });
    const failedPin = await capture(b, "pinned");
    assert.equal(failedPin.code, "PREF_WRITE_FAILED");
    assert.deepEqual(failedPin.state, { pinned: "auto" });
    assert.equal(storage.get("panel").pinned, "auto");
    change(b, "#auto", { checked: true });
    b.sendPanel(failedPin);
    assert.equal(pin(b), "auto", "the active page rolls back only the failed pin");
    assert.equal(b.doc.getElementById("auto").checked, true, "the later Auto edit is untouched");
    assert.match(b.doc.querySelector('[role="alert"]').textContent, /无法保存面板偏好/);
    assert.equal(a.doc.querySelector('[role="alert"]'), null);
    assert.equal(b.doc.querySelector('.tab[data-module="quotas"]').getAttribute("aria-selected"), "true");
    await deliver(b, "auto");
    assert.equal(storage.get("panel").auto, true);

    rejectPanelWrite = true;
    change(b, "#pin-select", { value: "none" });
    const olderFailure = await capture(b, "pinned");
    change(b, "#pin-select", { value: "provider:codex" });
    b.sendPanel(olderFailure);
    assert.equal(pin(b), "provider:codex", "a failed older write cannot roll back a newer pending pin");
    await deliver(b, "pinned");
    assert.equal(storage.get("panel").pinned, "provider:codex");

    change(a, '.tab[data-module="usage"]');
    await deliver(a);
    rejectPanelWrite = true;
    const beforeReject = posted.length;
    change(a, '[data-value="usd"]');
    const usageAfterFailure = await capture(a, "currency");
    const [[currencyError, currencyTarget], [currentUsage]] = posted.slice(beforeReject);
    assert.equal(currencyError.type, "prefError");
    assert.equal(currentUsage, usageAfterFailure);
    assert.deepEqual(currencyTarget, { frame: "c".repeat(32) });
    assert.equal(currencyError.prefSeq, a.posted.at(-1).prefSeq);
    assert.deepEqual(currencyError.state, { currency: "cny" });
    a.sendPanel(currencyError);
    a.sendPanel(usageAfterFailure);
    assert.equal(a.doc.querySelector('[data-value="cny"]').getAttribute("aria-pressed"), "true");
    assert.match(a.doc.getElementById("tiles").textContent, /¥153\.00/);
    assert.match(a.doc.querySelector('[role="alert"]').textContent, /无法保存面板偏好/);
    assert.equal(storage.get("panel").currency, "cny");

    const beforeReadFailure = panelWrites;
    rejectPanelRead = true;
    change(b, "#pin-select", { value: "none" });
    const rejectedRead = await capture(b, "pinned");
    assert.equal(rejectedRead.code, "PREF_WRITE_FAILED");
    assert.deepEqual(rejectedRead.state, { pinned: null });
    assert.equal(panelWrites, beforeReadFailure, "an unreadable key must not be written");
    change(b, "#auto", { checked: false });
    b.sendPanel(rejectedRead);
    assert.equal(pin(b), "provider:codex", "restore this frame's last confirmed pin, not the default");
    assert.equal(b.doc.getElementById("auto").checked, false);
    assert.match(b.doc.querySelector('[role="alert"]').textContent, /无法保存面板偏好/);
    assert.equal(b.doc.querySelector('.tab[data-module="quotas"]').getAttribute("aria-selected"), "true");
    await deliver(b, "auto");
    assert.equal(storage.get("panel").auto, false);

    rejectPanelRead = true;
    change(a, '[data-value="usd"]');
    const rejectedCurrencyRead = await capture(a, "currency");
    assert.deepEqual(rejectedCurrencyRead.state, { currency: null });
    a.sendPanel(rejectedCurrencyRead);
    assert.equal(a.doc.querySelector('.tab[data-module="usage"]').getAttribute("aria-selected"), "true");
    assert.equal(a.doc.querySelector('[data-value="cny"]').getAttribute("aria-pressed"), "true");
    assert.match(a.doc.getElementById("tiles").textContent, /¥153\.00/);

    change(b, "#pin-select", { value: "auto" });
    await deliver(b, "pinned");
    change(b, "#refresh");
    const heldQuotas = await capture(b);
    change(a, '.tab[data-module="quotas"]');
    await deliver(a);
    change(a, "#pin-select", { value: "none" });
    await deliver(a, "pinned");
    rejectPanelWrite = true;
    change(b, "#pin-select", { value: "provider:codex" });
    const confirmedFailure = await capture(b, "pinned");
    assert.deepEqual(confirmedFailure.state, { pinned: "none" });
    assert.ok(confirmedFailure.prefRevision > heldQuotas.prefRevision);
    b.sendPanel(confirmedFailure);
    assert.equal(pin(b), "none");
    const renders = { ...heldQuotas, at: "2026-12-28T08:15:00Z" };
    const beforeRender = b.doc.getElementById("updated").textContent;
    b.sendPanel(renders);
    assert.equal(pin(b), "none", "held route data cannot replace the saved field from the failed write");
    assert.notEqual(b.doc.getElementById("updated").textContent, beforeRender, "the held reply still renders route data");
    rejectPanelRead = true;
    change(b, "#pin-select", { value: "auto" });
    await deliver(b, "pinned");
    assert.equal(pin(b), "none", "a null rollback can use the value previously confirmed by a failed write");
    assert.equal(storage.get("panel").pinned, "none");

    storage.delete("panel");
    const first = bootPanel();
    await deliver(first);
    assert.equal(pin(first), "auto");
    rejectPanelWrite = true;
    change(first, "#pin-select", { value: "none" });
    const firstFailure = await capture(first, "pinned");
    assert.deepEqual(firstFailure.state, { pinned: "auto" });
    first.sendPanel(firstFailure);
    assert.equal(pin(first), "auto");
    assert.match(first.doc.querySelector('[role="alert"]').textContent, /无法保存面板偏好/);
    assert.equal(storage.has("panel"), false);
  } finally {
    delete globalThis.kettu;
    delete require.cache[file];
    require(file);
  }
});


test("M08/M18 MCP search reuses the directory and counts; match only the actual tool name", async () => {
  const { api, state } = makeHarness();
  await api.panelData({ module: "mcp" });
  const reads = state.requests.length;
  assert.deepEqual((await api.panelData({ module: "mcp", query: "github" })).servers, []);
  const hit = await api.panelData({ module: "mcp", query: "GET_FILE" });
  assert.deepEqual(hit.servers[0].matched, ["github__get_file_contents"]);
  await api.viewAction("dashboard-list", "module-mcp");
  const miss = await api.viewData("dashboard-list", { mcpQuery: "github" });
  assert.equal(miss.rows.some(r => r.id === "mcp:github"), false);
  const list = await api.viewData("dashboard-list", { mcpQuery: "file_contents" });
  assert.match(list.rows.find(r => r.id === "mcp:github").subtitle, /github__get_file_contents/);
  assert.equal(state.requests.length, reads);
});

test("MCP counts share a deadline across all workers and retain early results", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  const tools = Array.from({ length: 12 }, (_, i) => ({ name: `server${i}__read` }));
  const started = [];
  const { api } = makeHarness({ host: { network: { async request(req) {
    const reply = body => ({ status: 200, headers: {}, body: JSON.stringify(body) });
    if (req.path.endsWith("/hub")) return reply({ jsonrpc: "2.0", id: 1, result: { tools } });
    if (req.path.endsWith("/skills")) return reply({ skills: [] });
    if (!req.path.includes("/usage/requests")) return reply({});
    started.push(Date.now());
    if (req.path.endsWith("server0__")) return reply({ total: 7, rows: [{ req: "server0__read" }] });
    return new Promise(() => {});
  } } } });
  const pending = api.panelData({ module: "mcp" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.length, 5, "one fast result and four stalled workers");
  t.mock.timers.tick(1500);
  const { servers } = await pending;
  assert.equal(Date.now(), 11500);
  assert.equal(servers.length, 12);
  assert.equal(servers.find(s => s.name === "server0").calls, 7);
  assert.equal(servers.filter(s => s.calls === null).length, 11);
  for (const locale of ["zh-CN", "en"]) {
    const page = bootPanel({ locale });
    const zh = locale === "zh-CN";
    const tile = () => page.doc.querySelectorAll(".tile")[2].textContent;
    const show = rows => page.sendPanel(panelMessage("mcp", "", { servers: rows }));
    show(servers);
    assert.equal(tile(), zh ? "调用（部分）7" : "Calls (partial)7");
    const rows = page.doc.querySelector("main").textContent;
    assert.ok(rows.includes(zh ? "今日调用 7 次" : "7 calls today"));
    assert.ok(rows.includes(zh ? "今日调用无法统计" : "Today's calls unavailable"));
    show(servers.map(s => ({ ...s, calls: null })));
    assert.equal(tile(), zh ? "调用—" : "Calls—");
    show(servers.map(s => ({ ...s, calls: 0 })));
    assert.equal(tile(), zh ? "调用0" : "Calls0");
    assert.ok(page.doc.querySelector("main").textContent.includes(zh ? "今日调用 0 次" : "0 calls today"));
    show(servers.map(s => ({ ...s, calls: s.calls ?? 1 })));
    assert.equal(tile(), zh ? "调用18" : "Calls18");
  }
  t.mock.timers.tick(30000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, Array(5).fill(10000), "no later batch starts");
});

test("M12 same-query list and A/B detail replies cannot replace the latest route", () => {
  const page = bootPanel();
  const list = { sources: [{ name: "a", count: 1 }, { name: "b", count: 1 }] };
  const click = selector => page.fire(page.doc.querySelector(selector), "click", { bubbles: true });
  const reply = (seq, extra) => page.sendPanel(panelMessage("skill", "same", { seq, ...extra }));
  reply(page.readies()[0].seq, list);
  click('[data-key="source/a"]');
  const a = page.routes().at(-1).seq;
  click('[data-key="source/b"]');
  const b = page.routes().at(-1).seq;
  assert.ok(b > a);
  reply(b, { source: "b", skills: [{ name: "current" }] });
  reply(a, { source: "a", skills: [{ name: "late" }] });
  assert.match(page.doc.querySelector("main").textContent, /current/);
  click(".back");
  reply(page.routes().at(-1).seq, list);
  reply(b, { source: "b", skills: [{ name: "late" }] });
  assert.ok(page.doc.querySelector('[data-key="source/a"]'));
  assert.doesNotMatch(page.doc.querySelector("main").textContent, /late/);
});

test("M13 output already includes reasoning in the summary, shares and spark values", () => {
  const row = { input: 10, output: 20, cacheRead: 3, cacheWrite: 2, reasoning: 15 };
  const data = { summary: row, models: [row] };
  const zh = model.createModel("zh-CN");
  assert.equal(zh.usageTiles(data, "usd").find(t => t.label === "Token").value, "35");
  assert.equal(zh.usageRows(data, "usd")[0].tokenShare, 100);
  assert.equal(model.tokenTotal(row), 35);
});

test("local search matches terms within one row and keeps totals unfiltered", () => {
  const ui = model.createModel("zh-CN");
  const models = [{ provider: "Acme", name: "Alpha", capabilities: "工具", calls: 1 }, { provider: "Beta", name: "Alpha" }];
  assert.deepEqual(ui.filterModels(models, " 工具  ACME　alpha "), [models[0]]);
  assert.deepEqual(ui.filterModels(models, "Beta 工具"), []);
  const rows = ui.usageRows({ summary: { calls: 4 }, models }, "usd", "alpha acme");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].callsShare, 25);
  const group = { name: "Acme", items: [{ name: "Tom", bars: [{ name: "weekly" }] }, { name: "Ada", bars: [{ name: "daily" }] }] };
  assert.equal(ui.visible(group, { query: "Acme Ada daily" }).items.length, 1);
  assert.equal(ui.visible(group, { query: "Tom daily" }).show, false);
});

test("local queries survive tab changes, stay off routes and clear independently", () => {
  const page = bootPanel();
  page.sendPanel(panelMessage("quotas", "", { groups: [] }));
  const tab = module => page.fire(page.doc.querySelector('.tab[data-module="' + module + '"]'), "click", { bubbles: true });
  const value = () => page.doc.getElementById("search").value;
  page.type("private account");
  tab("usage");
  assert.equal(value(), "");
  page.type("model name");
  tab("quotas");
  assert.equal(value(), "private account");
  page.fire(page.doc.getElementById("search-clear"), "click", { bubbles: true });
  tab("usage");
  assert.equal(value(), "model name");
  tab("quotas");
  assert.equal(value(), "");
  assert.doesNotMatch(JSON.stringify(page.routes()), /private account|model name/);
});
