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
// iOS draws only the first two list actions and Android's plugin page draws none, so every module
// starts with a row that unfolds its own controls in place. See moduleRows.
const MODULES = [
  { id: "quotas", label: "额度", icon: "chart", about: "供应商额度、余额与倒计时" },
  { id: "usage", label: "用量", icon: "clock", about: "今日调用、花费、积分与 Token" },
  { id: "models", label: "模型", icon: "code", about: "网关模型目录与能力标签" },
  { id: "skill", label: "Skill", icon: "file", about: "按来源查看 Library Skill" },
  { id: "mcp", label: "MCP", icon: "tool", about: "MCP 服务、工具与今日调用" },
  { id: "memory", label: "记忆", icon: "database", about: "Magpie 里的记忆与标签" }
];
// Provider logos are intentionally not replaced by unrelated native glyphs.
// Magpie exposes its configured artwork, but Kettu's list row icon accepts only VIEW_ICONS.
const VIEW_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const ACTION_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
/** How long a gateway reading is reused before the plugin asks again. */
const CACHE_MS = 60000;
const PAGE_SIZE = 10;
const FX_FALLBACK = 7.2;
const FX_TTL_MS = 12 * 60 * 60 * 1000;
const FX_RETRY_MS = 10 * 60 * 1000;
const FX_URL = "https://open.er-api.com/v6/latest/USD";
/** Reserved Magpie memory tags mapping Kettu's project and Bot layers onto shared memory. */
const MEMORY_PROJECT_PREFIX = "kettu-project-";
const MEMORY_BOT_PREFIX = "kettu-bot-";
const MEMORY_MAX_TEXT = 2000;
const MEMORY_ENTRY_ID = /^[A-Za-z0-9._:/-]{1,128}$/;
/** @type {Record<string, string>} */
const MEMORY_KIND_LABELS = { profile: "用户画像", preference: "偏好", rule: "规则", reference: "参考", fact: "事实", procedure: "流程", episode: "决定" };
/** Deterministic 32-bit FNV-1a hash as 8 hex chars. @param {string} value */
function shortHash(value) {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h >>> 0).toString(16).padStart(8, "0");
}
/** A reserved Magpie tag (lower case, at most 40 chars) for a Kettu layer key. @param {string} prefix @param {unknown} value */
function reservedMemoryTag(prefix, value) {
  const lower = str(value).trim().toLowerCase();
  const clean = lower.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-");
  const plain = prefix + (clean || "x");
  if (clean.length > 0 && clean === lower && plain.length <= 40) return plain;
  const room = Math.max(1, 40 - prefix.length - 9);
  return prefix + (clean || "x").slice(0, room).replace(/-+$/g, "") + "-" + shortHash(lower || "x");
}
/** @param {unknown} tag */
function isReservedMemoryTag(tag) { const t = str(tag); return t.startsWith(MEMORY_PROJECT_PREFIX) || t.startsWith(MEMORY_BOT_PREFIX); }
/** Chinese name of a Magpie memory kind for the panel; unknown kinds fall back to a neutral label.
 * @param {unknown} kind @returns {string} */
function memoryKindLabel(kind) { return MEMORY_KIND_LABELS[str(kind).toLowerCase()] || "记忆"; }
/** The Kettu layer a Magpie memory belongs to, read from its reserved tags.
 * @param {unknown} tags @returns {string} */
function memoryLayerLabel(tags) {
  const list = (Array.isArray(tags) ? tags : []).map(str);
  const project = list.some((tag) => tag.startsWith(MEMORY_PROJECT_PREFIX));
  const bot = list.some((tag) => tag.startsWith(MEMORY_BOT_PREFIX));
  if (project && bot) return "项目 + Bot";
  if (project) return "项目";
  if (bot) return "Bot";
  return "全局";
}
/** Magpie tags the user set, leaving out the reserved layer tags that the layer badge already shows.
 * @param {unknown} tags @returns {string[]} */
function memoryUserTags(tags) {
  /** @type {string[]} */ const out = [];
  for (const raw of Array.isArray(tags) ? tags : []) {
    const tag = str(raw);
    if (tag && !isReservedMemoryTag(tag) && !out.includes(tag)) out.push(tag);
  }
  return out;
}
/** Magpie's text sameness for merge: case, spacing and trailing sentence marks ignored. @param {unknown} value */
function memoryNorm(value) {
  return str(value).toLowerCase().trim().replace(/\s+/g, " ").replace(/[.。!！ ]+$/, "");
}
/** The resource (repository/source) a Skill belongs to, as shown in the Skill module.
 * Uses the gateway's `repo` first and falls back to the first two segments of a URL source;
 * local paths are not shown. The key stays within a view parameter's 200 characters.
 * @param {Input} skill @returns {string} */
function skillSourceKey(skill) {
  let label = str(skill.repo).trim();
  if (!label) {
    const fromUrl = /^https?:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)/i.exec(str(skill.source).trim());
    label = fromUrl ? `${fromUrl[1].toLowerCase()}/${fromUrl[2]}/${fromUrl[3].replace(/\.git$/i, "")}` : "";
  }
  if (!label) return "其他来源";
  return label.length <= 180 ? label : `${label.slice(0, 160)}-${shortHash(label)}`;
}
/** @param {string} source @returns {string} */
function skillSourceRowId(source) {
  const safe = source.length <= 100 ? source : `${source.slice(0, 90)}-${shortHash(source)}`;
  return cutText(`skill-source:${safe}`, VIEW_LIMITS.rowId);
}
/** Whether any of the given texts contains the find query (case-insensitive).
 * @param {string} query @param {...unknown} parts @returns {boolean} */
function textMatches(query, ...parts) {
  if (!query) return true;
  const needle = query.toLowerCase();
  return parts.some((part) => str(part).toLowerCase().includes(needle));
}
/** Whether a Skill matches the Skill find text (name, description or source).
 * @param {Input} skill @param {string} query @returns {boolean} */
function skillMatches(skill, query) {
  return textMatches(query, skill.name, skill.description, skillSourceKey(skill));
}
/** Standalone ASCII tokens in a message, lower-cased; used to find Library skill names.
 * @param {unknown} text @returns {Set<string>} */
function asciiTokens(text) {
  /** @type {Set<string>} */ const out = new Set();
  const source = str(text);
  const re = /[A-Za-z0-9][A-Za-z0-9._-]*/g;
  let match;
  while ((match = re.exec(source)) !== null) out.add(match[0].toLowerCase());
  return out;
}
/** Skill names from an explicit phrase around Magpie. The "技能" word is optional now:
 * "用/使用/调用/走/借助/通过 Magpie [的] [技能] <name> [技能]" and names joined by
 * 和/与/及/、/,/，/// all work. A message without Magpie never returns names.
 * @param {unknown} text @returns {string[]} */
function skillNamesFromPrompt(text) {
  const source = str(text);
  if (!/magpie/i.test(source)) return [];
  const trigger = /(?:使用|用|调用|走|借助|通过)\s*(?:Magpie|magpie)\s*的?\s*(?:技能\s*)?([\s\S]*)$/i.exec(source);
  if (!trigger) {
    const alt = /(?:使用|用|调用|走|借助|通过)\s*(?:Magpie|magpie)\s*的?\s*[「『"'“`*]?([A-Za-z0-9][A-Za-z0-9._-]*)[」』"'”`*]?(?:\s*技能)?/i.exec(source);
    return alt && alt[1].length <= 100 ? [alt[1]] : [];
  }
  const rest = trigger[1].trim();
  const first = /^[「『"'“`*]?([A-Za-z0-9][A-Za-z0-9._-]*)[」』"'”`*]?/.exec(rest);
  if (!first || first[1].length > 100) return [];
  /** @type {string[]} */ const names = [first[1]];
  let tail = rest.slice(first[0].length);
  for (let i = 0; i < 4; i++) {
    const more = /^\s*(?:和|与|及|、|,|，|\/)\s*[「『"'“`*]?([A-Za-z0-9][A-Za-z0-9._-]*)[」』"'”`*]?/.exec(tail);
    if (!more || more[1].length > 100) break;
    if (!names.some((name) => name.toLowerCase() === more[1].toLowerCase())) names.push(more[1]);
    tail = tail.slice(more[0].length);
  }
  return names;
}
/** The `open` of an action that goes to a view: its parameters, empty ones left out.
 * @param {string} view @param {Input} pairs @returns {Result} */
function openView(view, pairs) {
  /** @type {Result} */ const params = {};
  for (const key of Object.keys(pairs)) {
    const value = str(pairs[key]).trim();
    if (value) params[key] = cutText(value, VIEW_LIMITS.paramValue);
  }
  return Object.keys(params).length ? { view, params } : { view };
}
/** The panel view a find form or a detail returns to: the plugin page when it was opened there.
 * @param {Input} params @returns {string} */
function panelView(params) { return str(params && params.from) === "status" ? "status" : "dashboard"; }
/** The fixed first row of a findable list: opens that list's find form with the current keyword.
 * @param {string} id @param {string} label @param {string} hint @param {string} query @param {Result} open @returns {Result} */
function findRow(id, label, hint, query, open) {
  const title = `查找${/^[A-Za-z]/.test(label) ? " " : ""}${label}`;
  return {
    id,
    title: cutText(query ? `${title}：${query}` : title, VIEW_LIMITS.title),
    subtitle: cutText(query ? "点这一行修改关键词；留空提交即可清除" : hint, VIEW_LIMITS.subtitle),
    icon: "search",
    mono: false,
    actions: [{ id: `${id}-open`, label: "查找", icon: "search", open }]
  };
}
/** A plain row without actions: a note where a list has nothing else to show, or a find that matched nothing.
 * @param {string} id @param {string} title @param {string} subtitle @param {string} [kind] @returns {Result} */
function noteRow(id, title, subtitle, kind = "note") {
  return { id: `${id}-${kind}`, title: cutText(title, VIEW_LIMITS.title), subtitle: cutText(subtitle, VIEW_LIMITS.subtitle), mono: false };
}
/** A Skill row in a source's skill list; clicking the row reads the Skill and keeps where it came from.
 * @param {Input} resource @param {string} source @param {string} query @param {string} from @returns {Result} */
function skillRow(resource, source, query, from) {
  const description = str(resource.description).trim();
  return {
    id: cutText(`skill:${str(resource.name)}`, VIEW_LIMITS.rowId),
    title: cutText(str(resource.name), VIEW_LIMITS.title),
    subtitle: cutText(description || "未提供介绍", VIEW_LIMITS.subtitle),
    mono: false,
    end: resource.version ? cutText(String(resource.version), VIEW_LIMITS.end) : undefined,
    actions: [{ id: "open", label: "读取", icon: "file", open: openView("skill", { name: resource.name, source, skillQuery: query, from }) }]
  };
}
/** @param {string} value */
function utf8Length(value) {
  let n = 0;
  for (const ch of value) { const c = /** @type {number} */ (ch.codePointAt(0)); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
  return n;
}
/** One memory as Magpie's `memory_search` / `memory_save` text prints it. @param {string[]} lines @returns {Result|null} */
function parseMemoryBlock(lines) {
  const m = /^\[([A-Za-z0-9._:/-]{1,128})\] ([a-z]+), (.*)$/.exec(lines[0] || "");
  if (!m) return null;
  const rest = m[3];
  const stamp = /, (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})): /.exec(rest);
  if (!stamp) return null;
  const parts = rest.slice(0, stamp.index).split(", ");
  const where = parts.shift() || "";
  let pinned = false;
  /** @type {string[]} */ const tags = [];
  for (const part of parts) {
    if (part === "pinned") pinned = true;
    // Magpie prints `, #` before each tag (`strings.Join(tags, " #")`); tags
    // never hold spaces, so splitting on ` #` keeps a stored leading `#`.
    else if (part.startsWith("#")) for (const tag of part.slice(1).split(" #")) { if (tag) tags.push(tag); }
  }
  let body = rest.slice(stamp.index + stamp[0].length);
  if (lines.length > 1) body += "\n" + lines.slice(1).join("\n");
  body = body.replace(/\s+$/, "");
  // Magpie appends ` (why: <why>)` at the end of the text's last line; why itself
  // has no newline. The first marker on that line is the separator, so a why
  // that contains the marker still round-trips. A text whose own last line ends
  // in a literal ` (why: …)` is indistinguishable, as Magpie's line has no escaping.
  let why = "";
  const lastBreak = body.lastIndexOf("\n");
  const lastLine = body.slice(lastBreak + 1);
  const whyAt = lastLine.indexOf(" (why: ");
  if (whyAt >= 0 && lastLine.endsWith(")")) {
    why = lastLine.slice(whyAt + 7, -1);
    body = (lastBreak >= 0 ? body.slice(0, lastBreak + 1) : "") + lastLine.slice(0, whyAt);
  }
  const time = Date.parse(stamp[1]);
  return { id: m[1], kind: m[2], where, tags, pinned, text: body, why, updatedAt: Number.isFinite(time) && time >= 0 ? time : 0 };
}
/** Memories in Magpie's printed answer, in order. @param {unknown} text @returns {Result[]} */
function parseMemoryLines(text) {
  const source = str(text).replace(/\r\n/g, "\n");
  /** @type {Result[]} */ const out = [];
  /** @type {string[]|null} */ let block = null;
  const flush = () => { if (block && block.length) { const parsed = parseMemoryBlock(block); if (parsed) out.push(parsed); } block = null; };
  for (const line of source.split("\n")) {
    if (/^\[[A-Za-z0-9._:/-]{1,128}\] [a-z]+, /.test(line)) { flush(); block = [line]; continue; }
    if (!block) continue;
    if (line === "" || line.startsWith("  ")) { block.push(line.startsWith("  ") ? line.slice(2) : ""); continue; }
    flush();
  }
  flush();
  return out;
}
/** @param {unknown} value @returns {string} */
function str(value) { return typeof value === "string" ? value : ""; }
/** @param {unknown} value @returns {number|null} */
function num(value) { return typeof value === "number" && Number.isFinite(value) ? value : null; }
/** @param {string} value @param {number} max */
function cutText(value, max) { return value.length > max ? value.slice(0, max) : value; }
/** @param {number} value */
function fmtInt(value) {
  const rounded = Math.round(value);
  const digits = String(Math.abs(rounded));
  let out = "";
  for (let i = 0; i < digits.length; i += 1) { if (i > 0 && (digits.length - i) % 3 === 0) out += ","; out += digits[i]; }
  return (rounded < 0 ? "-" : "") + out;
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
/** How long until a reset, as a phrase: 距 31分, 距 5天5小时, or 已到点 once it has passed. A reading
 * kept from before a reset is still shown, so the passed case is named rather than shown as 0.
 * @param {unknown} iso @returns {string} */
function resetDistance(iso) {
  if (typeof iso !== "string" || !iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.max(0, Math.ceil((date.getTime() - Date.now()) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `距 ${days}天${hours ? hours + "小时" : ""}`;
  if (hours > 0) return `距 ${hours}小时${rest ? rest + "分" : ""}`;
  return minutes > 0 ? `距 ${minutes}分` : "已到点";
}
/** Text shortened to a native badge's comfortable width, with an ellipsis when cut.
 * @param {string} value @param {number} max @returns {string} */
function clip(value, max) { return value.length > max ? value.slice(0, Math.max(1, max - 1)) + "…" : value; }
/** Rough width of a label on a phone row, in points: CJK glyphs are about twice a Latin one.
 * @param {string} value @returns {number} */
function textWidth(value) {
  let width = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0) || 0;
    width += code >= 0x2e80 ? 12 : code === 32 ? 3.5 : code >= 65 && code <= 90 ? 8 : code >= 48 && code <= 57 ? 7 : 6.5;
  }
  return width;
}
/** The text width a phone row leaves for its badges. Measured on a 360pt-wide screen, narrower than
 * any current iPhone in points (375pt is the narrowest), so it is a safety margin rather than a
 * pixel limit: a row is 328pt wide, and its 22pt icon, two 12pt gaps and the 8pt spacer leave 274pt
 * for the text. */
const PHONE_TEXT_WIDTH = 274;
/** A finished row trimmed to a phone. iOS lays a row's badges out on one line that cannot scroll,
 * so a badge past the row's width would push the row's right side off-screen. Nothing is lost: the
 * trailing badges that do not fit move into the subtitle on line `at` (the first by default, because
 * a phone shows two subtitle lines), and the right-hand text, when it no longer fits beside the
 * kept badges, moves to the subtitle's last line. Rows are built to fit, so this only moves what
 * an unusually long name or tag adds.
 * @param {Result} row @param {number} [at] @returns {Result} */
function phoneRow(row, at = 0) {
  const badges = Array.isArray(row.badges) ? row.badges : [];
  if (!badges.length) return row;
  const end = str(row.end);
  const primary = Array.isArray(row.actions) ? row.actions[0] : null;
  // A row that opens something pays 26pt more for its chevron; right-hand text costs 12pt beside
  // it plus its own width.
  const column = PHONE_TEXT_WIDTH - (primary && primary.open ? 26 : 0);
  const width = (/** @type {Result} */ badge, /** @type {number} */ gap) => textWidth(str(badge.text)) + 16 + (gap ? 6 : 0);
  const total = badges.reduce((sum, badge, index) => sum + width(badge, index), 0);
  const endCost = end ? textWidth(end) + 12 : 0;
  if (total + endCost <= column) return row;
  if (total <= column) return { ...row, end: undefined, subtitle: withLine(row.subtitle, -1, [end]) };
  /** @type {Result[]} */ const kept = [];
  /** @type {string[]} */ const moved = [];
  let used = 0;
  for (const badge of badges) {
    const need = width(badge, kept.length);
    if (used + need > column) { moved.push(str(badge.text)); continue; }
    used += need;
    kept.push(badge);
  }
  let subtitle = withLine(row.subtitle, at, moved);
  if (end) subtitle = withLine(subtitle, -1, [end]);
  /** @type {Result} */ const out = { ...row, badges: kept.length ? kept : undefined, subtitle };
  if (end) delete out.end;
  return out;
}
/** A subtitle with `text` added as its line `at`: the first line when `at` is 0, the last when it
 * is negative, and after the last line when `at` is past the end. The added line is kept whole;
 * the end of the subtitle's own text is trimmed so both fit the subtitle limit.
 * @param {unknown} subtitle @param {number} at @param {string[]} text @returns {string} */
function withLine(subtitle, at, text) {
  const added = cutText(text.join(" · "), VIEW_LIMITS.subtitle);
  const lines = subtitle ? str(subtitle).split("\n") : [];
  if (!added) return cutText(lines.join("\n"), VIEW_LIMITS.subtitle);
  const idx = at < 0 ? lines.length : Math.min(at, lines.length);
  const rest = lines.join("\n").replace(/\n+$/, "");
  const room = Math.max(0, VIEW_LIMITS.subtitle - added.length - (rest ? 1 : 0));
  const trimmed = rest.length > room ? rest.slice(0, room).replace(/\n+$/, "") : rest;
  const kept = trimmed ? trimmed.split("\n") : [];
  kept.splice(Math.min(idx, kept.length), 0, added);
  return kept.join("\n");
}
/** A token count in a few characters: 1,048,576 → 1M, 128,000 → 128K, 32,768 → 32.8K.
 * @param {number} value @returns {string} */
function fmtTokens(value) {
  if (!Number.isFinite(value)) return "—";
  const size = Math.abs(value);
  const short = (/** @type {number} */ scaled, /** @type {string} */ unit) => String(Number(scaled.toFixed(size >= 1e5 ? 0 : 1))) + unit;
  if (size >= 1e6) return short(value / 1e6, "M");
  if (size >= 1e3) return short(value / 1e3, "K");
  return String(Math.round(value));
}
/** The full reset reading for a subtitle line: next reset timestamp and countdown.
 * @param {unknown} iso @returns {string} */
function resetDetails(iso) {
  const distance = resetDistance(iso);
  return distance ? `重置 ${fmtTime(iso)} · ${distance}` : "";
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
/** The short capability tag of a model: what it can do beyond plain text. At most four items, so the
 * tag never grows wider than a phone row.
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
  const unique = [...new Set(parts)];
  if (unique.length <= 4) return joinTag(unique);
  return cutText(unique.slice(0, 4).join(" · "), 17) + "…";
}
/** The long-form model facts that do not fit in the few tags a row may hold.
 * @param {Result} model @returns {string} */
function modelFacts(model) {
  const parts = [];
  const levels = Array.isArray(model.supported_reasoning_levels) && model.supported_reasoning_levels.length ? model.supported_reasoning_levels : Array.isArray(model.reasoning_levels) ? model.reasoning_levels : [];
  if (levels.length) parts.push(`推理档位 ${levels.join("/")}`);
  const input = modelModalities(model, "input"), output = modelModalities(model, "output");
  if (input.length) parts.push(`输入 ${input.map(modalityName).join("/")}`);
  if (output.length) parts.push(`输出 ${output.map(modalityName).join("/")}`);
  if (Array.isArray(model.supported_parameters) && model.supported_parameters.length) parts.push(`参数 ${model.supported_parameters.join("/")}`);
  if (model.max_input_tokens && model.max_input_tokens !== model.context_window) parts.push(`最大输入 ${fmtInt(model.max_input_tokens)}`);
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
/** Parse the plain lines of Magpie memory_search's answer (`[m_id] kind, where, #tag, time: text (why: ...)`)
 * into the flat entries the panel and query_memory use, keeping Magpie's tags.
 * @param {string} text @returns {Result[]} */
function parseMemorySearch(text) {
  return parseMemoryLines(text).map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    scope: entry.where,
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    updated: new Date(entry.updatedAt).toISOString(),
    text: entry.text,
    why: entry.why
  }));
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
  /** @type {Map<string, number>} */ const modulePages = new Map();
  let lastSkillSource = "";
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
      for (const key of ["description", "transport", "address", "command", "args", "signIn", "repo"]) if (typeof r[key] === "string" && r[key]) row[key] = r[key];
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
  /** The current Library skill names, cached so a Magpie mention need not refetch them each turn.
   * @type {{ at: number, names: string[] }|null} */
  let skillNamesCache = null;
  /** @param {number} [timeoutMs] @returns {Promise<string[]|null>} */
  async function knownSkillNames(timeoutMs = 200) {
    if (skillNamesCache && Date.now() - skillNamesCache.at < 5 * 60 * 1000) return skillNamesCache.names;
    const result = await fetchJson({ path: "/v1/magpie/admin/library/skills", timeoutMs });
    if (result.code) return skillNamesCache ? skillNamesCache.names : null;
    const skills = Array.isArray(result.skills) ? result.skills : [];
    /** @type {string[]} */ const names = [];
    for (const skill of skills) {
      const name = object(skill) ? str(skill.name) : "";
      if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name) && !names.some((item) => item.toLowerCase() === name.toLowerCase())) names.push(name);
    }
    skillNamesCache = { at: Date.now(), names };
    return names;
  }
  /** Any user message containing Magpie (case-insensitive) looks for Library skills: names in
   * an explicit phrase plus standalone skill-name tokens; each matching SKILL.md is loaded
   * through the gateway's MCP hub and attached, without downloading skill folders locally.
   * @param {Input} request @returns {Promise<{ attach: { title: string, text: string }[] }>} */
  async function skillAttachment(request = {}) {
    const source = str(request && request.text);
    if (!/magpie/i.test(source)) return { attach: [] };
    const explicit = skillNamesFromPrompt(source);
    const known = await knownSkillNames(200);
    /** @type {Map<string, string>} */ const lookup = new Map((known || []).map((name) => [name.toLowerCase(), name]));
    /** @type {string[]} */ const names = [];
    const add = (/** @type {string} */ name) => {
      const canonical = lookup.get(name.toLowerCase()) || (known ? "" : name);
      if (canonical && !names.some((item) => item.toLowerCase() === canonical.toLowerCase())) names.push(canonical);
    };
    for (const name of explicit) add(name);
    if (known) {
      const tokens = asciiTokens(source);
      for (const name of known) if (tokens.has(name.toLowerCase())) add(name);
    }
    const selected = names.slice(0, 5);
    if (!selected.length) return { attach: [] };
    const items = await Promise.all(selected.map(async (name) => {
      const result = await mcpToolCall("/mcp/magpie/hub", "get_skill", { name }, 300);
      const title = cutText(`Magpie 技能 ${name}`, 200);
      if (result.code) return { title, text: cutText(`无法通过 Magpie 网关加载技能 ${name}：${describeFailure(result)}`, 16000) };
      const content = stripSkillPreamble(result.text).trim();
      if (!content) return { title, text: `Magpie 技能 ${name} 没有可读的 SKILL.md。` };
      const body = `用户要求使用 Magpie 技能 ${name}（通过 Magpie 网关的 MCP 路由加载，未下载到本机）。请按下面的 SKILL.md 执行任务，不需要把全文复述给用户。\n\n${content}`;
      return { title, text: cutText(body, 16000) };
    }));
    return { attach: items.slice(0, 5) };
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
  /** The panel's footer: only the pager, and only while there is more than one page, so iOS draws
   * both of the two list actions it shows at all and Android keeps one short row.
   * @param {string} module @param {{ page?: number, pages?: number, hasNext?: boolean }} [paging] @returns {Result[]} */
  function dashboardActions(module, paging) {
    if (!paging || !(Number(paging.pages) > 1)) return [];
    return [
      { id: `${module}-next`, label: "下一页", disabled: paging.hasNext !== true },
      { id: `${module}-prev`, label: "上一页", disabled: paging.page !== undefined && paging.page <= 0 }
    ];
  }
  // iOS draws only the first two list actions and Android's plugin page draws none, so every module
  // starts with a row that unfolds its controls in place: the other modules, the pager, the way back
  // and the find reset. Inside the panel nothing is pushed, so its navigation stack never grows; a
  // switch made from a Skill source's own list hands the panel back, which pushes that one view.
  const moduleMenu = { panel: false, group: false };
  /** The keyword a user cleared in place, per module; a find form's submit forgets it again.
   * @type {Record<string, string|null>} */
  const clearedQuery = { skill: null, mcp: null, memory: null, group: null };
  /** The keyword each module's list last showed, so clearing works even when a host sends the action
   * without the view's parameters.
   * @type {Record<string, string>} */
  const shownQuery = { skill: "", mcp: "", memory: "", group: "" };
  /** The find keyword a module shows: the one in the view's parameters, unless it was just cleared.
   * @param {string} key @param {unknown} raw @returns {string} */
  function findQuery(key, raw) {
    const query = cutText(str(raw).replace(/\s+/g, " ").trim(), 100);
    const shown = query && clearedQuery[key] === query ? "" : query;
    shownQuery[key] = shown;
    return shown;
  }
  /** The first rows of every module: what is showing, and its controls once unfolded.
   * @param {string} module @param {Input} [params] @param {{ group?: boolean, paging?: { page: number, pages: number }, query?: string }} [state] @returns {Result[]} */
  function moduleRows(module, params = {}, state = {}) {
    const item = MODULES.find((entry) => entry.id === module) || MODULES[0];
    const group = state.group === true;
    const open = group ? moduleMenu.group : moduleMenu.panel;
    const source = group ? clip(str(params.source).trim(), 60) : "";
    const header = {
      id: "module-switch", icon: open ? "list" : item.icon, mono: false,
      title: cutText(open ? "选择模块" : group ? source || `${item.label} 来源` : item.label, VIEW_LIMITS.title),
      subtitle: cutText(open ? (group ? "点一个模块直接切换，或返回来源列表" : "点一个模块查看；再点这一行收起")
        : group ? `${item.label} 来源 · 点此切换模块或返回来源列表`
        : `${item.about} · 点此切换模块`, VIEW_LIMITS.subtitle),
      actions: [{ id: "toggle-modules", label: open ? "收起" : "切换模块", icon: "list" }]
    };
    if (!open) return [header];
    /** @type {Result[]} */ const rows = [header];
    if (group) rows.push({
      id: "group-back", title: "返回来源列表", icon: "list", mono: false,
      actions: [{ id: "back", label: "返回", icon: "list", open: openView(panelView(params), { skillQuery: state.query, from: params.from }) }]
    });
    for (const entry of MODULES) {
      const current = entry.id === item.id;
      rows.push({
        id: `module-${entry.id}`, title: entry.label,
        subtitle: cutText(current ? `当前 · ${entry.about}` : entry.about, VIEW_LIMITS.subtitle),
        icon: current ? "check" : entry.icon, mono: false,
        actions: [{ id: `module-${entry.id}`, label: "切换" }]
      });
    }
    const paging = state.paging;
    if (paging && paging.pages > 1) {
      const pager = group ? "skill-group" : module;
      const where = `第 ${paging.page + 1}/${paging.pages} 页`;
      rows.push({
        id: "menu-prev", title: "上一页", subtitle: where, icon: "list", mono: false,
        actions: [{ id: `${pager}-prev`, label: "上一页", disabled: paging.page <= 0 }]
      });
      rows.push({
        id: "menu-next", title: "下一页", subtitle: where, icon: "list", mono: false,
        actions: [{ id: `${pager}-next`, label: "下一页", disabled: paging.page >= paging.pages - 1 }]
      });
    }
    if (state.query) rows.push({
      id: "menu-clear", title: "清除查找", subtitle: cutText(`当前查找：${clip(state.query, 30)}`, VIEW_LIMITS.subtitle),
      icon: "search", mono: false,
      actions: [{ id: `${module}-filter-clear`, label: "清除" }]
    });
    return rows;
  }
  /** A failed reading: the module row stays, so another module can still be opened.
   * @param {Result} result @param {string} module @param {Input} [params] @param {{ group?: boolean, query?: string }} [state] @returns {Result} */
  function problemView(result, module, params = {}, state = {}) {
    return { rows: [...moduleRows(module, params, state), problemRow(result)], actions: [] };
  }
  /** A secondary view opened without the parameters it needs. Only a host that lists every declared
   * view does that (the Android plugin page), so it gets a way in instead of a read failure.
   * @param {"list"|"detail"} kind @param {string} title @param {string} way @param {Result[]} back @returns {Result} */
  function guideView(kind, title, way, back) {
    if (kind === "detail") return { title, fields: [{ label: "打开方式", value: cutText(way, VIEW_LIMITS.fieldValue) }], actions: back };
    return { rows: [noteRow("guide", title, way)], actions: back };
  }
  /** A paged module's scope bar: where the page is and how much of the list it holds. Two short parts,
   * because a phone draws this on one line beside the refresh button. The keyword is shown by the
   * find row itself, and each row shows its own count, so neither takes room here.
   * @param {{ pageText: string, range: string }} page @param {string} count @returns {string[]} */
  function pagedScope(page, count) {
    return [page.pageText, `${page.range} / ${count}`].map((part) => cutText(part, VIEW_LIMITS.scopePart));
  }
  /** A list whose row ids repeat fails the view check, so a later duplicate gets its own id.
   * @param {Result[]} rows @returns {Result[]} */
  function uniqueRowIds(rows) {
    const seen = new Set();
    for (const row of rows) {
      let id = row.id;
      for (let n = 2; seen.has(id); n += 1) { const suffix = `~${n}`; id = cutText(row.id, VIEW_LIMITS.rowId - suffix.length) + suffix; }
      row.id = id;
      seen.add(id);
    }
    return rows;
  }
  /** Clamp the module's page against its item count and return the slice bounds.
   * @param {string} module @param {number} total @returns {{ page: number, pages: number, start: number, end: number, range: string, pageText: string, paging: { page: number, pages: number, hasNext: boolean } }} */
  function pageInfo(module, total) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.max(0, Math.min(pages - 1, modulePages.get(module) || 0));
    modulePages.set(module, page);
    const start = page * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);
    return {
      page, pages, start, end,
      range: total ? `${start + 1}-${end}` : "0",
      pageText: `第 ${page + 1}/${pages} 页`,
      paging: { page, pages, hasNext: page < pages - 1 }
    };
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
    if (summary.kind === "ratio") return `${shortWindowName(summary.name || "额度")} ${display} ${fmtAmount(summary[quotaDisplayMode])}%`;
    if (summary.kind === "incompatible") return "额度单位或窗口不同，无法合并";
    return "暂无可用读数";
  }
  /** Two short lines at most: one reset line per window, or the total and the partial note.
   * @param {QuotaGroup} group */
  function quotaSubtitle(group) {
    const summary = group.summary;
    /** @type {string[]} */ const lines = [];
    if (summary.kind === "windows") {
      for (const window of summary.windows) {
        const reset = resetDetails(window.resetsAt);
        if (reset) lines.push(`${shortWindowName(window.name)} ${reset}`);
        else lines.push(`${shortWindowName(window.name)} ${quotaDisplayMode === "used" ? "已用" : "剩余"} ${fmtAmount(window[quotaDisplayMode])}%`);
      }
    } else if (summary.kind === "ratio") {
      const reset = resetDetails(summary.resetsAt);
      if (reset) lines.push(`${shortWindowName(summary.name || "额度")} ${reset}`);
      else lines.push(totalLabel(summary));
    } else if (summary.kind !== "unknown" || !group.balance) {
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
  /** A window tag is only its name and percent: a phone row holds two beside a provider name, and the
   * reset time and countdown are the subtitle's own line.
   * @param {Input} window */
  function windowBadge(window) {
    const used = 100 - window.remaining;
    const text = `${shortWindowName(window.name)} ${fmtAmount(quotaDisplayMode === "used" ? used : window.remaining)}%`;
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
        badges.push({ text: cutText(label, VIEW_LIMITS.badgeText), tone: toneFor(used) });
      } else if (group.balance && group.summary.kind === "unknown") {
        badges.push({ text: cutText(group.balance, VIEW_LIMITS.badgeText), tone: "success" });
      }
    }
    if (group.entries.some((entry) => entry.readError)) badges.push({ text: "含缓存读数", tone: "warning" });
    return badges.slice(0, VIEW_LIMITS.badges);
  }
  /** Short enough for the one-line scope bar a phone shows above the list.
   * @param {QuotaGroup[]} groups */
  function quotaScope(groups) {
    const withData = groups.filter((group) => group.main || group.balance).length;
    const problems = groups.reduce((sum, group) => sum + group.errors, 0);
    /** @type {string[]} */ const parts = [`${withData}/${groups.length} 个有额度`];
    if (problems) parts.push(`${problems} 个账号异常`);
    return parts.map((part) => cutText(part, VIEW_LIMITS.scopePart));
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
        lines.push(reset ? `${shortWindowName(window.name)} ${reset}` : `${shortWindowName(window.name)} ${display} ${fmtAmount(shown)}%`);
      }
      if (!entry.error && !entry.balance && !windows.length) lines.push("总积分未知");
    }
    return phoneRow({ id: cutText(`account-${index}-${name}`, VIEW_LIMITS.rowId), title: name, badges: badges.slice(0, VIEW_LIMITS.badges), subtitle: cutText(lines.join("\n"), VIEW_LIMITS.subtitle) || undefined, mono: false });
  }
  /** Per account list: the name is the row title, tags sit beside it, values sit below it.
   * @param {Input} params @returns {Promise<Result>} */
  async function quotaDetail(params) {
    const provider = str(params.provider);
    const back = [{ id: "back", label: "返回额度", icon: "list", open: openView(panelView(params), { from: params.from }) }];
    if (!provider) return guideView("list", "账号总积分", "在 Magpie 面板的额度模块点一个供应商，查看它每个账号的额度。", back);
    const result = await readQuotas({ fresh: true });
    if (result.code) return { rows: [{ id: "problem", title: "读取失败", subtitle: describeFailure(result), badges: [{ text: cutText(str(result.code) || "ERROR", VIEW_LIMITS.badgeText), tone: "danger" }] }], actions: back };
    const group = groupQuotas(result.entries).find((item) => item.provider === provider);
    if (!group) return { rows: [{ id: "problem", title: "未找到供应商", subtitle: cutText(provider || "—", VIEW_LIMITS.subtitle), badges: [{ text: "供应商不存在", tone: "danger" }] }], actions: back };
    const rows = group.entries.slice(0, VIEW_LIMITS.rows).map(quotaAccountRow);
    const scope = [cutText(group.name, VIEW_LIMITS.scopePart), cutText(`${group.entries.length} 个账号`, VIEW_LIMITS.scopePart)];
    if (group.entries.length > rows.length) scope.push(cutText(`仅显示前 ${rows.length} 个`, VIEW_LIMITS.scopePart));
    return { scope, rows: uniqueRowIds(rows), actions: back };
  }
  /** @param {Input} params @returns {Promise<Result>} */
  async function resourceDetail(params) {
    const type = str(params.type);
    const name = str(params.name);
    if (!type || !name) return guideView("detail", "资源详情", "在 Magpie 面板的 MCP 模块点一个服务，查看它的介绍与工具。", [{ id: "back", label: "返回面板", icon: "list", open: openView(panelView(params), { from: params.from }) }]);
    const back = [{ id: "back", label: type === "mcp" ? "返回 MCP" : "返回 Skill", icon: "list", open: openView(panelView(params), type === "mcp" ? { mcpQuery: params.mcpQuery, from: params.from } : { skillQuery: params.skillQuery, from: params.from }) }];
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
    const back = [{ id: "back", label: "返回记忆", icon: "list", open: openView(panelView(params), { memoryQuery: params.memoryQuery, from: params.from }) }];
    if (!id) return guideView("detail", "记忆详情", "在 Magpie 面板的记忆模块点一条记忆，查看它的完整正文。", back);
    const result = await recentMemory({ limit: 100 });
    if (result.code) return { title: "读取失败", badges: [{ text: cutText(str(result.code) || "ERROR", VIEW_LIMITS.badgeText), tone: "danger" }], fields: [{ label: "错误", value: describeFailure(result) }], actions: back };
    const entry = result.entries.find((/** @type {Input} */ item) => str(item.id) === id);
    if (!entry) return { title: "未找到记忆", fields: [{ label: "ID", value: cutText(id || "—", VIEW_LIMITS.fieldValue) }], actions: back };
    const tags = memoryUserTags(entry.tags);
    const fields = [
      { label: "类型", value: memoryKindLabel(entry.kind) },
      { label: "层", value: memoryLayerLabel(entry.tags) }
    ];
    if (tags.length) fields.push({ label: "标签", value: cutText(tags.map((tag) => "#" + tag).join(" "), VIEW_LIMITS.fieldValue) });
    fields.push({ label: "更新时间", value: fmtTime(entry.updated) });
    if (entry.why) fields.push({ label: "原因", value: cutText(str(entry.why), VIEW_LIMITS.fieldValue) });
    return { title: "记忆详情", subtitle: cutText(str(entry.text), VIEW_LIMITS.subtitle), fields, body: cutText(str(entry.text), VIEW_LIMITS.body), actions: back };
  }
  /** @param {Input} params @returns {Promise<Result>} */
  async function usageView(params = {}) {
    const result = await getUsage({ fresh: true });
    if (result.code) return problemView(result, "usage", params);
    const usage = result.usage;
    const rate = currencyMode === "cny" ? await cnyRate() : FX_FALLBACK;
    const cny = currencyMode === "cny";
    const currencyTone = cny ? "danger" : "success";
    const filter = str(params.provider);
    const allModels = [...usage.models].filter((/** @type {Input} */ m) => !filter || m.provider === filter).sort((a, b) => b.calls - a.calls);
    const page = pageInfo("usage", allModels.length);
    const models = allModels.slice(page.start, page.end);
    /** @type {Result[]} */ const rows = [];
    for (const model of models) {
      /** @type {Result[]} */ const badges = [];
      if (model.credits > 0) badges.push({ text: `积分 ${fmtAmount(model.credits)}`, tone: "warning" });
      else if (model.cost > 0) badges.push({ text: fmtMoney(model.cost, rate), tone: currencyTone });
      const totalTokens = model.input + model.output + model.cacheRead + model.cacheWrite + model.reasoning;
      const traffic = [];
      if (model.input > 0) traffic.push(`输入 ${fmtTokens(model.input)}`);
      if (model.output > 0) traffic.push(`输出 ${fmtTokens(model.output)}`);
      const cacheTokens = model.cacheRead + model.cacheWrite;
      if (cacheTokens > 0) traffic.push(`缓存 ${fmtTokens(cacheTokens)}`);
      const lines = [`${model.provider || "—"} · ${fmtInt(model.calls)} 次调用${totalTokens > 0 ? ` · Token ${fmtTokens(totalTokens)}` : ""}`];
      if (traffic.length) lines.push(traffic.join(" · "));
      rows.push(phoneRow({
        id: cutText(`${model.provider || "?"}/${model.name || "?"}`, VIEW_LIMITS.rowId), title: cutText(model.name || model.provider || "?", VIEW_LIMITS.title),
        subtitle: cutText(lines.join("\n"), VIEW_LIMITS.subtitle) || undefined, mono: true,
        ...(badges.length ? { badges: badges.slice(0, VIEW_LIMITS.badges) } : {})
      }));
    }
    const totalTokens = usage.input + usage.output + usage.cache_read + usage.cache_write + usage.reasoning;
    const usageSummaryRow = phoneRow({
      id: "usage-summary", title: "今日用量",
      subtitle: cutText(`${fmtInt(usage.calls)} 次调用 · 输入 ${fmtTokens(usage.input)} · 输出 ${fmtTokens(usage.output)} · 缓存 ${fmtTokens(usage.cache_read + usage.cache_write)}`, VIEW_LIMITS.subtitle),
      badges: [
        { text: cny ? "人民币" : "美元", tone: currencyTone },
        { text: fmtMoney(usage.cost, rate), tone: currencyTone },
        { text: `积分 ${fmtAmount(usage.credits)}`, tone: "warning" },
        { text: `Token ${fmtTokens(totalTokens)}`, tone: "neutral" }
      ],
      mono: false,
      actions: [{ id: "toggle-currency", label: cny ? "切换到美元" : "切换到人民币" }]
    });
    const head = moduleRows("usage", params, { paging: page });
    const body = allModels.length ? rows : [noteRow("usage", "今天还没有用量", "通过网关调用模型后，这里会按模型列出调用次数、错误数和花费。")];
    const scope = pagedScope(page, `${allModels.length} 个模型`);
    return { rows: uniqueRowIds([...head, usageSummaryRow, ...body]).slice(0, VIEW_LIMITS.rows), scope, actions: dashboardActions("usage", page.paging) };
  }
  /** The quota module: the first-row display-mode toggle, then one row per provider.
   * @param {Result} result @param {string} [from] @returns {Result} */
  function quotaModuleView(result, from = "") {
    const params = { from };
    const head = moduleRows("quotas", params);
    if (result.code) return problemView(result, "quotas", params);
    const groups = groupQuotas(result.entries);
    if (!groups.length) return { rows: [...head, noteRow("quota", "没有额度数据", "网关没有返回任何供应商额度。")], scope: ["没有额度数据"], actions: [] };
    const selectedMode = quotaDisplayMode === "used" ? "已用" : "剩余";
    const nextMode = quotaDisplayMode === "used" ? "剩余" : "已用";
    const modeRow = {
      id: "quota-mode", title: "\u200b",
      badges: [{ text: selectedMode, tone: quotaDisplayMode === "used" ? "danger" : "success" }],
      actions: [{ id: "toggle-quota-mode", label: `切换到${nextMode}` }]
    };
    const providerRows = groups.slice(0, VIEW_LIMITS.rows - head.length - 1).map((group) => phoneRow({
      id: cutText(group.provider, VIEW_LIMITS.rowId), title: quotaTitle(group), mono: true,
      badges: quotaBadges(group), subtitle: quotaSubtitle(group),
      actions: [{ id: "open", label: "账号总积分", icon: "info", open: openView("quota", { provider: group.provider, from }) }]
    }));
    return { scope: quotaScope(groups), rows: uniqueRowIds([...head, modeRow, ...providerRows]), actions: [] };
  }
  /** The MCP module: the find row, then ten servers per page with their tool counts and today's calls.
   * A text find (from the mcp-search form) keeps the servers that provide a matching tool.
   * @param {Input} params @returns {Promise<Result>} */
  async function mcpModuleView(params = {}) {
    const query = findQuery("mcp", params.mcpQuery);
    const from = str(params.from);
    const result = await listResources();
    if (result.code) return problemView(result, "mcp", params, { query });
    const allResources = result.resources.filter((/** @type {Result} */ resource) => resource.type === "mcp");
    /** @type {Map<string, string[]>} */ const matchedTools = new Map();
    if (query) {
      const tools = await mcpTools();
      const toolList = tools.code || !object(tools.tools) ? null : tools.tools;
      for (const resource of allResources) {
        const list = toolList && Array.isArray(toolList[resource.name]) ? toolList[resource.name] : [];
        const names = list.filter((/** @type {Result} */ tool) => object(tool) && textMatches(query, tool.name)).map((/** @type {Result} */ tool) => str(tool.name)).filter(Boolean);
        if (names.length) matchedTools.set(str(resource.name), [...new Set(names)]);
      }
    }
    // The MCP module lists servers, but Find matches tool names only, never a server's name or description.
    const resources = query ? allResources.filter((/** @type {Result} */ resource) => matchedTools.has(str(resource.name))) : allResources;
    const page = pageInfo("mcp", resources.length);
    const head = moduleRows("mcp", params, { paging: page, query });
    if (allResources.length === 0) return { scope: ["0 个 MCP"], rows: [...head, noteRow("mcp", "没有 MCP", "Magpie MCP Hub 里还没有 MCP 服务。")], actions: [] };
    const pageResources = resources.slice(page.start, page.end);
    const calls = await mcpCallCounts(pageResources.map((/** @type {Result} */ resource) => str(resource.name)));
    /** @type {Record<string, number|null>} */ const todayCalls = calls.code ? {} : calls.counts;
    const serverRows = pageResources.map((/** @type {Result} */ resource) => {
      /** @type {Result[]} */ const badges = [];
      if (resource.transport) badges.push({ text: clip(str(resource.transport).toUpperCase(), 12), tone: "success" });
      if (typeof todayCalls[resource.name] === "number") badges.push({ text: `今日调用 ${fmtInt(todayCalls[resource.name] || 0)}`, tone: "neutral" });
      const meta = [];
      if (typeof resource.toolCount === "number") meta.push(`工具：${resource.toolCount} 个`);
      if (resource.address) meta.push(`地址：${clip(str(resource.address), 24)}`);
      else if (resource.command) meta.push(`命令：${clip(str(resource.command), 24)}`);
      const lines = [];
      if (query) {
        const names = matchedTools.get(str(resource.name)) || [];
        if (names.length) lines.push(clip(`匹配工具：${names.slice(0, 3).join("、")}${names.length > 3 ? ` 等 ${names.length} 个` : ""}`, 56));
      }
      if (meta.length) lines.push(meta.join(" · "));
      if (resource.description) lines.push(str(resource.description));
      if (!lines.length) lines.push("未提供 MCP 介绍");
      return phoneRow({
        id: cutText(`mcp:${resource.name}`, VIEW_LIMITS.rowId), title: cutText(resource.name, VIEW_LIMITS.title),
        subtitle: cutText(lines.join("\n"), VIEW_LIMITS.subtitle), mono: false,
        ...(badges.length ? { badges: badges.slice(0, VIEW_LIMITS.badges) } : {}),
        end: resource.version ? cutText(String(resource.version), VIEW_LIMITS.end) : undefined,
        actions: [{ id: "open", label: "查看介绍", icon: "info", open: openView("resource-detail", { type: "mcp", name: resource.name, mcpQuery: query, from }) }]
      });
    });
    const find = findRow("mcp-find", "MCP", "按工具名查找提供该工具的 MCP 服务", query, openView("mcp-search", { mcpQuery: query, from }));
    const rows = resources.length
      ? [find, ...serverRows]
      : [find, noteRow("mcp", "没有匹配的 MCP", `没有工具名包含“${query}”的 MCP 服务；点查找行修改关键词，或在“切换模块”里清除查找。`, "no-match")];
    const scope = pagedScope(page, `${resources.length} 个 MCP`);
    return { scope, rows: uniqueRowIds([...head, ...rows]), actions: dashboardActions("mcp", page.paging) };
  }
  /** The Skill module: the find row, then ten sources per page; a source opens its skills.
   * A text find (from the skill-search form) keeps matching sources and skills.
   * @param {Input} params @returns {Promise<Result>} */
  async function skillModuleView(params = {}) {
    const query = findQuery("skill", params.skillQuery);
    const from = str(params.from);
    const result = await listResources();
    if (result.code) return problemView(result, "skill", params, { query });
    const allSkills = result.resources.filter((/** @type {Result} */ resource) => resource.type === "skill");
    const skills = allSkills.filter((/** @type {Result} */ skill) => skillMatches(skill, query));
    /** @type {Map<string, Result[]>} */ const grouped = new Map();
    for (const skill of skills) {
      const source = skillSourceKey(skill);
      const list = grouped.get(source);
      if (list) list.push(skill); else grouped.set(source, [skill]);
    }
    const sources = [...grouped.keys()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const page = pageInfo("skill", sources.length);
    const head = moduleRows("skill", params, { paging: page, query });
    if (allSkills.length === 0) return { scope: ["没有 Skill"], rows: [...head, noteRow("skill", "没有 Skill", "Magpie Library 里还没有 Skill。")], actions: [] };
    const sourceRows = sources.slice(page.start, page.end).map((source) => ({
      id: skillSourceRowId(source),
      title: cutText(source, VIEW_LIMITS.title),
      subtitle: cutText(`${(grouped.get(source) || []).length} 个 Skill`, VIEW_LIMITS.subtitle),
      mono: false,
      actions: [{ id: "open", label: "查看 Skill", icon: "list", open: openView("skill-group", { source, skillQuery: query, from }) }]
    }));
    const scope = pagedScope(page, `${sources.length} 个来源`);
    const find = findRow("skill-find", "Skill", "按名称、介绍或来源查找", query, openView("skill-search", { skillQuery: query, from }));
    const rows = skills.length
      ? [find, ...sourceRows]
      : [find, noteRow("skill", "没有匹配的 Skill", `没有名称、介绍或来源包含“${query}”的 Skill；点查找行修改关键词，或在“切换模块”里清除查找。`, "no-match")];
    return { scope, rows: uniqueRowIds([...head, ...rows]), actions: dashboardActions("skill", page.paging) };
  }
  /** The Skill find form: a text input whose submit returns to the list it was opened from.
   * @param {Input} params @returns {Result} */
  function skillSearchView(params = {}) {
    const query = cutText(str(params.skillQuery).replace(/\s+/g, " ").trim(), 100);
    const source = cutText(str(params.source).trim(), 200);
    return {
      scope: ["Skill", source ? cutText(source, VIEW_LIMITS.scopePart) : "全部来源", "查找"],
      fields: [{
        key: "query", type: "text", label: "关键词",
        description: source ? "按该来源下的 Skill 名称或介绍查找" : "按 Skill 名称、介绍或来源查找",
        placeholder: "输入关键词，例如 review 或 cursor/plugins",
        value: query, maxLength: 100
      }],
      submit: { id: "skill-filter-apply", label: "查找", icon: "search", primary: true },
      actions: [{ id: "back", label: "返回 Skill", icon: "list", open: source ? openView("skill-group", { source, skillQuery: query, from: params.from }) : openView(panelView(params), { skillQuery: query, from: params.from }) }]
    };
  }
  /** The MCP find form: a text input returning to the MCP module it was opened from.
   * @param {Input} params @returns {Result} */
  function mcpSearchView(params = {}) {
    const query = cutText(str(params.mcpQuery).replace(/\s+/g, " ").trim(), 100);
    return {
      scope: ["MCP", "查找"],
      fields: [{
        key: "query", type: "text", label: "工具名",
        description: "按 MCP 工具名查找（不按 MCP 服务名）",
        placeholder: "输入工具名，例如 get_file_contents 或 memory_search",
        value: query, maxLength: 100
      }],
      submit: { id: "mcp-filter-apply", label: "查找", icon: "search", primary: true },
      actions: [{ id: "back", label: "返回 MCP", icon: "list", open: openView(panelView(params), { mcpQuery: query, from: params.from }) }]
    };
  }
  /** The memory find form: a text input returning to the memory module it was opened from.
   * @param {Input} params @returns {Result} */
  function memorySearchView(params = {}) {
    const query = cutText(str(params.memoryQuery).replace(/\s+/g, " ").trim(), 100);
    return {
      scope: ["记忆", "查找"],
      fields: [{
        key: "query", type: "text", label: "关键词",
        description: "按记忆正文、原因、中文类型或标签查找",
        placeholder: "输入关键词，例如 偏好 或 配色",
        value: query, maxLength: 100
      }],
      submit: { id: "memory-filter-apply", label: "查找", icon: "search", primary: true },
      actions: [{ id: "back", label: "返回记忆", icon: "list", open: openView(panelView(params), { memoryQuery: query, from: params.from }) }]
    };
  }
  /** The secondary list of one Skill source's skills: the find row, then ten skills per page.
   * @param {Input} params @returns {Promise<Result>} */
  async function skillGroupView(params = {}) {
    const source = cutText(str(params.source).trim(), 200);
    const query = findQuery("group", params.skillQuery);
    const from = str(params.from) === "status" ? "status" : "";
    const back = { id: "back", label: "返回 Skill", icon: "list", open: openView(panelView(params), { skillQuery: query, from }) };
    if (!source) return guideView("list", "Skill 来源", "在 Magpie 面板的 Skill 模块点一个来源，查看它下面的 Skill。", [back]);
    const result = await listResources();
    if (result.code) return { ...problemView(result, "skill", params, { group: true, query }), actions: [back] };
    const allSkills = result.resources.filter((/** @type {Result} */ resource) => resource.type === "skill" && skillSourceKey(resource) === source);
    const skills = allSkills.filter((/** @type {Result} */ skill) => skillMatches(skill, query))
      .sort((/** @type {Result} */ a, /** @type {Result} */ b) => str(a.name).toLowerCase().localeCompare(str(b.name).toLowerCase()));
    const groupKey = `${source}\n${query}`;
    if (lastSkillSource !== groupKey) { lastSkillSource = groupKey; modulePages.set("skill-group", 0); }
    const page = pageInfo("skill-group", skills.length);
    const head = moduleRows("skill", params, { group: true, paging: page, query });
    if (!allSkills.length) {
      return {
        scope: [cutText(source || "来源不存在", VIEW_LIMITS.scopePart), "没有 Skill"],
        rows: [...head, noteRow("skill-group", "没有找到来源", "该来源的 Skill 可能已被移除或刷新。")],
        actions: [back]
      };
    }
    const scope = pagedScope(page, `${skills.length} 个 Skill`);
    const find = findRow("skill-find", "Skill", "在当前来源里按名称或介绍查找", query, openView("skill-search", { source, skillQuery: query, from }));
    const skillRows = skills.slice(page.start, page.end).map((/** @type {Result} */ skill) => skillRow(skill, source, query, from));
    const rows = skills.length ? [find, ...skillRows] : [find, noteRow("skill", "没有匹配的 Skill", `该来源没有包含“${query}”的 Skill；点查找行修改关键词，或在“切换模块”里清除查找。`, "no-match")];
    return { scope, rows: uniqueRowIds([...head, ...rows]), actions: [...dashboardActions("skill-group", page.paging), back] };
  }
  /** The dashboard module the runtime currently shows. @param {Input} params @param {string} [origin] @returns {Promise<Result>} */
  async function dashboardView(params = {}, origin = "dashboard") {
    const from = origin === "status" ? "status" : "";
    params = { ...params, from };
    if (activeModule === "quotas") return quotaModuleView(await listQuotas({ fresh: true }), from);
    if (activeModule === "models") {
      const result = await listModels();
      if (result.code) return problemView(result, "models", params);
      const page = pageInfo("models", result.models.length);
      const head = moduleRows("models", params, { paging: page });
      if (!result.models.length) return { scope: ["没有模型"], rows: [...head, noteRow("models", "没有模型", "网关没有返回任何模型。")], actions: [] };
      const rows = result.models.slice(page.start, page.end).map((/** @type {Result} */ model) => {
        /** @type {Result[]} */ const badges = [];
        if (model.owned_by) badges.push({ text: clip(str(model.owned_by), 14), tone: "success" });
        if (model.context_window) badges.push({ text: `上下文 ${fmtTokens(model.context_window)}`, tone: "info" });
        if (model.max_output_tokens) badges.push({ text: `输出 ${fmtTokens(model.max_output_tokens)}`, tone: "info" });
        const tags = modelTags(model);
        if (tags) badges.push({ text: tags, tone: "neutral" });
        const facts = modelFacts(model);
        /** @type {string[]} */ const lines = [model.id];
        if (facts) lines.push(facts);
        // The capability tag is the last one and the first to go; it becomes the subtitle's second line.
        return phoneRow({ id: cutText(model.id, VIEW_LIMITS.rowId), title: cutText(model.name || model.id, VIEW_LIMITS.title), mono: true, badges: badges.slice(0, VIEW_LIMITS.badges), subtitle: cutText(lines.join("\n"), VIEW_LIMITS.subtitle) }, 1);
      });
      const scope = pagedScope(page, `${result.models.length} 个模型`);
      return { scope, rows: uniqueRowIds([...head, ...rows]), actions: dashboardActions("models", page.paging) };
    }
    if (activeModule === "skill") return skillModuleView(params);
    if (activeModule === "mcp") return mcpModuleView(params);
    if (activeModule === "memory") {
      const query = findQuery("memory", params.memoryQuery);
      const result = await recentMemory({ limit: 100 });
      if (result.code) return problemView(result, "memory", params, { query });
      const allEntries = result.entries;
      const entries = allEntries.filter((/** @type {Result} */ entry) => textMatches(query, entry.text, entry.why, entry.kind, memoryKindLabel(entry.kind), memoryLayerLabel(entry.tags), ...memoryUserTags(entry.tags)));
      const total = entries.length;
      const page = pageInfo("memory", total);
      const head = moduleRows("memory", params, { paging: page, query });
      if (allEntries.length === 0) return { scope: ["没有记忆"], rows: [...head, noteRow("memory", "没有记忆", "Magpie 里还没有有效的记忆。")], actions: [] };
      const pageEntries = entries.slice(page.start, page.end);
      const memoryRows = pageEntries.map((/** @type {Result} */ entry) => {
        const text = str(entry.text).trim();
        const why = str(entry.why).replace(/\s+/g, " ").trim();
        const firstLine = (text.split("\n")[0] || "").trim();
        const rest = text.slice(firstLine.length).trim();
        const tags = memoryUserTags(entry.tags);
        const badges = [
          { text: cutText(memoryKindLabel(entry.kind), VIEW_LIMITS.badgeText), tone: "info" },
          { text: cutText(memoryLayerLabel(entry.tags), VIEW_LIMITS.badgeText), tone: "success" }
        ];
        const tagBadges = tags.length > 2
          ? [{ text: cutText(clip(tags.map((tag) => "#" + tag).join(" "), 22), VIEW_LIMITS.badgeText), tone: "neutral" }]
          : tags.map((tag) => ({ text: cutText("#" + tag, VIEW_LIMITS.badgeText), tone: "neutral" }));
        return phoneRow({
          id: cutText(str(entry.id), VIEW_LIMITS.rowId),
          title: cutText(why || firstLine || "记忆", VIEW_LIMITS.title),
          badges: [...badges, ...tagBadges].slice(0, VIEW_LIMITS.badges),
          subtitle: cutText(why ? text : rest, VIEW_LIMITS.subtitle) || undefined,
          end: cutText(fmtTime(entry.updated), VIEW_LIMITS.end),
          mono: false,
          actions: [{ id: "open", label: "查看完整记忆", icon: "info", open: openView("memory-detail", { id: entry.id, memoryQuery: query, from }) }]
        });
      });
      const scope = pagedScope(page, `${total} 条`);
      const find = findRow("memory-find", "记忆", "按正文、原因、类型或标签查找", query, openView("memory-search", { memoryQuery: query, from }));
      const rows = total
        ? [find, ...memoryRows]
        : [find, noteRow("memory", "没有匹配的记忆", `没有内容、原因、类型或标签包含“${query}”的记忆；点查找行修改关键词，或在“切换模块”里清除查找。`, "no-match")];
      return { scope, rows: uniqueRowIds([...head, ...rows]), actions: dashboardActions("memory", page.paging) };
    }
    if (activeModule === "usage") return usageView(params);
    return { rows: [] };
  }
  /** @param {string} view @param {Input} params @returns {Promise<Result>} */
  async function viewData(view, params = {}) {
    // A menu never carries over between list surfaces: a panel folds any source-list menu, a source
    // list folds the panel's, and a form or detail folds both.
    if (view === "dashboard" || view === "status") moduleMenu.group = false;
    else if (view === "skill-group") moduleMenu.panel = false;
    else { moduleMenu.panel = false; moduleMenu.group = false; }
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
        parts.push(fmtTokens(totalTokens));
        const rate = currencyMode === "cny" ? await cnyRate() : FX_FALLBACK;
        parts.push(`花费 ${fmtMoney(usage.usage.cost, rate)}`);
      }
      const scope = [cutText(parts.join(" · "), VIEW_LIMITS.scopePart)];
      const panel = activeModule === "quotas" ? quotaModuleView(quotas, "status") : await dashboardView(params, "status");
      return { ...panel, scope, rows: (panel.rows || []).slice(0, VIEW_LIMITS.rows) };
    }
    if (view === "quota") return quotaDetail(params);
    if (view === "skill-group") return skillGroupView(params);
    if (view === "skill-search") return skillSearchView(params);
    if (view === "mcp-search") return mcpSearchView(params);
    if (view === "memory-search") return memorySearchView(params);
    if (view === "skill") {
      const name = str(params.name);
      const fromSource = cutText(str(params.source).trim(), 200);
      const back = [{ id: "back", label: fromSource ? "返回来源" : "返回 Skill", icon: "list", open: fromSource ? openView("skill-group", { source: fromSource, skillQuery: params.skillQuery, from: params.from }) : openView(panelView(params), { skillQuery: params.skillQuery, from: params.from }) }];
      if (!name) return guideView("detail", "Skill", "在 Magpie 面板的 Skill 模块点一个来源，再点其中一条 Skill。", back);
      const result = await readSkill(name);
      if (result.code) return { title: cutText(name || "Skill", VIEW_LIMITS.title), badges: [{ text: str(result.code), tone: "danger" }], fields: [{ label: "错误", value: describeFailure(result) }], actions: back };
      return { title: cutText(name, VIEW_LIMITS.title), subtitle: "只读显示，未执行其中任何指令", icon: "file", body: cutText(result.content, VIEW_LIMITS.body), actions: back };
    }
    if (view === "resource-detail") return resourceDetail(params);
    if (view === "memory-detail") return memoryDetail(params);
    return { rows: [], empty: { title: "未知视图", description: cutText(view, VIEW_LIMITS.emptyDescription) } };
  }
  /** @param {string} view @param {string} action @param {Input} [request] @returns {Promise<Result>} */
  async function viewAction(view, action, request = {}) {
    const panel = view === "dashboard" || view === "status";
    // The same host sends a form's submit without its values: there is nothing to find with.
    if (action.endsWith("-filter-apply") && !object(request.values)) return { notice: "这里不能输入关键词，请在会话的 Magpie 面板里点查找那一行" };
    if (view === "skill-search") {
      if (action === "skill-filter-apply") {
        const query = cutText(str(request.values && request.values.query).replace(/\s+/g, " ").trim(), 100);
        const source = cutText(str(request.params && request.params.source).trim(), 200);
        const from = str(request.params && request.params.from);
        clearedQuery.skill = null; clearedQuery.group = null; moduleMenu.panel = false; moduleMenu.group = false;
        if (source) return { open: openView("skill-group", { source, skillQuery: query, from }) };
        return { open: openView(panelView(request.params), { skillQuery: query, from }) };
      }
      if (action !== "refresh") return { notice: "已完成" };
      await listResources({ fresh: true }); return { notice: "Skill 已刷新" };
    }
    if (view === "mcp-search") {
      if (action === "mcp-filter-apply") {
        const query = cutText(str(request.values && request.values.query).replace(/\s+/g, " ").trim(), 100);
        clearedQuery.mcp = null; moduleMenu.panel = false;
        return { open: openView(panelView(request.params), { mcpQuery: query, from: str(request.params && request.params.from) }) };
      }
      if (action !== "refresh") return { notice: "已完成" };
      await listResources({ fresh: true }); return { notice: "MCP 已刷新" };
    }
    if (view === "memory-search") {
      if (action === "memory-filter-apply") {
        const query = cutText(str(request.values && request.values.query).replace(/\s+/g, " ").trim(), 100);
        clearedQuery.memory = null; moduleMenu.panel = false;
        return { open: openView(panelView(request.params), { memoryQuery: query, from: str(request.params && request.params.from) }) };
      }
      if (action !== "refresh") return { notice: "已完成" };
      await recentMemory({ limit: 100 }); return { notice: "记忆已刷新" };
    }
    const isPanel = panel || view === "skill-group";
    // A host that draws a row's button itself sends its action without following the `open` (the
    // Android plugin page does), so a detail or the way back cannot open there. Inside a panel the
    // host opens those itself and never asks. Say so, rather than claiming it happened.
    if (action === "open" || action === "back" || action.endsWith("-find-open")) return { notice: "这里展不开详情，请在会话的 Magpie 面板里点这一行" };
    if (isPanel && action === "toggle-modules") {
      if (view === "skill-group") moduleMenu.group = !moduleMenu.group; else moduleMenu.panel = !moduleMenu.panel;
      return {};
    }
    if (isPanel && (action === "skill-filter-clear" || action === "mcp-filter-clear" || action === "memory-filter-clear")) {
      const key = view === "skill-group" ? "group" : action.slice(0, -"-filter-clear".length);
      const param = key === "mcp" ? "mcpQuery" : key === "memory" ? "memoryQuery" : "skillQuery";
      // The keyword the view was showing: the one in the action's parameters, else the last one shown.
      const cleared = cutText(str(request.params && request.params[param]).replace(/\s+/g, " ").trim(), 100) || shownQuery[key];
      clearedQuery[key] = cleared;
      if (key === "group") clearedQuery.skill = cleared;
      moduleMenu.panel = false; moduleMenu.group = false;
      return {};
    }
    if (panel && action === "toggle-currency") {
      currencyMode = currencyMode === "cny" ? "usd" : "cny";
      return {};
    }
    if (panel && activeModule === "quotas" && action === "toggle-quota-mode") {
      quotaDisplayMode = quotaDisplayMode === "used" ? "remaining" : "used";
      return {};
    }
    if (view === "skill-group" && (action === "skill-group-prev" || action === "skill-group-next")) {
      const delta = action === "skill-group-next" ? 1 : -1;
      modulePages.set("skill-group", Math.max(0, (modulePages.get("skill-group") || 0) + delta));
      moduleMenu.panel = false; moduleMenu.group = false;
      return {};
    }
    if (panel && (action.endsWith("-prev") || action.endsWith("-next"))) {
      const target = action.slice(0, action.lastIndexOf("-"));
      if (target !== "quotas" && target === activeModule && MODULES.some((item) => item.id === target)) {
        const delta = action.endsWith("-next") ? 1 : -1;
        modulePages.set(target, Math.max(0, (modulePages.get(target) || 0) + delta));
        moduleMenu.panel = false; moduleMenu.group = false;
        return {};
      }
    }
    if (isPanel && action.startsWith("module-")) {
      const target = action.slice("module-".length);
      if (MODULES.some((item) => item.id === target) && target !== activeModule) {
        activeModule = target;
        if (target !== "quotas") modulePages.set(target, 0);
        if (target === "skill") lastSkillSource = "";
      }
      moduleMenu.panel = false; moduleMenu.group = false;
      // From a source's own list the panel is a parent view: hand it back instead of reloading this one.
      if (view === "skill-group") return { open: openView(panelView(request.params), { from: str(request.params && request.params.from) }) };
      return {};
    }
    if (action !== "refresh") return { notice: "已完成" };
    if (panel) {
      if (activeModule === "quotas") { await listQuotas({ fresh: true }); return { notice: "额度已刷新" }; }
      if (activeModule === "models") { modulePages.set("models", 0); await listModels(); return { notice: "模型目录已刷新" }; }
      if (activeModule === "skill") { modulePages.set("skill", 0); modulePages.set("skill-group", 0); lastSkillSource = ""; await listResources({ fresh: true }); return { notice: "Skill 已刷新" }; }
      if (activeModule === "mcp") { modulePages.set("mcp", 0); await listResources({ fresh: true }); return { notice: "MCP 已刷新" }; }
      if (activeModule === "memory") { modulePages.set("memory", 0); await recentMemory({ limit: 100 }); return { notice: "记忆已刷新" }; }
      if (activeModule === "usage") { modulePages.set("usage", 0); await getUsage({ fresh: true }); return { notice: "用量已刷新" }; }
    }
    if (view === "quota") { await listQuotas({ fresh: true }); return { notice: "额度已刷新" }; }
    if (view === "skill" || view === "skill-group") { await listResources({ fresh: true }); return { notice: "Skill 已刷新" }; }
    if (view === "resource-detail") { await listResources({ fresh: true }); return { notice: "MCP 已刷新" }; }
    return { notice: "已完成" };
  }
  // ---- Kettu pluggable memory backend: Magpie shared memory as the store ----
  /** @type {Map<string, { entry: Result, tags: string[] }>} */ const memoryCache = new Map();
  /** Call a tool of Magpie's memory MCP server, naming this client Kettu. @param {string} tool @param {Input} args @param {number} [timeoutMs] @returns {Promise<Result>} */
  async function memoryMcp(tool, args, timeoutMs) {
    const off = disabled(); if (off) return off;
    const result = await fetchJson({
      path: "/mcp/magpie/memory", method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-Magpie-Mcp-Client": "Kettu" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
      timeoutMs: timeoutMs || 15000
    });
    if (result.code) return result;
    if (object(result.error)) return fail("MEMORY_TOOL_ERROR", "Magpie memory answered an error");
    if (!object(result.result)) return fail("RESPONSE_INVALID", "Memory MCP call failed");
    const content = Array.isArray(result.result.content) ? result.result.content : [];
    const text = content.filter((/** @type {unknown} */ item) => object(item) && item.type === "text" && typeof item.text === "string").map((/** @type {Input} */ item) => item.text).join("");
    if (result.result.isError === true) return fail("MEMORY_TOOL_ERROR", text || "Magpie memory refused the call");
    if (!text) return fail("RESPONSE_INVALID", "Memory MCP call returned no text");
    return { text, structured: object(result.result.structuredContent) ? result.result.structuredContent : undefined };
  }
  /** @param {{ query?: string, limit?: number, tags?: string[] }} input @param {number} [timeoutMs] @returns {Promise<Result>} */
  async function memorySearch(input, timeoutMs) {
    let limit = Math.min(50, Math.max(1, Number(input.limit) || 10));
    for (;;) {
      /** @type {Input} */ const args = { limit };
      if (input.query) args.query = input.query;
      if (input.tags && input.tags.length) args.tags = input.tags;
      const result = await memoryMcp("memory_search", args, timeoutMs);
      if (result.code) {
        // A page of full memory lines can pass the plugin's 256 KiB response cap;
        // ask for fewer lines so large memories still list instead of failing.
        if (limit > 1 && result.code === "RESPONSE_INVALID" && /exceeds/i.test(str(result.message))) { limit = Math.max(1, Math.floor(limit / 2)); continue; }
        return result;
      }
      const text = result.text.trim();
      if (/^(?:Nothing is remembered here yet\.|Nothing remembered matches )/.test(text)) return { entries: [] };
      return { entries: parseMemoryLines(text) };
    }
  }
  /** @param {unknown} scope @returns {{ layer: string, tag: string|null }|null} */
  function memoryLayerOf(scope) {
    if (!object(scope)) return null;
    if (scope.layer === "global") return { layer: "global", tag: null };
    if (scope.layer === "project" && typeof scope.projectKey === "string" && scope.projectKey.trim()) return { layer: "project", tag: reservedMemoryTag(MEMORY_PROJECT_PREFIX, scope.projectKey) };
    if (scope.layer === "bot" && typeof scope.botId === "string" && scope.botId.trim()) return { layer: "bot", tag: reservedMemoryTag(MEMORY_BOT_PREFIX, scope.botId) };
    return null;
  }
  /** @param {string[]} tags @param {{ layer: string, tag: string|null }} layer */
  function memoryTagsMatchLayer(tags, layer) {
    if (layer.layer === "global") return !tags.some(isReservedMemoryTag);
    return tags.includes(/** @type {string} */ (layer.tag));
  }
  /** @param {Result} parsed @returns {Result} */
  function memoryEntryOf(parsed) {
    const text = str(parsed.text);
    const firstLine = (text.split("\n")[0] || "").trim();
    const kind = str(parsed.kind);
    const kindLabel = MEMORY_KIND_LABELS[kind] || kind || "记忆";
    const why = str(parsed.why).replace(/\s+/g, " ").trim();
    const userTags = (Array.isArray(parsed.tags) ? parsed.tags : []).filter((/** @type {string} */ tag) => !isReservedMemoryTag(tag));
    const fallback = userTags.length ? `${kindLabel} · #${userTags.join(" #")}` : kindLabel;
    const updatedAt = typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) && parsed.updatedAt >= 0 ? Math.floor(parsed.updatedAt) : 0;
    return {
      id: str(parsed.id),
      title: cutText(firstLine || kindLabel || "记忆", 80) || "记忆",
      description: cutText(why || fallback, 200),
      body: cutText(text, 8000),
      createdAt: updatedAt,
      updatedAt
    };
  }
  /** @param {Result} parsed @returns {Result} */
  function cacheMemoryEntry(parsed) {
    const entry = memoryEntryOf(parsed);
    if (MEMORY_ENTRY_ID.test(entry.id)) {
      memoryCache.set(entry.id, { entry, tags: Array.isArray(parsed.tags) ? [...parsed.tags] : [] });
      if (memoryCache.size > 1000) { const oldest = memoryCache.keys().next().value; if (oldest !== undefined) memoryCache.delete(oldest); }
    }
    return entry;
  }
  /** A failed Magpie memory call as a Kettu memory error payload. @param {Result} result @returns {Result} */
  function memoryFailure(result) {
    const code = result.code;
    const mapped = code === "CREDENTIALS_MISSING" || code === "CREDENTIALS_INVALID" || code === "CONFIG_INVALID" || code === "PLUGIN_DISABLED" ? "needs_setup"
      : code === "AUTH_UNAUTHORIZED" ? "auth_failed"
      : code === "GATEWAY_RATE_LIMITED" ? "rate_limited"
      : code === "GATEWAY_UNAVAILABLE" && /timeout/i.test(str(result.detail)) ? "timeout"
      : code === "RESPONSE_INVALID" ? "invalid_response"
      : "failed";
    const message = cutText(str(result.message) || str(code) || "Magpie memory failed", 500).trim() || "Magpie memory failed";
    return { ok: false, code: mapped, message };
  }
  /** @param {Result} result @returns {Error} */
  function memoryReadError(result) { return new Error(memoryFailure(result).message); }
  /** @param {{ layer: string, tag: string|null }} layer @param {string} query @returns {Promise<Result[]>} */
  async function loadMemoryLayer(layer, query) {
    const result = await memorySearch(layer.tag ? { query, limit: 50, tags: [layer.tag] } : { query, limit: 50 });
    if (result.code) throw memoryReadError(result);
    return result.entries.filter((/** @type {Result} */ e) => memoryTagsMatchLayer(e.tags, layer));
  }
  /** Kettu lists memories newest-updated-first when there is no keyword query. @param {Result[]} entries @returns {Result[]} */
  function memorySortedByUpdate(entries) {
    return entries.map((entry, index) => ({ entry, index })).sort((a, b) => (b.entry.updatedAt - a.entry.updatedAt) || (a.index - b.index)).map((item) => item.entry);
  }
  /** @returns {Promise<Result>} */
  async function memoryGetStatus() {
    const off = disabled(); if (off) return { healthy: false, summary: "插件已停用" };
    const result = await memoryMcp("memory_context", {}, 4000);
    if (result.code) return { healthy: false, summary: cutText(str(result.message) || str(result.code) || "Magpie memory unavailable", 500) };
    const structured = object(result.structured) ? result.structured : {};
    const server = object(structured.server) ? structured.server : {};
    const version = str(server.version);
    return { healthy: true, summary: cutText(`Magpie Memory${version ? " · " + version : ""}`, 500) };
  }
  /** @param {unknown} scope @param {Input} payload @returns {Promise<Result>} */
  async function memoryGetSessionContext(scope, payload = {}) {
    const layer = memoryLayerOf(scope);
    if (!layer) return { kind: "entries", entries: [], total: 0 };
    const maxBytes = Number.isInteger(payload.maxBytes) && Number(payload.maxBytes) > 0 ? Number(payload.maxBytes) : 0;
    const result = await memorySearch(layer.tag ? { limit: 50, tags: [layer.tag] } : { limit: 50 }, 1200);
    if (result.code) return { kind: "entries", entries: [], total: 0 };
    const parsed = result.entries.filter((/** @type {Result} */ e) => memoryTagsMatchLayer(e.tags, layer));
    /** @type {Result[]} */ const entries = [];
    let used = 0;
    for (const item of memorySortedByUpdate(parsed)) {
      if (entries.length >= 20) break;
      const entry = cacheMemoryEntry(item);
      const cost = utf8Length(`- [${entry.id}] ${entry.title}: ${entry.description}\n`);
      if (maxBytes > 0 && used + cost > maxBytes) break;
      used += cost;
      entries.push({ id: entry.id, title: entry.title, description: entry.description, updatedAt: entry.updatedAt });
    }
    return { kind: "entries", entries, total: Math.max(entries.length, parsed.length) };
  }
  /** @param {unknown} scope @param {Input} payload @returns {Promise<Result>} */
  async function memoryList(scope, payload = {}) {
    const layer = memoryLayerOf(scope); if (!layer) throw new Error("Invalid memory scope");
    const offset = Number.isInteger(payload.offset) && Number(payload.offset) > 0 ? Number(payload.offset) : 0;
    const limit = Number.isInteger(payload.limit) && Number(payload.limit) > 0 ? Math.min(100, Number(payload.limit)) : 10;
    const query = str(payload.query).trim();
    if (query.length > 200) throw new Error("Memory query is too long");
    const parsed = await loadMemoryLayer(layer, query);
    const ordered = query ? parsed : memorySortedByUpdate(parsed);
    return { items: ordered.slice(offset, offset + limit).map(cacheMemoryEntry), hasMore: parsed.length > offset + limit };
  }
  /** Freshly resolve one id inside a layer, so edits, archives and removals elsewhere show up.
   * The cache only supplies the text for a retry when the id sits past the layer's first 50.
   * @param {{ layer: string, tag: string|null }} layer @param {string} id @returns {Promise<Result|null>} */
  async function memoryResolve(layer, id) {
    const parsed = await loadMemoryLayer(layer, "");
    for (const item of parsed) if (item.id === id) return cacheMemoryEntry(item);
    const cached = memoryCache.get(id);
    if (!cached || !memoryTagsMatchLayer(cached.tags, layer)) return null;
    const query = cutText((str(cached.entry.body).split("\n")[0] || str(cached.entry.title)).trim(), 120);
    if (!query) return null;
    const result = await memorySearch(layer.tag ? { query, limit: 20, tags: [layer.tag] } : { query, limit: 20 });
    if (result.code) return null;
    const found = result.entries.find((/** @type {Result} */ e) => e.id === id && memoryTagsMatchLayer(e.tags, layer));
    return found ? cacheMemoryEntry(found) : null;
  }
  /** @param {unknown} scope @param {unknown} id @returns {Promise<Result|null>} */
  async function memoryGet(scope, id) {
    const layer = memoryLayerOf(scope); if (!layer) throw new Error("Invalid memory scope");
    if (typeof id !== "string" || !MEMORY_ENTRY_ID.test(id)) return null;
    return memoryResolve(layer, id);
  }
  /** @param {unknown} draft @returns {{ text?: string, why?: string, error?: Result }} */
  function memoryDraftText(draft) {
    const value = object(draft) ? draft : {};
    const title = str(value.title).replace(/\s+/g, " ").trim();
    const body = str(value.body).trim();
    const description = str(value.description).replace(/\s+/g, " ").trim();
    if (!title) return { error: { ok: false, code: "invalid_params", message: "A memory needs a title" } };
    const text = body || title;
    if ([...text].length > MEMORY_MAX_TEXT) return { error: { ok: false, code: "invalid_params", message: `Magpie keeps a memory of at most ${MEMORY_MAX_TEXT} characters` } };
    return { text, why: description };
  }
  /** @param {unknown} scope @param {unknown} draft @param {Input} [_source] @returns {Promise<Result>} */
  async function memoryCreate(scope, draft, _source = {}) {
    const layer = memoryLayerOf(scope); if (!layer) return { ok: false, code: "invalid_params", message: "Invalid memory scope" };
    const prepared = memoryDraftText(draft); if (prepared.error) return prepared.error;
    // Magpie merges a save whose text matches one memory in the same scope, adding
    // the tags; since every layer saves in scope global, the same text in another
    // layer would move or be refused. Check first and report duplicate instead.
    const norm = memoryNorm(prepared.text);
    let precheckFailed = false;
    if (norm) {
      const scan = await memorySearch({ query: prepared.text, limit: 50 });
      if (scan.code) precheckFailed = true;
      else {
        let same = scan.entries.find((/** @type {Result} */ e) => memoryNorm(e.text) === norm) || null;
        if (!same) {
          // Magpie indexes words only, so a punctuation- or emoji-only text finds nothing
          // by query; list the layer (and, for another layer, the unfiltered list) to compare.
          const listed = await memorySearch(layer.tag ? { limit: 50, tags: [layer.tag] } : { limit: 50 });
          if (!listed.code) same = listed.entries.find((/** @type {Result} */ e) => memoryNorm(e.text) === norm) || null;
          if (!same && layer.tag) {
            const all = await memorySearch({ limit: 50 });
            if (!all.code) same = all.entries.find((/** @type {Result} */ e) => memoryNorm(e.text) === norm) || null;
          }
        }
        if (same && !memoryTagsMatchLayer(same.tags, layer)) return { ok: false, code: "duplicate", message: "A memory with the same text already exists in another layer" };
      }
    }
    /** @type {Input} */ const args = { text: prepared.text, kind: "fact", scope: "global" };
    if (prepared.why) args.why = prepared.why;
    if (layer.tag) args.tags = [layer.tag];
    const result = await memoryMcp("memory_save", args);
    if (result.code) return memoryFailure(result);
    const merged = /^Already remembered, merged: /.test(result.text);
    const parsed = parseMemoryLines(result.text.replace(/^(?:Remembered|Already remembered, merged|Changed): /, ""))[0];
    if (!parsed || !MEMORY_ENTRY_ID.test(str(parsed.id))) return { ok: false, code: "invalid_response", message: "Magpie did not confirm the saved memory" };
    if (!memoryTagsMatchLayer(parsed.tags, layer)) {
      if (merged) return { ok: false, code: "duplicate", message: "A memory with the same text already exists in another layer" };
      return { ok: false, code: "invalid_response", message: "Magpie saved the memory outside the requested layer" };
    }
    if (merged && precheckFailed) return { ok: false, code: "duplicate", message: "A memory with the same text may already exist in another layer" };
    // Magpie's printed line cannot escape ` (why: `, so trust the values we sent
    // for the text (and why, when given) of our own write's confirmation.
    parsed.text = /** @type {string} */ (prepared.text);
    parsed.why = /** @type {string} */ (prepared.why);
    return { ok: true, entry: cacheMemoryEntry(parsed) };
  }
  /** @param {unknown} scope @param {unknown} id @param {unknown} draft @param {Input} [_source] @returns {Promise<Result>} */
  async function memoryUpdate(scope, id, draft, _source = {}) {
    const layer = memoryLayerOf(scope); if (!layer) return { ok: false, code: "invalid_params", message: "Invalid memory scope" };
    if (typeof id !== "string" || !MEMORY_ENTRY_ID.test(id)) return { ok: false, code: "invalid_params", message: "Invalid memory id" };
    const prepared = memoryDraftText(draft); if (prepared.error) return prepared.error;
    const existing = await memoryResolve(layer, id);
    if (!existing) return { ok: false, code: "not_found", message: "Memory not found in this layer" };
    /** @type {Input} */ const args = { id, text: prepared.text };
    if (prepared.why) args.why = prepared.why;
    const result = await memoryMcp("memory_save", args);
    if (result.code) return memoryFailure(result);
    const parsed = parseMemoryLines(result.text.replace(/^(?:Changed|Remembered|Already remembered, merged): /, ""))[0];
    if (!parsed || str(parsed.id) !== id) return { ok: false, code: "invalid_response", message: "Magpie did not confirm the change" };
    if (!memoryTagsMatchLayer(parsed.tags, layer)) return { ok: false, code: "invalid_response", message: "Magpie changed a memory outside the requested layer" };
    parsed.text = /** @type {string} */ (prepared.text);
    if (prepared.why) parsed.why = /** @type {string} */ (prepared.why);
    return { ok: true, entry: cacheMemoryEntry(parsed) };
  }
  /** @param {unknown} scope @param {unknown} id @returns {Promise<Result>} */
  async function memoryDelete(scope, id) {
    const layer = memoryLayerOf(scope); if (!layer) return { ok: false, code: "invalid_params", message: "Invalid memory scope" };
    if (typeof id !== "string" || !MEMORY_ENTRY_ID.test(id)) return { ok: false, code: "invalid_params", message: "Invalid memory id" };
    const existing = await memoryResolve(layer, id);
    if (!existing) return { ok: true, deleted: false };
    const result = await memoryMcp("memory_forget", { id });
    if (result.code) {
      if (/not found|no memory|no such|unknown memory|isn't a memory|does not exist/i.test(str(result.message))) return { ok: true, deleted: false };
      return memoryFailure(result);
    }
    if (!result.text.startsWith("Forgotten:")) return { ok: false, code: "invalid_response", message: "Magpie did not confirm the removal" };
    memoryCache.delete(id);
    return { ok: true, deleted: true };
  }
  const memoryBackend = {
    getStatus: memoryGetStatus, getSessionContext: memoryGetSessionContext, list: memoryList, get: memoryGet,
    create: memoryCreate, update: memoryUpdate, delete: memoryDelete
  };
  return {
    memoryBackend,
    loadCredentials: async () => { const off = disabled(); if (off) return off; const value = await credential(); return value.code ? value : { version: 1, ok: true }; },
    buildRequest, request, fetchJson, parseResponse, listModels, invokeModel, listResources, readSkill, skillAttachment, queryMemory, writeMemory, mcpTools, mcpToolCall,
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
        for (const skill of Array.isArray(skills.skills) ? skills.skills : []) add("skill", skill.name, { description: typeof skill.description === "string" ? skill.description : "", version: skill.check && skill.check.commit ? String(skill.check.commit).slice(0, 12) : "", repo: typeof skill.repo === "string" ? skill.repo : "" });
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
exports.phoneRow = phoneRow;
exports.textWidth = textWidth;
exports.PHONE_TEXT_WIDTH = PHONE_TEXT_WIDTH;
exports.validateView = validateView;
exports.validateActionResult = validateActionResult;
// The following is the only Kettu binding. No Node/browser-only globals run here.
if (typeof kettu !== "undefined") {
  /** @type {ReturnType<typeof createPluginApi>|undefined} */ let api;
  const allViews = ["dashboard", "quota", "skill-search", "skill-group", "mcp-search", "memory-search", "skill", "resource-detail", "memory-detail", "status"];
  /** @type {Record<string, string>} */ const viewKinds = { dashboard: "list", quota: "list", "skill-search": "form", "skill-group": "list", "mcp-search": "form", "memory-search": "form", skill: "detail", "resource-detail": "detail", "memory-detail": "detail", status: "list" };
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
    try { return await (await runtime()).viewAction(view, action, request); }
    catch (error) { return { error: cutText(String(error), VIEW_LIMITS.error) }; }
  });
  kettu.on("session.beforeSend", async (/** @type {Input} */ request) => {
    try { return await (await runtime()).skillAttachment(request || {}); }
    catch { return { attach: [] }; }
  });
  kettu.on("memory.getStatus", async () => {
    try { return await (await runtime()).memoryBackend.getStatus(); }
    catch (error) { return { healthy: false, summary: cutText((error instanceof Error ? error.message : String(error)), 500) }; }
  });
  kettu.on("memory.getSessionContext", async (/** @type {Input} */ request) => {
    try { return await (await runtime()).memoryBackend.getSessionContext(request && request.scope, request || {}); }
    catch { return { kind: "entries", entries: [], total: 0 }; }
  });
  kettu.on("memory.list", async (/** @type {Input} */ request) => (await (await runtime()).memoryBackend.list(request && request.scope, request || {})));
  kettu.on("memory.get", async (/** @type {Input} */ request) => (await (await runtime()).memoryBackend.get(request && request.scope, request && request.id)));
  kettu.on("memory.create", async (/** @type {Input} */ request) => {
    try { return await (await runtime()).memoryBackend.create(request && request.scope, request && request.draft, request && request.source); }
    catch (error) { return { ok: false, code: "failed", message: cutText((error instanceof Error ? error.message : String(error)), 500) }; }
  });
  kettu.on("memory.update", async (/** @type {Input} */ request) => {
    try { return await (await runtime()).memoryBackend.update(request && request.scope, request && request.id, request && request.draft, request && request.source); }
    catch (error) { return { ok: false, code: "failed", message: cutText((error instanceof Error ? error.message : String(error)), 500) }; }
  });
  kettu.on("memory.delete", async (/** @type {Input} */ request) => {
    try { return await (await runtime()).memoryBackend.delete(request && request.scope, request && request.id); }
    catch (error) { return { ok: false, code: "failed", message: cutText((error instanceof Error ? error.message : String(error)), 500) }; }
  });
  kettu.on("settings.changed", async () => { if (api) await api.close(); api = undefined; });
}
