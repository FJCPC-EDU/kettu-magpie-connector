// Local preview of Magpie's own HTML panel with demo data and a stand-in kettu page API.
// For screenshots only: node scripts/preview-panel.mjs  ->  http://127.0.0.1:4185
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const uiDir = join(root, "plugins", "magpie-gateway", "sh.kettu", "ui");
const port = Number(process.env.PORT || 4185);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

const now = Date.now();
const iso = (ms) => new Date(now + ms).toISOString();
const tiers = [
  { provider: "codex", name: "ChatGPT", plan: "plus", kind: "subscription", accounts: 1, errors: 0, cached: false, balance: "", known: 1, account: "codex@example.test", truncated: 0,
    bars: [
      { name: "5h", used: 16, remaining: 84, resetsAt: iso(3.5 * 3600000) },
      { name: "7d", used: 57, remaining: 43, resetsAt: iso(4.2 * 86400000) }
    ], items: [] },
  { provider: "workbuddy", name: "WorkBuddy", plan: "Free plan", kind: "count", accounts: 2, errors: 0, cached: false, balance: "", known: 2, account: "", truncated: 0,
    bars: [{ name: "总积分", used: 76, remaining: 24, total: true, limit: 4107, amount: 3121 }],
    items: [
      { name: "account-a", provider: "workbuddy", plan: "Free plan", failed: false, cached: false, balance: "", bars: [{ name: "总积分", used: 62, remaining: 38, total: true, limit: 2000, amount: 1240 }] },
      { name: "account-b", provider: "workbuddy", plan: "Free plan", failed: false, cached: false, balance: "", bars: [{ name: "总积分", used: 92, remaining: 8, total: true, limit: 2107, amount: 1938 }] }
    ] },
  { provider: "ar", name: "AR", plan: "pro", kind: "ratio", accounts: 1, errors: 0, cached: false, balance: "", known: 1, account: "ar@example.test", truncated: 0,
    bars: [{ name: "5h", used: 94, remaining: 6, resetsAt: iso(1.2 * 3600000) }], items: [] },
  { provider: "ac", name: "AC", plan: "", kind: "balance", accounts: 1, errors: 0, cached: false, balance: "$745.19", known: 1, account: "", truncated: 0, bars: [], items: [] }
];

const STATUS = { text: "ChatGPT · 5h", value: "剩余：84%", tone: "success", tier: "ok", provider: "codex", mark: "codex", progress: 84, detail: "ChatGPT · 5h 剩余 84% · 7d 剩余 43%" };
const STATUS2 = { text: "ChatGPT · 7d", value: "剩余：43%", tone: "success", tier: "warn", provider: "codex", mark: "codex", progress: 43, detail: "ChatGPT · 5h 剩余 84% · 7d 剩余 43%" };

const MODELS = [
  { id: "ar/gemini-4-neon", name: "Gemini 4 Neon", provider: "ar", context: 1048576, output: 65536, maxInput: 0, capabilities: "推理 xhigh · 工具 · 图片 · 音频 · 视频 · PDF" },
  { id: "ar/gemini-4-carbon", name: "Gemini 4 Carbon", provider: "ar", context: 1048576, output: 65536, maxInput: 0, capabilities: "推理 high · 工具 · 图片 · 音频 · 视频 · PDF" },
  { id: "codex/gpt-6.3-astra", name: "GPT-6.3 Astra", provider: "codex", context: 272000, output: 128000, maxInput: 0, capabilities: "推理 max · 工具 · 图片 · 音频" },
  { id: "codex/gpt-6.1-sol", name: "GPT-6.1 Sol", provider: "codex", context: 500000, output: 128000, maxInput: 0, capabilities: "推理 max · 工具 · 图片" },
  { id: "workbuddy/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "workbuddy", context: 262144, output: 65536, maxInput: 0, capabilities: "推理 high · 工具 · 图片" }
];
const USAGE = {
  rate: 7.2,
  summary: { calls: 568, errors: 26, cost: 22.5, credits: 1410, input: 7326127, output: 678807, cacheRead: 66530502, cacheWrite: 0, reasoning: 514267, cacheRate: 90 },
  models: [
    { name: "Gemini 4 Neon", provider: "ar", calls: 918, errors: 475, cost: 385.03, credits: 0, input: 61795843, output: 475063, cacheRead: 0, cacheWrite: 0, cacheRate: 0 },
    { name: "GPT-6.3 Astra", provider: "codex", calls: 404, errors: 1, cost: 24.22, credits: 0, input: 1879476, output: 183478, cacheRead: 54111309, cacheWrite: 0, cacheRate: 97 },
    { name: "DeepSeek V4.1 Flash", provider: "workbuddy", calls: 163, errors: 12, cost: 0.96, credits: 234, input: 3535778, output: 141010, cacheRead: 117949696, cacheWrite: 0, cacheRate: 97 },
    { name: "minimax-m4", provider: "workbuddy", calls: 140, errors: 7, cost: 5.71, credits: 1311, input: 1660387, output: 1099690, cacheRead: 19425296, cacheWrite: 0, cacheRate: 92 }
  ]
};
const SKILLS = {
  sources: [
    { name: "cursor/plugins", count: 121 },
    { name: "magpie-community/plugins", count: 18 },
    { name: "acme/tools", count: 6 }
  ]
};
const SKILL_LIST = {
  source: "magpie-community/plugins",
  skills: [
    { name: "magpie-api", version: "1.4.0", description: "Read Magpie gateway models, quotas and usage" },
    { name: "ponytail", version: "2.1.0", description: "Write the shortest complete fix first" },
    { name: "magpie-sessions", version: "1.0.2", description: "Search and continue Magpie sessions" }
  ]
};
const MCP = {
  servers: [
    { name: "github", description: "Repositories, issues and pull requests", transport: "streamable-http", address: "http://10.0.0.3:3430/mcp/github", toolCount: 47, calls: 49, matched: [] },
    { name: "magpie-memory", description: "Shared memory for every agent", transport: "streamable-http", address: "http://10.0.0.3:3430/mcp/magpie/memory", toolCount: 4, calls: 128, matched: [] },
    { name: "ptrade", description: "Market data and trading blocks", transport: "streamable-http", address: "http://10.0.0.3:3430/mcp/ptrade", toolCount: 12, calls: 7, matched: [] }
  ]
};
const MEMORY = {
  entries: [
    { id: "m_1", title: "用户偏好精简的改动", text: "改动最小而完整，删代码优先于新增，不留死代码和多余抽象。", why: "用户明确要求", kind: "偏好", layer: "全局", layerTone: "ok", source: true, tags: ["偏好"], updated: iso(-3600000) },
    { id: "m_2", title: "kettu-Magpie 面板按状态色着色", text: "额度条按剩余可用度分绿、黄、橙、红四档，已用越多越接近红色。", why: "用户明确要求", kind: "规则", layer: "项目 kettu-Magpie", layerTone: "danger", source: true, tags: ["面板"], updated: iso(-7200000) },
    { id: "m_3", title: "Magpie 技能通过网关加载", text: "提到 Magpie 时按名称经网关 MCP 路由读取 SKILL.md 并附加到消息，不下载到本机。", why: "用户明确要求", kind: "事实", layer: "全局", layerTone: "ok", source: false, tags: [], updated: iso(-86400000) }
  ]
};

const snapshot = {
  module: "quotas",
  data: {
    quotas: { version: 1, ok: true, module: "quotas", groups: tiers },
    usage: { version: 1, ok: true, module: "usage", ...USAGE },
    models: { version: 1, ok: true, module: "models", models: MODELS, inject: { protocol: "anthropic", autoMinutes: 0, last: { at: iso(-1800000), ok: true, count: 5 }, fetched: null } },
    skill: { version: 1, ok: true, module: "skill", ...SKILLS },
    "skill-source": { version: 1, ok: true, module: "skill", ...SKILL_LIST },
    mcp: { version: 1, ok: true, module: "mcp", ...MCP },
    memory: { version: 1, ok: true, module: "memory", ...MEMORY }
  },
  status: STATUS,
  statusSecond: STATUS2,
  at: new Date(now).toISOString(),
  state: { module: "quotas", mode: "remaining", currency: "usd", auto: false, onlyWarn: false, opened: [], pinned: "auto", query: { skill: "", mcp: "", memory: "" } }
};

const stub = `
<script>
(() => {
  const snapshot = ${JSON.stringify(snapshot)};
  const THEMES = {
    light: { "--bg-surface": "#ffffff", "--bg-subtle": "#f4f4f5", "--bg-hover": "rgb(0 0 0 / 4%)", "--border-default": "rgb(0 0 0 / 10%)", "--border-subtle": "rgb(0 0 0 / 6%)", "--text-primary": "#383838", "--text-secondary": "#5c5c5c", "--text-tertiary": "#686868", "--focus": "#0060e2", "--radius-sm": "4.2px", "--radius-md": "4.8px", "--radius-lg": "6px", "--radius-xl": "9.6px", "--font-sans": "system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif", "--font-mono": "ui-monospace, 'Cascadia Mono', Consolas, monospace", "--ui-scale": "1" },
    dark: { "--bg-surface": "#212124", "--bg-subtle": "#2a2a2d", "--bg-hover": "rgb(255 255 255 / 6%)", "--border-default": "rgb(255 255 255 / 12%)", "--border-subtle": "rgb(255 255 255 / 8%)", "--text-primary": "#d0d0d0", "--text-secondary": "#ababad", "--text-tertiary": "#98989b", "--focus": "#5b9aff", "--radius-sm": "4.2px", "--radius-md": "4.8px", "--radius-lg": "6px", "--radius-xl": "9.6px", "--font-sans": "system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif", "--font-mono": "ui-monospace, 'Cascadia Mono', Consolas, monospace", "--ui-scale": "1" }
  };
  const params = new URLSearchParams(location.search);
  const mode = params.get("theme") === "dark" ? "dark" : "light";
  const locale = params.get("lang") === "en" ? "en" : "zh-CN";
  document.documentElement.dataset.theme = mode;
  document.documentElement.lang = locale;
  for (const [k, v] of Object.entries(THEMES[mode])) document.documentElement.style.setProperty(k, v);
  const moduleName = params.get("module") || "quotas";
  const showMode = params.get("mode") === "used" ? "used" : "remaining";
  const pinned = params.get("pin") || "auto";
  const state = Object.assign({}, snapshot.state, { module: moduleName, mode: showMode, pinned });
  snapshot.state = state;
  const listeners = [];
  window.kettu = {
    view: "panel", params: {}, locale, theme: { mode, tokens: THEMES[mode] },
    onLocale() { return () => {}; },
    onTheme() { return () => {}; },
    onMessage(fn) { listeners.push(fn); return () => {}; },
    postMessage(message) {
      const emit = (msg) => setTimeout(() => listeners.forEach((fn) => fn(msg)), 20);
      if (message.type === "ready") {
        const key = message.route && message.route.source ? "skill-source" : (message.route && message.route.module) || state.module;
        const data = snapshot.data[key] || snapshot.data.quotas;
        emit({ type: "panel", ...data, query: "", state: Object.assign({}, state, { module: data.module }), status: snapshot.status, statusSecond: snapshot.statusSecond, at: snapshot.at });
      } else if (message.type === "state") {
        Object.assign(state, message.state || {});
        emit({ type: "status", status: snapshot.status, statusSecond: snapshot.statusSecond, state });
      } else if (message.type === "route") {
        state.module = (message.route && message.route.module) || state.module;
        const key = message.route && message.route.source ? "skill-source" : state.module;
        const data = snapshot.data[key] || snapshot.data.quotas;
        emit({ type: "panel", ...data, query: "", state: Object.assign({}, state, { module: data.module }), status: snapshot.status, statusSecond: snapshot.statusSecond, at: snapshot.at });
      } else if (message.type === "refresh") {
        emit({ type: "panel", ...snapshot.data[state.module], query: "", state, status: snapshot.status, statusSecond: snapshot.statusSecond, at: snapshot.at });
      }
    }
  };
})();
</script>
`;

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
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
