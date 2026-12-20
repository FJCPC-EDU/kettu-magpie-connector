// @ts-check
"use strict";

/** @typedef {import('../src/types').Host} Host */
/** @typedef {import('../src/types').Input} Input */
/** @typedef {import('../src/types').Result} Result */
const MAX_BYTES = 256 * 1024;
/** @param {string} code @param {string} message @param {Result} [extra] @returns {Result} */
function fail(code, message, extra = {}) { return { version: 1, code, message, ...extra }; }
/** @param {unknown} value @returns {value is Record<string, any>} */
function object(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
/** @param {unknown} value @param {number} [max] @returns {value is string} */
function text(value, max = 10000) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) return false;
  try { encodeURIComponent(value); return true; } catch { return false; }
}
/** Exact origin parsing without browser globals, including host/port validation.
 * @param {unknown} value @returns {string|null} */
function originOf(value) {
  if (typeof value !== "string" || /\s/.test(value)) return null;
  const m = /^(https?|wss?):\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/.exec(value);
  if (!m || (m[3] && (+m[3] < 1 || +m[3] > 65535))) return null;
  const host = m[2];
  if (!host.startsWith("[") && host.split(".").some(p => !p || p.startsWith("-") || p.endsWith("-"))) return null;
  return value.replace(/\/$/, "");
}
/** @param {unknown} value @returns {string|null} */
function responseOrigin(value) {
  if (typeof value !== "string" || /[\x00-\x20\x7f]/.test(value)) return null;
  const match = /^((?:https?|wss?):\/\/)(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?(?:\/|$)/.exec(value);
  if (!match) return null;
  const scheme = match[1].endsWith("://") ? match[1] : `${match[1]}://`;
  return originOf(`${scheme}${match[2]}${match[3] ? `:${match[3]}` : ""}`);
}
/** @param {string} value */
function bytes(value) { return encodeURIComponent(value).replace(/%[A-F\d]{2}|./gi, "x").length; }
/** @param {unknown} value */
function safeDetail(value) {
  let message = value && typeof value === "object" && "message" in value ? String(value.message) : "";
  message = message.replace(/([?&]k=)[^&\s]+/gi, "$1<redacted>").replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer <redacted>");
  return message.slice(0, 400);
}
/** @param {string} body @param {Input} [options] @returns {Result} */
function parseResponse(body, options = {}) {
  try {
    if (typeof body !== "string" || bytes(body) > Math.min(options.maxBytes || MAX_BYTES, MAX_BYTES)) return fail("RESPONSE_INVALID", "Response exceeds text limit");
    const value = JSON.parse(body);
    if (!object(value)) return fail("RESPONSE_INVALID", "Expected JSON object");
    for (const key of options.required || []) if (!(key in value)) return fail("RESPONSE_INVALID", "Required response field absent");
    /** @type {Result} */ const out = { version: 1 };
    if (options.allowAll) { Object.assign(out, value); return out; }
    for (const key of options.allowed || options.required || ["data", "ok"]) if (key in value) out[key] = value[key];
    return out;
  } catch { return fail("RESPONSE_INVALID", "Invalid response JSON"); }
}
/** @param {number} status @param {Input} [headers] @returns {Result|null} */
function statusError(status, headers = {}) {
  let code;
  if (status === 401 || status === 403) code = "AUTH_UNAUTHORIZED";
  else if (status === 404 || status === 405) code = "UNSUPPORTED";
  else if (status === 429) code = "GATEWAY_RATE_LIMITED";
  else if (status >= 500 && status <= 599) code = "GATEWAY_SERVER_ERROR";
  else if (status >= 300 && status < 400) code = "REDIRECT_ORIGIN_REJECTED";
  else if (!Number.isInteger(status) || status < 200 || status >= 300) code = "RESPONSE_INVALID";
  if (!code) return null;
  const result = fail(code, "Gateway request failed; check credentials, access and status before retry", { status });
  const retry = headers["retry-after"] || headers["Retry-After"];
  if (typeof retry === "string" && /^\d{1,6}$/.test(retry)) result.retryAfter = retry;
  return result;
}
/** What one view may hold, as Kettu checks it. */
const VIEW_LIMITS = {
  rows: 200, rowId: 128, title: 200, subtitle: 300, end: 40, badges: 4, badgeText: 40,
  rowActions: 4, actions: 12, actionLabel: 60, actionDescription: 200, confirm: 300,
  fields: 50, fieldLabel: 80, fieldValue: 500, body: 20000, text: 500, scope: 4, scopePart: 80,
  params: 8, paramValue: 200, emptyTitle: 120, emptyDescription: 300, notice: 300, error: 300,
  formFields: 30, formLabel: 120, formDescription: 300, options: 50, optionValue: 200,
  placeholder: 120, textValue: 2000
};
const VIEW_ICONS = ["alert", "bell", "branch", "bug", "calendar", "chart", "check", "clock", "code", "comment", "database", "file", "flag", "folder", "globe", "info", "link", "list", "lock", "mail", "play", "plus", "pull-request", "reload", "rocket", "search", "settings", "sparkles", "star", "tag", "tool", "trash", "user"];
const MODULES = [
  { id: "quotas", label: "额度", icon: "chart" },
  { id: "usage", label: "用量", icon: "clock" },
  { id: "models", label: "模型", icon: "code" },
  { id: "library", label: "资源库", icon: "folder" },
  { id: "memory", label: "记忆", icon: "database" }
];
// Provider logos are intentionally not replaced by unrelated native glyphs.
// Magpie exposes its configured artwork, but Kettu's list row icon accepts only VIEW_ICONS.
const VIEW_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const ACTION_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
/** How long a gateway reading is reused before the plugin asks again. */
const CACHE_MS = 60000;
const MEMORY_PAGE_SIZE = 10;
const FX_FALLBACK = 7.2;
const FX_TTL_MS = 12 * 60 * 60 * 1000;
const FX_RETRY_MS = 10 * 60 * 1000;
const FX_URL = "https://open.er-api.com/v6/latest/USD";
/** @param {unknown} value @returns {string} */
function str(value) { return typeof value === "string" ? value : ""; }
/** @param {unknown} value @returns {number|null} */
function num(value) { return typeof value === "number" && Number.isFinite(value) ? value : null; }
/** @param {string} value @param {number} max */
function cutText(value, max) { return value.length > max ? value.slice(0, max) : value; }
/** @param {number} value */
function pct(value) { return Math.max(0, Math.min(100, Math.round(value))); }
/** @param {number} value */
function fmtInt(value) {
  const rounded = Math.round(value);
  const digits = String(Math.abs(rounded));
  let out = "";
  for (let i = 0; i < digits.length; i += 1) { if (i > 0 && (digits.length - i) % 3 === 0) out += ","; out += digits[i]; }
  return (rounded < 0 ? "-" : "") + out;
}
/** @param {number} value */
function fmtCompact(value) {
  const size = Math.abs(value);
  if (size >= 1e6) return (value / 1e6).toFixed(size >= 1e7 ? 0 : 1) + "M";
  if (size >= 1e3) return (value / 1e3).toFixed(size >= 1e5 ? 0 : 1) + "k";
  return String(Math.round(value));
}
/** Local time on the user's computer: Kettu's QuickJS Date uses the host time zone, not UTC.
 * @param {unknown} iso */
function fmtTime(iso) {
  if (typeof iso !== "string" || !iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16).replace("T", " ");
  const pad = (/** @type {number} */ n) => (n < 10 ? "0" : "") + n;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** Non-negative countdown to a reset: hours and minutes, or minutes only.
 * @param {unknown} iso @returns {string} */
function resetDistance(iso) {
  if (typeof iso !== "string" || !iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.max(0, Math.ceil((date.getTime() - Date.now()) / 60000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}小时${rest ? rest + "分" : ""}` : `${minutes}分`;
}
/** The full reset reading for a subtitle line: next reset timestamp and countdown.
 * @param {unknown} iso @returns {string} */
function resetDetails(iso) {
  const distance = resetDistance(iso);
  return distance ? `重置 ${fmtTime(iso)} · 距 ${distance}` : "";
}
/** @param {Result} result */
function describeFailure(result) { return cutText(`${str(result && result.code) || "ERROR"}: ${str(result && result.message) || "unknown error"}`, 300); }
/** How a gateway modality is named in a model tag.
 * @type {Record<string, string>} */
const MODALITY_NAMES = { text: "文本", image: "图片", audio: "音频", video: "视频", pdf: "PDF" };
/** @param {string} item */
function modalityName(item) { return MODALITY_NAMES[item] || item; }
/** @param {Result} model @param {string} side */
function modelModalities(model, side) { return object(model.modalities) && Array.isArray(model.modalities[side]) ? model.modalities[side] : []; }
/** The short capability tag of a model: what it can do beyond plain text.
 * @param {Result} model @returns {string} */
function modelTags(model) {
  const parts = [];
  const capabilities = Array.isArray(model.capabilities) ? model.capabilities : [];
  if (model.reasoning === true) parts.push("推理");
  if (model.tool_call === true || capabilities.includes("tool_use")) parts.push("工具");
  const input = modelModalities(model, "input"), output = modelModalities(model, "output");
  for (const item of input) if (item !== "text" && MODALITY_NAMES[item]) parts.push(MODALITY_NAMES[item]);
  for (const item of output) if (item !== "text" && MODALITY_NAMES[item]) parts.push(MODALITY_NAMES[item] + "输出");
  if (!input.length && capabilities.includes("vision")) parts.push("图片");
  return joinTag([...new Set(parts)]);
}
/** The long-form model facts that do not fit in the four tags a row may hold.
 * @param {Result} model @returns {string} */
function modelFacts(model) {
  const parts = [];
  const levels = Array.isArray(model.supported_reasoning_levels) && model.supported_reasoning_levels.length ? model.supported_reasoning_levels : Array.isArray(model.reasoning_levels) ? model.reasoning_levels : [];
  if (levels.length) parts.push(`推理档位 ${levels.join("/")}`);
  const input = modelModalities(model, "input"), output = modelModalities(model, "output");
  if (input.length) parts.push(`输入 ${input.map(modalityName).join("/")}`);
  if (output.length) parts.push(`输出 ${output.map(modalityName).join("/")}`);
  if (model.max_input_tokens && model.max_input_tokens !== model.context_window) parts.push(`最大输入 ${fmtInt(model.max_input_tokens)}`);
  if (Array.isArray(model.supported_parameters) && model.supported_parameters.length) parts.push(`参数 ${model.supported_parameters.join("/")}`);
  return parts.join(" · ");
}
/** Tool descriptions are other servers' text: escape Markdown so it stays plain text.
 * @param {string} text @returns {string} */
function escapeToolDescription(text) {
  const safe = text.replace(/[\\`*_[\]<>|#]/g, "\\$&");
  if (/^[-+=]/.test(safe)) return "\\" + safe;
  return safe.replace(/^(\d+)([.)])/, "$1\\$2");
}
/** One Markdown list item per tool: the name tag, then the description on the next line.
 * @param {Result[]} tools @returns {string} */
function mcpToolBody(tools) {
  /** @type {string[]} */ const lines = [];
  let size = 0;
  for (const tool of tools) {
    const name = "- `" + tool.name.replace(/[\\`]/g, "") + "`";
    const description = tool.description ? escapeToolDescription(tool.description) : "";
    const line = description ? `${name}\n  ${description}` : name;
    if (size + line.length + 1 > VIEW_LIMITS.body - 120) break;
    lines.push(line); size += line.length + 1;
  }
  const note = lines.length < tools.length ? `\n\n仅显示前 ${lines.length} 个工具，共 ${tools.length} 个` : "";
  return cutText(lines.join("\n") + note, VIEW_LIMITS.body);
}
/** Parse the plain lines of Magpie memory_search's answer:
 * `[m_id] kind, scope, 2026-12-19T15:41Z: text (why: ...)`.
 * @param {string} text @returns {Result[]} */
function parseMemorySearch(text) {
  /** @type {Result[]} */ const entries = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const match = /^\[([^\]\s]+)\] ([^,]+), ([\s\S]+?), (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z): ([\s\S]*)$/.exec(line);
    if (!match) continue;
    let body = match[5], why = "";
    const at = body.lastIndexOf(" (why: ");
    if (at >= 0 && body.endsWith(")")) { why = body.slice(at + 7, -1); body = body.slice(0, at); }
    const updated = match[4].length === 17 ? match[4].slice(0, 16) + ":00Z" : match[4];
    entries.push({ id: match[1], kind: match[2], scope: match[3], updated, text: body, why });
  }
  return entries;
}
/** One tag holds a model's capabilities; fall back to a tighter join when it would not fit.
 * @param {string[]} parts @returns {string} */
function joinTag(parts) {
  const spaced = parts.join(" · ");
  if (spaced.length <= VIEW_LIMITS.badgeText) return spaced;
  return cutText(parts.join("·"), VIEW_LIMITS.badgeText);
}
/** @param {Input} window @returns {number|null} */
function quotaPercent(window) {
  if (window.text || window.unlimited) return null;
  const used = num(window.used), remaining = num(window.remaining);
  return used !== null ? Math.max(0, Math.min(100, used)) : remaining !== null ? 100 - Math.max(0, Math.min(100, remaining)) : null;
}
/** @param {Input} window */
function quotaLeft(window) { const used = quotaPercent(window); return used === null ? 100 : 100 - used; }
/** Select the advertised account total, never sum its constituent/bonus buckets.
 * @param {Input} entry @returns {Input|null} */
function accountQuota(entry) {
  if (entry.error) return null;
  const windows = (Array.isArray(entry.windows) ? entry.windows : []).filter((/** @type {Input} */ w) => !w.aside && !w.text && !w.unlimited);
  const total = windows.find((/** @type {Input} */ w) => /^(?:total\s+(?:credits?|points?)|总积分|总额度|总点数)$/i.test(str(w.name).trim()));
  const integral = /^(?:workbuddy|codearts|officeace)$/i.test(str(entry.provider));
  const window = total || (!integral ? windows.filter((/** @type {Input} */ w) => quotaPercent(w) !== null || num(w.limit) !== null && num(w.amount) !== null).sort((/** @type {Input} */ a, /** @type {Input} */ b) => quotaLeft(a) - quotaLeft(b))[0] : null);
  if (!window) return null;
  const percent = quotaPercent(window), limit = num(window.limit), amount = num(window.amount);
  const counted = limit !== null && limit >= 0 && (amount !== null || percent !== null);
  const usedAmount = counted ? Math.max(0, Math.min(limit, amount !== null ? amount : limit * (percent || 0) / 100)) : null;
  const unit = /^(?:credits?|points?|积分|点数)$/i.test(str(window.unit).trim()) ? "credits" : str(window.unit).trim().toLowerCase();
  return {
    name: str(window.name), unit, counted, total: !!total, limit: counted ? limit : null,
    amount: usedAmount, used: counted && limit > 0 ? (usedAmount || 0) / limit * 100 : percent,
    remaining: counted && limit > 0 ? 100 - (usedAmount || 0) / limit * 100 : percent === null ? null : 100 - percent
  };
}
/** @typedef {{ provider: string, name: string, plan: string, entries: Input[], main: { entry: Input, window: Input } | null, errors: number, wallets: number, balance: string, summary: Input }} QuotaGroup */
/** Only add wallets when their numeric balances use the same currency.
 * @param {Input[]} entries */
function walletTotal(entries) {
  const balances = entries.filter((entry) => !entry.error && entry.balance).map((entry) => str(entry.balance));
  if (balances.length < 2) return balances[0] || "";
  const parsed = balances.map((balance) => /^([$€¥£])\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)$/.exec(balance));
  if (parsed.some((item) => !item) || parsed.some((item) => item && item[1] !== parsed[0]?.[1])) return "余额单位不同，见账号详情";
  const amount = parsed.reduce((sum, item) => sum + Number((item ? item[2] : "0").replace(/,/g, "")), 0);
  return Number.isFinite(amount) ? `${parsed[0]?.[1]}${amount.toFixed(2)}` : "余额无法汇总";
}
/** @param {Input[]} entries @returns {Input[]} */
function windowSummaries(entries) {
  /** @type {Map<string, Input>} */ const byName = new Map();
  for (const entry of entries) {
    if (entry.error) continue;
    for (const window of Array.isArray(entry.windows) ? entry.windows : []) {
      if (window.aside || window.text || window.unlimited) continue;
      const used = quotaPercent(window);
      if (used === null) continue;
      const candidate = { name: str(window.name) || "额度", used, remaining: 100 - used, resetsAt: str(window.resetsAt) };
      const previous = byName.get(candidate.name);
      if (!previous || candidate.remaining < previous.remaining) byName.set(candidate.name, candidate);
    }
  }
  return [...byName.values()];
}
/** Combine one total per readable account; independent time windows are not additive.
 * @param {Input[]} entries @returns {Input} */
function summarizeQuota(entries) {
  const values = entries.map(accountQuota).filter((/** @type {Input|null} */ item) => item !== null);
  const counts = values.filter((/** @type {Input} */ value) => value.counted);
  if (counts.length && counts.length === values.length && counts.every((/** @type {Input} */ value) => value.unit === counts[0].unit && (value.total && counts[0].total || value.name === counts[0].name))) {
    const limit = counts.reduce((sum, value) => sum + value.limit, 0), amount = counts.reduce((sum, value) => sum + value.amount, 0);
    if (Number.isFinite(limit) && Number.isFinite(amount)) return { kind: "count", unit: counts[0].unit, label: counts[0].unit === "credits" ? "总积分" : counts[0].name || "总额度", limit, amount, remainingAmount: Math.max(0, limit - amount), used: limit > 0 ? amount / limit * 100 : limit === 0 ? 100 : null, remaining: limit > 0 ? (limit - amount) / limit * 100 : limit === 0 ? 0 : null, known: counts.length };
  }
  // A credit account with an unreadable total must not silently fall back to a different quota type.
  if (counts.length) return { kind: "incompatible", known: values.length };
  const integralProvider = entries.some((entry) => /^(?:workbuddy|codearts|officeace)$/i.test(str(entry.provider)));
  const windows = integralProvider ? [] : windowSummaries(entries);
  if (windows.length > 1) return { kind: "windows", windows, used: windows[0].used, remaining: windows[0].remaining, known: windows.length };
  if (windows.length === 1) return { kind: "ratio", name: windows[0].name, used: windows[0].used, remaining: windows[0].remaining, resetsAt: windows[0].resetsAt, known: 1 };
  return { kind: "unknown", known: 0 };
}
/** One row per provider, using the sum of comparable account totals rather than the worst account.
 * @param {Input[]} entries @returns {QuotaGroup[]} */
function groupQuotas(entries) {
  /** @type {Map<string, QuotaGroup>} */ const groups = new Map();
  for (const entry of entries) {
    const key = str(entry.provider) || str(entry.name) || "unknown";
    let group = groups.get(key);
    if (!group) { group = { provider: key, name: str(entry.name) || key, plan: str(entry.plan), entries: [], main: null, errors: 0, wallets: 0, balance: "", summary: {} }; groups.set(key, group); }
    group.entries.push(entry);
    if (entry.error) group.errors += 1;
    if (!entry.error && entry.balance) group.wallets += 1;
  }
  for (const group of groups.values()) {
    group.summary = summarizeQuota(group.entries);
    if (typeof group.summary.remaining === "number") group.main = { entry: {}, window: group.summary };
    group.balance = walletTotal(group.entries);
  }
  const rank = (/** @type {QuotaGroup} */ group) => (group.errors ? 0 : group.main ? 1 : group.wallets ? 2 : 3);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || (a.main && b.main ? quotaLeft(a.main.window) - quotaLeft(b.main.window) : 0));
}
/** @param {Input} options */
function createPluginApi(options = {}) {
  /** @type {Host} */ const host = options.host || {};
  const defaultOrigin = options.defaultOrigin || "";
  let enabled = true, initialized = false;
  // Module switches rerender the same view. The quota page has a fixed first-row toggle
  // between used and remaining; the mode starts at remaining and lives with this runtime.
  let activeModule = "quotas";
  let memoryPage = 0;
  /** @type {"used"|"remaining"} */ let quotaDisplayMode = "remaining";
  /** @type {"usd"|"cny"} */ let currencyMode = "usd";
  const fxState = { rate: 0, at: 0, tried: 0 };
  /** USD → CNY rate, fetched lazily only when costs are shown in yuan. @returns {Promise<number>} */
  async function cnyRate() {
    const now = Date.now();
    if (fxState.rate > 0 && now - fxState.at < FX_TTL_MS) return fxState.rate;
    if (fxState.tried === 0 || now - fxState.tried >= FX_RETRY_MS) {
      fxState.tried = now;
      try {
        const value = host.fx && typeof host.fx.rate === "function" ? await host.fx.rate() : null;
        if (typeof value === "number" && Number.isFinite(value) && value > 0) { fxState.rate = value; fxState.at = now; return value; }
      } catch {}
    }
    return fxState.rate > 0 ? fxState.rate : FX_FALLBACK;
  }
  /** @type {Record<string, Result>} */ const states = {
    models: { status: "unknown" }, resources: { status: "unavailable" },
    skills: { status: "unavailable" }, memory: { status: "unavailable" },
    quotas: { status: "unknown" }, usage: { status: "unknown" }
  };
  /** @type {Set<string>} */ const models = new Set();
  /** @type {Set<AbortController>} */ const controllers = new Set();
  /** @returns {Result|null} */ const disabled = () => enabled ? null : fail("PLUGIN_DISABLED", "Plugin is disabled");
  /** @returns {Promise<Result>} */
  async function readCredentials() {
    if (!host.credentials) return fail("CREDENTIALS_BRIDGE_UNAVAILABLE", "No supported local-file credential bridge is configured");
    try {
      let value = await host.credentials.read();
      if (typeof value === "string") { try { value = JSON.parse(value); } catch { return fail("CREDENTIALS_INVALID", "Invalid credentials format"); } }
      if (!object(value)) return fail("CREDENTIALS_INVALID", "Invalid credentials format");
      const authorization = value.authorization === undefined ? "" : value.authorization;
      if (authorization !== "" && !text(authorization, 8192)) return fail("CREDENTIALS_INVALID", "Invalid credentials format");
      if (!authorization) return fail("CREDENTIALS_INVALID", "Invalid credentials format");
      return { authorization };
    } catch (err) {
      /** @type {any} */ const caught = err;
      if (caught && caught.code === "CREDENTIALS_INVALID") return fail("CREDENTIALS_INVALID", "Invalid credentials format");
      return fail("CREDENTIALS_MISSING", "Configure project-local credentials through the explicit Node adapter");
    }
  }
  /** @returns {Promise<Result>} */
  async function credential() {
    const value = await readCredentials();
    if (value.code) return value;
    if (!text(value.authorization, 8192)) return fail("CREDENTIALS_MISSING", "Gateway API key is not configured");
    return value;
  }
  /** @param {Input} [input] @returns {Result} */
  function buildRequest(input = {}) {
    const origin = originOf(input.origin === undefined ? defaultOrigin : input.origin);
    if (!origin) return fail("CONFIG_INVALID", "Expected an exact gateway origin; save it in the plugin settings");
    const path = input.path || "/v1/models";
    if (typeof path !== "string" || !/^\/[A-Za-z0-9/_.?=&%-]+$/.test(path) || path.includes("..")) return fail("CONFIG_INVALID", "Invalid endpoint path");
    return { url: origin + path, path, method: input.method || "GET", headers: object(input.headers) ? { ...input.headers } : {}, body: input.body };
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function raw(input = {}) {
    const off = disabled(); if (off) return off;
    if (input.response && input.response.redirect) return fail("REDIRECT_ORIGIN_REJECTED", "Redirects are not followed");
    const req = buildRequest(input); if (req.code) return req;
    const origin = originOf(input.origin === undefined ? defaultOrigin : input.origin);
    // Tools cannot select a different origin; only the configured setting grants access.
    if (origin !== originOf(defaultOrigin)) return fail("CONFIG_INVALID", "Origin differs from the configured origin");
    if (input.credentialed !== false) {
      const value = await credential(); if (value.code) return value;
      req.headers.Authorization = value.authorization;
    }
    if (!host.network) return fail("GATEWAY_UNAVAILABLE", "Network adapter unavailable; retry after configuration", { origin });
    initialized = true;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (controller) { controllers.add(controller); req.signal = controller.signal; }
    const abort = () => { if (controller) controller.abort(); };
    if (input.signal) { if (input.signal.aborted) return fail("GATEWAY_UNAVAILABLE", "Call cancelled", { origin }); input.signal.addEventListener("abort", abort); }
    let timer;
    try {
      const timeout = Math.min(Math.max(input.timeoutMs || 20000, 1), 60000);
      const response = await Promise.race([
        host.network.request(req),
        new Promise((_, reject) => { timer = setTimeout(() => { abort(); reject(new Error("timeout")); }, timeout); }),
        new Promise((_, reject) => { if (controller) controller.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }); })
      ]);
      if (!enabled) return fail("PLUGIN_DISABLED", "Plugin disabled during call");
      if (!object(response)) return fail("RESPONSE_INVALID", "Invalid gateway response");
      const finalOrigin = response.url === undefined ? origin : responseOrigin(response.url);
      if (!finalOrigin || finalOrigin !== origin || (response.redirected === true && response.url === undefined)) return fail("REDIRECT_ORIGIN_REJECTED", "Final gateway response origin is not authorized", { origin });
      if (Array.isArray(input.allowStatuses) && input.allowStatuses.includes(response.status)) return { response };
      const error = statusError(response.status, response.headers);
      if (error) return { ...error, endpointTried: req.path, method: req.method };
      return { response };
    } catch (err) {
      const detail = safeDetail(err);
      return fail("GATEWAY_UNAVAILABLE", "Gateway unavailable; retry later", detail ? { origin, detail } : { origin });
    }
    finally { clearTimeout(timer); if (controller) controllers.delete(controller); if (input.signal) input.signal.removeEventListener("abort", abort); }
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function request(input = {}) {
    const response = await raw(input); if (response.code) return response;
    return parseResponse(response.response.body);
  }
  /** @type {Map<string, { at: number, value: Result }>} */ const cache = new Map();
  /** @param {string} key @param {number} ttl @param {() => Promise<Result>} load @returns {Promise<Result>} */
  async function cached(key, ttl, load) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = await load();
    if (!value.code) cache.set(key, { at: Date.now(), value });
    return value;
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function fetchJson(input = {}) {
    const response = await raw(input); if (response.code) return response;
    return parseResponse(response.response.body, { allowAll: true });
  }
  /** Names are shown only in account details; a key-looking user value is never a display name.
   * @param {unknown} value */
  function accountName(value) {
    const name = str(value).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
    return /(?:\bBearer\s|\bsk[-_.]|\b(?:ghp|gho|github_pat)[_-]|^eyJ[A-Za-z0-9_-]{15})/i.test(name) ? "密钥账号" : cutText(name, VIEW_LIMITS.title);
  }
  /** Private quota cache: minimal fields, including the gateway's display name only.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function readQuotas(input = {}) {
    const off = disabled(); if (off) return off;
    return cached("quotas", input.fresh ? 0 : CACHE_MS, async () => {
      const result = await request({ path: "/v1/magpie/quotas?kept=1", timeoutMs: input.timeoutMs });
      if (result.code) { states.quotas = { status: "error", code: result.code }; return result; }
      if (!Array.isArray(result.data)) return fail("RESPONSE_INVALID", "Quota data must be an array");
      /** @type {Result[]} */ const entries = [];
      for (const item of result.data) {
        if (!object(item)) return fail("RESPONSE_INVALID", "Invalid quota entry");
        entries.push({
          provider: str(item.provider), name: str(item.name), user: accountName(item.user), plan: str(item.plan), kind: str(item.kind),
          balance: str(item.balance), error: str(item.error), readError: str(item.readError), asOf: str(item.asOf), readAt: str(item.readAt),
          windows: (Array.isArray(item.windows) ? item.windows : []).filter(object).map((/** @type {Input} */ w) => ({
            name: str(w.name), used: num(w.used), remaining: num(w.remaining), display: str(w.display), limit: num(w.limit),
            amount: num(w.amount), unit: str(w.unit), aside: w.aside === true, resetsAt: str(w.resetsAt),
            unlimited: w.unlimited === true, text: w.text === true, balance: str(w.balance)
          }))
        });
      }
      states.quotas = { status: "ok" };
      return { version: 1, entries };
    });
  }
  /** Public tool output stays anonymous; display names are used only by the account-details view.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function listQuotas(input = {}) {
    const result = await readQuotas(input);
    if (result.code) return result;
    return { version: 1, entries: result.entries.map((/** @type {Input} */ entry) => {
      const { user, ...anonymous } = entry;
      return anonymous;
    }) };
  }
  /** Today's usage, without account or caller identifiers.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function getUsage(input = {}) {
    const off = disabled(); if (off) return off;
    return cached("usage", input.fresh ? 0 : CACHE_MS, async () => {
      const result = await fetchJson({ path: "/v1/magpie/usage?period=today", timeoutMs: input.timeoutMs });
      if (result.code) { states.usage = { status: "error", code: result.code }; return result; }
      const pick = (/** @type {unknown} */ list) => (Array.isArray(list) ? list : []).filter(object).map((/** @type {Input} */ item) => ({
        name: str(item.name) || str(item.model) || str(item.id), provider: str(item.provider), calls: num(item.calls) ?? 0, errors: num(item.errors) ?? 0, cost: num(item.cost) ?? 0,
        credits: num(item.credits) ?? 0, input: num(item.input) ?? 0, output: num(item.output) ?? 0,
        cacheRead: num(item.cache_read) ?? 0, cacheWrite: num(item.cache_write) ?? 0, reasoning: num(item.reasoning) ?? 0
      }));
      // The gateway lists one row per account; fold them so no account identifier is kept and every row is unique.
      /** @type {Map<string, Result>} */ const folded = new Map();
      for (const model of pick(result.models)) {
        const key = `${model.provider}/${model.name}`;
        const held = folded.get(key);
        if (held) {
          const heldValues = /** @type {any} */ (held);
          const modelValues = /** @type {any} */ (model);
          for (const field of ["calls", "errors", "cost", "credits", "input", "output", "cacheRead", "cacheWrite", "reasoning"]) heldValues[field] += modelValues[field];
        } else folded.set(key, { ...model });
      }
      states.usage = { status: "ok" };
      return { version: 1, usage: {
        period: str(result.period), since: str(result.since), calls: num(result.calls) ?? 0, errors: num(result.errors) ?? 0,
        retried: num(result.retried) ?? 0, canceled: num(result.canceled) ?? 0, input: num(result.input) ?? 0, output: num(result.output) ?? 0,
        cache_read: num(result.cache_read) ?? 0, cache_write: num(result.cache_write) ?? 0, reasoning: num(result.reasoning) ?? 0, cost: num(result.cost) ?? 0,
        credits: num(result.credits) ?? 0, unpriced: num(result.unpriced) ?? 0,
        models: [...folded.values()], providers: pick(result.providers), agents: pick(result.agents)
      } };
    });
  }
  /** The most recently updated memories, read-only.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function recentMemory(input = {}) {
    const off = disabled(); if (off) return off;
    const limit = input.limit === undefined ? 10 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail("INPUT_INVALID", "Invalid memory limit");
    const result = await adapter("memory", "query", { query: "", limit, recent: true });
    if (result.code) return result;
    if (!Array.isArray(result.entries)) return fail("RESPONSE_INVALID", "Memory entries must be an array");
    states.memory = { status: "ok" };
    return { version: 1, entries: result.entries, query: "", total: result.entries.length };
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function listModels(input = {}) {
    const result = await request({ ...input, path: "/v1/models" });
    if (result.code) { states.models = { status: "error", code: result.code }; return result; }
    if (!Array.isArray(result.data)) return fail("RESPONSE_INVALID", "Model data must be an array");
    /** @type {Result[]} */ const output = [];
    const next = new Set();
    for (const item of result.data) {
      if (!object(item) || !text(item.id, 512)) return fail("RESPONSE_INVALID", "Invalid model id");
      /** @type {Result} */ const row = { id: item.id };
      if (typeof item.display_name === "string") row.name = item.display_name;
      else if (typeof item.name === "string") row.name = item.name;
      if (typeof item.owned_by === "string") row.owned_by = item.owned_by;
      if (Number.isInteger(item.context_window)) row.context_window = item.context_window;
      if (Number.isInteger(item.max_output_tokens)) row.max_output_tokens = item.max_output_tokens;
      if (Array.isArray(item.capabilities)) row.capabilities = item.capabilities.map((/** @type {unknown} */ c) => ["chat", "vision", "embedding", "embeddings", "tool_use"].includes(String(c)) ? c : "unknown");
      // Everything the gateway advertises about a model, kept only when it is a plain bounded value.
      const count = (/** @type {unknown} */ v) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : undefined);
      const words = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.filter((/** @type {unknown} */ x) => typeof x === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(x)).slice(0, 32) : []);
      const contextLength = count(item.context_length); if (contextLength !== undefined) row.context_length = contextLength;
      const maxInput = count(item.max_input_tokens); if (maxInput !== undefined) row.max_input_tokens = maxInput;
      if (typeof item.reasoning === "boolean") row.reasoning = item.reasoning;
      const levels = words(item.reasoning_levels); if (levels.length) row.reasoning_levels = levels;
      const efforts = Array.isArray(item.supported_reasoning_levels) ? item.supported_reasoning_levels.filter(object).map((/** @type {Input} */ level) => str(level.effort)).filter((/** @type {string} */ effort) => /^[A-Za-z0-9_.-]{1,32}$/.test(effort)).slice(0, 32) : [];
      if (efforts.length) row.supported_reasoning_levels = efforts;
      if (object(item.modalities)) {
        /** @type {Result} */ const modalities = {};
        const input = words(item.modalities.input), outputModalities = words(item.modalities.output);
        if (input.length) modalities.input = input;
        if (outputModalities.length) modalities.output = outputModalities;
        if (Object.keys(modalities).length) row.modalities = modalities;
      }
      if (typeof item.tool_call === "boolean") row.tool_call = item.tool_call;
      const parameters = words(item.supported_parameters); if (parameters.length) row.supported_parameters = parameters;
      if (object(item.pricing)) {
        /** @type {Result} */ const pricing = {};
        for (const key of ["prompt", "completion", "input_cache_read", "input_cache_write"]) if (typeof item.pricing[key] === "string" && /^[0-9]{1,12}(?:\.[0-9]{1,12})?$/.test(item.pricing[key])) pricing[key] = item.pricing[key];
        if (Object.keys(pricing).length) row.pricing = pricing;
      }
      if (typeof item.type === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(item.type)) row.type = item.type;
      output.push(row); next.add(item.id);
    }
    models.clear(); for (const id of next) models.add(id);
    states.models = { status: "ok" };
    return { version: 1, models: output };
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function invokeModel(input = {}) {
    const off = disabled(); if (off) return off;
    if (input.accountPin !== undefined) return fail("OPTIONAL_CAPABILITY_UNAVAILABLE", "Account selection is not enabled");
    if (!text(input.modelId, 512) || !text(input.prompt, 10000)) return fail("INPUT_INVALID", "Model and prompt are required");
    if (!models.has(input.modelId)) return fail("MODEL_NOT_ALLOWED", "Select a model from the current gateway directory");
    const result = await raw({ path: "/v1/chat/completions", method: "POST", body: JSON.stringify({ model: input.modelId, stream: false, messages: [{ role: "user", content: input.prompt }] }) });
    if (result.code) return result;
    const parsed = parseResponse(result.response.body, { required: ["choices"], allowed: ["id", "choices", "usage"] });
    if (parsed.code || !Array.isArray(parsed.choices) || !parsed.choices.length || !object(parsed.choices[0].message) || typeof parsed.choices[0].message.content !== "string") return fail("RESPONSE_INVALID", "Invalid chat completion response");
    return { version: 1, text: parsed.choices[0].message.content, request: { model: input.modelId } };
  }
  /** Explicit read-only capability adapters are injection seams, NOT REST endpoints.
   * @param {'library'|'memory'} kind @param {string} operation @param {Input} input @returns {Promise<Result>} */
  async function adapter(kind, operation, input) {
    const off = disabled(); if (off) return off;
    const bridge = host[kind];
    if (!bridge || bridge.confirmed !== true || !text(bridge.documentation, 2000) || typeof bridge[operation] !== "function") return fail(kind === "memory" ? "MEMORY_UNAVAILABLE" : "UNSUPPORTED", "No documented gateway interface or explicit verified adapter is configured");
    try { return await bridge[operation](input); } catch { return fail("GATEWAY_UNAVAILABLE", "Capability adapter unavailable; retry later"); }
  }
  /** @param {unknown} item @returns {boolean} */
  function unsafeResource(item) {
    if (!object(item)) return true;
    if (item.symlink) return true;
    if (item.path !== undefined && (typeof item.path !== "string" || /[:\\\x00-\x1f]/.test(item.path) || item.path.startsWith("/") || item.path.split("/").some((/** @type {string} */ p) => !p || p === ".." || p === "."))) return true;
    if (item.url !== undefined && (typeof item.url !== "string" || !item.url.startsWith(defaultOrigin + "/"))) return true;
    return false;
  }
  /** The tools the gateway's MCP hub offers, grouped by the server that provides them.
   * Only the read-only JSON-RPC `tools/list` is sent; no tool is ever called.
   * @returns {Promise<Result>} */
  async function mcpTools() {
    const off = disabled(); if (off) return off;
    return cached("mcp-tools", CACHE_MS, async () => {
      const result = await fetchJson({ path: "/mcp/magpie/hub", method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), timeoutMs: 15000 });
      if (result.code) return result;
      const list = object(result.result) && Array.isArray(result.result.tools) ? result.result.tools : null;
      if (!list) return fail("RESPONSE_INVALID", "MCP hub did not answer a tool list");
      /** @type {Record<string, Result[]>} */ const tools = {};
      let own = 0;
      for (const tool of list) {
        if (!object(tool) || typeof tool.name !== "string" || !tool.name) continue;
        const item = { name: cutText(tool.name, 120), description: cutText(str(tool.description).replace(/\s+/g, " ").trim(), 120) };
        const cut = tool.name.indexOf("__");
        if (cut <= 0) { own += 1; continue; }
        const server = tool.name.slice(0, cut);
        (tools[server] = tools[server] || []).push(item);
      }
      return { version: 1, tools, own };
    });
  }
  /** A read-only JSON-RPC `tools/call` to a Magpie-hosted MCP server (get_skill, memory_search).
   * Only these documented read-only tools are ever called; the answer must be plain text.
   * @param {string} path @param {string} tool @param {Input} args @param {number} [timeoutMs] @returns {Promise<Result>} */
  async function mcpToolCall(path, tool, args, timeoutMs) {
    const off = disabled(); if (off) return off;
    const result = await fetchJson({
      path, method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
      timeoutMs: timeoutMs || 15000
    });
    if (result.code) return result;
    if (object(result.error)) return fail("RESPONSE_INVALID", "MCP server answered an error");
    if (!object(result.result) || result.result.isError === true) return fail("RESPONSE_INVALID", "MCP tool call failed");
    const content = Array.isArray(result.result.content) ? result.result.content : [];
    const text = content.filter((/** @type {unknown} */ item) => object(item) && item.type === "text" && typeof item.text === "string").map((/** @type {Input} */ item) => item.text).join("");
    if (!text) return fail("RESPONSE_INVALID", "MCP tool call returned no text");
    return { text };
  }
  /** Today's MCP tool calls one server made through the hub, from the gateway's request log.
   * Null when the log cannot be read or the hits do not belong to the server.
   * @param {string} name @returns {Promise<number|null>} */
  async function mcpCallCount(name) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) return null;
    const result = await fetchJson({ path: "/v1/magpie/usage/requests?period=today&limit=1&q=" + encodeURIComponent(name + "__"), timeoutMs: 10000 });
    if (result.code) return null;
    const total = num(result.total);
    const first = Array.isArray(result.rows) ? result.rows[0] : null;
    return total !== null && total >= 0 && (total === 0 || (object(first) && str(first.req).startsWith(name + "__"))) ? total : null;
  }
  /** @type {Map<string, { at: number, value: number|null }>} */ const callCounts = new Map();
  /** @param {string} name @returns {Promise<number|null>} */
  async function mcpCallCountCached(name) {
    const hit = callCounts.get(name);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const value = await mcpCallCount(name);
    callCounts.set(name, { at: Date.now(), value });
    return value;
  }
  /** @param {string[]} names @returns {Promise<Result>} */
  async function mcpCallCounts(names) {
    const off = disabled(); if (off) return off;
    const unique = [...new Set(names)];
    /** @type {Record<string, number|null>} */ const counts = {};
    for (const name of unique) counts[name] = null;
    const valid = unique.filter((name) => /^[A-Za-z0-9_.-]{1,64}$/.test(name));
    if (valid.length) {
      counts[valid[0]] = await mcpCallCountCached(valid[0]);
      const rest = await Promise.all(valid.slice(1).map(mcpCallCountCached));
      valid.slice(1).forEach((name, index) => { counts[name] = rest[index]; });
    }
    return { version: 1, counts };
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function listResources(input = {}) {
    const off = disabled(); if (off) return off;
    if (input.fresh) { cache.delete("mcp-tools"); callCounts.clear(); }
    const result = input.resources ? { resources: input.resources } : await adapter("library", "list", {});
    if (result.code) { states.resources = { status: result.code === "UNSUPPORTED" ? "unavailable" : "error", code: result.code }; return result; }
    if (!Array.isArray(result.resources)) return fail("RESPONSE_INVALID", "Expected resource list");
    const rejected = result.resources.filter(unsafeResource);
    const resources = result.resources.filter((/** @type {unknown} */ r) => !unsafeResource(r)).map((/** @type {Result} */ r) => {
      /** @type {Record<string, any>} */ const row = { name: r.name, version: r.version, type: ["skill", "mcp", "instruction", "subagent", "plugin", "command", "rule", "hook"].includes(r.type) ? r.type : "unknown" };
      for (const key of ["description", "transport", "address", "command", "args", "signIn"]) if (typeof r[key] === "string" && r[key]) row[key] = r[key];
      if (Number.isInteger(r.toolCount) && r.toolCount >= 0) row.toolCount = r.toolCount;
      return row;
    });
    if (rejected.length) return fail("RESOURCE_PATH_REJECTED", "Unsafe resource entries rejected", { resources, rejected: rejected.length });
    states.resources = { status: "ok" }; return { version: 1, resources };
  }
  /** @param {string} name @param {Input} [input] @returns {Promise<Result>} */
  async function readSkill(name, input = {}) {
    const off = disabled(); if (off) return off;
    if (!text(name, 200) || /[\\/:]/.test(name) || name.includes("..")) return fail("INPUT_INVALID", "Invalid skill name");
    const result = input.files ? { files: input.files } : await adapter("library", "readSkill", { name });
    if (result.code) return result;
    if (!Array.isArray(result.files) || result.files.some(unsafeResource)) return fail("SKILL_INVALID", "Unsafe or absent skill files");
    const file = result.files.find((/** @type {Result} */ f) => f.path === "SKILL.md");
    if (!file || typeof file.content !== "string" || !file.content.trim() || bytes(file.content) > Math.min(input.maxBytes || MAX_BYTES, MAX_BYTES)) return fail("SKILL_INVALID", "Non-empty bounded SKILL.md required");
    states.skills = { status: "ok" }; return { version: 1, name, content: file.content };
  }
  /** @param {Input} input @returns {Promise<Result>} */
  async function queryMemory(input) {
    const off = disabled(); if (off) return off;
    if (!input || !text(input.query) || (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100))) return fail("INPUT_INVALID", "Invalid memory query or limit");
    const result = await adapter("memory", "query", { query: input.query, limit: input.limit || 10 });
    if (result.code) return result;
    if (!Array.isArray(result.entries)) return fail("RESPONSE_INVALID", "Memory entries must be an array");
    states.memory = { status: "ok" };
    return { version: 1, entries: result.entries, query: result.query, total: typeof result.total === "number" ? result.total : result.entries.length };
  }
  /** @param {Input} input @returns {Promise<Result>} */
  async function writeMemory(input) {
    const off = disabled(); if (off) return off;
    if (!input || !text(input.content)) return fail("INPUT_INVALID", "Invalid memory content");
    if (input.confirmed !== true) return fail("CONFIRMATION_REQUIRED", "Explicit confirmation required");
    const result = await adapter("memory", "write", { content: input.content, confirmed: true });
    if (result.code) return result;
    if (result.status !== "saved" || !text(result.id, 512)) return fail("RESPONSE_INVALID", "Adapter did not confirm persistence");
    states.memory = { status: "ok" };
    return { version: 1, status: "saved", id: result.id };
  }
  const tools = ["list_models", "invoke_model", "list_resources", "read_skill", "query_memory", "list_quotas", "get_usage"];
  /** @param {string} name @param {Input} input @returns {Promise<Result>} */
  async function invokeTool(name, input) {
    const off = disabled(); if (off) return off;
    switch (name) {
      case "list_models": return listModels();
      case "invoke_model": return invokeModel(input);
      case "list_resources": return listResources();
      case "read_skill": return readSkill(input && input.name);
      case "query_memory": return queryMemory(input);
      case "list_quotas": return listQuotas();
      case "get_usage": return getUsage();
      default: return fail("INPUT_INVALID", "Unknown tool");
    }
  }
  /** @param {number} value */
  function toneFor(value) { return value >= 90 ? "danger" : value >= 70 ? "warning" : "success"; }
  /** @param {number} value */
  function fmtAmount(value) {
    if (!Number.isFinite(value)) return "—";
    const [whole, fraction] = String(Number(value.toFixed(2))).split(".");
    return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "");
  }
  /** @param {number} value @param {number} [rate] */
  function fmtMoney(value, rate) {
    if (!Number.isFinite(value)) return "金额未知";
    if (currencyMode === "cny") return `¥${Number(value * (rate || FX_FALLBACK)).toFixed(2)}`;
    return `$${Number(value).toFixed(2)}`;
  }
  /** @param {string} module @param {{ page?: number, hasNext?: boolean }} [paging] */
  function dashboardActions(module = activeModule, paging) {
    /** @type {Result[]} */ const actions = MODULES.map(item => ({
      id: `module-${item.id}`, label: item.label,
      icon: item.id === module ? "check" : item.icon, primary: false
    }));
    if (module === "memory" && paging) {
      actions.push({ id: "memory-prev", label: "上一页", disabled: paging.page !== undefined && paging.page <= 0 });
      actions.push({ id: "memory-next", label: "下一页", disabled: paging.hasNext !== true });
    }
    return actions;
  }
  /** @param {QuotaGroup} group */
  function quotaTitle(group) {
    const count = group.entries.length > 1 ? ` · ${group.entries.length} 个账号` : "";
    return cutText(`${group.name}${count}`, VIEW_LIMITS.title);
  }
  /** @param {Input} summary */
  function totalLabel(summary) {
    const display = quotaDisplayMode === "used" ? "已用" : "剩余";
    if (summary.kind === "count") {
      const amount = quotaDisplayMode === "used" ? summary.amount : summary.remainingAmount;
      return `${display} ${fmtAmount(amount)} / ${summary.label} ${fmtAmount(summary.limit)}`;
    }
    if (summary.kind === "ratio") return `最紧窗口 ${summary.name || "额度"} · ${display} ${fmtAmount(summary[quotaDisplayMode])}%`;
    if (summary.kind === "windows") return `${summary.windows.length} 个独立窗口`;
    if (summary.kind === "incompatible") return "额度单位或窗口不同，无法合并";
    return "暂无可用读数";
  }
  /** Keep quota values readable without a fixed-width text meter.
   * @param {QuotaGroup} group */
  function quotaSubtitle(group) {
    const summary = group.summary;
    /** @type {string[]} */ const lines = [];
    if (summary.kind === "windows") {
      lines.push(...summary.windows.map((/** @type {Input} */ window) => {
        const display = quotaDisplayMode === "used" ? "已用" : "剩余";
        const reset = resetDetails(window.resetsAt);
        return `${shortWindowName(window.name)} ${display} ${fmtAmount(window[quotaDisplayMode])}%${reset ? ` · ${reset}` : ""}`;
      }));
    } else if (summary.kind === "ratio") {
      const reset = resetDetails(summary.resetsAt);
      lines.push(`${totalLabel(summary)}${reset ? ` · ${reset}` : ""}`);
    } else if (summary.kind === "count" || (summary.kind !== "unknown" || !group.balance)) {
      lines.push(totalLabel(summary));
    }
    const known = summary.known || group.wallets;
    if (known < group.entries.length) lines.push(`仅计入 ${known}/${group.entries.length} 个账号 · 其余额度未知`);
    return lines.length ? cutText(lines.join("\n"), VIEW_LIMITS.subtitle) : undefined;
  }
  /** @param {QuotaGroup} group @returns {number|null} */
  function groupRemaining(group) {
    if (group.summary.kind === "windows" && group.summary.windows.length) return Math.min(...group.summary.windows.map((/** @type {Input} */ window) => window.remaining));
    return num(group.summary.remaining);
  }
  /** @param {string} name */
  function shortWindowName(name) {
    return str(name).replace(/\b(\d+)\s*hours?\b/i, "$1h").replace(/\b(\d+)\s*days?\b/i, "$1d");
  }
  /** The mode is already on the fixed top row; a window tag keeps only its value and countdown
   * so the provider name still fits beside two tags.
   * @param {Input} window */
  function windowBadge(window) {
    const remaining = window.remaining;
    const used = 100 - remaining;
    const distance = resetDistance(window.resetsAt);
    const text = `${shortWindowName(window.name)} ${fmtAmount(quotaDisplayMode === "used" ? used : remaining)}%${distance ? ` · ${distance}后重置` : ""}`;
    return { text: cutText(text, VIEW_LIMITS.badgeText), tone: toneFor(used) };
  }
  /** Colored rounded native tags shown beside the provider title.
   * @param {QuotaGroup} group */
  function quotaBadges(group) {
    /** @type {Result[]} */ const badges = [];
    if (group.errors) badges.push({ text: `${group.errors} 个账号异常`, tone: "danger" });
    if (group.summary.kind === "windows") {
      for (const window of group.summary.windows) badges.push(windowBadge(window));
    } else {
      const remaining = groupRemaining(group);
      if (remaining !== null) {
        const used = 100 - remaining;
        const label = quotaDisplayMode === "used" ? `已用 ${fmtAmount(used)}%` : `剩余 ${fmtAmount(remaining)}%`;
        const reset = group.summary.kind === "ratio" ? resetDistance(group.summary.resetsAt) : "";
        badges.push({ text: cutText(`${label}${reset ? ` · ${reset}后重置` : ""}`, VIEW_LIMITS.badgeText), tone: toneFor(used) });
      } else if (group.balance && group.summary.kind === "unknown") {
        badges.push({ text: group.balance, tone: "success" });
      }
    }
    if (group.entries.some((entry) => entry.readError)) badges.push({ text: "含缓存读数", tone: "warning" });
    return badges.slice(0, VIEW_LIMITS.badges);
  }
  /** Quota rows no longer consume the native right-side text column.
   * @param {QuotaGroup} _group */
  function quotaEnd(_group) { return undefined; }
  /** @param {QuotaGroup[]} groups */
  function quotaScope(groups) {
    const withData = groups.filter((group) => group.main || group.balance).length;
    const problems = groups.reduce((sum, group) => sum + group.errors, 0);
    return [cutText(`${groups.length} 个供应商`, VIEW_LIMITS.scopePart), cutText(`${withData} 个有额度`, VIEW_LIMITS.scopePart), cutText(`${problems} 个账号异常`, VIEW_LIMITS.scopePart)].slice(0, VIEW_LIMITS.scope);
  }
  /** @param {Result} result */
  function problemRow(result) {
    const code = str(result.code);
    const hint = code === "CREDENTIALS_MISSING" || code === "AUTH_UNAUTHORIZED" ? "检查插件设置中的网关 API 密钥"
      : code === "CONFIG_INVALID" ? "在插件设置中保存网关地址"
      : "点右上角刷新重试";
    return { id: "problem", title: "读取失败", subtitle: `${describeFailure(result)}\n${hint}`, badges: [{ text: code || "ERROR", tone: "danger" }] };
  }
  /** One account per row: the name is the title, percentage tags sit beside it, values sit below it.
   * @param {Input} entry @param {number} index @returns {Result} */
  function quotaAccountRow(entry, index) {
    const name = cutText(str(entry.user) || `未命名账号 ${index + 1}`, VIEW_LIMITS.title);
    const display = quotaDisplayMode === "used" ? "已用" : "剩余";
    /** @type {Result[]} */ const badges = [];
    /** @type {string[]} */ const lines = [];
    if (entry.error) {
      badges.push({ text: "额度未知", tone: "danger" });
      lines.push("额度未知（读取失败）");
    } else if (entry.balance) {
      badges.push({ text: entry.balance, tone: "success" });
      lines.push(`余额 ${entry.balance}`);
    }
    const metric = accountQuota(entry);
    if (metric && metric.counted) {
      const remainingAmount = Math.max(0, metric.limit - metric.amount);
      const remaining = metric.limit > 0 ? remainingAmount / metric.limit * 100 : 0;
      const shown = quotaDisplayMode === "used" ? 100 - remaining : remaining;
      badges.push({ text: cutText(`${display} ${fmtAmount(shown)}%`, VIEW_LIMITS.badgeText), tone: toneFor(100 - remaining) });
      lines.push(`${display} ${fmtAmount(quotaDisplayMode === "used" ? metric.amount : remainingAmount)} / 总积分 ${fmtAmount(metric.limit)}`);
    } else {
      const integralProvider = /^(?:workbuddy|codearts|officeace)$/i.test(str(entry.provider));
      const windows = integralProvider ? [] : windowSummaries([entry]);
      for (const window of windows) {
        const shown = quotaDisplayMode === "used" ? window.used : window.remaining;
        const reset = resetDetails(window.resetsAt);
        badges.push({ text: cutText(`${shortWindowName(window.name)} ${display} ${fmtAmount(shown)}%`, VIEW_LIMITS.badgeText), tone: toneFor(window.used) });
        lines.push(`${shortWindowName(window.name)}：${display} ${fmtAmount(shown)}%${reset ? ` · ${reset}` : ""}`);
      }
      if (!entry.error && !entry.balance && !windows.length) lines.push("总积分未知");
    }
    return { id: cutText(`account-${index}-${name}`, VIEW_LIMITS.rowId), title: name, badges: badges.slice(0, VIEW_LIMITS.badges), subtitle: cutText(lines.join("\n"), VIEW_LIMITS.subtitle), mono: false };
  }
  /** Per account list: the name is the row title, tags sit beside it, values sit below it.
   * @param {Input} params @returns {Promise<Result>} */
  async function quotaDetail(params) {
    const provider = str(params.provider);
    const back = [{ id: "back", label: "返回额度", icon: "list", open: { view: "dashboard" } }];
    const result = await readQuotas({ fresh: true });
    if (result.code) return { rows: [{ id: "problem", title: "读取失败", subtitle: describeFailure(result), badges: [{ text: cutText(str(result.code) || "ERROR", VIEW_LIMITS.badgeText), tone: "danger" }] }], actions: back };
    const group = groupQuotas(result.entries).find((item) => item.provider === provider);
    if (!group) return { rows: [{ id: "problem", title: "未找到供应商", subtitle: cutText(provider || "—", VIEW_LIMITS.subtitle), badges: [{ text: "供应商不存在", tone: "danger" }] }], actions: back };
    const rows = group.entries.slice(0, VIEW_LIMITS.rows).map(quotaAccountRow);
    const scope = [cutText(group.name, VIEW_LIMITS.scopePart), cutText(`${group.entries.length} 个账号`, VIEW_LIMITS.scopePart)];
    if (group.entries.length > rows.length) scope.push(cutText(`仅显示前 ${rows.length} 个`, VIEW_LIMITS.scopePart));
    return { scope, rows, actions: back };
  }
  /** @param {Input} params @returns {Promise<Result>} */
  async function resourceDetail(params) {
    const type = str(params.type);
    const name = str(params.name);
    const back = [{ id: "back", label: "返回资源库", icon: "list", open: { view: "dashboard" } }];
    const result = await listResources();
    if (result.code) return { title: "读取失败", badges: [{ text: cutText(str(result.code) || "ERROR", VIEW_LIMITS.badgeText), tone: "danger" }], fields: [{ label: "错误", value: describeFailure(result) }], actions: back };
    const resource = result.resources.find((/** @type {Input} */ item) => str(item.type) === type && str(item.name) === name);
    if (!resource) return { title: "未找到资源", fields: [{ label: "资源", value: cutText(name || "—", VIEW_LIMITS.fieldValue) }], actions: back };
    const label = type === "mcp" ? "MCP" : type || "资源";
    /** @type {Result[]} */ const fields = [{ label: "类型", value: label }];
    if (resource.description) fields.push({ label: "介绍", value: cutText(str(resource.description), VIEW_LIMITS.fieldValue) });
    if (type === "mcp") {
      if (resource.transport) fields.push({ label: "传输", value: str(resource.transport).toUpperCase() });
      if (resource.address) fields.push({ label: "地址", value: cutText(str(resource.address), VIEW_LIMITS.fieldValue) });
      if (resource.command) fields.push({ label: "命令", value: cutText(str(resource.command), VIEW_LIMITS.fieldValue) });
      if (resource.args) fields.push({ label: "参数", value: cutText(str(resource.args), VIEW_LIMITS.fieldValue) });
      if (resource.signIn) fields.push({ label: "登录", value: str(resource.signIn) });
      fields.push({ label: "配置", value: "当前插件只读；请在 Magpie 管理端设置 MCP" });
    }
    const isMcp = type === "mcp";
    const tools = isMcp ? await mcpTools() : null;
    const toolsFor = tools && !tools.code && object(tools.tools) && Array.isArray(tools.tools[name]) ? tools.tools[name] : null;
    if (isMcp) {
      const calls = await mcpCallCounts([name]);
      const today = !calls.code && typeof calls.counts[name] === "number" ? calls.counts[name] : null;
      fields.push({ label: "今日调用", value: today === null ? "无法统计" : `${fmtInt(today)} 次` });
      fields.push({ label: "工具", value: tools && tools.code ? describeFailure(tools) : toolsFor ? `${toolsFor.length} 个` : "网关 MCP Hub 当前未提供此服务的工具" });
    }
    return {
      title: cutText(name || "MCP", VIEW_LIMITS.title), subtitle: type === "mcp" ? "MCP 工具与调用（只读）" : "资源详情",
      badges: type === "mcp" ? [{ text: "MCP", tone: "info" }, ...(resource.transport ? [{ text: str(resource.transport).toUpperCase(), tone: "success" }] : [])].slice(0, VIEW_LIMITS.badges) : undefined,
      fields, body: toolsFor && toolsFor.length ? mcpToolBody(toolsFor) : undefined, actions: back
    };
  }
  /** @param {Input} params @returns {Promise<Result>} */
  async function memoryDetail(params) {
    const id = str(params.id);
    const back = [{ id: "back", label: "返回记忆", icon: "list", open: { view: "dashboard" } }];
    const result = await recentMemory({ limit: 100 });
    if (result.code) return { title: "读取失败", badges: [{ text: cutText(str(result.code) || "ERROR", VIEW_LIMITS.badgeText), tone: "danger" }], fields: [{ label: "错误", value: describeFailure(result) }], actions: back };
    const entry = result.entries.find((/** @type {Input} */ item) => str(item.id) === id);
    if (!entry) return { title: "未找到记忆", fields: [{ label: "ID", value: cutText(id || "—", VIEW_LIMITS.fieldValue) }], actions: back };
    const fields = [
      { label: "类型", value: `${str(entry.kind) || "?"} · ${str(entry.scope) || "?"}` },
      { label: "更新时间", value: fmtTime(entry.updated) }
    ];
    if (entry.why) fields.push({ label: "原因", value: cutText(str(entry.why), VIEW_LIMITS.fieldValue) });
    return { title: "记忆详情", subtitle: cutText(str(entry.text), VIEW_LIMITS.subtitle), fields, body: cutText(str(entry.text), VIEW_LIMITS.body), actions: back };
  }
  /** @param {Input} params @returns {Promise<Result>} */
  async function usageView(params) {
    const result = await getUsage({ fresh: true });
    if (result.code) return { rows: [problemRow(result)], actions: dashboardActions() };
    const usage = result.usage;
    const rate = currencyMode === "cny" ? await cnyRate() : FX_FALLBACK;
    const cny = currencyMode === "cny";
    const currencyTone = cny ? "danger" : "success";
    const filter = str(params.provider);
    const models = [...usage.models].filter((/** @type {Input} */ m) => !filter || m.provider === filter).sort((a, b) => b.calls - a.calls).slice(0, 50);
    /** @type {Result[]} */ const rows = [];
    for (const model of models) {
      /** @type {Result[]} */ const badges = [];
      if (model.credits > 0) badges.push({ text: `积分 ${fmtAmount(model.credits)}`, tone: "warning" });
      else if (model.cost > 0) badges.push({ text: fmtMoney(model.cost, rate), tone: currencyTone });
      const totalTokens = model.input + model.output + model.cacheRead + model.cacheWrite + model.reasoning;
      if (totalTokens > 0) badges.push({ text: `Token 总数 ${fmtCompact(totalTokens)}`, tone: "neutral" });
      const traffic = [];
      if (model.input > 0) traffic.push(`输入 ${fmtCompact(model.input)}`);
      if (model.output > 0) traffic.push(`输出 ${fmtCompact(model.output)}`);
      const cacheTokens = model.cacheRead + model.cacheWrite;
      if (cacheTokens > 0) traffic.push(`缓存 ${fmtCompact(cacheTokens)}`);
      if (traffic.length) badges.push({ text: cutText(traffic.join(" · "), VIEW_LIMITS.badgeText), tone: "info" });
      rows.push({
        id: cutText(`${model.provider || "?"}/${model.name || "?"}`, VIEW_LIMITS.rowId), title: cutText(model.name || model.provider || "?", VIEW_LIMITS.title),
        subtitle: cutText(`${model.provider || "—"} · ${fmtInt(model.calls)} 次调用`, VIEW_LIMITS.subtitle),
        mono: true, badges: badges.slice(0, VIEW_LIMITS.badges)
      });
    }
    const totalTokens = usage.input + usage.output + usage.cache_read + usage.cache_write + usage.reasoning;
    const usageSummaryRow = {
      id: "usage-summary", title: "\u200b",
      badges: [
        { text: cny ? "人民币" : "美元", tone: currencyTone },
        { text: fmtMoney(usage.cost, rate), tone: currencyTone },
        { text: `积分 ${fmtAmount(usage.credits)}`, tone: "warning" },
        { text: `Token 总数 ${fmtCompact(totalTokens)}`, tone: "neutral" }
      ],
      actions: [{ id: "toggle-currency", label: cny ? "切换到美元" : "切换到人民币" }]
    };
    const scope = [cutText(`今日 · ${fmtInt(usage.calls)} 次调用`, VIEW_LIMITS.scopePart), cutText(fmtMoney(usage.cost, rate), VIEW_LIMITS.scopePart), cutText(`${fmtCompact(usage.input)} 输入 / ${fmtCompact(usage.output)} 输出 / ${fmtCompact(usage.cache_read + usage.cache_write)} 缓存`, VIEW_LIMITS.scopePart)];
    return {
      rows: [usageSummaryRow, ...rows].slice(0, VIEW_LIMITS.rows), scope, actions: dashboardActions(),
      empty: { title: "今天还没有用量", description: "通过网关调用模型后，这里会按模型列出调用次数、错误数和花费。" }
    };
  }
  /** The quota module: the first-row display-mode toggle, then one row per provider.
   * @param {Result} result @returns {Result} */
  function quotaModuleView(result) {
    if (result.code) return { rows: [problemRow(result)], actions: dashboardActions() };
    const groups = groupQuotas(result.entries);
    if (!groups.length) return { rows: [], scope: ["额度", "没有额度数据"], actions: dashboardActions(), empty: { title: "没有额度数据", description: "网关没有返回任何供应商额度。" } };
    const selectedMode = quotaDisplayMode === "used" ? "已用" : "剩余";
    const nextMode = quotaDisplayMode === "used" ? "剩余" : "已用";
    const modeRow = {
      id: "quota-mode", title: "​",
      badges: [{ text: selectedMode, tone: quotaDisplayMode === "used" ? "danger" : "success" }],
      actions: [{ id: "toggle-quota-mode", label: `切换到${nextMode}` }]
    };
    const providerRows = groups.slice(0, VIEW_LIMITS.rows - 1).map((group) => ({
      id: cutText(group.provider, VIEW_LIMITS.rowId), title: quotaTitle(group), subtitle: quotaSubtitle(group), mono: true,
      badges: quotaBadges(group), end: quotaEnd(group),
      actions: [{ id: "open", label: "账号总积分", icon: "info", open: { view: "quota", params: { provider: group.provider } } }]
    }));
    return { scope: quotaScope(groups), rows: [modeRow, ...providerRows], actions: dashboardActions() };
  }
  /** The dashboard module the runtime currently shows. @param {Input} params @returns {Promise<Result>} */
  async function dashboardView(params = {}) {
    if (activeModule === "quotas") return quotaModuleView(await listQuotas({ fresh: true }));
    if (activeModule === "models") {
      const result = await listModels();
      if (result.code) return { rows: [problemRow(result)], actions: dashboardActions() };
      const rows = result.models.slice(0, VIEW_LIMITS.rows).map((/** @type {Result} */ model) => {
        /** @type {Result[]} */ const badges = [];
        if (model.owned_by) badges.push({ text: cutText(model.owned_by, VIEW_LIMITS.badgeText), tone: "success" });
        if (model.context_window) badges.push({ text: `上下文 ${fmtInt(model.context_window)}`, tone: "info" });
        if (model.max_output_tokens) badges.push({ text: `最大输出 ${fmtInt(model.max_output_tokens)}`, tone: "info" });
        const tags = modelTags(model);
        if (tags) badges.push({ text: tags, tone: "neutral" });
        const facts = modelFacts(model);
        return {
          id: cutText(model.id, VIEW_LIMITS.rowId), title: cutText(model.name || model.id, VIEW_LIMITS.title), mono: true,
          subtitle: cutText(facts ? `${model.id}\n${facts}` : model.id, VIEW_LIMITS.subtitle),
          badges: badges.slice(0, VIEW_LIMITS.badges)
        };
      });
      return { scope: ["模型", cutText(`${result.models.length} 个模型`, VIEW_LIMITS.scopePart)], rows, actions: dashboardActions() };
    }
    if (activeModule === "library") {
      const result = await listResources();
      if (result.code) return { rows: [problemRow(result)], actions: dashboardActions() };
      /** @type {Record<string, string>} */ const typeLabels = { skill: "Skill", mcp: "MCP", plugin: "插件", instruction: "指令", subagent: "子代理", command: "命令", rule: "规则", hook: "Hook", unknown: "未知" };
      const mcpNames = result.resources.filter((/** @type {Result} */ resource) => resource.type === "mcp").map((/** @type {Result} */ resource) => str(resource.name));
      const calls = await mcpCallCounts(mcpNames);
      /** @type {Record<string, number|null>} */ const todayCalls = calls.code ? {} : calls.counts;
      const rows = result.resources.slice(0, VIEW_LIMITS.rows).map((/** @type {Result} */ resource) => {
        /** @type {Result[]} */ const badges = [{ text: typeLabels[resource.type] || resource.type, tone: resource.type === "unknown" ? "neutral" : "info" }];
        if (resource.type === "mcp" && resource.transport) badges.push({ text: str(resource.transport).toUpperCase(), tone: "success" });
        if (resource.type === "mcp" && typeof todayCalls[resource.name] === "number") badges.push({ text: `今日调用 ${fmtInt(todayCalls[resource.name] || 0)}`, tone: "neutral" });
        const lines = [];
        if (resource.description) lines.push(str(resource.description));
        if (resource.type === "mcp") {
          if (typeof resource.toolCount === "number") lines.push(`工具：${resource.toolCount} 个`);
          if (resource.address) lines.push(`地址：${resource.address}`);
          else if (resource.command) lines.push(`命令：${resource.command}`);
          if (!lines.length) lines.push("未提供 MCP 介绍");
        }
        if (!lines.length) lines.push("未提供介绍");
        const actions = resource.type === "skill"
          ? [{ id: "open", label: "读取", icon: "file", open: { view: "skill", params: { name: resource.name } } }]
          : resource.type === "mcp"
            ? [{ id: "open", label: "查看介绍", icon: "info", open: { view: "resource-detail", params: { type: "mcp", name: resource.name } } }]
            : undefined;
        return {
          id: cutText(`${resource.type}:${resource.name}`, VIEW_LIMITS.rowId), title: cutText(resource.name, VIEW_LIMITS.title),
          subtitle: cutText(lines.join("\n"), VIEW_LIMITS.subtitle), mono: false,
          badges: badges.slice(0, VIEW_LIMITS.badges),
          end: resource.version ? cutText(String(resource.version), VIEW_LIMITS.end) : undefined, actions
        };
      });
      const counts = result.resources.reduce((/** @type {Record<string, number>} */ out, /** @type {Result} */ resource) => { out[resource.type] = (out[resource.type] || 0) + 1; return out; }, {});
      const breakdown = Object.keys(counts).map((type) => `${typeLabels[type] || type} ${counts[type]}`).join(" · ");
      return { scope: ["资源库", cutText(`${result.resources.length} 项资源`, VIEW_LIMITS.scopePart), cutText(breakdown, VIEW_LIMITS.scopePart)], rows, actions: dashboardActions() };
    }
    if (activeModule === "memory") {
      const result = await recentMemory({ limit: 100 });
      if (result.code) return { rows: [problemRow(result)], actions: dashboardActions() };
      const total = result.entries.length;
      const pageCount = Math.max(1, Math.ceil(total / MEMORY_PAGE_SIZE));
      memoryPage = Math.min(memoryPage, pageCount - 1);
      const start = memoryPage * MEMORY_PAGE_SIZE;
      const pageEntries = result.entries.slice(start, start + MEMORY_PAGE_SIZE);
      const rows = pageEntries.map((/** @type {Result} */ entry) => ({
        id: cutText(str(entry.id), VIEW_LIMITS.rowId), title: cutText(str(entry.text), VIEW_LIMITS.title),
        subtitle: cutText(str(entry.why), VIEW_LIMITS.subtitle),
        badges: [{ text: cutText(`${entry.kind || "?"} · ${entry.scope || "?"}`, VIEW_LIMITS.badgeText), tone: "info" }],
        end: cutText(fmtTime(entry.updated), VIEW_LIMITS.end),
        actions: [{ id: "open", label: "查看完整记忆", icon: "info", open: { view: "memory-detail", params: { id: str(entry.id) } } }]
      }));
      const range = total ? `${start + 1}-${start + pageEntries.length}` : "0";
      return {
        scope: ["记忆", cutText(`${range} / ${total} 条`, VIEW_LIMITS.scopePart), cutText(`第 ${memoryPage + 1}/${pageCount} 页`, VIEW_LIMITS.scopePart)],
        rows, actions: dashboardActions("memory", { page: memoryPage, hasNext: memoryPage < pageCount - 1 })
      };
    }
    if (activeModule === "usage") return usageView(params);
    return { rows: [] };
  }
  /** @param {string} view @param {Input} params @returns {Promise<Result>} */
  async function viewData(view, params = {}) {
    if (view === "dashboard") return dashboardView(params);
    if (view === "status") {
      // The plugin page shows the panel directly. The top scope bar carries only the one-line
      // overview; the rows are the active module's rows (quotas by default).
      const [quotas, models, usage] = await Promise.all([listQuotas({ fresh: true, timeoutMs: 10000 }), listModels({ timeoutMs: 10000 }), getUsage({ fresh: true, timeoutMs: 10000 })]);
      const failed = [quotas, models, usage].filter((item) => item.code).length;
      const parts = failed
        ? [`${failed} 项读取失败`]
        : [`${models.models.length} 个模型`, `${quotas.entries.length} 个账号额度`, `今日 ${fmtInt(usage.usage.calls)} 次调用`];
      if (!usage.code) {
        const totalTokens = usage.usage.input + usage.usage.output + usage.usage.cache_read + usage.usage.cache_write + usage.usage.reasoning;
        parts.push(fmtCompact(totalTokens));
        const rate = currencyMode === "cny" ? await cnyRate() : FX_FALLBACK;
        parts.push(`花费 ${fmtMoney(usage.usage.cost, rate)}`);
      }
      const scope = [cutText(parts.join(" · "), VIEW_LIMITS.scopePart)];
      const panel = activeModule === "quotas" ? quotaModuleView(quotas) : await dashboardView(params);
      const panelRows = panel.rows || [];
      const baseRows = panelRows.length
        ? panelRows
        : (panel.empty ? [{ id: "status-empty", title: cutText(panel.empty.title, VIEW_LIMITS.title), subtitle: panel.empty.description ? cutText(panel.empty.description, VIEW_LIMITS.subtitle) : undefined }] : []);
      return { ...panel, scope, rows: baseRows.slice(0, VIEW_LIMITS.rows) };
    }
    if (view === "quota") return quotaDetail(params);
    if (view === "skill") {
      const name = str(params.name);
      const result = await readSkill(name);
      if (result.code) return { title: cutText(name || "Skill", VIEW_LIMITS.title), badges: [{ text: str(result.code), tone: "danger" }], fields: [{ label: "错误", value: describeFailure(result) }], actions: [{ id: "back", label: "返回资源库", icon: "list", open: { view: "dashboard" } }] };
      return { title: cutText(name, VIEW_LIMITS.title), subtitle: "只读显示，未执行其中任何指令", icon: "file", body: cutText(result.content, VIEW_LIMITS.body), actions: [{ id: "back", label: "返回资源库", icon: "list", open: { view: "dashboard" } }] };
    }
    if (view === "resource-detail") return resourceDetail(params);
    if (view === "memory-detail") return memoryDetail(params);
    return { rows: [], empty: { title: "未知视图", description: cutText(view, VIEW_LIMITS.emptyDescription) } };
  }
  /** @param {string} view @param {string} action @returns {Promise<Result>} */
  async function viewAction(view, action) {
    const panel = view === "dashboard" || view === "status";
    if (panel && action === "toggle-currency") {
      currencyMode = currencyMode === "cny" ? "usd" : "cny";
      return {};
    }
    if (panel && activeModule === "quotas" && action === "toggle-quota-mode") {
      quotaDisplayMode = quotaDisplayMode === "used" ? "remaining" : "used";
      return {};
    }
    if (panel && activeModule === "memory" && (action === "memory-prev" || action === "memory-next")) {
      const result = await recentMemory({ limit: 100 });
      if (result.code) return {};
      const lastPage = Math.max(0, Math.ceil(result.entries.length / MEMORY_PAGE_SIZE) - 1);
      memoryPage = Math.max(0, Math.min(lastPage, memoryPage + (action === "memory-next" ? 1 : -1)));
      return {};
    }
    if (panel && action.startsWith("module-")) {
      const target = action.slice("module-".length);
      if (MODULES.some((item) => item.id === target)) {
        activeModule = target;
        if (target === "memory") memoryPage = 0;
      }
      return { notice: "" };
    }
    if (action !== "refresh") return { notice: "已完成" };
    if (panel) {
      if (activeModule === "quotas") { await listQuotas({ fresh: true }); return { notice: "额度已刷新" }; }
      if (activeModule === "models") { await listModels(); return { notice: "模型目录已刷新" }; }
      if (activeModule === "library") { await listResources({ fresh: true }); return { notice: "资源库已刷新" }; }
      if (activeModule === "memory") { memoryPage = 0; await recentMemory({ limit: 100 }); return { notice: "记忆已刷新" }; }
      if (activeModule === "usage") { await getUsage({ fresh: true }); return { notice: "用量已刷新" }; }
    }
    if (view === "quota") { await listQuotas({ fresh: true }); return { notice: "额度已刷新" }; }
    if (view === "skill" || view === "resource-detail") { await listResources({ fresh: true }); return { notice: "资源库已刷新" }; }
    return { notice: "已完成" };
  }
  return {
    loadCredentials: async () => { const off = disabled(); if (off) return off; const value = await credential(); return value.code ? value : { version: 1, ok: true }; },
    buildRequest, request, fetchJson, parseResponse, listModels, invokeModel, listResources, readSkill, queryMemory, writeMemory, mcpTools, mcpToolCall,
    listQuotas, getUsage, recentMemory, groupQuotas, viewData, viewAction,
    getCapabilities: async () => ({ version: 1, tools: tools.map(name => ({ name, exposedName: `magpie-gateway__${name}` })) }),
    /** @param {Input} [input] */
    getStatus: async (input = {}) => input.models ? { version: 1, initialized, enabled, ...input } : ({ version: 1, initialized, enabled, ...states }),
    inspectState: async () => ({ version: 1, enabled, initialized, modelCount: models.size, cacheKeys: [...cache.keys()] }),
    close: async () => { enabled = false; for (const c of controllers) c.abort(); models.clear(); cache.clear(); return { ok: true }; },
    enable: async () => { enabled = true; initialized = false; return { ok: true }; }, invokeTool
  };
}
/** The hub's get_skill prefixes a note about the skill's folder before the SKILL.md itself.
 * @param {string} text @returns {string} */
function stripSkillPreamble(text) {
  if (!text.startsWith("The skill ")) return text;
  const cut = text.indexOf("\n\n");
  return cut >= 0 ? text.slice(cut + 2) : text;
}
/** Read-only adapters over the gateway-key APIs Magpie documents for remote agents.
 * @param {ReturnType<typeof createPluginApi>} api
 * @returns {{ library: Input, memory: Input }} */
function createGatewayAdapters(api) {
  return {
    library: {
      confirmed: true,
      documentation: "Magpie gateway key APIs: GET /v1/magpie/admin/library/skills, GET /v1/magpie/admin/library/instructions, POST /mcp/magpie/hub (tools/list, get_skill)",
      /** @returns {Promise<Result>} */
      list: async () => {
        const [skills, instructions, tools] = await Promise.all([
          api.fetchJson({ path: "/v1/magpie/admin/library/skills", timeoutMs: 10000 }),
          api.fetchJson({ path: "/v1/magpie/admin/library/instructions", timeoutMs: 10000 }),
          api.mcpTools()
        ]);
        if (skills.code) return skills;
        if (instructions.code) return instructions;
        /** @type {Result[]} */ const resources = [];
        const add = (/** @type {string} */ type, /** @type {unknown} */ name, /** @type {Input} */ extra = {}) => { if (typeof name === "string" && name.trim()) resources.push({ type, name, ...extra }); };
        for (const skill of Array.isArray(skills.skills) ? skills.skills : []) add("skill", skill.name, { description: typeof skill.description === "string" ? skill.description : "", version: skill.check && skill.check.commit ? String(skill.check.commit).slice(0, 12) : "" });
        const sets = object(instructions.instructions) && Array.isArray(instructions.instructions.sets) ? instructions.instructions.sets : [];
        for (const set of sets) add("instruction", set.name || set.id, { description: "instruction set" });
        if (!tools.code && object(tools.tools)) {
          for (const server of Object.keys(tools.tools).sort()) add("mcp", server, { toolCount: Array.isArray(tools.tools[server]) ? tools.tools[server].length : 0 });
        }
        return { resources };
      },
      /** @param {Input} input @returns {Promise<Result>} */
      readSkill: async (input) => {
        const name = String(input && input.name || "");
        const result = await api.mcpToolCall("/mcp/magpie/hub", "get_skill", { name });
        if (result.code) return result;
        const content = stripSkillPreamble(result.text);
        if (!content.trim()) return fail("SKILL_INVALID", "Skill has no readable SKILL.md");
        return { files: [{ path: "SKILL.md", content }] };
      }
    },
    memory: {
      confirmed: true,
      documentation: "Magpie gateway key API: POST /mcp/magpie/memory (read-only memory_search)",
      /** @param {Input} input @returns {Promise<Result>} */
      query: async (input) => {
        const wanted = Math.max(1, Number(input && input.limit) || 10);
        const result = await api.mcpToolCall("/mcp/magpie/memory", "memory_search", { query: String(input && input.query || ""), limit: Math.min(50, wanted) });
        if (result.code) return result;
        const entries = parseMemorySearch(result.text);
        if (input && input.recent === true) entries.sort((a, b) => String(b.updated || "").localeCompare(String(a.updated || "")));
        const sliced = entries.slice(0, wanted);
        return { entries: sliced, query: input && input.query, total: sliced.length };
      }
    }
  };
}
exports.createPluginApi = createPluginApi;
exports.createGatewayAdapters = createGatewayAdapters;
exports.originOf = originOf;
exports.statusError = statusError;
exports.VIEW_LIMITS = VIEW_LIMITS;
exports.VIEW_ICONS = VIEW_ICONS;
exports.VIEW_ID_PATTERN = VIEW_ID_PATTERN;
exports.ACTION_ID_PATTERN = ACTION_ID_PATTERN;
/** Checks what a plugin answers with, against the kind of view Kettu declared for it.
 * Returns null when it fits, else the reason it does not. Mirrors Kettu's own checks.
 * @param {string} kind @param {unknown} value @param {string[]} views @returns {string|null} */
function validateView(kind, value, views) {
  const L = VIEW_LIMITS;
  if (!object(value)) return "The answer must be an object";
  const viewSet = new Set(views);
  /** @param {unknown} list @param {number} max @param {string} path */
  const arr = (list, max, path) => { if (list === undefined || list === null) return []; if (!Array.isArray(list)) return null; return list.length > max ? null : list; };
  const opt = (/** @type {unknown} */ v, /** @type {number} */ max) => (v === undefined || v === null ? undefined : typeof v === "string" ? v.slice(0, max) : null);
  const req = (/** @type {unknown} */ v, /** @type {number} */ max) => { const t = opt(v, max); return typeof t !== "string" || t.trim() === "" ? null : t; };
  const flag = (/** @type {unknown} */ v) => (v === undefined || v === null ? undefined : typeof v === "boolean" ? v : null);
  /** @param {unknown} list @param {number} max @param {string} path */
  const badges = (list, max, path) => {
    const items = arr(list, max, path); if (!items) return null;
    return items.map((/** @type {unknown} */ item) => { if (!object(item) || req(item.text, L.badgeText) === null) return null; if (item.tone !== undefined && !["neutral", "info", "success", "warning", "danger"].includes(String(item.tone))) return null; return item; }).every(Boolean) ? items : null;
  };
  /** @param {unknown} list @param {number} max */
  const actions = (list, max) => {
    const items = arr(list, max, "actions"); if (!items) return null;
    const ids = new Set();
    let primary = 0;
    for (const item of items) {
      if (!object(item) || typeof item.id !== "string" || !ACTION_ID_PATTERN.test(item.id) || req(item.label, L.actionLabel) === null) return null;
      if (ids.has(item.id)) return null;
      ids.add(item.id);
      for (const key of ["description", "confirm"]) if (opt(item[key], key === "confirm" ? L.confirm : L.actionDescription) === null) return null;
      for (const key of ["primary", "destructive", "disabled"]) if (flag(item[key]) === null) return null;
      if (item.primary === true) primary += 1;
      if (item.icon !== undefined && !VIEW_ICONS.includes(String(item.icon))) return null;
      if (item.open !== undefined && item.open !== null) {
        if (!object(item.open) || typeof item.open.view !== "string" || !VIEW_ID_PATTERN.test(item.open.view) || !viewSet.has(item.open.view)) return null;
        const params = item.open.params;
        if (params !== undefined && params !== null) {
          if (!object(params) || Object.keys(params).length > L.params) return null;
          for (const key of Object.keys(params)) if (!/^[a-z][A-Za-z0-9_]{0,31}$/.test(key) || typeof params[key] !== "string") return null;
        }
      }
    }
    return primary > 1 ? null : items;
  };
  /** @param {unknown} list @param {string} path */
  const rows = (list, path) => {
    const items = arr(list, L.rows, path); if (!items) return null;
    const ids = new Set();
    for (const item of items) {
      if (!object(item) || typeof item.id !== "string" || item.id === "" || item.id.length > L.rowId) return null;
      if (ids.has(item.id)) return null;
      ids.add(item.id);
      if (req(item.title, L.title) === null) return null;
      for (const key of ["subtitle", "end"]) if (opt(item[key], key === "end" ? L.end : L.subtitle) === null) return null;
      if (flag(item.mono) === null) return null;
      if (item.icon !== undefined && !VIEW_ICONS.includes(String(item.icon))) return null;
      if (badges(item.badges, L.badges, "badges") === null) return null;
      if (actions(item.actions, L.rowActions) === null) return null;
    }
    return items;
  };
  const commonActions = actions(value.actions, L.actions);
  if (commonActions === null) return "actions do not fit";
  if (value.scope !== undefined && value.scope !== null) {
    const scope = arr(value.scope, L.scope, "scope");
    if (!scope || scope.some((/** @type {unknown} */ item) => typeof item !== "string")) return "scope does not fit";
  }
  if (kind === "list") {
    if (rows(value.rows, "rows") === null) return "rows do not fit";
    if (value.empty !== undefined && value.empty !== null && (!object(value.empty) || req(value.empty.title, L.emptyTitle) === null || opt(value.empty.description, L.emptyDescription) === null)) return "empty does not fit";
    return null;
  }
  if (kind === "detail") {
    for (const key of ["title", "subtitle"]) if (opt(value[key], key === "title" ? L.title : L.subtitle) === null) return `${key} does not fit`;
    if (value.icon !== undefined && !VIEW_ICONS.includes(String(value.icon))) return "icon does not fit";
    if (badges(value.badges, L.badges, "badges") === null) return "badges do not fit";
    if (opt(value.body, L.body) === null) return "body does not fit";
    if (value.fields !== undefined && value.fields !== null) {
      const fields = arr(value.fields, L.fields, "fields");
      if (!fields) return "fields do not fit";
      for (const field of fields) if (!object(field) || req(field.label, L.fieldLabel) === null || opt(field.value, L.fieldValue) === null || flag(field.mono) === null) return "fields do not fit";
    }
    return null;
  }
  if (kind === "actions") {
    if (commonActions.length === 0) return "actions must have an action";
    return opt(value.text, L.text) === null ? "text does not fit" : null;
  }
  if (kind === "form") {
    const fields = arr(value.fields, L.formFields, "fields");
    if (!fields || fields.length === 0) return "fields do not fit";
    const keys = new Set();
    for (const field of fields) {
      if (!object(field) || typeof field.key !== "string" || !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(field.key) || keys.has(field.key)) return "fields do not fit";
      keys.add(field.key);
      if (req(field.label, L.formLabel) === null || opt(field.description, L.formDescription) === null) return "fields do not fit";
      if (field.type === "switch") { if (flag(field.value) === null) return "fields do not fit"; continue; }
      if (field.type === "choice") {
        const options = arr(field.options, L.options, "options");
        if (!options || options.length === 0) return "fields do not fit";
        for (const option of options) if (!object(option) || req(option.value, L.optionValue) === null || req(option.label, L.formLabel) === null) return "fields do not fit";
        continue;
      }
      if (field.type === "text") { if (opt(field.value, L.textValue) === null || opt(field.placeholder, L.placeholder) === null || flag(field.required) === null) return "fields do not fit"; continue; }
      return "fields do not fit";
    }
    if (!object(value.submit) || typeof value.submit.id !== "string" || !ACTION_ID_PATTERN.test(value.submit.id) || req(value.submit.label, L.actionLabel) === null) return "submit does not fit";
    if (value.submit.open !== undefined && value.submit.open !== null) return "submit cannot open a view";
    if (commonActions.some((/** @type {Result} */ item) => item.id === value.submit.id)) return "actions have the id of submit";
    return null;
  }
  return "unknown view kind";
}
/** Checks what a script answers to an action: null when it fits, else the reason.
 * @param {unknown} value @param {string[]} views @returns {string|null} */
function validateActionResult(value, views) {
  if (value === undefined || value === null) return null;
  if (!object(value)) return "The answer must be an object";
  const error = value.error;
  if (error !== undefined && error !== null) { if (typeof error !== "string") return "error must be text"; if (error.trim() !== "") return null; }
  if (value.notice !== undefined && value.notice !== null && typeof value.notice !== "string") return "notice must be text";
  if (value.open !== undefined && value.open !== null) {
    if (!object(value.open) || typeof value.open.view !== "string" || !VIEW_ID_PATTERN.test(value.open.view) || !new Set(views).has(value.open.view)) return "open.view is not a view of this plugin";
    const params = value.open.params;
    if (params !== undefined && params !== null) {
      if (!object(params) || Object.keys(params).length > VIEW_LIMITS.params) return "open.params do not fit";
      for (const key of Object.keys(params)) if (!/^[a-z][A-Za-z0-9_]{0,31}$/.test(key) || typeof params[key] !== "string") return "open.params do not fit";
    }
  }
  return null;
}
exports.validateView = validateView;
exports.validateActionResult = validateActionResult;
// The following is the only Kettu binding. No Node/browser-only globals run here.
if (typeof kettu !== "undefined") {
  /** @type {ReturnType<typeof createPluginApi>|undefined} */ let api;
  const allViews = ["dashboard", "quota", "skill", "resource-detail", "memory-detail", "status"];
  /** @type {Record<string, string>} */ const viewKinds = { dashboard: "list", quota: "list", skill: "detail", "resource-detail": "detail", "memory-detail": "detail", status: "list" };
  /** An answer of the right shape that says why a view could not be read.
   * @param {string} kind @param {string} message @returns {Result} */
  function failedView(kind, message) {
    const line = cutText(message, VIEW_LIMITS.subtitle);
    if (kind === "detail") return { title: "读取失败", badges: [{ text: "ERROR", tone: "danger" }], fields: [{ label: "错误", value: line }] };
    if (kind === "actions") return { text: line, actions: [{ id: "dashboard", label: "打开额度面板", icon: "chart", open: { view: "dashboard" } }] };
    return { rows: [{ id: "problem", title: "读取失败", subtitle: line, badges: [{ text: "ERROR", tone: "danger" }] }] };
  }
  /** @returns {Promise<ReturnType<typeof createPluginApi>>} */
  async function runtime() {
    if (!api) {
      const configured = await kettu.call("settings.get", "origin");
      const host = {
        credentials: { read: async () => {
          /** @param {string} key */
          const secret = async (key) => { try { const value = await kettu.call("settings.secret", key); return typeof value === "string" ? value : ""; } catch { return ""; } };
          const token = (await secret("credential")).trim();
          if (!token) throw new Error("unconfigured");
          try {
            const value = JSON.parse(token);
            if (object(value)) {
              const authorization = typeof value.authorization === "string" ? value.authorization : typeof value.gatewayKey === "string" ? value.gatewayKey : "";
              return { authorization: /^Bearer\s+/i.test(authorization) ? authorization : authorization ? "Bearer " + authorization : "" };
            }
          } catch {}
          return { authorization: /^Bearer\s+/i.test(token) ? token : "Bearer " + token };
        } },
        network: { request: async (/** @type {Input} */ req) => kettu.call("network.fetch", req.url, { method: req.method, headers: req.headers, body: req.body, timeoutMs: Math.min(Math.max(Number(req.timeoutMs) || 20000, 1000), 60000) }) },
        fx: { rate: async () => {
          try {
            const response = await kettu.call("network.fetch", FX_URL, { method: "GET", headers: { Accept: "application/json" }, timeoutMs: 8000 });
            if (!response || response.status !== 200) return null;
            const data = JSON.parse(response.body);
            const value = data && data.rates ? data.rates.CNY : null;
            return typeof value === "number" ? value : null;
          } catch { return null; }
        } }
      };
      api = createPluginApi({ defaultOrigin: configured, host });
      Object.assign(host, createGatewayAdapters(api));
    }
    return api;
  }
  exports.list_models = async () => (await runtime()).listModels();
  /** @param {Input} input */
  exports.invoke_model = async input => (await runtime()).invokeModel({ modelId: input && input.model, prompt: input && input.prompt });
  exports.list_resources = async () => (await runtime()).listResources();
  /** @param {Input} input */
  exports.read_skill = async input => (await runtime()).readSkill(input && input.name);
  /** @param {Input} input */
  exports.query_memory = async input => (await runtime()).queryMemory(input);
  exports.list_quotas = async () => (await runtime()).listQuotas();
  exports.get_usage = async () => (await runtime()).getUsage();
  kettu.on("view.data", async (/** @type {Input} */ request) => {
    const view = request && typeof request.view === "string" ? request.view : "";
    if (!allViews.includes(view)) return undefined;
    try {
      const data = await (await runtime()).viewData(view, object(request && request.params) ? request.params : {});
      if (view === "status") kettu.call("status.set", null).catch(() => {});
      return data;
    } catch (error) { return failedView(viewKinds[view] || "list", String(error)); }
  });
  kettu.on("view.action", async (/** @type {Input} */ request) => {
    const view = request && typeof request.view === "string" ? request.view : "";
    const action = request && typeof request.action === "string" ? request.action : "";
    if (!allViews.includes(view)) return undefined;
    try { return await (await runtime()).viewAction(view, action); }
    catch (error) { return { error: cutText(String(error), VIEW_LIMITS.error) }; }
  });
  kettu.on("settings.changed", async () => { if (api) await api.close(); api = undefined; });
}
