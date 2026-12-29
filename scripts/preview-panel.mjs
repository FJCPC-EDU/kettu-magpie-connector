// Local preview of Magpie's own HTML panel with fictional demo data and a stand-in kettu page API.
// For screenshots and manual checks only: node scripts/preview-panel.mjs  ->  http://127.0.0.1:4185
// Query switches: ?module=quotas|usage|models|skill|mcp|memory &mode=remaining|used &currency=usd|cny
//                &pin=auto|none|provider:<id> &opened=<id,id> &theme=light|dark &lang=zh-CN|en
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const uiDir = join(root, "plugins", "magpie-gateway", "sh.kettu", "ui");
const port = Number(process.env.PORT || 4185);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

// Every name, address, account and number below is invented for the preview and screenshots.
const now = Date.now();
const iso = (ms) => new Date(now + ms).toISOString();

const QUOTA_GROUPS = [
  {
    id: "example", provider: "example", name: "Example Provider", plan: "Pro", kind: "subscription",
    accounts: 1, errors: 0, cached: false, balance: "", known: 1, account: "demo-account", truncated: 0,
    bars: [
      { name: "5h", used: 16, remaining: 84, resetsAt: iso(3.5 * 3600000) },
      { name: "7d", used: 57, remaining: 43, resetsAt: iso(4.2 * 86400000) }
    ],
    items: []
  },
  {
    id: "acme", provider: "acme", name: "Acme Cloud", plan: "Team", kind: "count",
    accounts: 2, errors: 0, cached: false, balance: "", known: 2, account: "", truncated: 0,
    bars: [{ name: "总积分", used: 76, remaining: 24, total: true, limit: 4107, amount: 3121 }],
    items: [
      { name: "team-account-a", provider: "acme", plan: "Team", failed: false, cached: false, balance: "",
        bars: [{ name: "总积分", used: 59, remaining: 41, total: true, limit: 2000, amount: 1180 }] },
      { name: "team-account-b", provider: "acme", plan: "Team", failed: false, cached: false, balance: "",
        bars: [{ name: "总积分", used: 92.12, remaining: 7.88, total: true, limit: 2107, amount: 1941 }] }
    ]
  },
  {
    id: "northwind", provider: "northwind", name: "Northwind AI", plan: "Starter", kind: "subscription",
    accounts: 1, errors: 0, cached: false, balance: "", known: 1, account: "demo-user", truncated: 0,
    bars: [{ name: "5h", used: 94, remaining: 6, resetsAt: iso(1.2 * 3600000) }],
    items: []
  },
  {
    id: "contoso", provider: "contoso", name: "Contoso Wallet", plan: "", kind: "balance",
    accounts: 1, errors: 0, cached: false, balance: "$128.40", known: 1, account: "demo-wallet", truncated: 0,
    bars: [], items: []
  },
  {
    id: "bluebird", provider: "bluebird", name: "Bluebird Labs", plan: "Standard", kind: "subscription",
    accounts: 1, errors: 0, cached: false, balance: "", known: 1, account: "demo-user-2", truncated: 0,
    bars: [{ name: "5h", used: 35, remaining: 65, resetsAt: iso(2.1 * 3600000) }],
    items: []
  },
  {
    id: "harbor", provider: "harbor", name: "Harbor Compute", plan: "Metered", kind: "ratio",
    accounts: 1, errors: 0, cached: false, balance: "", known: 1, account: "demo-user-3", truncated: 0,
    bars: [{ name: "30d", used: 62, remaining: 38, resetsAt: iso(12.3 * 86400000) }],
    items: []
  }
];

const MODELS = [
  { id: "example/nova-4-pro", name: "Nova 4 Pro", provider: "example", context: 1048576, output: 65536, maxInput: 0, capabilities: "推理 xhigh · 工具 · 图片 · 音频 · 视频 · PDF" },
  { id: "acme/aster-3.2-max", name: "Aster 3.2 Max", provider: "acme", context: 262144, output: 65536, maxInput: 0, capabilities: "推理 max · 工具 · 图片 · 音频" },
  { id: "example/nova-4-air", name: "Nova 4 Air", provider: "example", context: 524288, output: 32768, maxInput: 0, capabilities: "推理 high · 工具 · 图片 · PDF" },
  { id: "acme/aster-3.2-vision", name: "Aster 3.2 Vision", provider: "acme", context: 200000, output: 32768, maxInput: 0, capabilities: "推理 high · 工具 · 图片 · 视频" },
  { id: "northwind/lumen-long", name: "Lumen Long", provider: "northwind", context: 1048576, output: 65536, maxInput: 0, capabilities: "推理 high · 工具 · PDF" },
  { id: "acme/aster-3.2-lite", name: "Aster 3.2 Lite", provider: "acme", context: 131072, output: 16384, maxInput: 0, capabilities: "推理 medium · 工具" },
  { id: "northwind/lumen-mini", name: "Lumen Mini", provider: "northwind", context: 131072, output: 32768, maxInput: 0, capabilities: "推理 high · 工具 · 图片" },
  { id: "bluebird/harbor-code", name: "Harbor Code", provider: "bluebird", context: 262144, output: 65536, maxInput: 0, capabilities: "推理 high · 工具 · 代码" },
  { id: "example/nova-4-flash", name: "Nova 4 Flash", provider: "example", context: 262144, output: 16384, maxInput: 0, capabilities: "推理 medium · 工具 · 图片" },
  { id: "bluebird/harbor-chat", name: "Harbor Chat", provider: "bluebird", context: 200000, output: 32768, maxInput: 0, capabilities: "推理 medium · 工具" }
];

const USAGE_MODELS = [
  { name: "Nova 4 Pro", provider: "example", calls: 212, errors: 3, cost: 6.12, credits: 0, input: 1640000, output: 172000, cacheRead: 11520000, cacheWrite: 0, cacheRate: 88 },
  { name: "Aster 3.2 Max", provider: "acme", calls: 148, errors: 1, cost: 4.86, credits: 0, input: 1120000, output: 136000, cacheRead: 8640000, cacheWrite: 0, cacheRate: 89 },
  { name: "Lumen Mini", provider: "northwind", calls: 84, errors: 4, cost: 0.74, credits: 320, input: 640000, output: 72000, cacheRead: 2880000, cacheWrite: 0, cacheRate: 82 },
  { name: "Nova 4 Air", provider: "example", calls: 46, errors: 0, cost: 1.18, credits: 0, input: 420000, output: 52000, cacheRead: 1980000, cacheWrite: 0, cacheRate: 83 },
  { name: "Harbor Chat", provider: "bluebird", calls: 17, errors: 1, cost: 0.30, credits: 0, input: 128000, output: 22000, cacheRead: 420000, cacheWrite: 0, cacheRate: 77 },
  { name: "Nova 4 Flash", provider: "example", calls: 28, errors: 0, cost: 0.42, credits: 0, input: 240000, output: 30000, cacheRead: 960000, cacheWrite: 0, cacheRate: 80 },
  { name: "Aster 3.2 Lite", provider: "acme", calls: 15, errors: 0, cost: 0.86, credits: 0, input: 150000, output: 18000, cacheRead: 720000, cacheWrite: 0, cacheRate: 83 },
  { name: "Aster 3.2 Vision", provider: "acme", calls: 8, errors: 0, cost: 0.54, credits: 0, input: 80000, output: 12000, cacheRead: 240000, cacheWrite: 0, cacheRate: 75 },
  { name: "Lumen Long", provider: "northwind", calls: 6, errors: 0, cost: 0.36, credits: 0, input: 96000, output: 9000, cacheRead: 510000, cacheWrite: 0, cacheRate: 84 },
  { name: "Harbor Code", provider: "bluebird", calls: 4, errors: 0, cost: 0.12, credits: 0, input: 58000, output: 7000, cacheRead: 150000, cacheWrite: 0, cacheRate: 72 }
];
const USAGE = {
  rate: 7.2,
  summary: {
    calls: 568, errors: 9, cost: 15.5, credits: 320,
    input: 4572000, output: 530000, cacheRead: 28020000, cacheWrite: 0, reasoning: 0, cacheRate: 86
  },
  models: USAGE_MODELS
};

const SKILL_SOURCES = [
  { name: "example-org/skills", count: 24 },
  { name: "acme-labs/plugins", count: 18 },
  { name: "northwind/toolkit", count: 12 },
  { name: "bluebird/automation", count: 9 },
  { name: "harbor-labs/prompts", count: 7 },
  { name: "contoso/recipes", count: 5 },
  { name: "open-demo/starters", count: 4 },
  { name: "demo-workshop/skills", count: 3 },
  { name: "sample-team/review-kit", count: 2 },
  { name: "sandbox-org/helpers", count: 1 }
];
const SKILL_SAMPLE = {
  source: "example-org/skills",
  skills: [
    { name: "demo-plan", version: "1.2.0", description: "Plan a small change before editing files" },
    { name: "demo-review", version: "1.0.3", description: "Review a diff for correctness and clarity" },
    { name: "demo-release", version: "0.9.1", description: "Check version, tests and notes before a release" }
  ]
};

const MCP_SERVERS = [
  { name: "docs-hub", description: "Search and read workspace documentation", transport: "streamable-http", address: "https://mcp.example.test/docs", toolCount: 18, calls: 64, matched: [] },
  { name: "issue-tracker", description: "Repositories, issues and pull requests", transport: "streamable-http", address: "https://mcp.example.test/issues", toolCount: 42, calls: 37, matched: [] },
  { name: "notes-memory", description: "Shared memory for every agent", transport: "streamable-http", address: "https://mcp.example.test/notes", toolCount: 6, calls: 128, matched: [] },
  { name: "calendar-sync", description: "Read-only calendar and scheduling tools", transport: "streamable-http", address: "https://mcp.example.test/calendar", toolCount: 9, calls: 12, matched: [] },
  { name: "data-catalog", description: "Explore datasets, tables and lineage", transport: "streamable-http", address: "https://mcp.example.test/data", toolCount: 14, calls: 8, matched: [] },
  { name: "release-board", description: "Track releases, milestones and checks", transport: "streamable-http", address: "https://mcp.example.test/releases", toolCount: 11, calls: 5, matched: [] },
  { name: "demo-search", description: "Search the demo knowledge base", transport: "streamable-http", address: "https://mcp.example.test/search", toolCount: 5, calls: 0, matched: [] },
  { name: "file-vault", description: "Browse shared project files", transport: "streamable-http", address: "https://mcp.example.test/files", toolCount: 7, calls: 4, matched: [] },
  { name: "chart-helper", description: "Render charts and inspect data frames", transport: "streamable-http", address: "https://mcp.example.test/charts", toolCount: 8, calls: 3, matched: [] },
  { name: "chat-bridge", description: "Send summaries to a team channel", transport: "streamable-http", address: "https://mcp.example.test/chat", toolCount: 3, calls: 1, matched: [] }
];

const MEMORY_ENTRIES = [
  { id: "m_101", title: "偏好先给结论再给细节", text: "回答时先给出简短结论，再按需补充步骤和依据。", why: "用户明确要求", kind: "偏好", layer: "全局", layerTone: "ok", source: true, tags: ["表达"], updated: iso(-3600000) },
  { id: "m_102", title: "面板改动先跑测试再提交", text: "修改插件面板后先运行测试与校验，确认通过再提交。", why: "项目约定", kind: "规则", layer: "项目 demo-app", layerTone: "danger", source: true, tags: ["流程"], updated: iso(-2 * 3600000) },
  { id: "m_103", title: "示例网关只读查看额度", text: "示例网关的额度面板只展示读数，不主动刷新供应商额度。", why: "界面约定", kind: "事实", layer: "全局", layerTone: "ok", source: false, tags: ["面板"], updated: iso(-5 * 3600000) },
  { id: "m_104", title: "周报按模块归档", text: "每周五把进度按模块整理成一页摘要，附上未完成项。", why: "团队约定", kind: "决定", layer: "Bot 研发助手", layerTone: "ok", source: true, tags: ["周报"], updated: iso(-86400000) },
  { id: "m_105", title: "MCP 工具优先用名称查找", text: "查找 MCP 服务时按工具名匹配，而不是按服务名匹配。", why: "用户明确要求", kind: "规则", layer: "项目 demo-app", layerTone: "danger", source: false, tags: ["MCP", "查找"], updated: iso(-86400000 - 3 * 3600000) },
  { id: "m_106", title: "技能说明保持简短", text: "技能描述控制在两行以内，写清输入、输出和限制。", why: "用户明确要求", kind: "偏好", layer: "全局", layerTone: "ok", source: false, tags: ["Skill"], updated: iso(-2 * 86400000) },
  { id: "m_107", title: "示例环境使用虚构数据", text: "演示和截图统一使用虚构的供应商、模型和账号。", why: "发布约定", kind: "事实", layer: "项目 demo-app", layerTone: "danger", source: true, tags: ["截图"], updated: iso(-2 * 86400000 - 4 * 3600000) },
  { id: "m_108", title: "长列表每页显示十条", text: "Skill、MCP 与记忆列表每页保留十条，查找行固定在第一行。", why: "界面约定", kind: "规则", layer: "项目 demo-app", layerTone: "danger", source: false, tags: ["列表"], updated: iso(-3 * 86400000) },
  { id: "m_109", title: "回答附上可验证路径", text: "提到文件或命令时给出相对路径与参数，方便直接复核。", why: "用户明确要求", kind: "偏好", layer: "全局", layerTone: "ok", source: true, tags: ["表达", "验证"], updated: iso(-4 * 86400000) },
  { id: "m_110", title: "发布前核对截图尺寸", text: "重新生成截图后逐张检查宽度、像素比和总体积。", why: "发布约定", kind: "事实", layer: "Bot 研发助手", layerTone: "ok", source: false, tags: ["截图", "发布"], updated: iso(-5 * 86400000) }
];

const fixture = {
  at: new Date(now).toISOString(),
  data: {
    quotas: { version: 1, ok: true, module: "quotas", groups: QUOTA_GROUPS },
    usage: { version: 1, ok: true, module: "usage", ...USAGE },
    models: {
      version: 1, ok: true, module: "models", models: MODELS,
      inject: {
        protocol: "anthropic", autoMinutes: 15,
        last: { at: iso(-1800000), ok: true, count: MODELS.length },
        fetched: { at: iso(-1860000), ok: true, count: MODELS.length }
      }
    },
    skill: { version: 1, ok: true, module: "skill", sources: SKILL_SOURCES },
    "skill-source": { version: 1, ok: true, module: "skill", ...SKILL_SAMPLE },
    mcp: { version: 1, ok: true, module: "mcp", servers: MCP_SERVERS },
    memory: { version: 1, ok: true, module: "memory", entries: MEMORY_ENTRIES }
  }
};

// Kettu's own theme tokens, as Kettu sets them on a custom page's root element and switches live
// with light / dark. The page paints no background or palette of its own: it stays transparent over
// --bg-app and reads the rest of these tokens. Values come from Kettu 0.1.109's default themes.
const THEMES = {
  light: {
    "--bg-app": "#ffffff", "--bg-surface": "#ffffff", "--bg-subtle": "#f4f4f5", "--bg-hover": "rgb(0 0 0 / 4%)", "--bg-raised": "#ffffff",
    "--border-default": "rgb(0 0 0 / 10%)", "--border-subtle": "rgb(0 0 0 / 6%)", "--border-strong": "rgb(0 0 0 / 16%)",
    "--text-primary": "#383838", "--text-secondary": "#5c5c5c", "--text-tertiary": "#686868",
    "--focus": "#0060e2", "--primary-from": "rgb(0 96 226 / 9%)", "--primary-hover-from": "rgb(0 96 226 / 14%)", "--primary-foreground": "#0a59cc",
    "--success": "#2e7550", "--success-tint": "#eaf1ed", "--warning": "#936600", "--warning-tint": "#f9f6f0",
    "--danger": "#ac3b2d", "--danger-tint": "#faf3f2", "--attention": "#c2410c", "--attention-dot": "#fa5615", "--merged": "#6f4c8e", "--agent-teal": "#2f8f83",
    "--radius-sm": "7px", "--radius-md": "10px", "--radius-lg": "14px", "--ui-scale": "1",
    "--font-sans": "system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif",
    "--font-mono": "ui-monospace, 'Cascadia Mono', Consolas, monospace"
  },
  dark: {
    "--bg-app": "#141416", "--bg-surface": "#212124", "--bg-subtle": "#2a2a2d", "--bg-hover": "rgb(255 255 255 / 6%)", "--bg-raised": "#2a2a2d",
    "--border-default": "rgb(255 255 255 / 12%)", "--border-subtle": "rgb(255 255 255 / 8%)", "--border-strong": "rgb(255 255 255 / 18%)",
    "--text-primary": "#d0d0d0", "--text-secondary": "#ababad", "--text-tertiary": "#98989b",
    "--focus": "#5b9aff", "--primary-from": "rgb(91 154 255 / 16%)", "--primary-hover-from": "rgb(91 154 255 / 23%)", "--primary-foreground": "#a3c6ff",
    "--success": "#6fbf8f", "--success-tint": "#1e2a2d", "--warning": "#d9b463", "--warning-tint": "#272b2d",
    "--danger": "#ea8a7d", "--danger-tint": "#28282f", "--attention": "#fb8a55", "--attention-dot": "#fa6e28", "--merged": "#b798d4", "--agent-teal": "#45a99a",
    "--radius-sm": "7px", "--radius-md": "10px", "--radius-lg": "14px", "--ui-scale": "1",
    "--font-sans": "system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif",
    "--font-mono": "ui-monospace, 'Cascadia Mono', Consolas, monospace"
  }
};

const stub = `
<script>
(() => {
  const FIXTURE = ${JSON.stringify(fixture).replace(/</g, "\\u003c")};
  const THEMES = ${JSON.stringify(THEMES).replace(/</g, "\\u003c")};
  const params = new URLSearchParams(location.search);
  const themeMode = params.get("theme") === "dark" ? "dark" : "light";
  const locale = params.get("lang") === "en" ? "en" : "zh-CN";
  const zh = !/^en/i.test(locale);
  // As in Kettu: the root carries data-theme and the theme tokens; the host paints --bg-app behind the page.
  document.documentElement.dataset.theme = themeMode;
  document.documentElement.lang = locale;
  document.documentElement.style.colorScheme = themeMode;
  for (const [key, value] of Object.entries(THEMES[themeMode])) document.documentElement.style.setProperty(key, value);

  const MODULES = ["quotas", "usage", "models", "skill", "mcp", "memory"];
  const pickModule = (value) => MODULES.includes(value) ? value : "quotas";
  const state = {
    module: pickModule(params.get("module")),
    mode: params.get("mode") === "used" ? "used" : "remaining",
    currency: params.get("currency") === "cny" ? "cny" : "usd",
    auto: params.get("auto") === "1",
    onlyWarn: params.get("onlyWarn") === "1",
    opened: (params.get("opened") || "").split(",").filter(Boolean),
    pinned: params.get("pin") || "auto",
    query: { skill: "", mcp: "", memory: "" }
  };

  const pad = (n) => (n < 10 ? "0" : "") + n;
  function clockHM(value) {
    const date = new Date(String(value || ""));
    return Number.isNaN(date.getTime()) ? "" : pad(date.getHours()) + ":" + pad(date.getMinutes());
  }
  function distance(value) {
    const time = new Date(String(value || "")).getTime();
    if (Number.isNaN(time)) return "";
    const left = Math.max(0, Math.ceil((time - Date.now()) / 60000));
    const d = Math.floor(left / 1440), h = Math.floor((left % 1440) / 60);
    if (left <= 0) return zh ? "已到点" : "due";
    if (d > 0) return zh ? "距 " + d + "天" + h + "小时" : "in " + d + "d " + h + "h";
    if (h > 0) return zh ? "距 " + h + "小时" + (left % 60) + "分" : "in " + h + "h " + (left % 60) + "m";
    return zh ? "距 " + left + "分" : "in " + left + "m";
  }
  function usedOf(bar) {
    const used = Number(bar && bar.used);
    if (Number.isFinite(used)) return Math.max(0, Math.min(100, used));
    const remaining = Number(bar && bar.remaining);
    return Number.isFinite(remaining) ? Math.max(0, Math.min(100, 100 - remaining)) : null;
  }
  function toneOf(used) { return used >= 90 ? "danger" : used >= 70 ? "warning" : "success"; }
  function tierOf(used) { return used >= 90 ? "bad" : used >= 70 ? "high" : used >= 50 ? "warn" : "ok"; }
  function pctText(value) { return String(Number(value.toFixed(2))) + "%"; }
  function buildStatus() {
    if (state.pinned === "none") return null;
    const groups = FIXTURE.data.quotas.groups || [];
    let group = state.pinned.startsWith("provider:")
      ? groups.find((item) => "provider:" + (item.id || item.provider) === state.pinned) || null
      : null;
    if (!group) {
      let best = -1, bestUsed = -1;
      for (let i = 0; i < groups.length; i++) {
        let used = -1;
        for (const bar of groups[i].bars || []) { const value = usedOf(bar); if (value !== null && value > used) used = value; }
        if (used > bestUsed) { bestUsed = used; best = i; }
      }
      group = groups[best >= 0 ? best : 0];
    }
    if (!group) return null;
    const name = String(group.name || group.id || (zh ? "额度" : "Quota"));
    const bars = (group.bars || []).filter((bar) => usedOf(bar) !== null);
    if (!bars.length) {
      if (group.balance) return { text: name, value: String(group.balance), tone: "success", tier: "ok", provider: String(group.id || name) };
      return { text: name, value: zh ? "额度未知" : "Unknown", tone: group.errors ? "danger" : "neutral" };
    }
    const word = state.mode === "used" ? (zh ? "已用" : "used") : (zh ? "剩余" : "left");
    const picked = bars.length <= 2 ? bars : bars.map((bar, index) => ({ bar, index, used: usedOf(bar) || 0 }))
      .sort((a, b) => b.used - a.used || a.index - b.index).slice(0, 2).sort((a, b) => a.index - b.index).map((entry) => entry.bar);
    const lead = picked.reduce((best, bar) => (usedOf(bar) || 0) > (usedOf(best) || 0) ? bar : best);
    const maxUsed = usedOf(lead) || 0;
    const tone = toneOf(maxUsed), tier = tierOf(maxUsed);
    const labelOf = (bar) => bar.total ? (zh ? "总积分" : "Credits") : String(bar.name || "");
    const shownOf = (bar) => {
      const used = usedOf(bar);
      const remaining = Number(bar.remaining);
      return state.mode === "used" ? used : (Number.isFinite(remaining) ? Math.max(0, Math.min(100, remaining)) : 100 - used);
    };
    const amountOf = (bar) => pctText(shownOf(bar));
    let value;
    if (picked.length === 1) {
      const bar = picked[0];
      const label = labelOf(bar);
      const tail = " " + word + " " + amountOf(bar);
      value = bar.total && label ? label + tail : word + " " + amountOf(bar);
      if (value.length > 24) value = tail.slice(1);
    } else {
      const entries = picked.map((bar) => ({ label: labelOf(bar), amount: amountOf(bar) }));
      value = entries.map((entry) => entry.label + " " + word + " " + entry.amount).join(" · ");
      if (value.length > 24) value = entries.map((entry) => entry.label + " " + entry.amount).join(" · ");
      if (value.length > 24) value = entries.map((entry) => entry.label.slice(0, 4) + "… " + entry.amount).join(" · ");
    }
    const refresh = zh ? "刷新 " + clockHM(FIXTURE.at) : "Refreshed " + clockHM(FIXTURE.at);
    const resetParts = picked.map((bar) => {
      const left = bar.resetsAt ? distance(bar.resetsAt) : "";
      if (!left) return "";
      return picked.length > 1 ? labelOf(bar) + " " + left : left;
    }).filter(Boolean);
    const detail = resetParts.length ? [refresh, ...resetParts].join(" · ") : "";
    return {
      text: name, value: value.slice(0, 24), tone, tier, provider: String(group.id || name),
      ...(detail ? { detail } : {}), progress: Math.round(shownOf(lead))
    };
  }

  const SKILL_SOURCE_NAME = FIXTURE.data["skill-source"].source;
  let detail = null;
  function messageFor(key, query) {
    let base;
    if (key === "skill-source") {
      const source = detail && detail.source ? detail.source : SKILL_SOURCE_NAME;
      base = source === SKILL_SOURCE_NAME
        ? FIXTURE.data["skill-source"]
        : { version: 1, ok: true, module: "skill", source, skills: [] };
    } else {
      base = FIXTURE.data[key] || FIXTURE.data[state.module] || FIXTURE.data.quotas;
    }
    const status = buildStatus();
    return {
      type: "panel", ...base, query: query || "",
      state: { ...state, module: base.module },
      status, at: new Date().toISOString()
    };
  }

  const listeners = [];
  function handle(message) {
    if (!message || typeof message !== "object") return;
    const emit = (reply) => {
      if (reply.type === "panel") reply.seq = message.seq;
      reply.prefSeq = message.prefSeq;
      setTimeout(() => listeners.forEach((fn) => fn(reply)), 15);
    };
    const next = message.state || {};
    if ((message.type === "route" || message.type === "state") && (next.currency === "usd" || next.currency === "cny")) state.currency = next.currency;
    if (message.type === "ready") {
      emit(messageFor(state.module, state.query[state.module] || ""));
    } else if (message.type === "route") {
      const route = message.route || {};
      state.module = pickModule(route.module);
      detail = route.source || route.name || route.id ? route : null;
      if (route.source) emit(messageFor("skill-source", ""));
      else emit(messageFor(state.module, message.query || ""));
    } else if (message.type === "state") {
      if (next.mode === "used" || next.mode === "remaining") state.mode = next.mode;
      if (typeof next.auto === "boolean") state.auto = next.auto;
      if (typeof next.onlyWarn === "boolean") state.onlyWarn = next.onlyWarn;
      if (typeof next.pinned === "string") state.pinned = next.pinned;
      if (Array.isArray(next.opened)) state.opened = next.opened.filter((item) => typeof item === "string");
      const status = buildStatus();
      emit({ type: "status", status, state: { ...state } });
    } else if (message.type === "refresh") {
      if (detail && detail.source) emit(messageFor("skill-source", ""));
      else emit(messageFor(state.module, message.query || ""));
    } else if (message.type === "inject") {
      emit(messageFor("models", ""));
    }
  }

  window.kettu = {
    view: "panel", params: {}, locale, theme: { mode: themeMode, tokens: THEMES[themeMode] },
    onLocale() { return () => {}; },
    onTheme() { return () => {}; },
    onMessage(fn) { listeners.push(fn); return () => { const at = listeners.indexOf(fn); if (at >= 0) listeners.splice(at, 1); }; },
    postMessage(message) { handle(message); },
    call(method, arg) {
      if (method === "ui.postMessage") { handle(arg); return Promise.resolve({ ok: true }); }
      return Promise.resolve(null);
    }
  };
})();
</script>
`;

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
  let path = decodeURIComponent(url.pathname);
  if (path === "/") path = "/panel.html";
  const file = normalize(join(uiDir, path));
  if (!file.startsWith(uiDir)) { res.writeHead(403); res.end("forbidden"); return; }
  try {
    let body = readFileSync(file, "utf8");
    if (path === "/panel.html") body = body.replace("<body>", "<body>" + stub);
    res.writeHead(200, { "content-type": types[file.slice(file.lastIndexOf("."))] || "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Magpie panel preview: http://127.0.0.1:${port}/`);
});
