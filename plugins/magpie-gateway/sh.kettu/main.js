// @ts-check
"use strict";

/** @typedef {import('../src/types').Host} Host */
/** @typedef {import('../src/types').Input} Input */
/** @typedef {import('../src/types').Result} Result */
const MAX_BYTES = 256 * 1024;
// Only tools/list can exceed the single-response limit. The budget spans every page.
const MCP_LIST_BYTES = 4 * 1024 * 1024;
const MCP_LIST_PAGES = 32;
const MCP_LIST_TOOLS = 4096;
// Leave room for the frame, status and preferences in Kettu's 1 MiB messages.
const MCP_MESSAGE_BYTES = 960 * 1024;
/** @typedef {{ id: number, remaining: number, reads: number, deadline: number, session: string, authorization?: string }} McpListing */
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
function oversizedResponse() { return fail("RESPONSE_INVALID", "Response exceeds text limit", { tooLarge: true }); }
/** @param {string} body @param {Input} [options] @returns {Result} */
function parseResponse(body, options = {}) {
  try {
    if (typeof body !== "string") return fail("RESPONSE_INVALID", "Expected response text");
    if (bytes(body) > Math.min(options.maxBytes || MAX_BYTES, MAX_BYTES)) return oversizedResponse();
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
function invalidList() { return fail("MCP_LIST_INVALID", "Invalid MCP tool list"); }
function largeList() { return fail("MCP_LIST_TOO_LARGE", "MCP tool list limit exceeded"); }
function incompleteList() { return fail("MCP_LIST_INCOMPLETE", "Incomplete MCP pagination"); }
/** @param {Result} value */
function fitsMcpMessage(value) { return utf8Length(JSON.stringify(value)) <= MCP_MESSAGE_BYTES; }

/** Accept only the response to this request. Notifications on an event stream
 * are informational and never trigger a request or a tool call.
 * @param {string} data @param {number} id @param {boolean} events @returns {Result|null} */
function mcpListMessage(data, id, events) {
  let rpc;
  try { rpc = JSON.parse(data); }
  catch { return fail("MCP_LIST_BAD_JSON", "Invalid MCP response JSON"); }
  if (!object(rpc) || rpc.jsonrpc !== "2.0") return invalidList();
  if (events && !("id" in rpc) && text(rpc.method) && !("result" in rpc) && !("error" in rpc)) return null;
  if ("method" in rpc || (rpc.id !== id && !(rpc.id === null && "error" in rpc))) return invalidList();
  if ("error" in rpc) {
    if ("result" in rpc || !object(rpc.error) || !Number.isInteger(rpc.error.code) || typeof rpc.error.message !== "string") return invalidList();
    return fail("MCP_LIST_RPC_ERROR", "Gateway rejected MCP tools/list");
  }
  if (!object(rpc.result) || rpc.result.isError === true || !Array.isArray(rpc.result.tools)) return invalidList();
  return { result: rpc.result };
}

/** Consume complete SSE events, including CRLF split over reads. A stream can
 * remain open after the JSON-RPC answer, so don't wait for EOF to return it.
 * @param {number} id */
function mcpEvents(id) {
  /** @type {string[]} */ const line = [];
  /** @type {string[]} */ const data = [];
  let cr = false;
  /** @param {string} chunk @returns {Result|null} */
  return chunk => {
    if (!chunk) return null;
    let start = cr && chunk[0] === "\n" ? 1 : 0;
    cr = chunk.endsWith("\r");
    const newline = /\r\n?|\n/g;
    newline.lastIndex = start;
    let match;
    while ((match = newline.exec(chunk))) {
      line.push(chunk.slice(start, match.index));
      const field = line.join("");
      line.length = 0;
      start = newline.lastIndex;
      if (field === "" && data.length) {
        const message = mcpListMessage(data.join("\n"), id, true);
        data.length = 0;
        if (message) return message;
      } else if (field === "data" || field.startsWith("data:")) {
        data.push(field.slice(field[5] === " " ? 6 : 5));
      }
    }
    if (start < chunk.length) line.push(chunk.slice(start));
    return null;
  };
}

/** @param {Result} response @param {McpListing} listing
 * @param {() => Promise<{data: string, done: boolean}>} read @returns {Promise<Result>} */
async function readMcpPage(response, listing, read) {
  const headers = response.headers || {};
  const session = headers["mcp-session-id"] ?? headers["Mcp-Session-Id"] ?? headers["MCP-Session-Id"];
  if (session !== undefined) {
    // Never copy arbitrary response headers. A session belongs to this one list only.
    if (typeof session !== "string" || !/^[\x21-\x7e]{1,512}$/.test(session) || (listing.session && listing.session !== session)) return invalidList();
    listing.session = session;
  }
  if (Number(headers["content-length"] ?? headers["Content-Length"]) > listing.remaining) return largeList();
  const type = str(headers["content-type"] || headers["Content-Type"]).split(";")[0].trim().toLowerCase();
  const events = type === "text/event-stream" ? mcpEvents(listing.id) : null;
  if (type && !events && type !== "application/json" && !type.endsWith("+json")) return invalidList();
  /** @type {string[]} */ const parts = [];
  let first = true;
  for (;;) {
    // Also bound empty keepalives and very small parts. Kettu's text mode
    // always returns complete characters, including at a UTF-8 byte boundary.
    if (++listing.reads > 8192) return largeList();
    const part = await read();
    if (!object(part) || typeof part.data !== "string" || typeof part.done !== "boolean") return invalidList();
    listing.remaining -= utf8Length(part.data);
    if (listing.remaining < 0) return largeList();
    const data = first ? part.data.replace(/^\uFEFF/, "") : part.data;
    if (part.data) first = false;
    if (events) {
      const message = events(data);
      if (message) return message;
    } else if (data) parts.push(data);
    if (part.done) break;
  }
  return events ? invalidList() : mcpListMessage(parts.join(""), listing.id, false) || invalidList();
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
  { id: "accounts", label: "账号", icon: "user" },
  { id: "usage", label: "用量", icon: "clock" },
  { id: "models", label: "模型", icon: "code" },
  { id: "skill", label: "Skill", icon: "file" },
  { id: "mcp", label: "MCP", icon: "tool" },
  { id: "memory", label: "记忆", icon: "database" }
];
// Provider logos are intentionally not replaced by unrelated native glyphs.
// Magpie exposes its configured artwork, but Kettu's list row icon accepts only VIEW_ICONS.
const VIEW_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const ACTION_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
/** How long a gateway reading is reused before the plugin asks again. */
const CACHE_MS = 60000;
const PAGE_SIZE = 10;
/** The plugin's own HTML panel: the `custom` view Kettu draws itself (the session side panel and
 * the left sidebar page), the plain list that stands in where it cannot, the slot whose compact
 * line sits under the composer, and where the panel keeps its own switches between openings.
 * The plugin page (`status`) is a native detail view of its own. */
const PANEL_VIEW = "dashboard";
const PANEL_LIST = "dashboard-list";
const STATUS_VIEW = "status";
const PLUGIN_VERSION = "0.22.12";
/** Set by the Kettu binding: lets a status refresh retry the native companion after a cooldown. */
/** @type {(() => void)|null} */ let nativeRetryHook = null;
/** Most a plugin-page read waits on the gateway; the page answers with its last counts instead of stalling. */
const STATUS_READ_TIMEOUT_MS = 5000;
const STATUS_BUDGET_MS = 8000;
const STATUS_REFRESH_SECONDS = 60;
/** How long the plugin page reuses the summaries it just read when Kettu asks again at once. */
const STATUS_SNAPSHOT_MS = 10000;
/** @template T @param {number} deadline @param {() => Promise<T>} read @returns {Promise<T|null>} */
async function beforeDeadline(deadline, read) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  let timer;
  try {
    return await Promise.race([read(), new Promise((resolve) => { timer = setTimeout(() => resolve(null), remaining); })]);
  } finally { clearTimeout(timer); }
}
const QUOTA_STATUS_SLOT = "quota-status";
const ISLAND_SLOT = "quota-island";
const PANEL_KEY = "panel";
/** How many accounts the quota module is sent across all providers; each provider says how many it left out. */
const FX_FALLBACK = 7.2;
const FX_TTL_MS = 12 * 60 * 60 * 1000;
const FX_RETRY_MS = 10 * 60 * 1000;
const FX_URL = "https://open.er-api.com/v6/latest/USD";
/** Model-provider injection and command mapping: Kettu keeps what the plugin registers while it is on. */
const INJECT_KEY = "inject";
const INJECT_SCHEDULE = "magpie-auto-inject";
const INJECT_ID = "magpie";
const INJECT_NAME = "Magpie";
const INJECT_KEY_SETTING = "credential";
const INJECT_PROTOCOLS = ["anthropic", "chat", "responses", "gemini"];
const INJECT_MINUTES_MAX = 1440;
const COMMANDS_KEY = "commands";
const COMMAND_SYNC_MS = 120000;
/** Tier 3 native companion: the plugin's own program (sh.kettu/bin/) that gives the QuickJS
 * script what the sandbox cannot do — the LAN address, local port and proxy checks, gateway
 * health checks and, after an explicit user click, bounded file exports and clipboard copies.
 * It is started on demand, never on a timer, and every feature falls back cleanly when the
 * program is absent (an older Kettu, a phone, a broken binary). */
const NATIVE_REQUESTS = ["lan", "probe", "gatewayProbe", "proxy", "portIsFree", "writeFile", "readFile", "copy"];
/** Short timeouts: these are local answers, so anything slower falls back instead of stalling. */
const NATIVE_TIMEOUT_MS = 4000;
/** How many times the script asks Kettu to start the program again after it ended by itself. */
const NATIVE_RESTART_MAX = 2;
/** A restart waits longer each time: 1s, 2s (never more than a few seconds). */
const NATIVE_RESTART_BASE_MS = 1000;
/** Same UTF-8 byte limit as the companion. */
const EXPORT_MAX_BYTES = 200000;
/** Destination chosen in plugin settings for exports ("" = the program's default: Downloads, else home). */
const EXPORT_DIR_SETTING = "exportDir";
/** Setting that names a local text file (a Skill export, a memory list) to import into the app. */
const IMPORT_FILE_SETTING = "importFile";
const MEMORY_TAG_KEY = "memory-tag";
const MEMORY_TAG_REFRESH_MS = 1800000;
const MEMORY_TAG_WORDS = /(?:记住|记一下|记下|记忆|偏好|以后|下次|默认|规则|习惯|标签|remember|memory|prefer|preference|from now on|note that)/i;
/** Skill/MCP command names must be valid Kettu command names (letters, digits, . _ -, 1-64, no edge punctuation). */
const COMMAND_NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/;
/** Models Kettu filters out of agent menus by name: images, speech, embeddings and the like. */
const NON_CHAT_MODEL_RE = /(?:^|[/:_.-])(?:text-embedding|embedding|embed|rerank|whisper|tts|transcribe|realtime|gpt-audio|audio-preview|dall-e|gpt-image|chatgpt-image|imagine-image|imagine-video|image-gen|imagen|veo(?=$|[/:_.-]|\d)|moderation|sora|suno|midjourney|flux|ideogram|recraft|kling(?=$|[/:_.-]|\d)|stable-diffusion|sdxl|seedream|seedance|bge-|m3e-|jina-embeddings|(?:image|video)(?=$|[/:_.-]))/i;
/** The injection switches and the last results, only what the plugin sent. @param {unknown} raw @returns {Result} */
function injectState(raw) {
  const value = object(raw) ? raw : {};
  const stamp = (/** @type {unknown} */ v) => typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : "";
  /** @param {unknown} item */
  const outcome = (item) => {
    if (!object(item)) return null;
    return {
      ...(INJECT_PROTOCOLS.includes(item.protocol) ? { protocol: item.protocol } : {}),
      at: stamp(item.at), ok: item.ok === true, count: Number.isInteger(item.count) && item.count >= 0 ? item.count : 0,
      provider: cutText(str(item.provider), 80), reason: ["manual", "auto", "fetch"].includes(str(item.reason)) ? str(item.reason) : "",
      error: cutText(str(item.error).replace(/\s+/g, " "), 200)
    };
  };
  return {
    protocol: INJECT_PROTOCOLS.includes(str(value.protocol)) ? str(value.protocol) : "anthropic",
    autoMinutes: Number.isInteger(value.autoMinutes) && value.autoMinutes >= 0 && value.autoMinutes <= INJECT_MINUTES_MAX ? value.autoMinutes : 0,
    ...(INJECT_PROTOCOLS.includes(value.lastProtocol) ? { lastProtocol: value.lastProtocol } : {}),
    last: outcome(value.last), fetched: outcome(value.fetched)
  };
}
/** Where Kettu reaches a gateway protocol: the gateway serves every version under /v1 (gemini: /v1beta).
 * @param {unknown} origin @param {string} protocol @returns {string} */
function injectProviderBase(origin, protocol) {
  const clean = originOf(origin);
  if (!clean) return "";
  const version = protocol === "gemini" ? "/v1beta" : "/v1";
  return clean + version;
}
/** "30m" or "2h" for a whole number of minutes; null when out of range. @param {unknown} minutes */
function injectIntervalText(minutes) {
  const value = typeof minutes === "number" ? minutes : NaN;
  if (!Number.isInteger(value) || value < 1 || value > INJECT_MINUTES_MAX) return null;
  return `${value}m`;
}
/** Minutes of a schedule text such as "30m" or "2h"; null when unreadable. @param {unknown} text @returns {number|null} */
function injectIntervalMinutes(text) {
  const match = /^([1-9]\d{0,5})(m|h)$/.exec(str(text).trim());
  if (!match) return null;
  return Number(match[1]) * (match[2] === "h" ? 60 : 1);
}
/** The gateway's model rows as provider models Kettu accepts: 1-500 chat-capable ids with bounded numbers.
 * @param {unknown} rows @returns {Result[]} */
function providerModelsFromGateway(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const seen = new Set();
  /** @param {Input} row @returns {Result|null} */
  const model = (row) => {
    if (!object(row)) return null;
    const id = str(row.id).trim();
    if (!id || id.length > 256 || /\s/.test(id) || /[\x00-\x1f\x7f]/.test(id) || seen.has(id)) return null;
    if (NON_CHAT_MODEL_RE.test(id)) return null;
    seen.add(id);
    /** @type {Result} */ const out = { id };
    const name = str(row.name || row.display_name).replace(/\s+/g, " ").trim();
    if (name && name !== id && name.length <= 128) out.name = name;
    for (const key of ["context_window", "context_length", "max_input_tokens"]) {
      const value = row[key];
      if (out.contextWindow === undefined && Number.isInteger(value) && value >= 1 && value <= 1e8) out.contextWindow = value;
    }
    if (Number.isInteger(row.max_output_tokens) && row.max_output_tokens >= 1 && row.max_output_tokens <= 1e8) out.maxOutputTokens = row.max_output_tokens;
    if (typeof row.reasoning === "boolean") out.reasoning = row.reasoning;
    return out;
  };
  const models = [];
  for (const row of list) {
    const item = model(row);
    if (item) models.push(item);
    if (models.length >= 500) break;
  }
  return models;
}
/** The registration Kettu's providers.register takes for the plugin's one provider.
 * @param {Input[]} gatewayModels @param {Input} [options] @returns {Result} */
function providerRegistration(gatewayModels, options = {}) {
  const origin = originOf(options.origin);
  if (!origin) return fail("CONFIG_INVALID", "Expected an exact gateway origin; save it in the plugin settings");
  const protocol = INJECT_PROTOCOLS.includes(str(options.protocol)) ? str(options.protocol) : "anthropic";
  const models = providerModelsFromGateway(gatewayModels);
  const baseUrl = injectProviderBase(origin, protocol);
  if (!baseUrl) return fail("CONFIG_INVALID", "Expected an exact gateway origin; save it in the plugin settings");
  return {
    version: 1, ok: true,
    registration: {
      id: INJECT_ID, name: INJECT_NAME, protocol, baseUrl, auth: "bearer",
      keySetting: INJECT_KEY_SETTING, models
    },
    count: models.length
  };
}
/** One safe front-matter description line from any text: printable, one line, at most 300 characters. @param {unknown} value */
function commandLine(value) {
  const clean = str(value).replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return cutText(clean, 300);
}
/** The slash command text of a Magpie Library skill: it loads SKILL.md through the plugin's gateway tool.
 * @param {string} name @param {string} [description] @returns {string} */
function skillCommandText(name, description = "") {
  const desc = commandLine(description);
  const title = commandLine(`Magpie skill ${name}${desc ? ": " + desc : ""}`);
  return `---\ndescription: ${JSON.stringify(title)}\n---\nUse the Magpie skill "${name}" from the Magpie gateway Library. Load its SKILL.md through the magpie_gateway__read_skill tool with {"name":${JSON.stringify(name)}}. The skill is read through the gateway and is not installed on this computer. Then follow the skill's instructions for the user's request.\n\nUser request after the command: {{arguments}}\n`;
}
/** The slash command text of a Magpie MCP server: tools are discovered and called through the plugin's tools.
 * @param {string} name @param {number} [toolCount] @returns {string} */
function mcpCommandText(name, toolCount = 0) {
  const title = commandLine(`Magpie MCP server ${name}${toolCount > 0 ? ` (${toolCount} tools)` : ""} through the gateway`);
  return `---\ndescription: ${JSON.stringify(title)}\n---\nUse the Magpie MCP server "${name}" through the Magpie gateway; nothing is installed on this computer. First call magpie_gateway__list_mcp_tools with {"server":${JSON.stringify(name)}} to see its tools (for large lists use query or limit, passing nextOffset as offset until null), then call the needed tool through magpie_gateway__call_mcp with {"server":${JSON.stringify(name)},"tool":"<tool name>","arguments":"<JSON object of arguments>"}. Then answer the user's request.\n\nUser request after the command: {{arguments}}\n`;
}
/** Slash commands mapped from the gateway's Library skills and MCP servers. Names stay valid for Kettu;
 * MCP commands get the "mcp-" prefix so they cannot shadow a skill of the same name.
 * @param {Input} catalog @returns {{ name: string, text: string }[]} */
function buildCommandPlan(catalog) {
  const skills = Array.isArray(catalog && catalog.skills) ? catalog.skills : [];
  const servers = Array.isArray(catalog && catalog.servers) ? catalog.servers : [];
  /** @type {{ name: string, text: string }[]} */ const out = [];
  const taken = new Set();
  for (const skill of skills) {
    const name = str(skill && skill.name).trim();
    if (!COMMAND_NAME_PATTERN.test(name) || taken.has(name.toLowerCase())) continue;
    taken.add(name.toLowerCase());
    out.push({ name, text: skillCommandText(name, str(skill.description)) });
  }
  for (const server of servers) {
    const base = str(server && server.name).trim();
    const name = `mcp-${base}`;
    if (!COMMAND_NAME_PATTERN.test(name) || taken.has(name.toLowerCase())) continue;
    taken.add(name.toLowerCase());
    const count = Number.isInteger(server.toolCount) && server.toolCount >= 0 ? server.toolCount : 0;
    out.push({ name, text: mcpCommandText(base, count) });
  }
  return out;
}
/** Kettu slot IDs are harness or harness~account. Use only a known product token,
 * never the account suffix, a model name, a session ID or tool-supplied headers.
 * Magpie's AgentOf reads the first User-Agent product, including on the MCP Hub.
 * @param {unknown} slot */
function callerProduct(slot) {
  if (typeof slot !== "string") return "";
  const match = /^(codex|claude-code|claude|hermes|gemini-cli|gemini|opencode|pi|goose|cursor|droid|kimi|copilot|qwen|omp)(?:~[A-Za-z0-9_.-]+)?$/.exec(slot);
  return match ? match[1] : "";
}
/** Kettu source tag plus reserved tags mapping project and Bot layers onto shared Magpie memory. */
const MEMORY_SOURCE_TAG = "kettu";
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
/** A legacy Kettu project key ends in host hashes; remove only that known suffix for display.
 * Hashed/truncated keys cannot always recover the original name, so known projectName wins.
 * @param {string} tag @returns {string} */
function memoryProjectFallback(tag) {
  const key = tag.slice(MEMORY_PROJECT_PREFIX.length);
  if (!key) return "未命名";
  const stripped = key.replace(/(?:-[a-f0-9]{12}|-[a-f0-9]{8}){1,2}$/i, "");
  // Hashed portable keys such as `p-063b8d90a6e2` would strip down to `p`; keep the key readable.
  return stripped && stripped.length > 2 && stripped !== "project" ? stripped : key;
}
/** A Kettu Bot id is `bot-<id>`; the reserved tag repeats the prefix. A long or sanitized id may end
 * in a hash that is dropped for display. A known botName always wins.
 * @param {string} tag @returns {string} */
function memoryBotFallback(tag) {
  const key = tag.slice(MEMORY_BOT_PREFIX.length);
  if (!key) return "未命名";
  if (/^bot-/i.test(key)) return key.replace(/^bot-/i, "") || key;
  const stripped = key.replace(/(?:-[a-f0-9]{12}|-[a-f0-9]{8}){1,2}$/i, "");
  return stripped && stripped.length > 2 && stripped !== "bot" ? stripped : key;
}
/** The Kettu layer, using observed project and Bot display names rather than generic labels.
 * @param {unknown} tags @param {Map<string, string>} [projectNames] @param {Map<string, string>} [botNames] @returns {string} */
function memoryLayerLabel(tags, projectNames = new Map(), botNames = new Map()) {
  const list = (Array.isArray(tags) ? tags : []).map(str);
  const projects = list.filter((tag) => tag.startsWith(MEMORY_PROJECT_PREFIX));
  const bots = list.filter((tag) => tag.startsWith(MEMORY_BOT_PREFIX));
  const names = [...new Set(projects.map((tag) => projectNames.get(tag) || memoryProjectFallback(tag)))];
  const botLabel = "Bot " + [...new Set(bots.map((tag) => botNames.get(tag) || memoryBotFallback(tag)))].join("、");
  if (projects.length) return "项目 " + names.join("、") + (bots.length ? " + " + botLabel : "");
  if (bots.length) return botLabel;
  return "全局";
}
/** Project badges use Kettu's native red tone.
 * @param {unknown} tags @returns {string} */
function memoryLayerTone(tags) {
  const list = (Array.isArray(tags) ? tags : []).map(str);
  return list.some((tag) => tag.startsWith(MEMORY_PROJECT_PREFIX)) ? "danger" : "success";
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
/** Match only the tool suffix; keep its full wire name for display and calls.
 * @param {Result[]} tools @param {string} query */
function matchingTools(tools, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return tools;
  return tools.filter(tool => {
    const name = str(tool.name);
    const suffix = name.slice(name.indexOf("__") + 2).toLowerCase();
    return terms.every(term => suffix.includes(term));
  });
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
/** The plain list a find form or a detail of the native list returns to.
 * @returns {string} */
function panelView() { return PANEL_LIST; }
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
  const original = body;
  let why = "";
  const lastBreak = body.lastIndexOf("\n");
  const lastLine = body.slice(lastBreak + 1);
  const whyAt = lastLine.indexOf(" (why: ");
  if (whyAt >= 0 && lastLine.endsWith(")")) {
    why = lastLine.slice(whyAt + 7, -1);
    body = (lastBreak >= 0 ? body.slice(0, lastBreak + 1) : "") + lastLine.slice(0, whyAt);
  }
  const time = Date.parse(stamp[1]);
  const entry = { id: m[1], kind: m[2], where, tags, pinned, text: body, why, updatedAt: Number.isFinite(time) && time >= 0 ? time : 0 };
  // Keep ambiguous text for duplicate checks only, not for JSON exports or panel messages.
  if (original !== body) Object.defineProperty(entry, "originalText", { value: original });
  return entry;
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
/** Local clock as HH:MM. @param {number} ms @returns {string} */
function clockHM(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (/** @type {number} */ n) => (n < 10 ? "0" : "") + n;
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** Time until a reset in a compact h / m phrase for the status tooltip: 距 3h 20m, 距 4d 4h, 距 25m,
 * or 已到点 / due once it has passed. @param {unknown} iso @param {boolean} zh @param {number} [now] @returns {string} */
function resetDistanceCompact(iso, zh, now = Date.now()) {
  if (typeof iso !== "string" || !iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.max(0, Math.ceil((date.getTime() - now) / 60000));
  if (minutes <= 0) return zh ? "已到点" : "due";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  /** @type {string[]} */ const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (rest > 0 || !parts.length) parts.push(`${rest}m`);
  return `${zh ? "距 " : "in "}${parts.join(" ")}`;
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
/** Share of a model's prompt tokens read from its cache, as a whole percent: cache reads over
 * uncached input, cache reads and cache writes. Null when there were no prompt tokens.
 * @param {number} input @param {number} cacheRead @param {number} cacheWrite @returns {number|null} */
function cachePercent(input, cacheRead, cacheWrite) {
  const prompt = input + cacheRead + cacheWrite;
  return prompt > 0 ? Math.round(cacheRead / prompt * 100) : null;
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
/** @param {Result} model @param {string} side */
function modelModalities(model, side) { return object(model.modalities) && Array.isArray(model.modalities[side]) ? model.modalities[side] : []; }
/** The reasoning levels a model supports, the most capable last. @param {Result} model @returns {string[]} */
function reasoningLevels(model) {
  if (Array.isArray(model.supported_reasoning_levels) && model.supported_reasoning_levels.length) return model.supported_reasoning_levels;
  return Array.isArray(model.reasoning_levels) ? model.reasoning_levels : [];
}
/** What a model can do beyond plain text, one item each: reasoning with its top level, tools and
 * non-text modalities. This is the row's small text, so nothing is merged or cut.
 * @param {Result} model @returns {string} */
function modelCapabilities(model) {
  const parts = [];
  const capabilities = Array.isArray(model.capabilities) ? model.capabilities : [];
  const levels = reasoningLevels(model);
  if (model.reasoning === true || levels.length) parts.push(levels.length ? `推理 ${levels[levels.length - 1]}` : "推理");
  if (model.tool_call === true || capabilities.includes("tool_use")) parts.push("工具");
  const input = modelModalities(model, "input"), output = modelModalities(model, "output");
  for (const item of input) if (item !== "text" && MODALITY_NAMES[item]) parts.push(MODALITY_NAMES[item]);
  for (const item of output) if (item !== "text" && MODALITY_NAMES[item]) parts.push(MODALITY_NAMES[item] + "输出");
  if (!input.length && capabilities.includes("vision")) parts.push("图片");
  return [...new Set(parts)].join(" · ");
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
 * @param {Result[]} entries @returns {Result[]} */
function panelMemories(entries) {
  return entries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    scope: entry.where,
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    updated: new Date(entry.updatedAt).toISOString(),
    text: entry.text,
    why: entry.why
  }));
}
/** @param {Input} window @returns {number|null} */
function quotaPercent(window) {
  if (window.text || window.unlimited) return null;
  const used = num(window.used), remaining = num(window.remaining);
  return used !== null ? Math.max(0, Math.min(100, used)) : remaining !== null ? 100 - Math.max(0, Math.min(100, remaining)) : null;
}
/** @param {Input} window */
function quotaLeft(window) { const used = quotaPercent(window); return used === null ? 100 : 100 - used; }
/** Kettu timestamps are epoch milliseconds. Magpie also accepts seconds and ISO dates.
 * @param {unknown} value */
function quotaTime(value) {
  const time = typeof value === "number" ? (value < 1e11 ? value * 1000 : value)
    : /^\d{4}-\d\d-\d\dT/.test(str(value)) ? Date.parse(str(value)) : NaN;
  return Number.isFinite(time) && time > 0 && time <= 8640000000000000 ? Math.trunc(time) : null;
}
/** @type {Record<string, string>} */
const QUOTA_BRANDS = {
  chatgpt: "codex", openai: "codex", anthropic: "claude", "claude-code": "claude", google: "gemini", "gemini-cli": "gemini",
  agy: "antigravity", "agy-cli": "antigravity", "github-copilot": "copilot", "copilot-cli": "copilot", "kimi-code": "kimi",
  zhipu: "glm", "grok-build": "grok", "minimax-code": "minimax", "qwen-code": "qwen", "cursor-cli": "cursor"
};
const TOTAL_CREDITS = /^(?:total\s+(?:credits?|points?)|总积分|总额度|总点数)$/i;
/** A public model or provider identifier, never a free-form gateway display string.
 * @param {unknown} value */
function quotaLabel(value) {
  const label = str(value).trim();
  return text(label, 70) && /^[\w\u3400-\u9fff][\w\u3400-\u9fff .+()/:-]*$/.test(label)
    && !/(?:\bBearer\b|\b(?:sk|ghp|gho|github_pat)[-_.]|[A-Za-z0-9_-]{40}|:\/\/)/i.test(label) ? label : "";
}
/** @param {string} unit */
function quotaUnit(unit) {
  if (/^(credits?|points?|积分|点数)$/i.test(unit)) return "credits";
  if (/^(tokens?|令牌)$/i.test(unit)) return "tokens";
  if (/^(requests?|次)$/i.test(unit)) return "requests";
  if (/^(?:[$]|USD)$/i.test(unit)) return "USD";
  if (/^(?:[¥￥]|CNY|RMB|元)$/i.test(unit)) return "CNY";
  if (unit === "€") return "EUR";
  if (unit === "£") return "GBP";
  return /^[a-z]{3}$/i.test(unit) ? unit.toUpperCase() : "";
}
/** A wallet can be a formatted account balance or a numeric window in its own unit.
 * @param {unknown} value @param {string} [unit] */
function quotaBalance(value, unit = "") {
  let amount = num(value);
  if (amount === null) {
    const match = /^([^\d.,+\-\s]+)?\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([^\d.,+\-\s]+)?$/.exec(str(value).trim());
    if (!match || (match[1] && match[3])) return null;
    unit = match[1] || match[3] || unit;
    amount = Number(match[2].replace(/,/g, ""));
  }
  const currency = quotaUnit(unit);
  return currency && Number.isFinite(amount) ? { label: "Balance", amount, currency } : null;
}
/** The popover keeps only recognized window kinds. A scoped key must end in the
 * kind and its label must use Kettu's " · " separator, or sibling packs/models collapse.
 * @param {Input} w @param {number} observedAt @param {boolean} hasTotal @returns {Result|null} */
function planLimit(w, observedAt, hasTotal) {
  const name = str(w.name).trim();
  if (w.unlimited || w.text || w.notReadSince || /estimate|估算|预估/i.test(name)) return null;
  const limit = num(w.limit), amount = num(w.amount);
  if ((limit !== null && limit <= 0) || (amount !== null && amount < 0)) return null;
  const used = limit !== null && amount !== null ? Math.min(100, amount / limit * 100) : quotaPercent(w);
  if (used === null) return null;
  let unit = quotaUnit(str(w.unit).trim()), extra = w.aside === true, window = "usage", label = "Usage";
  const short = shortWindowName(name);
  const total = TOTAL_CREDITS.test(name);
  const base = /^(?:(?:(?:base|plan|basic)\s+)?(?:credits?|points?)|(?:基础|套餐|基本)?积分)$/i.test(name);
  const bonus = /^(?:(?:extra|bonus|additional)\s+(?:credits?|points?)|(?:额外|附加|加量包)积分)$/i.test(name);
  const models = [w.model, ...(Array.isArray(w.models) ? w.models : [])].map(quotaLabel).filter(Boolean);
  let scope = quotaLabel(w.pool) || models[0] || "";
  if (/^(?:5\s*(?:h|小时)|five_hour|rolling)$/i.test(short)) { window = "five_hour"; label = "5h"; }
  else if (/^(?:7\s*(?:d|天)|seven_day|weekly|week)$/i.test(short)) { window = "seven_day"; label = "7d"; }
  else if (total || base || bonus || unit === "credits") {
    if ((extra || hasTotal) && !total && !base && !bonus) return null; // Individual gifts are already in the pack.
    unit = "credits";
    window = "resource_pack";
    label = total ? "Total credits" : "Credits";
    if (bonus || (base && (hasTotal || extra))) {
      scope = bonus ? "Extra credits" : "Base credits";
      extra = true;
    }
  } else if (unit === "tokens" || /\btokens?\b/i.test(name)) {
    unit = "tokens";
    label = "Tokens";
    const model = name.length <= 100 ? quotaLabel(name.replace(/^tokens?\b[\s:·-]*|[\s:·-]+tokens?$/ig, "")) : "";
    if (!models.length && model && !w.pool) models.push(model);
    scope = quotaLabel(w.pool) || models[0] || "";
  } else if (/^(month(?:ly)?|每月)$/i.test(name)) { window = "monthly"; label = "Monthly"; }
  else if (/^(annual|yearly|每年)$/i.test(name)) { window = "annual"; label = "Annual"; }
  else if (extra || w.group) return null;
  else scope = scope || quotaLabel(name);
  if (scope) {
    const prefix = scope === "Base credits" ? "base" : scope === "Extra credits" ? "extra" : shortHash(scope.toLowerCase());
    window = prefix + "_" + window;
    label += " · " + scope;
  }
  const usedPercent = Math.round(used * 100) / 100;
  // The gateway omits a zero amount. Never infer an absolute count from a rounded percentage.
  const count = amount ?? (used === 0 ? 0 : null);
  return {
    window, label, usedPercent, resetsAt: quotaTime(w.resetsAt), observedAt,
    state: usedPercent >= 100 ? "reached" : usedPercent >= 90 ? "warning" : "ok",
    ...(count !== null && limit !== null && unit ? { amount: { used: count, total: limit, unit } } : {}),
    ...(models.length ? { models: [...new Set(models)].slice(0, 32) } : {}), ...(extra ? { extraUsage: true } : {})
  };
}
/** Private projection of the kept readings. Never forward account labels, pins, vendor
 * errors, raw displays or a provider's untrusted route to Kettu's quota cards.
 * @param {Input[]} items @param {number} now */
function planAccounts(items, now, complete = false) {
  /** @type {Map<string, Input>} */ const accounts = new Map();
  for (const item of items) {
    const provider = quotaLabel(str(item.provider).split("/").pop()).toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    const brand = /^[a-z0-9][a-z0-9-]{0,31}$/.test(provider) ? (Object.prototype.hasOwnProperty.call(QUOTA_BRANDS, provider) ? QUOTA_BRANDS[provider] : provider) : "magpie";
    const user = str(item.user).trim();
    const email = text(user, 320) && /^[^\s@*…]+@[^\s@*…]+$/.test(user) ? user.toLowerCase() : "";
    const key = email ? "kettu:quota-account:v1\0" + (complete ? str(item.provider) : brand) + "\0" + email
      : "magpie\0" + (complete ? str(item.provider) : brand) + "\0" + (str(item.pin) || user || "#" + accounts.size);
    const observedAt = quotaTime(item.readAt) ?? quotaTime(item.asOf) ?? now;
    const windows = (Array.isArray(item.windows) && !item.error ? item.windows : []).filter(object);
    const hasTotal = windows.some((/** @type {Input} */ w) => TOTAL_CREDITS.test(str(w.name).trim()));
    /** @type {Map<string, Result>} */ const limits = new Map();
    const wallet = !item.error && quotaBalance(item.balance);
    const balances = wallet ? [wallet] : [];
    for (const w of windows) {
      if (w.balance != null && w.balance !== "") {
        const balance = quotaBalance(w.balance, str(w.unit).trim());
        if (balance && balances.length < 8 && (w.apart || !balances.some(b => b.currency === balance.currency && b.amount === balance.amount))) balances.push(balance);
        continue;
      }
      const limit = planLimit(w, observedAt, hasTotal);
      if (limit && !limits.has(limit.window)) limits.set(limit.window, limit);
      if (complete && !limit && !w.text && !w.notReadSince && (w.unlimited || num(w.limit) === 0 && num(w.amount) === 0)) {
        const name = quotaLabel(w.name) || "Usage", window = shortHash(name) + "_usage";
        limits.set(window, { window, label: name + (w.unlimited ? " · 无限（不可加总）" : " · 零容量"), usedPercent: w.unlimited ? null : 100,
          resetsAt: quotaTime(w.resetsAt), observedAt, state: w.unlimited ? "ok" : "reached",
          ...(!w.unlimited && quotaUnit(str(w.unit)) ? { amount: { used: 0, total: 0, unit: quotaUnit(str(w.unit)) } } : {}) });
      }
    }
    const empty = !limits.size && !balances.length;
    if (empty && !item.error && !item.readError && !complete) continue;
    const state = item.error || empty && !complete ? "error" : item.readError ? "stale" : "ready";
    const tier = /^(?:free|pro|plus|team|business|enterprise|ultra|max(?: \d+x)?)(?: plan)?$/i.test(str(item.plan)) ? item.plan : null;
    const shared = str(item.sharedBalance) || str(item.creditsPool);
    const reading = { key, email: !!email, brand, owner: str(item.provider), tier, last: item.last === true, observedAt, state, balances,
      shared: shared && (complete ? str(item.provider) : brand) + "\0" + shared, balanceAt: balances.length ? observedAt : 0,
      limits: [...limits.values()].sort((a, b) => Number(!!a.extraUsage) - Number(!!b.extraUsage)).slice(0, 16) };
    const previous = accounts.get(key);
    if (!previous) { accounts.set(key, reading); continue; }
    // A subscription and a separate wallet can have the same identity. Their clocks are independent.
    const [newer, older] = observedAt > previous.observedAt ? [reading, previous] : [previous, reading];
    const plan = newer.limits.length ? newer : older.limits.length ? older : newer.state === "error" ? older : newer;
    const money = newer.balanceAt >= older.balanceAt ? newer : older;
    accounts.set(key, { ...plan, ...(complete ? { state: newer.state === "ready" ? plan.state : newer.state } : {}), balances: money.balances, balanceAt: money.balanceAt, shared: money.shared });
  }
  // The gateway's last account is meaningful only within its own upstream. Resolve
  // ties before the host cap or shared-wallet filtering can hide another account.
  /** @type {Map<string, Input[]>} */ const byOwner = new Map();
  for (const account of accounts.values()) {
    const group = byOwner.get(account.owner);
    if (group) group.push(account);
    else byOwner.set(account.owner, [account]);
  }
  for (const group of byOwner.values()) {
    const last = group.filter(a => a.last);
    const selected = last.length ? last : group;
    if (selected.length === 1 && selected[0].state === "ready" && selected[0].limits.length) selected[0].selected = true;
  }
  // Apply Kettu's cap after de-duplication, giving usable readings priority over failures.
  const shared = new Set();
  return [...accounts.values()].sort((a, b) => Number(a.state === "error") - Number(b.state === "error") || (accounts.size > 64 ? Number(b.last) - Number(a.last) : 0))
    .filter(account => {
      if (!account.shared || !account.balances.length) return true;
      if (shared.has(account.shared)) account.balances = [];
      shared.add(account.shared);
      return complete || account.balances.length || account.limits.length;
    }).slice(0, complete ? Infinity : 64);
}
/** Shared display projection. Exact upstream IDs are deliberately not brand aliases.
 * Absolute amounts combine by metric/unit/models; the next future reset represents the pool.
 * @param {Input[]} items @param {number} now @returns {Input[]} */
function providerQuotas(items, now) {
  /** @type {Map<string, Input[]>} */ const groups = new Map();
  for (const account of planAccounts(items, now, true)) {
    const list = groups.get(account.owner) || [];
    list.push(account); groups.set(account.owner, list);
  }
  return [...groups].map(([owner, accounts]) => {
    /** @type {Map<string, Input>} */ const limits = new Map();
    /** @type {Map<string, Input>} */ const balances = new Map();
    let failed = 0, stale = 0, omitted = 0;
    accounts.forEach((account, index) => {
      if (account.state === "error") { failed++; return; }
      if (account.state === "stale") { stale++; return; }
      if (!account.limits.length && !account.balances.length) omitted++;
      for (const balance of account.balances) {
        const previous = balances.get(balance.currency);
        if (previous) previous.amount += balance.amount;
        else balances.set(balance.currency, { ...balance });
      }
      for (const limit of account.limits) {
        // Percent-only subscriptions retain individual windows, never an invented capacity.
        const key = JSON.stringify([limit.window, limit.amount?.unit, limit.models?.slice().sort(), limit.amount ? null : index]);
        const resetsAt = limit.resetsAt > now ? limit.resetsAt : null;
        const previous = limits.get(key);
        if (previous) {
          previous.amount.used += limit.amount.used; previous.amount.total += limit.amount.total;
          if (resetsAt !== null) previous.resetsAt = Math.min(previous.resetsAt ?? Infinity, resetsAt);
          previous.observedAt = Math.min(previous.observedAt, limit.observedAt);
          previous.usedPercent = previous.amount.total === 0 ? 100 : Math.min(100, Math.round(previous.amount.used / previous.amount.total * 10000) / 100);
          previous.state = previous.usedPercent >= 100 ? "reached" : previous.usedPercent >= 90 ? "warning" : "ok";
        } else limits.set(key, { ...limit, resetsAt, ...(limit.amount ? { amount: { ...limit.amount } } : {}),
          window: shortHash(key) + "_" + limit.window,
          label: limit.label + (limit.amount ? (limit.label.includes(" · ") ? "" : " · 合计") : " #" + (index + 1) + " · 账号窗口") });
      }
    });
    const excluded = failed + stale + omitted;
    const note = `${accounts.length} 账号 · 成功 ${accounts.length - failed - stale} · 失败 ${failed} · 陈旧 ${stale} · 未纳入 ${excluded}`;
    const overflow = Math.max(0, limits.size - 16), balanceOverflow = Math.max(0, balances.size - 8);
    return { owner, count: accounts.length, failed, stale, omitted,
      id: "summary-" + shortHash(owner), title: (quotaLabel(owner) || "Magpie") + " · " + note,
      brand: "magpie-summary", tier: "汇总 · 无绝对容量的窗口逐账号显示", pooled: { count: accounts.length }, selected: limits.size > 0,
      state: failed === accounts.length ? "error" : excluded || overflow || balanceOverflow ? "stale" : "ready",
      error: excluded || overflow || balanceOverflow ? note + (overflow ? ` · 另 ${overflow} 个窗口见账号详情` : "") + (balanceOverflow ? ` · 另 ${balanceOverflow} 种余额见账号详情` : "") : null,
      observedAt: Math.min(...accounts.map(a => a.observedAt), ...[...limits.values()].map(w => w.observedAt)),
      limits: [...limits.values()].slice(0, 16), balances: [...balances.values()].slice(0, 8) };
  });
}
/** Identify a provider by the registration receipt or Kettu's Magpie preset.
 * @param {Input} p @param {string} origin @param {Input|null} injected */
function quotaEndpoint(p, origin, injected) {
  if (!object(p) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(str(p.id)) || !object(p.endpoints) || !Array.isArray(p.models) || !p.models.length) return null;
  const protocols = Object.keys(p.endpoints);
  const preset = p.kind === "preset" && p.presetId === INJECT_ID;
  const registered = p.kind === "plugin" && injected?.ok && p.id === injected.provider && protocols.length === 1 && protocols[0] === injected.protocol;
  if (!preset && !registered) return null;
  const base = (/** @type {string} */ key) => str(p.endpoints[key]).replace(/\/$/, "");
  if (protocols.length && protocols.every(key => INJECT_PROTOCOLS.includes(key) &&
    (base(key) === injectProviderBase(origin, key) || (preset && key === "anthropic" && base(key) === origin)))) return "exact";
  // A different port is only a candidate for the preset's standard pair on
  // the same LAN host. Verify the catalog and each upstream below as well.
  const lan = /^(http:\/\/(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}):\d+$/.exec(origin);
  if (preset && lan && protocols.length === 2 && base("anthropic") === lan[1] + ":3425" && base("chat") === lan[1] + ":3425/v1") return "preset-port";
  return null;
}
/** Kettu 0.2.1 falls back from a window's models[] to the whole model family.
 * A named model pool instead scopes account windows to a distinct route prefix.
 * @param {Input} account @param {Input|null} provider @returns {Input[]|null} */
function routedLimits(account, provider) {
  const { owner, limits } = account;
  if (!account.selected || !provider?.owners.has(owner)) return null;
  if (provider.singleOwner) return limits;
  if (!/^[a-z][a-z0-9]{0,31}$/.test(owner) || /^(?:claude|gemini|gpt|openai|chatgpt|and|or)$/.test(owner)) return null;
  if (provider.models.some((/** @type {string} */ id) => !id.startsWith(owner + "/") && id.toLowerCase().split(/[^a-z0-9]+/).includes(owner))) return null;
  if (limits.some((/** @type {Input} */ w) => w.models || w.label.includes(" · ") && !(account.pooled && (w.extraUsage || /^[^·]+ · (?:合计|账号窗口)$/.test(w.label))))) return null;
  return limits.map((/** @type {Input} */ w) => ({ ...w, window: shortHash(owner) + "_" + w.window, label: w.label.replace(/ · (?:合计|账号窗口)$/, "").replace(" · ", " — ") + " · " + owner + " models" }));
}
/** Select the advertised account total, never sum its constituent/bonus buckets.
 * @param {Input} entry @returns {Input|null} */
function accountQuota(entry) {
  if (entry.error) return null;
  const windows = (Array.isArray(entry.windows) ? entry.windows : []).filter((/** @type {Input} */ w) => !w.aside && !w.text && !w.unlimited);
  const total = windows.find((/** @type {Input} */ w) => TOTAL_CREDITS.test(str(w.name).trim()));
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
/** `5 hours` → `5h`, `7 days` → `7d`: the short window name every quota view shows.
 * @param {string} name */
function shortWindowName(name) {
  return str(name).replace(/\b(\d+)\s*hours?\b/i, "$1h").replace(/\b(\d+)\s*days?\b/i, "$1d");
}
/** One percentage as the panel writes it. @param {number} value */
function quotaPercentText(value) {
  const [whole, fraction] = String(Number(Math.max(0, Math.min(100, value)).toFixed(2))).split(".");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "") + "%";
}
/** One bar of the plugin's own quota panel: a name, a used share, and what the share is of.
 * @param {string} name @param {unknown} used @param {unknown} remaining @param {Input} [extra] @returns {Result} */
function quotaPageBar(name, used, remaining, extra = {}) {
  const usedValue = num(used), remainingValue = num(remaining);
  return {
    name: cutText(shortWindowName(str(name)) || "额度", 80),
    used: usedValue === null ? null : Math.max(0, Math.min(100, usedValue)),
    remaining: remainingValue === null ? null : Math.max(0, Math.min(100, remainingValue)),
    ...extra
  };
}
/** One account of the plugin's own quota panel. The gateway reader has already redacted its name.
 * @param {Input} entry @returns {Result} */
function quotaPageAccount(entry) {
  /** @type {Result[]} */ const bars = [];
  const metric = accountQuota(entry);
  if (!entry.error && metric && metric.counted) {
    bars.push(quotaPageBar(metric.name, metric.used, metric.remaining, { total: metric.total === true, limit: metric.limit, amount: metric.amount, unit: metric.unit }));
  } else if (!entry.error && !/^(?:workbuddy|codearts|officeace)$/i.test(str(entry.provider))) {
    for (const window of windowSummaries([entry])) bars.push(quotaPageBar(window.name, window.used, window.remaining, { resetsAt: window.resetsAt }));
  }
  return {
    name: cutText(str(entry.user) || "未命名账号", 80), provider: cutText(str(entry.provider), 80), plan: cutText(str(entry.plan), 40),
    failed: !!entry.error, cached: !!entry.readError, balance: str(entry.balance), bars
  };
}
/** One provider of the plugin's own quota panel: its summary bars, then each account's own bars.
 * A provider with one account is that account, so its name goes in the header instead of a second
 * copy of the same bars. `shown` is how many of its accounts the panel gets.
 * @param {QuotaGroup} group @param {number} [shown] @returns {Result} */
function quotaPageGroup(group, shown = group.entries.length) {
  const summary = group.summary;
  /** @type {Result[]} */ const bars = [];
  if (summary.kind === "windows") for (const window of summary.windows) bars.push(quotaPageBar(window.name, window.used, window.remaining, { resetsAt: window.resetsAt }));
  else if (summary.kind === "count") bars.push(quotaPageBar(summary.label, summary.used, summary.remaining, { total: summary.unit === "credits", limit: summary.limit, amount: summary.amount, unit: summary.unit }));
  else if (summary.kind === "ratio") bars.push(quotaPageBar(summary.name || "额度", summary.used, summary.remaining, { resetsAt: summary.resetsAt }));
  return {
    id: cutText(group.provider, 80), provider: cutText(group.provider, 80), name: cutText(group.name || group.provider, 80), plan: cutText(group.plan, 40),
    kind: str(summary.kind), accounts: group.entries.length, errors: group.errors, cached: group.entries.some((/** @type {Input} */ entry) => entry.readError),
    balance: group.balance, known: summary.known || group.wallets,
    account: group.entries.length === 1 ? cutText(str(group.entries[0].user) || "未命名账号", 80) : "",
    truncated: group.entries.length > 1 ? Math.max(0, group.entries.length - shown) : 0,
    bars, items: group.entries.length > 1 ? group.entries.slice(0, shown).map(quotaPageAccount) : []
  };
}
/** The providers of one reading, with at most `limit` accounts across all of them.
 * @param {Input[]} entries @param {number} limit @returns {Result[]} */
function quotaPageGroups(entries, limit) {
  let left = Math.max(0, Math.floor(limit));
  return groupQuotas(entries).map((group) => {
    const shown = Math.max(0, Math.min(group.entries.length, left));
    left -= shown;
    return quotaPageGroup(group, shown);
  });
}
/** What the plugin's own panel keeps between openings: only what it sent, in the shape it uses.
 * @param {unknown} raw @returns {Result} */
function panelState(raw) {
  const value = object(raw) ? raw : {};
  /** @type {Result} */ const state = {};
  if (MODULES.some((item) => item.id === value.module)) state.module = value.module;
  if (value.mode === "used" || value.mode === "remaining") state.mode = value.mode;
  if (value.grouping === "providers" || value.grouping === "accounts") state.grouping = value.grouping;
  if (value.currency === "usd" || value.currency === "cny") state.currency = value.currency;
  if (typeof value.auto === "boolean") state.auto = value.auto;
  if (typeof value.onlyWarn === "boolean") state.onlyWarn = value.onlyWarn;
  if (typeof value.pinned === "string" && /^(?:auto|none|provider:.{1,80})$/.test(value.pinned.trim())) state.pinned = value.pinned.trim();
  if (Array.isArray(value.opened)) {
    /** @type {string[]} */ const ids = [];
    for (const id of value.opened) if (typeof id === "string" && id && !ids.includes(id) && ids.length < 200) ids.push(cutText(id, 80));
    state.opened = ids;
  }
  if (object(value.query)) {
    /** @type {Result} */ const query = {};
    for (const key of ["skill", "mcp", "memory"]) if (typeof value.query[key] === "string") query[key] = cutText(value.query[key].replace(/\s+/g, " ").trim(), 100);
    state.query = query;
  }
  return state;
}
/** The switches with their defaults, once the providers are known: a pinned provider that is gone
 * falls back to automatic so the status bar never points at nothing. @param {Result} state @param {Result[]|null} groups */
function resolvePanelState(state, groups) {
  const list = Array.isArray(groups) ? groups : [];
  let pinned = str(state.pinned) || "auto";
  if (list.length && pinned.startsWith("provider:") && !list.some((group) => "provider:" + group.id === pinned)) pinned = "auto";
  if (pinned !== "auto" && pinned !== "none" && !pinned.startsWith("provider:")) pinned = "auto";
  const query = object(state.query) ? state.query : {};
  return {
    module: MODULES.some((item) => item.id === state.module) ? state.module : "quotas",
    mode: state.mode === "used" ? "used" : "remaining",
    grouping: state.grouping === "providers" ? "providers" : "accounts",
    currency: state.currency === "cny" ? "cny" : "usd",
    auto: state.auto === true, onlyWarn: state.onlyWarn === true,
    opened: Array.isArray(state.opened) ? state.opened : [], pinned,
    query: { skill: str(query.skill), mcp: str(query.mcp), memory: str(query.memory) }
  };
}
/** What a reader can do about a failed gateway read, by its code.
 * @param {unknown} code @param {string} [locale] @returns {string} */
function failureHint(code, locale = "zh-CN") {
  const en = /^en/i.test(str(locale));
  /** @type {Record<string, string>} */ const zhHints = {
    CREDENTIALS_MISSING: "检查插件设置中的网关 API 密钥", AUTH_UNAUTHORIZED: "检查插件设置中的网关 API 密钥",
    CONFIG_INVALID: "在插件设置中保存网关地址", GATEWAY_UNAVAILABLE: "网关不可达，稍后点刷新重试",
    GATEWAY_RATE_LIMITED: "网关正在限流，稍后重试", GATEWAY_SERVER_ERROR: "网关出错，稍后重试", RESPONSE_INVALID: "网关返回了无法解析的数据",
    LIBRARY_TOO_LARGE: "资源库响应超过 256 KiB，请检查 Skill 或指令集清单大小",
    MCP_LIST_TOO_LARGE: "MCP 工具清单超出读取上限，请检查清单大小和工具数量",
    MCP_LIST_BAD_JSON: "MCP 工具清单的 JSON 无法解析，请刷新重试",
    MCP_LIST_INVALID: "MCP 工具清单结构不正确，请检查网关返回格式",
    MCP_LIST_RPC_ERROR: "网关报告 MCP 工具清单读取错误，请稍后重试",
    MCP_LIST_INCOMPLETE: "MCP 工具清单分页未读完，请刷新重试",
    MCP_LIST_TIMEOUT: "读取 MCP 工具清单超时，请刷新重试"
  };
  /** @type {Record<string, string>} */ const enHints = {
    CREDENTIALS_MISSING: "Add the gateway API key in the plugin settings", AUTH_UNAUTHORIZED: "Check the gateway API key in the plugin settings",
    CONFIG_INVALID: "Save the gateway address in the plugin settings", GATEWAY_UNAVAILABLE: "Gateway unreachable; refresh to try again",
    GATEWAY_RATE_LIMITED: "Gateway rate limited; try again later", GATEWAY_SERVER_ERROR: "Gateway error; try again later", RESPONSE_INVALID: "Gateway returned data the plugin cannot read",
    LIBRARY_TOO_LARGE: "The library response exceeds 256 KiB. Check the skill and instruction lists.",
    MCP_LIST_TOO_LARGE: "The MCP tool list exceeds the size or tool count limit",
    MCP_LIST_BAD_JSON: "Invalid JSON in the MCP tool list. Refresh to retry.",
    MCP_LIST_INVALID: "Unexpected MCP tool list structure. Check the gateway response format.",
    MCP_LIST_RPC_ERROR: "The gateway reported an error while listing MCP tools. Try again later.",
    MCP_LIST_INCOMPLETE: "Could not read all pages of the MCP tool list. Refresh to retry.",
    MCP_LIST_TIMEOUT: "The MCP tool list timed out. Refresh to retry."
  };
  return (en ? enHints : zhHints)[str(code)] || (en ? "Refresh to try again" : "点右上角刷新重试");
}
/** The Library includes two ordinary fetches in addition to the Hub read.
 * Don't attribute a failure of those requests to the tool list.
 * @param {Result} catalog @returns {Result|null} */
function mcpCatalogError(catalog) {
  if (catalog.code) return catalog.tooLarge ? fail("LIBRARY_TOO_LARGE", failureHint("LIBRARY_TOO_LARGE")) : catalog;
  return catalog.hubError ? fail(catalog.hubError, failureHint(catalog.hubError)) : null;
}
/** The compact item under the composer from a status answer, or null when the line must stay hidden:
 * a gateway that is not configured yet must not put an alert in every session.
 * @param {Input} [result] @returns {Result|null} */
function panelStatusValue(result) {
  const code = str(result && result.code);
  if (code === "CREDENTIALS_MISSING" || code === "CONFIG_INVALID") return null;
  return (result && result.status) || null;
}
/** A bar's used share, whether the gateway gave it as used or only as remaining. @param {Input} bar @returns {number|null} */
function quotaBarUsed(bar) {
  const used = num(bar && bar.used);
  if (used !== null) return Math.max(0, Math.min(100, used));
  const remaining = num(bar && bar.remaining);
  return remaining === null ? null : Math.max(0, Math.min(100, 100 - remaining));
}
/** The share a bar draws in the chosen mode. @param {Input} bar @param {string} mode @returns {number|null} */
function quotaBarShown(bar, mode) {
  const used = quotaBarUsed(bar);
  if (used === null) return null;
  if (mode === "used") return used;
  const remaining = num(bar && bar.remaining);
  return remaining === null ? 100 - used : Math.max(0, Math.min(100, remaining));
}
/** The word before a percent in the compact composer line: 已用 / 剩余 in Chinese, used / left in
 * English. @param {string} mode @param {boolean} zh */
function quotaStatusWord(mode, zh) {
  if (zh) return mode === "used" ? "已用" : "剩余";
  return mode === "used" ? "used" : "left";
}
/** Kettu caps a statusbar text slot at 130 CSS px, so the provider name alone lives there: keep it
 * within about 9 CJK characters or 18 Latin ones (wide characters count 2, others 1) and mark a cut
 * with "…". @param {string} value */
function statusNameText(value) {
  const chars = Array.from(str(value));
  /** @param {string} ch @returns {number} */
  const widthOf = (ch) => ((ch.codePointAt(0) || 0) >= 0x2e80 ? 2 : 1);
  if (chars.reduce((/** @type {number} */ sum, ch) => sum + widthOf(ch), 0) <= 18) return chars.join("");
  let out = "", used = 0;
  for (const ch of chars) {
    const width = widthOf(ch);
    if (used + width > 17) break;
    out += ch; used += width;
  }
  return out.replace(/\s+$/, "") + "…";
}
/** Kettu's native tone for a meter from its used share: danger at 90%, warning at 70%, else success.
 * Kettu has only green, amber and red tones, so the panel preview uses `quotaStatusTier` for its
 * four-step green / yellow / orange / red colours. @param {number} used */
function quotaStatusTone(used) { return used >= 90 ? "danger" : used >= 70 ? "warning" : "success"; }
/** The panel's four-step colour tier from a used share: red at 90%, orange at 70%, yellow at 50%,
 * else green; more used is always closer to red, in both remaining and used modes. @param {number} used */
function quotaStatusTier(used) { return used >= 90 ? "bad" : used >= 70 ? "high" : used >= 50 ? "warn" : "ok"; }
/** One statusbar value line for a two-window provider within Kettu's 24-character value limit: both
 * windows with the mode word when they fit (`5h 剩余 31% · 7d 剩余 85%`), else compact percentages
 * (`5h 31% · 7d 85%`), shortening each window label when even that is too long.
 * @param {{ label: string, amount: string }[]} entries @param {string} word @returns {string} */
function mergedStatusValue(entries, word) {
  const sep = " · ";
  const full = entries.map((entry) => `${entry.label} ${word} ${entry.amount}`).join(sep);
  if (full.length <= 24) return full;
  const compact = entries.map((entry) => `${entry.label} ${entry.amount}`).join(sep);
  if (compact.length <= 24) return compact;
  const fixed = entries.reduce((sum, entry) => sum + entry.amount.length + 1, 0) + sep.length * (entries.length - 1);
  let room = 24 - fixed;
  if (room < entries.length * 2) return cutText(entries.map((entry) => entry.amount).join(sep), 24);
  /** @type {string[]} */ const labels = [];
  for (let index = 0; index < entries.length; index += 1) {
    const share = Math.floor(room / (entries.length - index));
    room -= share;
    const label = entries[index].label;
    labels.push(label.length > share ? label.slice(0, Math.max(1, share - 1)).replace(/\s+$/, "") + "…" : label);
  }
  return entries.map((entry, index) => `${labels[index]} ${entry.amount}`).join(sep);
}
/** The compact status item under the composer: one line for the pinned provider, or the most used
 * provider when the pin is automatic; null hides the line. A two-window provider keeps both windows
 * on that single line, and the line's one progress follows its most used window. The hover detail
 * only exists when a shown window has a reset time: the refresh clock and each window's distance to
 * its reset; without one the plugin adds nothing (Kettu's own default tooltip stays).
 * @param {Result[]} groups @param {Input} [options] @returns {Result|null} */
function quotaStatusItems(groups, options = {}) {
  const locale = str(options.locale) || "zh-CN";
  const zh = !/^en/i.test(locale);
  const mode = options.mode === "used" ? "used" : "remaining";
  const pinned = str(options.pinned) || "auto";
  if (pinned === "none") return null;
  if (options.error) {
    return { text: zh ? "Magpie 额度" : "Magpie quotas", value: zh ? "读取失败" : "Unavailable", tone: "danger" };
  }
  const list = Array.isArray(groups) ? groups : [];
  if (!list.length) return { text: zh ? "Magpie 额度" : "Magpie quotas", value: zh ? "暂无数据" : "No data", tone: "neutral" };
  let group = pinned.startsWith("provider:") ? list.find((item) => "provider:" + item.id === pinned) || null : null;
  if (!group) {
    // Automatic: the provider with the highest used share; earlier groups win a tie.
    let best = -1, bestUsed = -1;
    for (const [index, item] of list.entries()) {
      let used = -1;
      for (const bar of item.bars || []) { const value = quotaBarUsed(bar); if (value !== null && value > used) used = value; }
      if (used > bestUsed) { bestUsed = used; best = index; }
    }
    group = list[best >= 0 ? best : 0];
  }
  const name = cutText(str(group.name || group.id) || (zh ? "额度" : "Quota"), 80);
  const nameText = statusNameText(name);
  const bars = (Array.isArray(group.bars) ? group.bars : []).filter((/** @type {Input} */ bar) => quotaBarUsed(bar) !== null);
  if (!bars.length) {
    if (group.balance) return { text: nameText, value: cutText(str(group.balance), 24), tone: "success", tier: "ok", provider: cutText(str(group.id) || name, 80) };
    const unknown = group.kind === "incompatible" ? (zh ? "无法合并" : "Mixed units") : (zh ? "额度未知" : "Unknown");
    return { text: nameText, value: cutText(unknown, 24), tone: group.errors ? "danger" : "neutral" };
  }
  const word = quotaStatusWord(mode, zh);
  // With more than two windows, keep the two most used, in the provider's order.
  const picked = bars.length <= 2 ? bars : bars.map((/** @type {Input} */ bar, index) => ({ bar, index, used: quotaBarUsed(bar) || 0 }))
    .sort((a, b) => b.used - a.used || a.index - b.index).slice(0, 2).sort((a, b) => a.index - b.index).map((entry) => entry.bar);
  // The tone and the single progress follow the most used window.
  const lead = picked.reduce((best, bar) => (quotaBarUsed(bar) || 0) > (quotaBarUsed(best) || 0) ? bar : best);
  const providerUsed = quotaBarUsed(lead) || 0;
  const providerTone = quotaStatusTone(providerUsed);
  const providerTier = quotaStatusTier(providerUsed);
  /** @param {Input} bar @param {number} max @returns {string} */
  const labelOf = (bar, max) => bar.total === true ? (zh ? "总积分" : "Credits") : cutText(shortWindowName(str(bar.name)), max);
  /** @param {Input} bar @returns {string} */
  const amountOf = (bar) => {
    const shown = quotaBarShown(bar, mode);
    return shown === null ? "—" : quotaPercentText(shown);
  };
  let value;
  if (picked.length === 1) {
    const bar = picked[0];
    value = `${bar.total === true ? labelOf(bar, 40) + " " : ""}${word} ${amountOf(bar)}`;
  } else {
    value = mergedStatusValue(picked.map((bar) => ({ label: labelOf(bar, 40), amount: amountOf(bar) })), word);
  }
  // Hover detail: refresh time plus the reset distance of each shown window that has a reset time.
  const readAt = clockHM(num(options.readAt) || 0);
  const resetParts = picked.map((bar) => {
    const distance = resetDistanceCompact(bar.resetsAt, zh);
    if (!distance) return "";
    return picked.length > 1 ? `${labelOf(bar, 40)} ${distance}` : distance;
  }).filter(Boolean);
  const detail = resetParts.length
    ? cutText([readAt ? (zh ? `刷新 ${readAt}` : `Refreshed ${readAt}`) : "", ...resetParts].filter(Boolean).join(" · "), 200)
    : "";
  /** @type {Result} */ const item = {
    text: nameText,
    value: cutText(value, 24),
    tone: providerTone,
    tier: providerTier,
    provider: cutText(str(group.id) || name, 80)
  };
  if (detail) item.detail = detail;
  const shownLead = quotaBarShown(lead, mode);
  if (shownLead !== null) item.progress = Math.round(Math.max(0, Math.min(100, shownLead)));
  return item;
}
/** @param {Input} options */
function createPluginApi(options = {}) {
  /** @type {Host} */ const host = options.host || {};
  const defaultOrigin = options.defaultOrigin || "";
  let enabled = true, initialized = false;
  // Module switches rerender the same view. The quota page has a fixed first-row toggle
  // between used and remaining; the mode starts at remaining and lives with this runtime.
  let activeModule = "quotas";
  /** Optional native companion client (Tier 3). Absent in the Node tests and older hosts. */
  const native = options.native && typeof options.native === "object" ? options.native : null;
  /** @type {Map<string, number>} */ const modulePages = new Map();
  /** Known Kettu project names keyed by their stable reserved memory tag. */
  /** @type {Map<string, string>} */ const memoryProjectNames = new Map();
  /** Known Kettu Bot names keyed by their stable reserved memory tag. */
  /** @type {Map<string, string>} */ const memoryBotNames = new Map();
  let lastSkillSource = "";
  /** @type {"used"|"remaining"} */ let quotaDisplayMode = "remaining";
  let statusRevision = 0, statusInvalidated = 0;
  // Only a complete snapshot is reusable, but each successful count can back a later timeout.
  /** @type {{ at: number, revision: number, sections: Result, complete: boolean }|null} */ let statusLast = null;
  /** @type {Map<string, { revision: number, section: Result }>} */ const statusGood = new Map();
  /** @type {"usd"|"cny"} */ let currencyMode = "usd";
  const fxState = { rate: 0, at: 0, tried: 0 };
  /** @type {Promise<number>|null} */ let fxRead = null;
  /** USD → CNY rate, fetched lazily only when costs are shown in yuan. @returns {Promise<number>} */
  async function cnyRate() {
    const now = Date.now();
    if (fxState.rate > 0 && now - fxState.at < FX_TTL_MS) return fxState.rate;
    if (fxRead) return fxRead;
    if (fxState.tried === 0 || now - fxState.tried >= FX_RETRY_MS) {
      fxState.tried = now;
      fxRead = (async () => {
        try {
          const value = host.fx && typeof host.fx.rate === "function" ? await host.fx.rate() : null;
          if (typeof value === "number" && Number.isFinite(value) && value > 0) { fxState.rate = value; fxState.at = now; }
        } catch {}
        return fxState.rate || FX_FALLBACK;
      })().finally(() => { fxRead = null; });
      return fxRead;
    }
    return fxState.rate || FX_FALLBACK;
  }
  /** @type {Record<string, Result>} */ const states = {
    models: { status: "unknown" }, resources: { status: "unavailable" },
    skills: { status: "unavailable" }, memory: { status: "unavailable" },
    quotas: { status: "unknown" }, usage: { status: "unknown" }
  };
  /** @type {Set<string>} */ const models = new Set();
  // A client-specific catalog cannot authorize calls by another harness or the panel.
  /** @type {Map<string, { revision: number, ids: Set<string> }>} */ const clientModels = new Map();
  let modelSequence = 0, modelRevision = 0;
  /** @type {Set<() => void>} */ const cancellations = new Set();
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
  /** The optional stream reader is private to tools/list. All transports share
   * the same origin, authentication, client, status and cancellation checks.
   * @param {Input} [input] @param {McpListing} [listing] @returns {Promise<Result>} */
  async function raw(input = {}, listing) {
    const off = disabled(); if (off) return off;
    if (input.response && input.response.redirect) return fail("REDIRECT_ORIGIN_REJECTED", "Redirects are not followed");
    const req = buildRequest(input); if (req.code) return req;
    const origin = originOf(input.origin === undefined ? defaultOrigin : input.origin);
    // Tools cannot select a different origin; only the configured setting grants access.
    if (origin !== originOf(defaultOrigin)) return fail("CONFIG_INVALID", "Origin differs from the configured origin");
    const network = host.network;
    const stream = listing && network?.stream;
    const deadline = listing?.deadline ?? input.deadline ?? Infinity;
    const timeout = Math.min(Math.max(input.timeoutMs || 20000, 1), 60000, deadline - Date.now());
    const expired = () => input.deadline !== undefined ? fail("STATUS_TIMEOUT", "Status read timed out")
      : listing ? fail("MCP_LIST_TIMEOUT", "MCP list read timed out") : fail("GATEWAY_UNAVAILABLE", "Read deadline expired");
    if (timeout <= 0) return expired();
    if (input.signal?.aborted) return fail("GATEWAY_UNAVAILABLE", "Call cancelled");
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (controller) req.signal = controller.signal;
    let stopped = false, handle = "";
    const release = async () => {
      if (!stream || !handle) return;
      const current = handle;
      handle = "";
      // The host also closes on EOF. Explicit close is idempotent.
      try { await stream.close(current); } catch {}
    };
    const exchange = async () => {
      if (input.credentialed !== false) {
        const value = await credential(); if (value.code) return value;
        if (listing) {
          // A cursor and session must never cross a credential change.
          if (listing.authorization && listing.authorization !== value.authorization) return incompleteList();
          listing.authorization = value.authorization;
        }
        req.headers.Authorization = value.authorization;
      }
      if (!enabled || stopped) return fail("PLUGIN_DISABLED", "Plugin disabled during call");
      // Only the configured gateway receives the host-confirmed product identity.
      const product = callerProduct(input.client);
      if (product) req.headers["User-Agent"] = product;
      req.timeoutMs = Math.min(timeout, deadline - Date.now());
      if (req.timeoutMs <= 0) return expired();
      if (!network) return fail("GATEWAY_UNAVAILABLE", "Network adapter unavailable; retry after configuration");
      initialized = true;
      /** @type {Result} */ const response = stream ? await stream.open(req) : await network.request(req);
      if (!object(response)) return listing ? invalidList() : fail("RESPONSE_INVALID", "Invalid gateway response");
      if (stream) {
        if (typeof response.handle !== "string" || !response.handle) return invalidList();
        handle = response.handle;
        // Headers may arrive after the deadline, when the outer finally already ran.
        if (stopped) return expired();
      }
      if (!enabled) return fail("PLUGIN_DISABLED", "Plugin disabled during call");
      const finalOrigin = response.url === undefined && !stream ? origin : responseOrigin(response.url);
      if (!finalOrigin || finalOrigin !== origin || (response.redirected === true && (listing || response.url === undefined))) return fail("REDIRECT_ORIGIN_REJECTED", "Final gateway response origin is not authorized");
      if (Array.isArray(input.allowStatuses) && input.allowStatuses.includes(response.status)) return { response };
      const error = statusError(response.status, response.headers);
      if (error) {
        if (listing) return error.code === "RESPONSE_INVALID" ? invalidList() : error;
        return { ...error, endpointTried: req.path, method: req.method };
      }
      if (!listing) return { response };
      return readMcpPage(response, listing, async () => {
        if (stopped || Date.now() >= deadline) throw new Error("timeout");
        // The Node development adapter supplies the complete body in memory.
        return stream ? stream.read(handle) : { data: response.body, done: true };
      });
    };
    // The QuickJS host need not provide AbortController. Always stop our own
    // wait, including on settings changes and while network.read is pending.
    let abort = () => {};
    /** @type {Promise<never>} */ const cancelled = new Promise((_, reject) => {
      abort = () => { stopped = true; reject(new Error("cancelled")); controller?.abort(); };
    });
    cancellations.add(abort);
    input.signal?.addEventListener("abort", abort);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort(); }, timeout);
    try {
      // The exchange owns late handles, even if cancellation already won the race.
      const work = exchange();
      return await Promise.race([stream ? work.finally(release) : work, cancelled]);
    } catch (err) {
      if (!enabled) return fail("PLUGIN_DISABLED", "Plugin disabled during call");
      if (timedOut || Date.now() >= deadline) return expired();
      const detail = safeDetail(err);
      // Kettu rejects oversized replies before returning a body (docs/api/errors, Network).
      if (/; read it in parts with network\.open\.?$/i.test(detail) || /^(?:network\.fetch: )?(?:the )?response(?: body)? (?:is )?(?:too large|(?:exceeds|larger than) (?:256 ?Ki?B|262,?144 bytes))\.?$/i.test(detail)) return listing ? largeList() : oversizedResponse();
      if (listing) return fail("GATEWAY_UNAVAILABLE", "MCP tool list unavailable");
      return fail("GATEWAY_UNAVAILABLE", "Gateway unavailable; retry later", detail ? { origin, detail } : { origin });
    } finally {
      stopped = true;
      clearTimeout(timer);
      cancellations.delete(abort);
      input.signal?.removeEventListener("abort", abort);
      if (handle) void release(); // Abort a blocked read without waiting for its 25s host timeout.
    }
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function request(input = {}) {
    const response = await raw(input); if (response.code) return response;
    return parseResponse(response.response.body);
  }
  /** @type {Map<string, { at: number, value: Result }>} */ const cache = new Map();
  // Only a successful read or explicit invalidation supersedes earlier reads of the same key.
  let readSequence = 0;
  /** @type {Map<string, number>} */ const revisions = new Map();
  /** @param {string[]} keys */
  function invalidate(...keys) {
    if (keys.includes("quotas")) { quotaPending = null; keys.push("quota-models"); }
    for (const key of keys) { revisions.set(key, ++readSequence); cache.delete(key); }
  }
  /** @param {string} key @param {number} ttl @param {() => Promise<Result>} load @returns {Promise<Result>} */
  async function cached(key, ttl, load) {
    const hit = cache.get(key);
    if (ttl && hit && Date.now() - hit.at < ttl) {
      // A quota cache hit is useful for display but proves nothing about current connectivity.
      return key === "quotas" ? { ...hit.value, cached: true } : hit.value;
    }
    const revision = ++readSequence;
    const value = await load();
    if (revision < (revisions.get(key) || 0)) {
      // The library commits its whole batch separately. Never splice a different Hub response into it.
      if (key === "mcp-tools") return value;
      return cache.get(key)?.value || fail("GATEWAY_UNAVAILABLE", "Read superseded");
    }
    const section = key === "library" ? "resources" : key;
    if (states[section]) states[section] = value.code ? { status: value.code === "UNSUPPORTED" ? "unavailable" : "error", code: value.code } : { status: "ok" };
    if (!value.code && !value.hubError) {
      revisions.set(key, revision);
      cache.set(key, { at: Date.now(), value });
    }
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
  /** @type {Promise<Result>|null} */ let quotaPending = null;
  /** Only quota.read may join a pending request. Panel and status reads have
   * independent deadlines and must still be able to supersede older results.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function readQuotas(input = {}) {
    const off = disabled(); if (off) return off;
    if (input.client) return loadQuotas(input);
    if (input.plan && !input.fresh && quotaPending) return quotaPending;
    const read = cached("quotas", input.fresh ? 0 : CACHE_MS, () => loadQuotas(input));
    quotaPending = read;
    try { return await read; }
    finally { if (quotaPending === read) quotaPending = null; }
  }
  /** @param {Input} input @returns {Promise<Result>} */
  async function loadQuotas(input) {
    const result = await request({ path: "/v1/magpie/quotas?kept=1", client: input.client, timeoutMs: input.timeoutMs, deadline: input.deadline });
    if (result.code) return result;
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
    return { version: 1, entries, summaries: providerQuotas(result.data, num(input.now) ?? Date.now()), accounts: input.client ? [] : planAccounts(result.data, num(input.now) ?? Date.now()) };
  }
  /** Display only. Never contact a provider endpoint or change the inference allowlist.
   * @param {Input} input @param {number} deadline @returns {Promise<Input|null>} */
  async function quotaProvider(input, deadline) {
    const origin = originOf(defaultOrigin);
    if (!host.providers?.list || !origin) return null;
    const providers = await host.providers.list();
    if (!Array.isArray(providers)) return null;
    const injected = (await input.injectStored?.())?.last;
    const matches = providers.map(p => ({ provider: p, endpoint: quotaEndpoint(p, origin, injected) })).filter(m => m.endpoint);
    if (matches.length !== 1) return null;
    const { provider, endpoint } = matches[0];
    const differentPort = endpoint === "preset-port";
    if (differentPort && provider.id !== INJECT_ID) return null;
    const enabled = new Set(provider.models);
    const catalog = await cached("quota-models", CACHE_MS, () => request({ path: "/v1/models", deadline }));
    if (!Array.isArray(catalog.data) || enabled.size !== provider.models.length ||
      (differentPort && catalog.data.some((/** @type {Input} */ m) => !object(m) || !enabled.has(m.id)))) return null;
    const found = new Set(), owners = new Set();
    for (const model of catalog.data) {
      if (!object(model) || !enabled.has(model.id)) continue;
      const owner = str(model.owned_by);
      if (found.has(model.id) || !owner || !text(model.id, 512) || !model.id.startsWith(owner + "/") || !model.id.slice(owner.length + 1).trim()) return null;
      found.add(model.id);
      owners.add(owner);
    }
    // In either display mode, exclude the entire upstream of a missing enabled model.
    for (const id of enabled) if (!found.has(id)) {
      if (!/^[a-z][a-z0-9-]*\/[^\s/]+$/.test(id)) return null;
      owners.delete(id.split("/")[0]);
    }
    if (differentPort && owners.size < 2) return null;
    return { id: provider.id, models: provider.models, owners, singleOwner: owners.size === 1 && found.size === enabled.size };
  }
  /** @param {Input} input @param {(data: string) => Promise<string>} digest @returns {Promise<Result>} */
  async function planQuotas(input, digest) {
    if (input.fresh) invalidate("quotas");
    const result = await readQuotas({ ...input, plan: true });
    if (result.code) return { code: result.code };
    /** @type {Input[]} */ const accounts = result.accounts;
    // Optional routing must not turn a successful quota read into a timeout.
    const deadline = Math.min((input.deadline ?? Infinity) - 500, Date.now() + 2000);
    const candidates = input.grouping === "providers" ? result.summaries : accounts;
    const provider = candidates.some((/** @type {Input} */ a) => a.selected) ? await beforeDeadline(deadline, () => quotaProvider(input, deadline)).catch(() => null) : null;
    if (input.grouping === "providers") {
      const cards = await Promise.all(result.summaries.map(async (/** @type {Input} */ item, /** @type {number} */ index) => {
        const { owner, count, failed, stale, omitted, selected, ...card } = item;
        const routed = routedLimits(item, provider);
        let hash = ""; try { hash = await digest("magpie:provider-summary:v1\0" + owner); } catch {}
        return { ...card, id: /^[0-9a-f]{64}$/.test(hash) ? "summary-" + hash : "summary-" + index,
          limits: routed || card.limits, ...(provider && routed ? { route: { providerId: provider.id } } : {}) };
      }));
      // Kettu drops count:1 and hides unpooled cards if any pool survives. Counts stay in the titles.
      if (cards.some(card => card.route && card.pooled.count === 1)) {
        for (const card of cards) delete card.pooled;
      }
      return { version: 1, nextRefreshSeconds: CACHE_MS / 1000, cards };
    }
    /** @type {Record<string, string>} */ const titles = { codex: "ChatGPT", claude: "Claude", gemini: "Gemini", deepseek: "DeepSeek",
      workbuddy: "WorkBuddy", officeace: "OfficeAce", codearts: "CodeArts", antigravity: "Antigravity", copilot: "Copilot" };
    const brandCounts = new Map(), brandOrdinals = new Map();
    for (const account of accounts) brandCounts.set(account.brand, (brandCounts.get(account.brand) || 0) + 1);
    const cards = await Promise.all(accounts.map(async account => {
      const { key, brand, tier, limits, balances, observedAt, state } = account;
      const routed = routedLimits(account, provider);
      // A merged native card inherits the route even if its unscoped windows
      // replace ours. Keep model pools separate, with the same anonymous id.
      const modelPool = routed && !provider?.singleOwner;
      const ordinal = (brandOrdinals.get(brand) || 0) + 1;
      brandOrdinals.set(brand, ordinal);
      const title = (Object.prototype.hasOwnProperty.call(titles, brand) ? titles[brand] : brand) + (brandCounts.get(brand) > 1 ? " #" + ordinal : "");
      let hash = "";
      try { hash = await digest(key); } catch {} // The display still works on a host without hashing.
      const hashed = /^[0-9a-f]{64}$/.test(hash);
      return {
        id: hashed ? "a-" + hash.slice(0, 24) : brand + "-" + ordinal, title, brand, tier, limits: routed || limits, balances, observedAt, state,
        ...(account.email && hashed && !modelPool ? { accountIdentityHash: hash } : {}),
        ...(provider && routed ? { route: { providerId: provider.id } } : {}),
        ...(state === "error" ? { error: "Magpie 账户额度读取失败" } : state === "stale" ? { error: "Magpie 暂时使用上次读数" } : {})
      };
    }));
    return { version: 1, nextRefreshSeconds: CACHE_MS / 1000, cards };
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
    const load = async () => {
      const result = await fetchJson({ path: "/v1/magpie/usage?period=today", client: input.client, timeoutMs: input.timeoutMs });
      if (result.code) return result;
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
      return { version: 1, usage: {
        period: str(result.period), since: str(result.since), calls: num(result.calls) ?? 0, errors: num(result.errors) ?? 0,
        retried: num(result.retried) ?? 0, canceled: num(result.canceled) ?? 0, input: num(result.input) ?? 0, output: num(result.output) ?? 0,
        cache_read: num(result.cache_read) ?? 0, cache_write: num(result.cache_write) ?? 0, reasoning: num(result.reasoning) ?? 0, cost: num(result.cost) ?? 0,
        credits: num(result.credits) ?? 0, unpriced: num(result.unpriced) ?? 0,
        models: [...folded.values()], providers: pick(result.providers), agents: pick(result.agents)
      } };
    };
    return input.client ? load() : cached("usage", input.fresh ? 0 : CACHE_MS, load);
  }
  /** The most recently updated memories, read-only.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function recentMemory(input = {}) {
    const off = disabled(); if (off) return off;
    const limit = input.limit === undefined ? 10 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail("INPUT_INVALID", "Invalid memory limit");
    const result = await adapter("memory", "query", { query: "", limit, recent: true, ...(input.timeoutMs ? { timeoutMs: input.timeoutMs, deadline: input.deadline } : {}) });
    if (result.code) return result;
    if (!Array.isArray(result.entries)) return fail("RESPONSE_INVALID", "Memory entries must be an array");
    states.memory = { status: "ok" };
    return { version: 1, entries: result.entries, ...(result.partial ? { partial: true } : {}), query: "", total: result.entries.length };
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function listModels(input = {}) {
    const off = disabled(); if (off) return off;
    if (!object(input)) return fail("INPUT_INVALID", "Expected model search options");
    const { query = "", minContext = 0, offset = 0, limit = 50 } = input;
    if (typeof query !== "string" || query.length > 100 || /[\x00-\x1f\x7f]/.test(query) ||
        !Number.isSafeInteger(minContext) || minContext < 0 || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return fail("INPUT_INVALID", "Use a query up to 100 characters, nonnegative safe integers for minContext and offset, and an integer limit of 1–100");
    }
    const revision = ++modelSequence;
    const client = callerProduct(input.client);
    const result = await request({ ...input, path: "/v1/models" });
    if (result.code) {
      if (!client && revision > modelRevision) states.models = { status: "error", code: result.code };
      return result;
    }
    if (!Array.isArray(result.data)) return fail("RESPONSE_INVALID", "Model data must be an array");
    /** @type {Result[]} */ const output = [];
    const next = new Set();
    for (const item of result.data) {
      if (!object(item) || !text(item.id, 512)) return fail("RESPONSE_INVALID", "Invalid model id");
      /** @type {Result} */ const row = { id: item.id };
      if (typeof item.display_name === "string") row.name = item.display_name;
      else if (typeof item.name === "string") row.name = item.name;
      if (typeof item.owned_by === "string") row.owned_by = item.owned_by;
      if (Array.isArray(item.capabilities)) row.capabilities = item.capabilities.map((/** @type {unknown} */ c) => ["chat", "vision", "embedding", "embeddings", "tool_use"].includes(String(c)) ? c : "unknown");
      // Everything the gateway advertises about a model, kept only when it is a plain bounded value.
      const count = (/** @type {unknown} */ v) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : undefined);
      const words = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.filter((/** @type {unknown} */ x) => typeof x === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(x)).slice(0, 32) : []);
      const context = count(item.context_window) ?? count(item.context_length);
      if (context !== undefined) row.context_window = context;
      const maxOutput = count(item.max_output_tokens); if (maxOutput !== undefined) row.max_output_tokens = maxOutput;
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
    if (client) {
      if (revision > (clientModels.get(client)?.revision || 0)) clientModels.set(client, { revision, ids: next });
    } else if (revision > modelRevision) {
      modelRevision = revision;
      models.clear(); for (const id of next) models.add(id);
      states.models = { status: "ok" };
    }
    const paged = !!query.trim() || input.minContext !== undefined || input.limit !== undefined || input.offset !== undefined;
    if (!paged) return { version: 1, models: output };
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = output.filter(model => {
      if ((model.context_window || 0) < minContext) return false;
      const haystack = [model.id, model.name, model.owned_by, model.type, modelCapabilities(model),
        model.tool_call || model.capabilities?.includes("tool_use") ? "tools tool_use" : "",
        model.reasoning || reasoningLevels(model).length ? "reasoning" : "",
        modelModalities(model, "input").includes("image") ? "vision" : "",
        ...(model.capabilities || []), ...(model.reasoning_levels || []), ...(model.supported_reasoning_levels || []),
        ...(model.modalities?.input || []), ...(model.modalities?.output || [])].join(" ").toLowerCase();
      return terms.every(term => haystack.includes(term));
    });
    return { version: 1, models: matches.slice(offset, offset + limit), total: matches.length,
      nextOffset: offset + limit < matches.length ? offset + limit : null };
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function invokeModel(input = {}, client = "") {
    const off = disabled(); if (off) return off;
    if (input.accountPin !== undefined) return fail("OPTIONAL_CAPABILITY_UNAVAILABLE", "Account selection is not enabled");
    if (!text(input.modelId, 512) || !text(input.prompt, 10000)) return fail("INPUT_INVALID", "Model and prompt are required");
    const allowed = client ? clientModels.get(client)?.ids : models;
    if (!allowed?.has(input.modelId)) return fail("MODEL_NOT_ALLOWED", "Select a model from the current gateway directory");
    const result = await raw({ path: "/v1/chat/completions", client, method: "POST", body: JSON.stringify({ model: input.modelId, stream: false, messages: [{ role: "user", content: input.prompt }] }) });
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
   * @param {number} [timeoutMs] @param {number} [deadline] @param {boolean} [fresh] @returns {Promise<Result>} */
  async function mcpTools(timeoutMs, deadline, fresh = false, client = "") {
    const off = disabled(); if (off) return off;
    const load = async () => {
      const until = Math.min(deadline ?? Infinity, Date.now() + Math.min(timeoutMs || 15000, 30000));
      /** @type {McpListing} */ const listing = { id: 1, remaining: MCP_LIST_BYTES, reads: 0, deadline: until, session: "" };
      /** @type {Record<string, Result[]>} */ const tools = Object.create(null);
      const names = new Set(), cursors = new Set();
      let cursor = "", own = 0, count = 0;
      for (; listing.id <= MCP_LIST_PAGES; listing.id++) {
        const response = await raw({
          path: "/mcp/magpie/hub", method: "POST", client, timeoutMs, deadline,
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
            ...(listing.session ? { "Mcp-Session-Id": listing.session } : {}) },
          body: JSON.stringify({ jsonrpc: "2.0", id: listing.id, method: "tools/list", params: cursor ? { cursor } : {} })
        }, listing);
        if (response.code) {
          if (cursor && !["PLUGIN_DISABLED", "STATUS_TIMEOUT", "MCP_LIST_TOO_LARGE", "AUTH_UNAUTHORIZED", "REDIRECT_ORIGIN_REJECTED"].includes(response.code)) return incompleteList();
          return response;
        }
        const { tools: page, nextCursor } = response.result;
        count += page.length;
        if (count > MCP_LIST_TOOLS) return largeList();
        for (const tool of page) {
          if (!object(tool) || !text(tool.name, 256) || /\s|^__|__$/.test(tool.name)) return cursor ? incompleteList() : invalidList();
          if (names.has(tool.name)) continue;
          names.add(tool.name);
          const cut = tool.name.indexOf("__");
          if (cut < 0) { own++; continue; }
          const server = tool.name.slice(0, cut);
          const description = cutText(str(tool.description).replace(/\s+/g, " ").trim(), 120).replace(/[\uD800-\uDBFF]$/, "");
          (tools[server] = tools[server] || []).push({ name: tool.name, description });
        }
        if (Date.now() >= until) return deadline !== undefined ? fail("STATUS_TIMEOUT", "Status read timed out") : fail("MCP_LIST_TIMEOUT", "MCP list read timed out");
        if (nextCursor == null || nextCursor === "") return { version: 1, tools, own };
        if (!text(nextCursor, 4096)) return invalidList();
        if (cursors.has(nextCursor)) return incompleteList();
        cursors.add(nextCursor);
        cursor = nextCursor;
      }
      return incompleteList();
    };
    // A session must not reuse or replace another client's tool visibility.
    return client ? load() : cached("mcp-tools", fresh ? 0 : CACHE_MS, load);
  }
  /** A read-only JSON-RPC `tools/call` to a Magpie-hosted MCP server (get_skill, memory_search).
   * Only these documented read-only tools are ever called; the answer must be plain text.
   * @param {string} path @param {string} tool @param {Input} args @param {number} [timeoutMs] @returns {Promise<Result>} */
  async function mcpToolCall(path, tool, args, timeoutMs, client = "") {
    const off = disabled(); if (off) return off;
    const result = await fetchJson({
      path, client, method: "POST",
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
   * @param {string} name @param {number} timeoutMs @returns {Promise<number|null>} */
  async function mcpCallCount(name, timeoutMs) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) return null;
    const result = await fetchJson({ path: "/v1/magpie/usage/requests?period=today&limit=1&q=" + encodeURIComponent(name + "__"), timeoutMs });
    if (result.code) return null;
    const total = num(result.total);
    const first = Array.isArray(result.rows) ? result.rows[0] : null;
    return total !== null && total >= 0 && (total === 0 || (object(first) && str(first.req).startsWith(name + "__"))) ? total : null;
  }
  /** @type {Map<string, { at: number, value: Promise<number|null> }>} */ const callCounts = new Map();
  /** @param {string} name @param {number} timeoutMs @returns {Promise<number|null>} */
  async function mcpCallCountCached(name, timeoutMs) {
    const hit = callCounts.get(name);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const value = mcpCallCount(name, timeoutMs);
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
    // All workers share one budget, including time spent waiting for credentials or cached reads.
    const deadline = Date.now() + 1500;
    let next = 0;
    /** @type {ReturnType<typeof setTimeout>|undefined} */ let timer;
    const workers = Promise.all(Array.from({ length: Math.min(4, valid.length) }, async () => {
      while (next < valid.length) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return;
        const name = valid[next++];
        const count = await mcpCallCountCached(name, remaining);
        if (Date.now() >= deadline) return;
        counts[name] = count;
      }
    }));
    await Promise.race([workers, new Promise(resolve => {
      timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
    })]).finally(() => clearTimeout(timer));
    return { version: 1, counts };
  }
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function listResources(input = {}) {
    const off = disabled(); if (off) return off;
    if (input.fresh) { invalidate("mcp-tools", "library"); callCounts.clear(); }
    if (input.resources || input.client) return loadResources(input);
    return cached("library", input.reuse ? CACHE_MS : 0, () => loadResources(input));
  }
  /** @param {Input} input @returns {Promise<Result>} */
  async function loadResources(input) {
    const result = input.resources ? { resources: input.resources } : await adapter("library", "list", {
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs, deadline: input.deadline } : {}),
      ...(input.client ? { client: input.client } : {})
    });
    if (result.code) return result;
    if (!Array.isArray(result.resources)) return fail("RESPONSE_INVALID", "Expected resource list");
    const rejected = result.resources.filter(unsafeResource);
    const resources = result.resources.filter((/** @type {unknown} */ r) => !unsafeResource(r)).map((/** @type {Result} */ r) => {
      /** @type {Record<string, any>} */ const row = { name: r.name, version: r.version, type: ["skill", "mcp", "instruction", "subagent", "plugin", "command", "rule", "hook"].includes(r.type) ? r.type : "unknown" };
      for (const key of ["description", "transport", "address", "command", "args", "signIn", "repo"]) if (typeof r[key] === "string" && r[key]) row[key] = r[key];
      if (Number.isInteger(r.toolCount) && r.toolCount >= 0) row.toolCount = r.toolCount;
      return row;
    });
    if (rejected.length) return fail("RESOURCE_PATH_REJECTED", "Unsafe resource entries rejected", { resources, rejected: rejected.length });
    const catalog = { version: 1, resources, ...(result.hubError ? { hubError: result.hubError } : {}) };
    // Keep the exact server/tool snapshot together without expanding list_resources output.
    if (result.hub) Object.defineProperty(catalog, "hub", { value: result.hub });
    return catalog;
  }
  /** @param {string} name @param {Input} [input] @returns {Promise<Result>} */
  async function readSkill(name, input = {}) {
    const off = disabled(); if (off) return off;
    if (!text(name, 200) || /[\\/:]/.test(name) || name.includes("..")) return fail("INPUT_INVALID", "Invalid skill name");
    const result = input.files ? { files: input.files } : await adapter("library", "readSkill", { name, ...(input.client ? { client: input.client } : {}) });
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
  async function knownSkillNames(timeoutMs = 200, client = "") {
    if (!client && skillNamesCache && Date.now() - skillNamesCache.at < 5 * 60 * 1000) return skillNamesCache.names;
    const result = await fetchJson({ path: "/v1/magpie/admin/library/skills", client, timeoutMs });
    if (result.code) return !client && skillNamesCache ? skillNamesCache.names : null;
    const skills = Array.isArray(result.skills) ? result.skills : [];
    /** @type {string[]} */ const names = [];
    for (const skill of skills) {
      const name = object(skill) ? str(skill.name) : "";
      if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name) && !names.some((item) => item.toLowerCase() === name.toLowerCase())) names.push(name);
    }
    if (!client) skillNamesCache = { at: Date.now(), names };
    return names;
  }
  /** Any user message containing Magpie (case-insensitive) looks for Library skills: names in
   * an explicit phrase plus standalone skill-name tokens; each matching SKILL.md is loaded
   * through the gateway's MCP hub and attached, without downloading skill folders locally.
   * @param {Input} request @returns {Promise<{ attach: { title: string, text: string }[] }>} */
  async function skillAttachment(request = {}, fallbackClient = "") {
    const source = str(request && request.text);
    if (!/magpie/i.test(source)) return { attach: [] };
    const explicit = skillNamesFromPrompt(source);
    const session = request.session;
    const client = session?.id && session.id === request.sessionId ? callerProduct(session.agent) : fallbackClient;
    const known = await knownSkillNames(200, client);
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
      const result = await mcpToolCall("/mcp/magpie/hub", "get_skill", { name }, 300, client);
      const title = cutText(`Magpie 技能 ${name}`, 200);
      if (result.code) return { title, text: cutText(`无法通过 Magpie 网关加载技能 ${name}：${describeFailure(result)}`, 16000) };
      const content = stripSkillPreamble(result.text).trim();
      if (!content) return { title, text: `Magpie 技能 ${name} 没有可读的 SKILL.md。` };
      const body = `用户要求使用 Magpie 技能 ${name}（通过 Magpie 网关的 MCP 路由加载，未下载到本机）。请按下面的 SKILL.md 执行任务，不需要把全文复述给用户。\n\n${content}`;
      return { title, text: cutText(body, 16000) };
    }));
    return { attach: items };
  }
  /** @param {Input} input @returns {Promise<Result>} */
  async function queryMemory(input, client = "") {
    const off = disabled(); if (off) return off;
    if (!input || !text(input.query) || (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100))) return fail("INPUT_INVALID", "Invalid memory query or limit");
    const result = await adapter("memory", "query", { query: input.query, limit: input.limit || 10, ...(client ? { client } : {}) });
    if (result.code) return result;
    if (!Array.isArray(result.entries)) return fail("RESPONSE_INVALID", "Memory entries must be an array");
    states.memory = { status: "ok" };
    return { version: 1, entries: result.entries, ...(result.partial ? { partial: true } : {}), query: result.query, total: typeof result.total === "number" ? result.total : result.entries.length };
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
  /** The gateway's Library skills and MCP servers, read fresh, as the slash-command mapping needs them. */
  /** @param {Result} [snapshot] */
  async function commandCatalog(snapshot) {
    const off = disabled(); if (off) return off;
    const result = snapshot || await listResources({ fresh: true });
    if (result.code) return result;
    if (result.hubError) return fail(result.hubError, "Incomplete command catalog");
    const resources = Array.isArray(result.resources) ? result.resources : [];
    return {
      version: 1,
      skills: resources.filter((/** @type {Input} */ r) => r.type === "skill").map((/** @type {Input} */ r) => ({ name: str(r.name), description: str(r.description) })),
      servers: resources.filter((/** @type {Input} */ r) => r.type === "mcp").map((/** @type {Input} */ r) => ({ name: str(r.name), toolCount: Number.isInteger(r.toolCount) ? r.toolCount : 0 }))
    };
  }
  /** Registers or updates Kettu's model provider for the gateway with the models the gateway lists now.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function injectModels(input = {}, listed = /** @type {Result|null} */ (null)) {
    const off = disabled(); if (off) return off;
    const bridge = host.providers;
    if (!bridge || typeof bridge.register !== "function") return fail("PROVIDERS_UNAVAILABLE", "Kettu's providers.register is not available in this host");
    listed = listed || await listModels();
    if (listed.code) return listed;
    const built = providerRegistration(listed.models, { origin: input.origin === undefined ? defaultOrigin : input.origin, protocol: input.protocol });
    if (built.code) return built;
    const registration = built.registration;
    if (!registration.models.length) return fail("MODELS_EMPTY", "The gateway listed no chat model to inject");
    try {
      const answer = await bridge.register(registration);
      const provider = object(answer) ? str(answer.provider) || INJECT_ID : INJECT_ID;
      return { version: 1, ok: true, provider, count: registration.models.length, protocol: registration.protocol, at: new Date().toISOString() };
    } catch (error) {
      return fail("INJECT_FAILED", "Kettu refused the model provider; check its permissions and the gateway address", { detail: cutText(error instanceof Error ? error.message : String(error), 200) });
    }
  }
  /** Calls one tool of a gateway MCP server through the hub, after checking the hub lists it.
   * @param {Input} input @returns {Promise<Result>} */
  async function callMcp(input, client = "") {
    const off = disabled(); if (off) return off;
    if (!object(input)) return fail("INPUT_INVALID", "server and tool are required");
    const server = str(input.server).trim(), tool = str(input.tool).trim();
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(server) || !/^[A-Za-z0-9_.-]{1,120}$/.test(tool)) return fail("INPUT_INVALID", "server and tool are required");
    let args = {};
    if (typeof input.arguments === "string" && input.arguments.trim()) {
      if (input.arguments.length > 20000) return fail("INPUT_INVALID", "arguments must be a small JSON object");
      try { args = JSON.parse(input.arguments); } catch { return fail("INPUT_INVALID", "arguments must be JSON"); }
      if (!object(args)) return fail("INPUT_INVALID", "arguments must be a JSON object");
    } else if (object(input.arguments)) args = input.arguments;
    const hub = await mcpTools(undefined, undefined, false, client);
    if (hub.code) return hub;
    const listed = object(hub.tools) && Array.isArray(hub.tools[server]) ? hub.tools[server] : null;
    if (!listed) return fail("NOT_FOUND", "The gateway MCP Hub lists no such server");
    const full = `${server}__${tool}`;
    if (!listed.some((/** @type {Input} */ item) => object(item) && item.name === full)) return fail("NOT_FOUND", "The gateway MCP Hub lists no such tool on this server");
    const result = await mcpToolCall("/mcp/magpie/hub", full, args, 60000, client);
    if (result.code) return result;
    return { version: 1, ok: true, server, tool, text: cutText(result.text, 90000), cut: result.text.length > 90000 };
  }
  /** The tools one gateway MCP server offers, from the hub's cached tool list.
   * @param {Input} input @returns {Promise<Result>} */
  async function listMcpTools(input, client = "") {
    const off = disabled(); if (off) return off;
    const server = str(input && (input.server || input.name)).trim();
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(server)) return fail("INPUT_INVALID", "server is required");
    const { query = "", offset = 0, limit = 50 } = input;
    if (typeof query !== "string" || query.length > 100 || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return fail("INPUT_INVALID", "Use a query up to 100 characters, a nonnegative integer offset and an integer limit of 1–100");
    }
    const hub = await mcpTools(undefined, undefined, false, client);
    if (hub.code) return hub;
    const listed = object(hub.tools) && Array.isArray(hub.tools[server]) ? hub.tools[server] : null;
    if (!listed) return fail("NOT_FOUND", "The gateway MCP Hub lists no such server");
    const matches = matchingTools(listed.filter(object), query);
    const paged = input.limit !== undefined || input.offset !== undefined || !!query.trim();
    const page = paged ? matches.slice(offset, offset + limit) : matches;
    const result = { version: 1, server,
      ...(paged ? { total: matches.length, nextOffset: offset + limit < matches.length ? offset + limit : null } : {}),
      tools: page.map(tool => ({ name: str(tool.name), description: cutText(str(tool.description), 200) })) };
    return fitsMcpMessage(result) ? result : largeList();
  }
  const tools = ["list_models", "invoke_model", "list_resources", "read_skill", "query_memory", "list_quotas", "get_usage", "call_mcp", "list_mcp_tools"];
  /** @param {string} name @param {Input} input @returns {Promise<Result>} */
  async function invokeTool(name, input, client = "") {
    const off = disabled(); if (off) return off;
    switch (name) {
      case "list_models": return listModels({ query: input?.query, minContext: input?.minContext, limit: input?.limit, offset: input?.offset, client });
      case "invoke_model": return invokeModel(input, client);
      // Even a caller without a recognized agent must stay out of the panel's
      // cache. The default product is not forwarded as a custom User-Agent.
      case "list_resources": {
        const result = await listResources({ client: client || "Kettu" });
        return fitsMcpMessage(result) ? result : largeList();
      }
      case "read_skill": return readSkill(input && input.name, { client });
      case "query_memory": return queryMemory(input, client);
      case "list_quotas": return listQuotas({ client });
      case "get_usage": return getUsage({ client });
      case "call_mcp": return callMcp(input, client || "Kettu");
      case "list_mcp_tools": return listMcpTools(input, client || "Kettu");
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
  /** The panel's list actions: a button for every module (the current one checked), then any extra
   * buttons such as the find reset, then the pager on multiple pages so next/previous stay last.
   * @param {string} [module] @param {{ page?: number, pages?: number, hasNext?: boolean }} [paging] @param {Result[]} [extra] @returns {Result[]} */
  function dashboardActions(module = activeModule, paging, extra = []) {
    /** @type {Result[]} */ const actions = MODULES.map(item => ({
      id: `module-${item.id}`, label: item.label,
      icon: item.id === module ? "check" : item.icon, primary: false
    }));
    actions.push(...extra);
    if (paging && module !== "quotas" && Number(paging.pages) > 1) {
      actions.push({ id: `${module}-prev`, label: "上一页", disabled: paging.page !== undefined && paging.page <= 0 });
      actions.push({ id: `${module}-next`, label: "下一页", disabled: paging.hasNext !== true });
    }
    return actions;
  }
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
  /** A failed reading, with the module buttons so another module can still be opened.
   * @param {Result} result @param {string} module @returns {Result} */
  function problemView(result, module) {
    return { rows: [problemRow(result)], actions: dashboardActions(module) };
  }
  /** The find reset button shown next to the module buttons while a find is active.
   * @param {string} module @param {string} query @returns {Result[]} */
  function clearAction(module, query) {
    return query ? [{ id: `${module}-filter-clear`, label: "清除查找" }] : [];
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
    const back = [{ id: "back", label: "返回额度", icon: "list", open: openView(panelView(), {}) }];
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
    if (!type || !name) return guideView("detail", "资源详情", "在 Magpie 面板的 MCP 模块点一个服务，查看它的介绍与工具。", [{ id: "back", label: "返回面板", icon: "list", open: openView(panelView(), {}) }]);
    const back = [{ id: "back", label: type === "mcp" ? "返回 MCP" : "返回 Skill", icon: "list", open: openView(panelView(), type === "mcp" ? { mcpQuery: params.mcpQuery } : { skillQuery: params.skillQuery }) }];
    const result = await listResources();
    const error = type === "mcp" ? mcpCatalogError(result) : result.code ? result : null;
    if (error) return { title: "读取失败", badges: [{ text: cutText(str(error.code) || "ERROR", VIEW_LIMITS.badgeText), tone: "danger" }], fields: [{ label: "错误", value: describeFailure(error) }], actions: back };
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
    const tools = isMcp ? result.hub || await mcpTools() : null;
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
    const back = [{ id: "back", label: "返回记忆", icon: "list", open: openView(panelView(), { memoryQuery: params.memoryQuery }) }];
    if (!id) return guideView("detail", "记忆详情", "在 Magpie 面板的记忆模块点一条记忆，查看它的完整正文。", back);
    const result = await recentMemory({ limit: 100 });
    if (result.code) return { title: "读取失败", badges: [{ text: cutText(str(result.code) || "ERROR", VIEW_LIMITS.badgeText), tone: "danger" }], fields: [{ label: "错误", value: describeFailure(result) }], actions: back };
    const entry = result.entries.find((/** @type {Input} */ item) => str(item.id) === id);
    if (!entry) return { title: result.partial ? "部分结果中未找到记忆" : "未找到记忆", fields: [{ label: "ID", value: cutText(id || "—", VIEW_LIMITS.fieldValue) }], actions: back };
    const tags = memoryUserTags(entry.tags);
    const fields = [
      { label: "类型", value: memoryKindLabel(entry.kind) },
      { label: "层", value: memoryLayerLabel(entry.tags, memoryProjectNames, memoryBotNames) }
    ];
    if (tags.length) fields.push({ label: "标签", value: cutText(tags.join(" "), VIEW_LIMITS.fieldValue) });
    fields.push({ label: "更新时间", value: fmtTime(entry.updated) });
    if (entry.why) fields.push({ label: "原因", value: cutText(str(entry.why), VIEW_LIMITS.fieldValue) });
    return { title: "记忆详情", subtitle: cutText(str(entry.text), VIEW_LIMITS.subtitle), fields, body: cutText(str(entry.text), VIEW_LIMITS.body), actions: back };
  }
  /** @param {Input} params @returns {Promise<Result>} */
  async function usageView(params = {}) {
    const result = await getUsage({ fresh: true });
    if (result.code) return problemView(result, "usage");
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
      badges.push({ text: clip(`${model.provider || "—"} · ${fmtInt(model.calls)} 次`, VIEW_LIMITS.badgeText), tone: "neutral" });
      const traffic = [];
      if (model.input > 0) traffic.push(`输入 ${fmtTokens(model.input)}`);
      if (model.output > 0) traffic.push(`输出 ${fmtTokens(model.output)}`);
      if (traffic.length) badges.push({ text: clip(traffic.join(" · "), VIEW_LIMITS.badgeText), tone: "info" });
      const cacheTokens = model.cacheRead + model.cacheWrite;
      if (cacheTokens > 0) {
        const percent = cachePercent(model.input, model.cacheRead, model.cacheWrite);
        badges.push({ text: clip(`缓存 ${fmtTokens(cacheTokens)}${percent === null ? "" : ` · ${percent}%`}`, VIEW_LIMITS.badgeText), tone: "info" });
      }
      rows.push({
        id: cutText(`${model.provider || "?"}/${model.name || "?"}`, VIEW_LIMITS.rowId), title: cutText(model.name || model.provider || "?", VIEW_LIMITS.title),
        mono: true, badges: badges.slice(0, VIEW_LIMITS.badges)
      });
    }
    const totalTokens = usage.input + usage.output + usage.cache_read + usage.cache_write; // Reasoning is a subset of output.
    const cacheTokens = usage.cache_read + usage.cache_write;
    const cacheRate = cachePercent(usage.input, usage.cache_read, usage.cache_write);
    const flow = `输入 ${fmtTokens(usage.input)} · 输出 ${fmtTokens(usage.output)} · 缓存 ${fmtTokens(cacheTokens)}${cacheRate === null ? "" : ` · ${cacheRate}%`}`;
    const usageSummaryRow = {
      id: "usage-summary", title: "今日用量",
      badges: [
        { text: clip(`${cny ? "人民币" : "美元"} ${fmtMoney(usage.cost, rate)}`, VIEW_LIMITS.badgeText), tone: currencyTone },
        { text: `积分 ${fmtAmount(usage.credits)}`, tone: "warning" },
        { text: `${fmtInt(usage.calls)} 次 · Token ${fmtTokens(totalTokens)}`, tone: "neutral" },
        { text: clip(flow, VIEW_LIMITS.badgeText), tone: "info" }
      ],
      mono: false,
      actions: [{ id: "toggle-currency", label: cny ? "切换到美元" : "切换到人民币" }]
    };
    const body = allModels.length ? rows : [noteRow("usage", "今天还没有用量", "通过网关调用模型后，这里会按模型列出调用次数、错误数和花费。")];
    const scope = pagedScope(page, `${allModels.length} 个模型`);
    return { rows: uniqueRowIds([usageSummaryRow, ...body]).slice(0, VIEW_LIMITS.rows), scope, actions: dashboardActions("usage", page.paging) };
  }
  /** The quota module: the first-row display-mode toggle, then one row per provider.
   * @param {Result} result @param {string} [from] @returns {Result} */
  function quotaModuleView(result, from = "") {
    if (result.code) return problemView(result, "quotas");
    /** @type {QuotaGroup[]} */ const groups = groupQuotas(result.entries);
    if (!groups.length) return { rows: [noteRow("quota", "没有额度数据", "网关没有返回任何供应商额度。")], scope: ["没有额度数据"], actions: dashboardActions("quotas") };
    const selectedMode = quotaDisplayMode === "used" ? "已用" : "剩余";
    const nextMode = quotaDisplayMode === "used" ? "剩余" : "已用";
    const modeRow = {
      id: "quota-mode", title: "\u200b",
      badges: [{ text: selectedMode, tone: quotaDisplayMode === "used" ? "danger" : "success" }],
      actions: [{ id: "toggle-quota-mode", label: `切换到${nextMode}` }]
    };
    const providerRows = groups.slice(0, VIEW_LIMITS.rows - 1).map((group) => phoneRow({
      id: cutText(group.provider, VIEW_LIMITS.rowId), title: quotaTitle(group), mono: true,
      badges: quotaBadges(group), subtitle: quotaSubtitle(group),
      actions: [{ id: "open", label: "账号总积分", icon: "info", open: openView("quota", { provider: group.provider, from }) }]
    }));
    return { scope: quotaScope(groups), rows: uniqueRowIds([modeRow, ...providerRows]), actions: dashboardActions("quotas") };
  }
  /** The MCP module: the find row, then ten servers per page with their tool counts and today's calls.
   * A text find (from the mcp-search form) keeps the servers that provide a matching tool.
   * @param {Input} params @returns {Promise<Result>} */
  async function mcpModuleView(params = {}) {
    const query = findQuery("mcp", params.mcpQuery);
    const from = "";
    const result = await listResources({ reuse: true });
    const error = mcpCatalogError(result);
    if (error) return problemView(error, "mcp");
    const allResources = result.resources.filter((/** @type {Result} */ resource) => resource.type === "mcp");
    /** @type {Map<string, string[]>} */ const matchedTools = new Map();
    if (query) {
      const tools = result.hub || await mcpTools();
      if (tools.code) return problemView(tools, "mcp");
      const toolList = tools.tools;
      for (const resource of allResources) {
        const list = toolList && Array.isArray(toolList[resource.name]) ? toolList[resource.name] : [];
        const names = matchingTools(list, query).map(tool => str(tool.name));
        if (names.length) matchedTools.set(str(resource.name), [...new Set(names)]);
      }
    }
    // The MCP module lists servers, but Find matches tool names only, never a server's name or description.
    const resources = query ? allResources.filter((/** @type {Result} */ resource) => matchedTools.has(str(resource.name))) : allResources;
    const page = pageInfo("mcp", resources.length);
    if (allResources.length === 0) return { scope: ["0 个 MCP"], rows: [noteRow("mcp", "没有 MCP", "Magpie MCP Hub 里还没有 MCP 服务。")], actions: dashboardActions("mcp") };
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
      : [find, noteRow("mcp", "没有匹配的 MCP", `没有工具名包含“${query}”的 MCP 服务；点查找行修改关键词，或留空提交即可清除。`, "no-match")];
    const scope = pagedScope(page, `${resources.length} 个 MCP`);
    return { scope, rows: uniqueRowIds(rows), actions: dashboardActions("mcp", page.paging, clearAction("mcp", query)) };
  }
  /** The Skill module: the find row, then ten sources per page; a source opens its skills.
   * A text find (from the skill-search form) keeps matching sources and skills.
   * @param {Input} params @returns {Promise<Result>} */
  async function skillModuleView(params = {}) {
    const query = findQuery("skill", params.skillQuery);
    const from = "";
    const result = await listResources();
    if (result.code) return problemView(result, "skill");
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
    if (allSkills.length === 0) return { scope: ["没有 Skill"], rows: [noteRow("skill", "没有 Skill", "Magpie Library 里还没有 Skill。")], actions: dashboardActions("skill") };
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
      : [find, noteRow("skill", "没有匹配的 Skill", `没有名称、介绍或来源包含“${query}”的 Skill；点查找行修改关键词，或留空提交即可清除。`, "no-match")];
    return { scope, rows: uniqueRowIds(rows), actions: dashboardActions("skill", page.paging, clearAction("skill", query)) };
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
      actions: [{ id: "back", label: "返回 Skill", icon: "list", open: source ? openView("skill-group", { source, skillQuery: query }) : openView(panelView(), { skillQuery: query }) }]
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
      actions: [{ id: "back", label: "返回 MCP", icon: "list", open: openView(panelView(), { mcpQuery: query }) }]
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
      actions: [{ id: "back", label: "返回记忆", icon: "list", open: openView(panelView(), { memoryQuery: query }) }]
    };
  }
  /** The secondary list of one Skill source's skills: the find row, then ten skills per page.
   * @param {Input} params @returns {Promise<Result>} */
  async function skillGroupView(params = {}) {
    const source = cutText(str(params.source).trim(), 200);
    const query = findQuery("group", params.skillQuery);
    const from = "";
    const back = { id: "back", label: "返回 Skill", icon: "list", open: openView(panelView(), { skillQuery: query, from }) };
    if (!source) return guideView("list", "Skill 来源", "在 Magpie 面板的 Skill 模块点一个来源，查看它下面的 Skill。", [back]);
    const result = await listResources();
    if (result.code) return { rows: [problemRow(result)], actions: [back] };
    const allSkills = result.resources.filter((/** @type {Result} */ resource) => resource.type === "skill" && skillSourceKey(resource) === source);
    const skills = allSkills.filter((/** @type {Result} */ skill) => skillMatches(skill, query))
      .sort((/** @type {Result} */ a, /** @type {Result} */ b) => str(a.name).toLowerCase().localeCompare(str(b.name).toLowerCase()));
    const groupKey = `${source}\n${query}`;
    if (lastSkillSource !== groupKey) { lastSkillSource = groupKey; modulePages.set("skill-group", 0); }
    const page = pageInfo("skill-group", skills.length);
    if (!allSkills.length) {
      return {
        scope: [cutText(source || "来源不存在", VIEW_LIMITS.scopePart), "没有 Skill"],
        rows: [noteRow("skill-group", "没有找到来源", "该来源的 Skill 可能已被移除或刷新。")],
        actions: [back]
      };
    }
    const scope = pagedScope(page, `${skills.length} 个 Skill`);
    const find = findRow("skill-find", "Skill", "在当前来源里按名称或介绍查找", query, openView("skill-search", { source, skillQuery: query, from }));
    const skillRows = skills.slice(page.start, page.end).map((/** @type {Result} */ skill) => skillRow(skill, source, query, from));
    const rows = skills.length ? [find, ...skillRows] : [find, noteRow("skill", "没有匹配的 Skill", `该来源没有包含“${query}”的 Skill；点查找行修改关键词，或留空提交即可清除。`, "no-match")];
    /** @type {Result[]} */ const actions = [back, ...clearAction("skill", query)];
    if (page.paging.pages > 1) {
      actions.push({ id: "skill-group-prev", label: "上一页", disabled: page.page <= 0 });
      actions.push({ id: "skill-group-next", label: "下一页", disabled: !page.paging.hasNext });
    }
    return { scope, rows: uniqueRowIds(rows), actions };
  }
  /** The plain list the HTML panel falls back to: the module the runtime currently shows.
   * @param {Input} params @returns {Promise<Result>} */
  async function dashboardView(params = {}) {
    const from = "";
    if (activeModule === "quotas" || activeModule === "accounts") return quotaModuleView(await readQuotas({ fresh: true }), from);
    if (activeModule === "models") {
      const result = await listModels();
      if (result.code) return problemView(result, "models");
      const page = pageInfo("models", result.models.length);
      if (!result.models.length) return { scope: ["没有模型"], rows: [noteRow("models", "没有模型", "网关没有返回任何模型。")], actions: dashboardActions("models") };
      const rows = result.models.slice(page.start, page.end).map((/** @type {Result} */ model) => {
        /** @type {Result[]} */ const badges = [];
        if (model.owned_by) badges.push({ text: clip(str(model.owned_by), 14), tone: "success" });
        if (model.context_window) badges.push({ text: `上下文 ${fmtTokens(model.context_window)}`, tone: "info" });
        if (model.max_output_tokens) badges.push({ text: `输出 ${fmtTokens(model.max_output_tokens)}`, tone: "info" });
        // The small text is the group/model id, then what the model can do. A narrow phone keeps the
        // tags in this order (provider, context, output) and writes the ones that do not fit here.
        /** @type {string[]} */ const details = [];
        const capabilities = modelCapabilities(model);
        if (capabilities) details.push(capabilities);
        if (model.max_input_tokens && model.max_input_tokens !== model.context_window) details.push(`最大输入 ${fmtTokens(model.max_input_tokens)}`);
        const subtitle = details.length ? `${model.id}\n${details.join(" · ")}` : model.id;
        return phoneRow({
          id: cutText(model.id, VIEW_LIMITS.rowId), title: cutText(model.name || model.id, VIEW_LIMITS.title), mono: true,
          badges, subtitle: cutText(subtitle, VIEW_LIMITS.subtitle)
        }, 1);
      });
      const scope = pagedScope(page, `${result.models.length} 个模型`);
      return { scope, rows: uniqueRowIds(rows), actions: dashboardActions("models", page.paging) };
    }
    if (activeModule === "skill") return skillModuleView(params);
    if (activeModule === "mcp") return mcpModuleView(params);
    if (activeModule === "memory") {
      const query = findQuery("memory", params.memoryQuery);
      const result = await recentMemory({ limit: 100 });
      if (result.code) return problemView(result, "memory");
      const allEntries = result.entries;
      const entries = allEntries.filter((/** @type {Result} */ entry) => textMatches(query, entry.text, entry.why, entry.kind, memoryKindLabel(entry.kind), memoryLayerLabel(entry.tags, memoryProjectNames, memoryBotNames), ...memoryUserTags(entry.tags)));
      const total = entries.length;
      const page = pageInfo("memory", total);
      if (allEntries.length === 0) return { scope: ["没有记忆"], rows: [noteRow("memory", "没有记忆", "Magpie 里还没有有效的记忆。")], actions: dashboardActions("memory") };
      const pageEntries = entries.slice(page.start, page.end);
      const memoryRows = pageEntries.map((/** @type {Result} */ entry) => {
        const text = str(entry.text).trim();
        const why = str(entry.why).replace(/\s+/g, " ").trim();
        const firstLine = (text.split("\n")[0] || "").trim();
        const rest = text.slice(firstLine.length).trim();
        const tags = memoryUserTags(entry.tags);
        const badges = [
          { text: cutText(memoryKindLabel(entry.kind), VIEW_LIMITS.badgeText), tone: "info" },
          { text: cutText(memoryLayerLabel(entry.tags, memoryProjectNames, memoryBotNames), VIEW_LIMITS.badgeText), tone: memoryLayerTone(entry.tags) }
        ];
        const hasSource = tags.some((tag) => tag.toLowerCase() === MEMORY_SOURCE_TAG);
        const otherTags = tags.filter((tag) => tag.toLowerCase() !== MEMORY_SOURCE_TAG);
        const tagSlots = hasSource ? 1 : 2;
        const tagBadges = hasSource ? [{ text: MEMORY_SOURCE_TAG, tone: "warning" }] : [];
        tagBadges.push(...(otherTags.length > tagSlots
          ? [{ text: cutText(clip(otherTags.join(" "), 22), VIEW_LIMITS.badgeText), tone: "neutral" }]
          : otherTags.map((tag) => ({ text: cutText(tag, VIEW_LIMITS.badgeText), tone: "neutral" }))));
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
      const scope = pagedScope(page, `${total} 条${result.partial ? "（仅部分记忆）" : ""}`);
      const find = findRow("memory-find", "记忆", "按正文、原因、类型或标签查找", query, openView("memory-search", { memoryQuery: query, from }));
      const rows = total
        ? [find, ...memoryRows]
        : [find, noteRow("memory", "没有匹配的记忆", `没有内容、原因、类型或标签包含“${query}”的记忆；点查找行修改关键词，或留空提交即可清除。`, "no-match")];
      return { scope, rows: uniqueRowIds(rows), actions: dashboardActions("memory", page.paging, clearAction("memory", query)) };
    }
    if (activeModule === "usage") return usageView(params);
    return { rows: [] };
  }
  /** What the HTML panel is shown for a route: one module, its list or one of its details.
   * Everything is read-only and every name is the one the panel already redacts.
   * @param {Input} [route] @param {Input} [options] @returns {Promise<Result>} */
  async function panelData(route = {}, options = {}) {
    const module = MODULES.some((item) => item.id === route.module) ? route.module : "quotas";
    const query = cutText(str(route.query).replace(/\s+/g, " ").trim(), 100);
    const locale = str(options.locale) || "zh-CN";
    const fresh = options.fresh === true;
    /** @param {Result} result @returns {Result} */
    const failed = (result) => ({ version: 1, ok: false, module, code: str(result.code), hint: failureHint(result.code, locale) });
    if (module === "usage") {
      const result = await getUsage({ fresh });
      if (result.code) return failed(result);
      const usage = result.usage;
      /** @param {Input} model @returns {Result} */
      const row = (model) => ({
        name: model.name, provider: model.provider, calls: model.calls, errors: model.errors, cost: model.cost, credits: model.credits,
        input: model.input, output: model.output, cacheRead: model.cacheRead, cacheWrite: model.cacheWrite,
        cacheRate: cachePercent(model.input, model.cacheRead, model.cacheWrite)
      });
      return {
        version: 1, ok: true, module, rate: options.currency === "cny" ? await cnyRate() : FX_FALLBACK,
        summary: {
          calls: usage.calls, errors: usage.errors, cost: usage.cost, credits: usage.credits, input: usage.input, output: usage.output,
          cacheRead: usage.cache_read, cacheWrite: usage.cache_write, reasoning: usage.reasoning,
          cacheRate: cachePercent(usage.input, usage.cache_read, usage.cache_write)
        },
        models: [...usage.models].sort((a, b) => b.calls - a.calls).slice(0, 500).map(row)
      };
    }
    if (module === "models") {
      const result = options.listed || await listModels();
      if (result.code) return failed(result);
      return {
        version: 1, ok: true, module,
        models: result.models.slice(0, 500).map((/** @type {Result} */ model) => ({
          id: model.id, name: model.name || model.id, provider: str(model.owned_by),
          context: model.context_window || 0, output: model.max_output_tokens || 0,
          maxInput: model.max_input_tokens && model.max_input_tokens !== model.context_window ? model.max_input_tokens : 0,
          capabilities: modelCapabilities(model)
        })),
        inject: injectState(options.inject)
      };
    }
    if (module === "skill") {
      const source = cutText(str(route.source).trim(), 200);
      const name = str(route.name).trim();
      if (source && name) {
        const result = await readSkill(name);
        if (result.code) return failed(result);
        const content = cutText(result.content, 100000);
        return { version: 1, ok: true, module, source, name, content, cut: content.length < result.content.length };
      }
      const result = options.library || await listResources({ fresh, reuse: true });
      if (result.code) return failed(result);
      const skills = result.resources.filter((/** @type {Result} */ resource) => resource.type === "skill");
      if (source) {
        const list = skills.filter((/** @type {Result} */ skill) => skillSourceKey(skill) === source && skillMatches(skill, query))
          .sort((/** @type {Result} */ a, /** @type {Result} */ b) => str(a.name).toLowerCase().localeCompare(str(b.name).toLowerCase()));
        return { version: 1, ok: true, module, source, skills: list.slice(0, 500).map((/** @type {Result} */ skill) => ({ name: skill.name, description: cutText(str(skill.description), 400), version: cutText(str(skill.version), 40) })) };
      }
      /** @type {Map<string, number>} */ const grouped = new Map();
      for (const skill of skills.filter((/** @type {Result} */ item) => skillMatches(item, query))) {
        const key = skillSourceKey(skill);
        grouped.set(key, (grouped.get(key) || 0) + 1);
      }
      const sources = [...grouped.keys()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      return { version: 1, ok: true, module, sources: sources.map((key) => ({ name: key, count: grouped.get(key) })) };
    }
    if (module === "mcp") {
      const result = options.library || await listResources({ fresh, reuse: true });
      const error = mcpCatalogError(result);
      if (error) return failed(error);
      /** @param {Result} message */
      const checked = message => fitsMcpMessage(message) ? message : failed(largeList());
      const servers = result.resources.filter((/** @type {Result} */ resource) => resource.type === "mcp");
      const tools = result.hub || await mcpTools();
      if (tools.code) return failed(tools);
      const toolList = tools.tools;
      /** @param {string} server @returns {Result[]} */
      const toolsOf = (server) => (Array.isArray(toolList[server]) ? toolList[server] : []);
      /** @type {Map<string, string[]>} */ const matched = new Map();
      if (query) {
        for (const server of servers) {
          const names = matchingTools(toolsOf(str(server.name)), query).map(tool => str(tool.name));
          if (names.length) matched.set(str(server.name), [...new Set(names)]);
        }
      }
      const name = str(route.name).trim();
      if (name) {
        const server = servers.find((/** @type {Result} */ item) => str(item.name) === name);
        if (!server) return { version: 1, ok: false, module, code: "NOT_FOUND", hint: locale.startsWith("en") ? "This MCP server is no longer in the hub" : "MCP Hub 里已经没有这个服务" };
        const calls = await mcpCallCounts([name]);
        return checked({
          version: 1, ok: true, module, name,
          server: { name: server.name, description: cutText(str(server.description), 1000), transport: str(server.transport), address: cutText(str(server.address), 300), version: cutText(str(server.version), 40) },
          tools: toolsOf(name).map(tool => ({ name: str(tool.name), description: cutText(str(tool.description), 300) })),
          calls: calls.code ? null : calls.counts[name]
        });
      }
      // The MCP module lists servers, but a find matches tool names only, never a server's name or description.
      const shown = query ? servers.filter((/** @type {Result} */ server) => matched.has(str(server.name))) : servers;
      const calls = await mcpCallCounts(shown.map((/** @type {Result} */ server) => str(server.name)));
      return checked({
        version: 1, ok: true, module,
        servers: shown.map((/** @type {Result} */ server) => ({
          name: server.name, description: cutText(str(server.description), 400), transport: str(server.transport), address: cutText(str(server.address), 200),
          toolCount: typeof server.toolCount === "number" ? server.toolCount : toolsOf(str(server.name)).length,
          calls: calls.code ? null : calls.counts[server.name],
          matched: (matched.get(str(server.name)) || []).slice(0, 3)
        }))
      });
    }
    const result = await recentMemory({ limit: 100 });
    if (result.code) return failed(result);
    const entries = result.entries.filter((/** @type {Result} */ entry) => textMatches(query, entry.text, entry.why, entry.kind, memoryKindLabel(entry.kind), memoryLayerLabel(entry.tags, memoryProjectNames, memoryBotNames), ...memoryUserTags(entry.tags)));
    const id = str(route.id).trim();
    if (id) {
      const entry = result.entries.find((/** @type {Result} */ item) => str(item.id) === id);
      if (!entry && result.partial) return failed(fail("MEMORY_PARTIAL", "Partial memory results"));
      return entry ? { version: 1, ok: true, module, entry: panelMemoryEntry(entry, "detail") } : { version: 1, ok: false, module, code: "NOT_FOUND", hint: locale.startsWith("en") ? "This memory is no longer in Magpie" : "Magpie 里已经没有这条记忆" };
    }
    return { version: 1, ok: true, module, ...(result.partial ? { partial: true } : {}), entries: entries.map((/** @type {Result} */ entry) => panelMemoryEntry(entry)) };
  }
  /** One memory as the panel draws it: the reason as the title, the text below, and its badges.
   * A list entry carries a short excerpt; a detail entry the whole text.
   * @param {Result} entry @param {"list"|"detail"|"export"} [target] @returns {Result} */
  function panelMemoryEntry(entry, target = "list") {
    const exporting = target === "export";
    const text = str(entry.text).trim();
    const why = str(entry.why).replace(/\s+/g, " ").trim();
    const firstLine = (text.split("\n")[0] || "").trim();
    const tags = memoryUserTags(entry.tags);
    const ordinary = tags.filter((tag) => tag.toLowerCase() !== MEMORY_SOURCE_TAG);
    return {
      id: str(entry.id), title: cutText(why || firstLine || "记忆", 200),
      text: exporting ? str(entry.text) : cutText(text, target === "detail" ? 20000 : 400),
      why: exporting ? str(entry.why) : cutText(why, 500),
      kind: memoryKindLabel(entry.kind), layer: memoryLayerLabel(entry.tags, memoryProjectNames, memoryBotNames), layerTone: memoryLayerTone(entry.tags),
      source: tags.some((tag) => tag.toLowerCase() === MEMORY_SOURCE_TAG),
      tags: exporting ? ordinary : ordinary.slice(0, 12),
      updated: entry.updated
    };
  }
  /** Each panel message contains the selected module, switches and compact
   * composer status. For MCP only the checked summaries or tool descriptions cross the bridge.
   * @param {unknown} [stored] @param {Input} [request] @param {string} [locale] @param {Input} [options] @returns {Promise<Result>} */
  async function panelMessage(stored, request = {}, locale = "zh-CN", options = {}) {
    const raw = panelState(stored);
    const state = resolvePanelState(raw, null);
    const asked = object(request.route) ? request.route : null;
    const module = asked && MODULES.some((item) => item.id === asked.module) ? str(asked.module) : state.module;
    const route = asked ? { module, source: str(asked.source), name: str(asked.name), id: str(asked.id) } : { module };
    const searched = module === "skill" || module === "mcp" || module === "memory";
    const kept = searched ? state.query[/** @type {"skill"|"mcp"|"memory"} */ (module)] : "";
    const query = searched ? cutText(str(typeof request.query === "string" ? request.query : kept).replace(/\s+/g, " ").trim(), 100) : "";
    const fresh = options.fresh === true;
    let quotas = await readQuotas({ fresh });
    const revision = revisions.get("quotas");
    const other = module !== "quotas" && module !== "accounts" && await panelData({ ...route, query }, { fresh, locale, currency: options.deferRate ? undefined : state.currency, inject: options.inject, library: options.library, listed: options.listed });
    if (revision !== revisions.get("quotas")) quotas = cache.get("quotas")?.value || fail("GATEWAY_UNAVAILABLE", "Quota read superseded");
    const groups = quotas.code ? [] : quotaPageGroups(quotas.entries, Infinity);
    const resolved = resolvePanelState(raw, groups);
    const status = quotaStatusItems(groups, { pinned: resolved.pinned, mode: resolved.mode, locale, error: quotas.code ? { code: str(quotas.code) } : null, readAt: cache.get("quotas")?.at });
    if (!quotas.code) for (const group of groups) {
      const summary = quotas.summaries.find((/** @type {Input} */ item) => item.owner === group.provider);
      if (!summary) continue;
      group.accounts = summary.count;
      group.account = "";
      group.items = quotas.entries.filter((/** @type {Input} */ entry) => entry.provider === group.provider).map(quotaPageAccount);
      group.errors = summary.failed;
      group.cached = summary.stale > 0;
      group.note = (summary.error || summary.title.split(" · ").slice(1).join(" · ")) + "；仅合计兼容读数，其他窗口逐账号列出";
      group.balance = summary.balances.map((/** @type {Input} */ b) => `${fmtAmount(b.amount)} ${b.currency}`).join(" · ");
      group.bars = summary.limits.filter((/** @type {Input} */ w) => !w.extraUsage).map((/** @type {Input} */ w) => quotaPageBar(w.label, w.usedPercent, w.usedPercent === null ? null : 100 - w.usedPercent,
        { resetsAt: w.resetsAt, total: !!w.amount && w.amount.unit === "credits" && !w.models && /^(?:Total credits|Credits) · 合计$/.test(w.label),
          ...(w.amount ? { amount: w.amount.used, limit: w.amount.total, unit: w.amount.unit } : {}) }));
      group.kind = group.bars.length ? "windows" : "unknown";
    }
    const data = other || (quotas.code ? { version: 1, ok: false, module, code: str(quotas.code), hint: failureHint(quotas.code, locale) } : { version: 1, ok: true, module, groups });
    /** @type {Result} */ const message = { type: "panel", ...data, query, state: { ...resolved, module }, status: panelStatusValue({ code: quotas.code, status }), at: new Date().toISOString() };
    // Tier 3: the companion's LAN/proxy/gateway health (only when it answered; absent otherwise).
    if (object(options.native) && options.native.available === true) message.native = options.native;
    return message;
  }
  /** The compact status item under the composer for the stored pinned provider. A null status means
   * the composer line is hidden (pinned to "none"). The reading is cached, so status polls do not
   * hammer the gateway.
   * @param {Input} [input] @returns {Promise<Result>} */
  async function quotasStatus(input = {}) {
    const rawState = panelState(input.state);
    const pinned = str(rawState.pinned) || "auto";
    if (pinned === "none") return { version: 1, ok: true, status: null, pinned };
    let result;
    try { result = await readQuotas({ fresh: input.fresh === true }); }
    catch { result = fail("GATEWAY_UNAVAILABLE", "Gateway unavailable; retry later"); }
    if (result.code) {
      const code = str(result.code);
      const status = quotaStatusItems([], { pinned, mode: rawState.mode, locale: input.locale, error: { code } });
      return { version: 1, ok: false, code, pinned, status };
    }
    const groups = quotaPageGroups(result.entries, 0);
    const resolved = resolvePanelState(rawState, groups);
    if (resolved.pinned === "none") return { version: 1, ok: true, status: null, pinned: resolved.pinned };
    const status = quotaStatusItems(groups, { pinned: resolved.pinned, mode: resolved.mode, locale: input.locale, readAt: cache.get("quotas")?.at });
    return { version: 1, ok: true, pinned: resolved.pinned, status };
  }
  /** The plugin page: a native detail view telling whether the gateway is reachable, its address,
   * the counts read so far and the injection switches. Reads are bounded cached reads only and
   * never force a refresh; a failed or slow read becomes a hint instead of an error page.
   * @param {Input} [options] @returns {Promise<Result>} */
  async function statusView(options = {}) {
    const deadline = options.deadline ?? Date.now() + STATUS_BUDGET_MS;
    const revision = ++statusRevision;
    const locale = str(options.locale) || "zh-CN";
    const zh = !/^en/i.test(locale);
    const t = (/** @type {string} */ cn, /** @type {string} */ en) => zh ? cn : en;
    /** @param {number} count @param {string} one @param {string} many @returns {string} */
    const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
    const inject = injectState(options.inject);
    const version = cutText(str(options.version) || PLUGIN_VERSION, 40) || PLUGIN_VERSION;
    const origin = originOf(defaultOrigin);
    /** What a reader can do about a failed read, by its code and the read it came from. */
    const hintFor = (/** @type {unknown} */ value, /** @type {string} */ kind = "") => {
      const key = str(value);
      if (kind === "resources" && (key === "UNSUPPORTED" || key === "AUTH_UNAUTHORIZED")) return t("网关密钥需要「可写资源库」权限", "The gateway key needs the write-library permission");
      if (kind === "memory" && (key === "MEMORY_UNAVAILABLE" || key === "UNSUPPORTED" || key === "AUTH_UNAUTHORIZED")) return t("网关密钥需要「任何电脑可用记忆」权限", "The gateway key needs the memory-on-any-computer permission");
      if (key === "CONFIG_INVALID") return t("在插件设置中填写 Magpie 网关地址（例如 http://192.168.1.10:3425）", "Add the Magpie gateway address in the plugin settings (for example http://192.168.1.10:3425)");
      if (key === "CREDENTIALS_MISSING" || key === "CREDENTIALS_INVALID") return t("在插件设置中填写 Magpie 网关 API 密钥", "Add the Magpie gateway API key in the plugin settings");
      if (key === "CREDENTIALS_BRIDGE_UNAVAILABLE") return t("读取不到插件设置中的网关 API 密钥", "The gateway API key in the plugin settings cannot be read");
      if (key === "UNSUPPORTED") return t("网关不支持此读取（检查网关版本与密钥权限）", "The gateway does not support this read (check its version and key permissions)");
      if (key === "AUTH_UNAUTHORIZED") return t("检查插件设置中的 Magpie 网关 API 密钥与权限", "Check the gateway API key and its permissions in the plugin settings");
      if (key === "GATEWAY_UNAVAILABLE") return t("无法连接网关，检查地址、端口与网络，或网关是否在运行", "Cannot reach the gateway; check the address, port, network and that it is running");
      return failureHint(key, locale);
    };
    /** @param {string} label @param {unknown} value @param {boolean} [mono] @returns {Result} */
    const field = (label, value, mono) => ({ label: cutText(label, VIEW_LIMITS.fieldLabel), value: cutText(str(value) || "—", VIEW_LIMITS.fieldValue), ...(mono ? { mono: true } : {}) });
    const interval = inject.autoMinutes > 0 ? injectIntervalText(inject.autoMinutes) : null;
    /** @type {Result|null} */ let injectBadge = null;
    const injected = inject.lastProtocol || (inject.last?.ok && inject.last.protocol) || t("未知", "unknown");
    let injectionText;
    if (options.injectUnavailable) {
      injectionText = t("无法读取注入设置，请刷新重试", "Injection settings unavailable; refresh to retry");
    } else if (inject.last && inject.last.ok) {
      injectionText = t(`已注入 ${inject.last.count} 个模型 · 协议 ${injected}${interval ? ` · 每 ${interval} 自动注入` : ""}`, `Injected ${plural(inject.last.count, "model", "models")} · ${injected}${interval ? ` · auto every ${interval}` : ""}`);
      injectBadge = { text: cutText(t(`已注入 ${inject.last.count} 个模型`, `Injected ${plural(inject.last.count, "model", "models")}`), VIEW_LIMITS.badgeText), tone: "success" };
    } else if (inject.last && !inject.last.ok) {
      injectionText = t(`上次注入失败 · ${inject.last.error || "INJECT_FAILED"}`, `Last injection failed · ${inject.last.error || "INJECT_FAILED"}`);
      injectBadge = { text: t("注入失败", "Injection failed"), tone: "danger" };
    } else {
      injectionText = t("未注入（在 Magpie 面板的模型模块注入）", "Not injected (use Models in the Magpie panel)");
    }
    if (inject.last && (!inject.last.ok || injected !== inject.protocol)) {
      if (!inject.last.ok && inject.lastProtocol) injectionText += t(` · 上次成功 ${injected}`, ` · last successful ${injected}`);
      injectionText += t(` · 当前选择 ${inject.protocol}`, ` · selected ${inject.protocol}`);
    }
    /** @type {string} */ let problem = "";
    if (!origin) problem = "CONFIG_INVALID";
    else {
      const request = buildRequest({});
      if (request.code) problem = str(request.code);
      else {
        const value = await beforeDeadline(deadline, credential);
        if (!value || Date.now() >= deadline) problem = "GATEWAY_UNAVAILABLE";
        else if (value.code) problem = str(value.code);
      }
    }
    const unconfigured = problem === "CONFIG_INVALID" || problem === "CREDENTIALS_MISSING" || problem === "CREDENTIALS_INVALID";
    if (problem) {
      const label = unconfigured ? t("未配置", "Not configured") : t("连接失败", "Connection failed");
      const hint = hintFor(problem);
      /** @type {Result[]} */ const badges = [{ text: label, tone: unconfigured ? "warning" : "danger" }];
      if (injectBadge) badges.push(injectBadge);
      return {
        refreshSeconds: STATUS_REFRESH_SECONDS,
        title: "Magpie",
        subtitle: cutText(unconfigured ? t("尚未配置网关地址或 API 密钥，请在插件设置中填写。", "Gateway address or API key is not configured yet; fill them in the plugin settings.") : t(`无法连接 Magpie 网关（${problem}）：${hint}`, `Could not reach the Magpie gateway (${problem}): ${hint}`), VIEW_LIMITS.subtitle),
        icon: "info",
        badges: badges.slice(0, VIEW_LIMITS.badges),
        fields: [
          field(t("运行状态", "Status"), unconfigured ? label : t(`连接失败（${problem}）`, `Connection failed (${problem})`)),
          field(t("网关地址", "Gateway address"), origin || t("未配置", "Not configured"), !!origin),
          field(t("修复提示", "Hint"), hint),
          field(t("模型注入", "Model injection"), injectionText),
          field(t("插件版本", "Plugin version"), version, true)
        ]
      };
    }
    /** @param {Promise<Result>} read @returns {Promise<Result>} */
    const bounded = (read) => Promise.resolve(read).catch(() => fail("GATEWAY_UNAVAILABLE", "Gateway unavailable; retry later"));
    /** @param {string} key @param {Result} result @returns {Result} */
    const sectionOf = (key, result) => {
      if (result.code) return { ok: false, code: str(result.code) };
      if (key === "models") return { ok: true, count: Array.isArray(result.models) ? result.models.length : models.size };
      if (key === "quotas") return { ok: true, cached: !!result.cached, providers: new Set(result.entries.map((/** @type {Input} */ entry) => str(entry.provider) || str(entry.name))).size, accounts: result.entries.length };
      if (key === "memory") return { ok: true, partial: !!result.partial, count: Array.isArray(result.entries) ? result.entries.length : 0 };
      if (key === "mcp") return { ok: true, count: Object.keys(result.tools).length };
      const skills = result.resources;
      return { ok: true, skills: skills.length, sources: new Set(skills.map(skillSourceKey)).size };
    };
    if (options.includeNative && Date.now() < deadline) options.nativeRead = nativeStatus({ deadline }).catch(() => null);
    /** @type {Result} */ let sections;
    if (statusLast?.complete && Date.now() - statusLast.at < STATUS_SNAPSHOT_MS) sections = statusLast.sections;
    else {
      const budget = { timeoutMs: STATUS_READ_TIMEOUT_MS, deadline };
      const timeout = { ok: false, code: "STATUS_TIMEOUT" };
      /** @type {Result} */ const readSections = { models: timeout, quotas: timeout, resources: timeout, mcp: timeout, memory: timeout };
      // Record each success before waiting for the other sections, within the same overall deadline.
      await beforeDeadline(deadline, () => Promise.all(Object.entries({
        models: listModels(budget), quotas: readQuotas(budget), resources: adapter("library", "listSkills", budget),
        mcp: mcpTools(budget.timeoutMs, deadline, true), memory: recentMemory({ limit: 100, ...budget })
      }).map(async ([key, read]) => {
        const result = await bounded(read);
        if (Date.now() >= deadline || revision <= statusInvalidated) return;
        const section = readSections[key] = sectionOf(key, result);
        if (section.ok && revision > (statusGood.get(key)?.revision ?? 0)) statusGood.set(key, { revision, section });
      })));
      const newer = statusLast && statusLast.revision > revision ? statusLast.sections : null;
      const invalidated = revision <= statusInvalidated;
      const complete = Object.values(readSections).every(section => section.ok);
      sections = { ...readSections };
      for (const key of Object.keys(sections)) {
        const own = invalidated ? timeout : readSections[key];
        const good = statusGood.get(key);
        const preferNewer = !invalidated && good && good.revision > revision && (!good.section.cached || !own.ok || own.cached);
        const section = preferNewer ? good.section : own.ok ? own : newer?.[key] ?? own;
        sections[key] = section.code === "STATUS_TIMEOUT" && good ? { ...good.section, cached: true } : section;
      }
      if (revision === statusRevision) statusLast = { at: Date.now(), revision, sections, complete };
    }
    const connected = Object.values(sections).some(item => item.ok && !item.cached);
    const code = str(sections.models.code || sections.quotas.code || sections.resources.code || sections.mcp.code || sections.memory.code || "GATEWAY_UNAVAILABLE");
    /** @param {string} kind @param {Result} section @returns {string} */
    const failedText = (kind, section) => section.code === "STATUS_TIMEOUT" ? t("读取超时", "Timed out")
      : t(`读取失败：${section.code}（${hintFor(section.code, kind)}）`, `Unavailable: ${section.code} (${hintFor(section.code, kind)})`);
    const cachedNote = t("（上次读数）", " (cached)");
    /** @type {Result[]} */ const badges = [connected ? { text: t("已连接", "Connected"), tone: "success" } : { text: t("连接失败", "Connection failed"), tone: "danger" }];
    if (injectBadge) badges.push(injectBadge);
    const fields = [
      field(t("运行状态", "Status"), connected ? t("已连接", "Connected") : t(`连接失败（${code}）`, `Connection failed (${code})`)),
      field(t("网关地址", "Gateway address"), origin, true),
      field(t("额度读数", "Quota readings"), sections.quotas.ok ? t(`${sections.quotas.providers} 个供应商 · ${sections.quotas.accounts} 个账号`, `${plural(sections.quotas.providers, "provider", "providers")} · ${plural(sections.quotas.accounts, "account", "accounts")}`) + (sections.quotas.cached ? cachedNote : "") : failedText("quotas", sections.quotas)),
      field(t("模型数", "Models"), sections.models.ok ? t(`${sections.models.count} 个`, `${sections.models.count}`) + (sections.models.cached ? cachedNote : "") : failedText("models", sections.models)),
      field("Skill", sections.resources.ok ? t(`${sections.resources.sources} 个来源 · ${sections.resources.skills} 个 Skill`, `${plural(sections.resources.sources, "source", "sources")} · ${plural(sections.resources.skills, "skill", "skills")}`) + (sections.resources.cached ? cachedNote : "") : failedText("resources", sections.resources)),
      field(t("MCP 服务", "MCP servers"), sections.mcp.ok ? t(`${sections.mcp.count} 个`, `${sections.mcp.count}`) + (sections.mcp.cached ? cachedNote : "") : failedText("resources", sections.mcp)),
      field(t("记忆（最近）", "Memories (latest)"), sections.memory.ok ? t(`${sections.memory.count} 条`, `${sections.memory.count}`) + (sections.memory.partial ? t("（部分）", " (partial)") : "") + (sections.memory.cached ? cachedNote : "") : failedText("memory", sections.memory)),
      field(t("模型注入", "Model injection"), injectionText),
      field(t("插件版本", "Plugin version"), version, true)
    ];
    if (!connected) fields.push(field(t("修复提示", "Hint"), hintFor(code)));
    // Tier 3: when the gateway read failed, the companion's keyless probe can say whether the
    // gateway is up at the address (wrong key, not a dead address).  Absent without the companion.
    if (options.nativeRead && Date.now() < deadline) {
      let timer;
      options.native = await Promise.race([options.nativeRead, new Promise(resolve => {
        timer = setTimeout(() => resolve(null), Math.min(200, Math.max(0, deadline - Date.now())));
      })]);
      if (timer) clearTimeout(timer);
    }
    const health = object(options.native) && object(options.native.health) ? options.native.health : null;
    if (!connected && health && health.reachable === true) {
      const up = health.reason === "https-tcp-only" || !health.status
        ? t("仅 TCP 端口可连接，未验证网关类型", "TCP port reachable only; gateway type not verified")
        : health.magpie === true
          ? t(`本机检测：${origin} 上的 Magpie 网关已响应（未带密钥，HTTP ${health.status}）`, `Magpie gateway responded at ${origin} (no key, HTTP ${health.status})`)
          : t(`HTTP 端点可达（HTTP ${health.status}），未验证网关类型`, `HTTP endpoint reachable (HTTP ${health.status}); gateway type not verified`);
      fields.push(field(t("本机探测", "Local probe"), cutText(up, VIEW_LIMITS.fieldValue)));
    }
    const local = object(options.native) ? options.native : null;
    if (local && object(local.lan) && str(local.lan.ipv4)) {
      fields.push(field(t("本机局域网地址", "This computer's LAN address"), cutText(`${local.lan.hostname ? local.lan.hostname + " · " : ""}${local.lan.ipv4}`, VIEW_LIMITS.fieldValue), true));
    }
    return {
      refreshSeconds: STATUS_REFRESH_SECONDS,
      title: "Magpie",
      subtitle: cutText(connected ? t("已连接到 Magpie 网关。", "Connected to the Magpie gateway.") : t(`无法连接 Magpie 网关（${code}）：${hintFor(code)}`, `Could not reach the Magpie gateway (${code}): ${hintFor(code)}`), VIEW_LIMITS.subtitle),
      icon: "info",
      badges: badges.slice(0, VIEW_LIMITS.badges),
      fields: fields.slice(0, VIEW_LIMITS.fields)
    };
  }
  /** @param {string} view @param {Input} params @param {Input} [options] @returns {Promise<Result>} */
  async function viewData(view, params = {}, options = {}) {
    if (view === STATUS_VIEW) return statusView(options);
    if (view === PANEL_LIST) return dashboardView(params);
    if (view === "quota") return quotaDetail(params);
    if (view === "skill-group") return skillGroupView(params);
    if (view === "skill-search") return skillSearchView(params);
    if (view === "mcp-search") return mcpSearchView(params);
    if (view === "memory-search") return memorySearchView(params);
    if (view === "skill") {
      const name = str(params.name);
      const fromSource = cutText(str(params.source).trim(), 200);
      const back = [{ id: "back", label: fromSource ? "返回来源" : "返回 Skill", icon: "list", open: fromSource ? openView("skill-group", { source: fromSource, skillQuery: params.skillQuery }) : openView(panelView(), { skillQuery: params.skillQuery }) }];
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
    const panel = view === PANEL_LIST;
    if (view === STATUS_VIEW) {
      const zh = !/^en/i.test(str(request.locale) || "zh-CN");
      if (action === "refresh") {
        // Kettu then asks view.data again; drop the caches so this reading is fresh, without waiting here.
        statusInvalidated = ++statusRevision;
        statusGood.clear();
        modelRevision = ++modelSequence;
        invalidate("quotas", "mcp-tools", "library");
        statusLast = null;
        if (nativeRetryHook) nativeRetryHook();
        return { notice: zh ? "状态已刷新" : "Status refreshed" };
      }
      return { notice: zh ? "已完成" : "Done" };
    }
    // The same host sends a form's submit without its values: there is nothing to find with.
    if (action.endsWith("-filter-apply") && !object(request.values)) return { notice: "这里不能输入关键词，请在会话的 Magpie 面板里点查找那一行" };
    if (view === "skill-search") {
      if (action === "skill-filter-apply") {
        const query = cutText(str(request.values && request.values.query).replace(/\s+/g, " ").trim(), 100);
        const source = cutText(str(request.params && request.params.source).trim(), 200);
        clearedQuery.skill = null; clearedQuery.group = null;
        if (source) return { open: openView("skill-group", { source, skillQuery: query }) };
        return { open: openView(panelView(), { skillQuery: query }) };
      }
      if (action !== "refresh") return { notice: "已完成" };
      await listResources({ fresh: true }); return { notice: "Skill 已刷新" };
    }
    if (view === "mcp-search") {
      if (action === "mcp-filter-apply") {
        const query = cutText(str(request.values && request.values.query).replace(/\s+/g, " ").trim(), 100);
        clearedQuery.mcp = null;
        return { open: openView(panelView(), { mcpQuery: query }) };
      }
      if (action !== "refresh") return { notice: "已完成" };
      await listResources({ fresh: true }); return { notice: "MCP 已刷新" };
    }
    if (view === "memory-search") {
      if (action === "memory-filter-apply") {
        const query = cutText(str(request.values && request.values.query).replace(/\s+/g, " ").trim(), 100);
        clearedQuery.memory = null;
        return { open: openView(panelView(), { memoryQuery: query }) };
      }
      if (action !== "refresh") return { notice: "已完成" };
      await recentMemory({ limit: 100 }); return { notice: "记忆已刷新" };
    }
    const isPanel = panel || view === "skill-group";
    // A host that draws a row's button itself sends its action without following the `open` (the
    // Android plugin page does), so a detail or the way back cannot open there. Inside a panel the
    // host opens those itself and never asks. Say so, rather than claiming it happened.
    if (action === "open" || action === "back" || action.endsWith("-find-open")) return { notice: "这里展不开详情，请在会话的 Magpie 面板里点这一行" };
    if (isPanel && (action === "skill-filter-clear" || action === "mcp-filter-clear" || action === "memory-filter-clear")) {
      const key = view === "skill-group" ? "group" : action.slice(0, -"-filter-clear".length);
      const param = key === "mcp" ? "mcpQuery" : key === "memory" ? "memoryQuery" : "skillQuery";
      // The keyword the view was showing: the one in the action's parameters, else the last one shown.
      const cleared = cutText(str(request.params && request.params[param]).replace(/\s+/g, " ").trim(), 100) || shownQuery[key];
      clearedQuery[key] = cleared;
      if (key === "group") clearedQuery.skill = cleared;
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
      return {};
    }
    if (panel && (action.endsWith("-prev") || action.endsWith("-next"))) {
      const target = action.slice(0, action.lastIndexOf("-"));
      if (target !== "quotas" && target === activeModule && MODULES.some((item) => item.id === target)) {
        const delta = action.endsWith("-next") ? 1 : -1;
        modulePages.set(target, Math.max(0, (modulePages.get(target) || 0) + delta));
        return {};
      }
    }
    if (panel && action.startsWith("module-")) {
      const target = action.slice("module-".length);
      if (MODULES.some((item) => item.id === target)) {
        activeModule = target;
        if (target !== "quotas") modulePages.set(target, 0);
        if (target === "skill") lastSkillSource = "";
      }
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
  /** The MemoryClientHeader belongs only to Magpie Memory, not the Hub or model APIs.
   * @param {string} tool @param {Input} args @param {{ client?: string, timeoutMs?: number, deadline?: number }} [options] @returns {Promise<Result>} */
  async function memoryMcp(tool, args, { client = "", timeoutMs, deadline } = {}) {
    const off = disabled(); if (off) return off;
    const result = await fetchJson({
      path: "/mcp/magpie/memory", method: "POST", client,
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-Magpie-Mcp-Client": callerProduct(client) || "Kettu" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
      timeoutMs: timeoutMs || 15000, deadline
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
  /** @param {{ query?: string, limit?: number, tags?: string[], deadline?: number, client?: string }} input @param {number} [timeoutMs] @returns {Promise<Result>} */
  async function memorySearch(input, timeoutMs) {
    const requested = Math.min(50, Math.max(1, Number(input.limit) || 10));
    let limit = requested;
    for (;;) {
      /** @type {Input} */ const args = { limit };
      if (input.query) args.query = input.query;
      if (input.tags && input.tags.length) args.tags = input.tags;
      const result = await memoryMcp("memory_search", args, { timeoutMs, deadline: input.deadline, client: input.client });
      if (result.code) {
        // A page of full memory lines can pass the plugin's 256 KiB response cap;
        // ask for fewer lines so large memories still list instead of failing.
        if (limit > 1 && result.code === "RESPONSE_INVALID" && result.tooLarge === true) { limit = Math.max(1, Math.floor(limit / 2)); continue; }
        return result;
      }
      const text = result.text.trim();
      if (/^(?:Nothing is remembered here yet\.|Nothing remembered matches )/.test(text)) return { entries: [] };
      const entries = parseMemoryLines(text);
      if (!entries.length) return fail("RESPONSE_INVALID", "Cannot read memory search results");
      return { entries, partial: limit < requested || entries.length >= limit, reduced: limit < requested };
    }
  }
  /** @param {unknown} scope @returns {{ layer: string, tag: string|null }|null} */
  function memoryLayerOf(scope) {
    if (!object(scope)) return null;
    if (scope.layer === "global") return { layer: "global", tag: null };
    if (scope.layer === "project" && typeof scope.projectKey === "string" && scope.projectKey.trim()) {
      const tag = reservedMemoryTag(MEMORY_PROJECT_PREFIX, scope.projectKey);
      if (typeof scope.projectName === "string" && scope.projectName.trim()) memoryProjectNames.set(tag, scope.projectName.trim());
      return { layer: "project", tag };
    }
    if (scope.layer === "bot" && typeof scope.botId === "string" && scope.botId.trim()) {
      const tag = reservedMemoryTag(MEMORY_BOT_PREFIX, scope.botId);
      if (typeof scope.botName === "string" && scope.botName.trim()) memoryBotNames.set(tag, scope.botName.trim());
      return { layer: "bot", tag };
    }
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
  /** @param {{ layer: string, tag: string|null }} layer @param {string} query @returns {Promise<{entries: Result[], partial: boolean}>} */
  async function loadMemoryLayer(layer, query, client = "") {
    const result = await memorySearch({ query, limit: 50, tags: layer.tag ? [layer.tag] : undefined, client });
    if (result.code) throw memoryReadError(result);
    const entries = result.entries.filter((/** @type {Result} */ e) => memoryTagsMatchLayer(e.tags, layer));
    return { entries, partial: !!result.partial };
  }
  /** Kettu lists memories newest-updated-first when there is no keyword query. @param {Result[]} entries @returns {Result[]} */
  function memorySortedByUpdate(entries) {
    return entries.map((entry, index) => ({ entry, index })).sort((a, b) => (b.entry.updatedAt - a.entry.updatedAt) || (a.index - b.index)).map((item) => item.entry);
  }
  /** @returns {Promise<Result>} */
  async function memoryGetStatus() {
    const off = disabled(); if (off) return { healthy: false, summary: "插件已停用" };
    const result = await memoryMcp("memory_context", {}, { timeoutMs: 4000 });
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
    const { entries: parsed } = await loadMemoryLayer(layer, query);
    const ordered = query ? parsed : memorySortedByUpdate(parsed);
    return { items: ordered.slice(offset, offset + limit).map(cacheMemoryEntry), hasMore: parsed.length > offset + limit };
  }
  /** Freshly resolve one id inside a layer, so edits, archives and removals elsewhere show up.
   * The cache only supplies the text for a retry when the id sits past the layer's first 50.
   * @param {{ layer: string, tag: string|null }} layer @param {string} id @returns {Promise<Result|null>} */
  async function memoryResolve(layer, id, client = "") {
    const first = await loadMemoryLayer(layer, "", client);
    for (const item of first.entries) if (item.id === id) return cacheMemoryEntry(item);
    const cached = memoryCache.get(id);
    const query = cached && memoryTagsMatchLayer(cached.tags, layer)
      ? cutText((str(cached.entry.body).split("\n")[0] || str(cached.entry.title)).trim(), 120) : "";
    let partial = first.partial;
    if (query && /[\p{L}\p{N}]/u.test(query)) {
      const result = await memorySearch({ query, limit: 20, tags: layer.tag ? [layer.tag] : undefined, client });
      if (result.code) throw memoryReadError(result);
      const found = result.entries.find((/** @type {Result} */ e) => e.id === id && memoryTagsMatchLayer(e.tags, layer));
      if (found) return cacheMemoryEntry(found);
      // A cached first line may have changed elsewhere. Only an ID hit can resolve a partial first page.
      partial ||= !!result.partial;
    }
    if (partial) throw new Error("Incomplete memory lookup: the search returned only a partial page");
    return null;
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
  // Magpie merges equal text globally. This queue only coordinates this plugin runtime, not other devices.
  /** @type {Map<string, Promise<Result>>} */ const creating = new Map();
  /** @param {unknown} scope @param {unknown} draft @param {Input} [source] @returns {Promise<Result>} */
  async function memoryCreate(scope, draft, source = {}) {
    const layer = memoryLayerOf(scope); if (!layer) return { ok: false, code: "invalid_params", message: "Invalid memory scope" };
    const prepared = memoryDraftText(draft); if (prepared.error) return prepared.error;
    const client = callerProduct(source?.agentId);
    const norm = memoryNorm(prepared.text);
    const prior = creating.get(norm);
    const task = (async () => {
      if (prior) await prior.catch(() => {});
      return createChecked(layer, prepared, norm, client);
    })();
    creating.set(norm, task);
    try { return await task; }
    finally { if (creating.get(norm) === task) creating.delete(norm); }
  }
  /** @param {{layer:string, tag:string|null}} layer @param {Input} prepared @param {string} norm @param {string} client @returns {Promise<Result>} */
  async function createChecked(layer, prepared, norm, client) {
    // A full keyword page (like wordless text) needs a conclusive global fallback.
    const search = { query: norm }, globalList = {};
    let needsGlobal = !/[\p{L}\p{N}]/u.test(norm);
    for (const check of [search, ...(layer.tag ? [{ tags: [layer.tag] }] : []), globalList]) {
      const scan = await memorySearch({ ...check, limit: 50, client });
      if (scan.code) return memoryFailure(scan);
      let exact = false;
      for (const entry of scan.entries) {
        const same = memoryNorm(entry.text) === norm;
        const raw = entry.originalText && memoryNorm(entry.originalText);
        // A literal marker can itself be followed by an actual reason.
        if (!same && !(raw && raw.startsWith(norm) && /^[.。!！ ]*(?: \(why: |$)/.test(raw.slice(norm.length)))) continue;
        if (!memoryTagsMatchLayer(entry.tags, layer)) return { ok: false, code: "duplicate", message: "A memory with the same text already exists in another layer" };
        if (same && !raw) exact = true;
      }
      if (exact) break;
      if (check === search && scan.partial) needsGlobal = true;
      if (scan.reduced || (check === globalList && scan.partial && needsGlobal)) return memoryFailure(fail("RESPONSE_INVALID", "Incomplete duplicate check; memory not saved"));
    }
    /** @type {Input} */ const args = { text: prepared.text, kind: "fact", scope: "global" };
    if (prepared.why) args.why = prepared.why;
    // Kettu-origin memories always get a visible source tag. Project/Bot scope stays separate
    // in its reserved tag, so the dashboard can show both `kettu` and the layer badge.
    args.tags = layer.tag ? [MEMORY_SOURCE_TAG, layer.tag] : [MEMORY_SOURCE_TAG];
    const result = await memoryMcp("memory_save", args, { client });
    if (result.code) return memoryFailure(result);
    const merged = /^Already remembered, merged: /.test(result.text);
    const parsed = parseMemoryLines(result.text.replace(/^(?:Remembered|Already remembered, merged|Changed): /, ""))[0];
    if (!parsed || !MEMORY_ENTRY_ID.test(str(parsed.id))) return { ok: false, code: "invalid_response", message: "Magpie did not confirm the saved memory" };
    if (!memoryTagsMatchLayer(parsed.tags, layer)) {
      if (merged) return { ok: false, code: "duplicate", message: "A memory with the same text already exists in another layer" };
      return { ok: false, code: "invalid_response", message: "Magpie saved the memory outside the requested layer" };
    }
    // Magpie's printed line cannot escape ` (why: `, so trust the values we sent
    // for the text (and why, when given) of our own write's confirmation.
    parsed.text = /** @type {string} */ (prepared.text);
    parsed.why = /** @type {string} */ (prepared.why);
    return { ok: true, entry: cacheMemoryEntry(parsed) };
  }
  /** @param {unknown} scope @param {unknown} id @param {unknown} draft @param {Input} [source] @returns {Promise<Result>} */
  async function memoryUpdate(scope, id, draft, source = {}) {
    const layer = memoryLayerOf(scope); if (!layer) return { ok: false, code: "invalid_params", message: "Invalid memory scope" };
    if (typeof id !== "string" || !MEMORY_ENTRY_ID.test(id)) return { ok: false, code: "invalid_params", message: "Invalid memory id" };
    const prepared = memoryDraftText(draft); if (prepared.error) return prepared.error;
    const client = callerProduct(source?.agentId);
    const existing = await memoryResolve(layer, id, client);
    if (!existing) return { ok: false, code: "not_found", message: "Memory not found in this layer" };
    /** @type {Input} */ const args = { id, text: prepared.text };
    if (prepared.why) args.why = prepared.why;
    const keptTags = memoryCache.get(id)?.tags.map(str).filter(Boolean) || [];
    // Backfill the visible source tag when Kettu edits a pre-existing untagged memory, while
    // sending all known tags so Magpie's update does not replace the project's layer tags.
    if (!keptTags.includes(MEMORY_SOURCE_TAG)) args.tags = [...keptTags, MEMORY_SOURCE_TAG];
    const result = await memoryMcp("memory_save", args, { client });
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

  // ---- Tier 3 native companion: optional host abilities ---------------------
  /** One companion request; resolves to its data, or null when the program is absent, slow,
   * refused or errored.  Never throws and never logs the input (clipboard text may pass here).
   * Each call has a status: "ok" (data), "failed" (the program answered or could not) or
   * "unavailable" (no companion at all: the sandbox fallback applies). */
  /** @param {string} type @param {Input} [input] @param {number} [timeoutMs] @returns {Promise<{ data: Result|null, status: "ok"|"failed"|"unavailable" }>} */
  async function nativeTry(type, input = {}, timeoutMs) {
    const off = disabled(); if (off) return { data: null, status: "unavailable" };
    if (!native || typeof native.request !== "function" || !NATIVE_REQUESTS.includes(type)) return { data: null, status: "unavailable" };
    try {
      const asked = { type, ...input };
      const value = timeoutMs ? await native.request(asked, timeoutMs) : await native.request(asked);
      return object(value) ? { data: value, status: "ok" } : { data: null, status: "failed" };
    } catch { return { data: null, status: "failed" }; }
  }
  /** @param {string} type @param {Input} [input] @param {number} [timeoutMs] @returns {Promise<Result|null>} */
  async function nativeCall(type, input = {}, timeoutMs) {
    return (await nativeTry(type, input, timeoutMs)).data;
  }
  /** @param {string} type @param {string} code @param {string} message @param {Input} [input] @param {number} [timeoutMs] @returns {Promise<Result>} */
  async function nativeRequired(type, code, message, input = {}, timeoutMs) {
    const got = await nativeTry(type, input, timeoutMs);
    if (got.data) return got.data;
    return fail(got.status === "unavailable" ? "NATIVE_UNAVAILABLE" : code, message);
  }
  /** A proxy address as shown: any user:password@ sign-in is removed before display. @param {unknown} value */
  function safeProxyText(value) {
    return str(value).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s]*@/i, "$1");
  }
  /** A plain export file base name from user-visible text. @param {unknown} value @param {string} [fallback] */
  function exportBaseName(value, fallback = "magpie") {
    const clean = str(value).replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, "-").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").trim();
    return cutText(clean || fallback, 80) || fallback;
  }
  /** The companion's view of this computer: LAN address + host name, proxy switches, and whether
   * the configured gateway answers an unauthenticated GET /v1/models.  Each part is optional and
   * absent when the companion is unavailable (graceful fallback to the existing logic). */
  /** @param {Input} [options] @returns {Promise<Result>} */
  async function nativeStatus(options = {}) {
    /** @type {Result} */ const out = { version: 1, available: false, companion: !!native };
    if (!native || typeof native.request !== "function") return out;
    const [lan, proxy, health] = await Promise.all([
      nativeCall("lan", { internet: options.internet === true }, NATIVE_TIMEOUT_MS),
      nativeCall("proxy", {}, NATIVE_TIMEOUT_MS), nativeGatewayHealth(options.deadline)
    ]);
    if (lan) {
      out.available = true;
      out.lan = {
        hostname: cutText(str(lan.hostname), 120), ipv4: cutText(str(lan.ipv4), 60),
        addresses: (Array.isArray(lan.addresses) ? lan.addresses : []).filter((/** @type {unknown} */ item) => typeof item === "string" && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(item)).slice(0, 16),
        loopback: str(lan.loopback) || "127.0.0.1", internet: lan.internet === true
      };
    }
    if (proxy) {
      const system = object(proxy.system) ? proxy.system : {};
      out.proxy = {
        httpProxy: cutText(safeProxyText(proxy.httpProxy), 200), httpsProxy: cutText(safeProxyText(proxy.httpsProxy), 200),
        noProxy: cutText(str(proxy.noProxy).replace(/\s+/g, " "), 200),
        system: { enabled: system.enabled === true, server: cutText(safeProxyText(system.server), 200), autoConfig: cutText(str(system.autoConfig), 200) }
      };
    }
    if (health) out.health = health;
    return out;
  }
  /** A keyless HTTP response shows reachability, not necessarily a Magpie gateway. */
  /** @returns {Promise<Result|null>} */
  async function nativeGatewayHealth(deadline = Infinity) {
    const origin = originOf(defaultOrigin);
    if (!origin || buildRequest({}).code || (await credential()).code || Date.now() >= deadline) return null;
    const health = await nativeCall("gatewayProbe", { origin }, Math.min(NATIVE_TIMEOUT_MS + 1000, deadline - Date.now()));
    if (!health) return null;
    return { origin, reachable: health.reachable === true, status: num(health.status) || 0, magpie: health.magpie === true, latencyMs: num(health.latencyMs) || 0, reason: cutText(str(health.reason), 40) };
  }
  /** This computer's LAN IPv4 address and host name, plus the gateway origin built from them and
   * the configured gateway port (to paste into a phone or another computer).  @param {Input} [input] @returns {Promise<Result>} */
  async function lanInfo(input = {}) {
    const lan = await nativeRequired("lan", "NATIVE_FAILED", "Local network information is not available", { internet: input.internet === true }, NATIVE_TIMEOUT_MS);
    if (lan.code) return lan;
    const origin = originOf(defaultOrigin);
    const portMatch = origin ? /^[a-z]+:\/\/[^/]+:(\d{1,5})$/i.exec(origin) : null;
    const port = portMatch ? Number(portMatch[1]) : 0;
    const addresses = (Array.isArray(lan.addresses) ? lan.addresses : []).filter((/** @type {unknown} */ item) => typeof item === "string" && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(item)).slice(0, 16);
    const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(str(lan.ipv4)) ? str(lan.ipv4) : (addresses[0] || "");
    return { version: 1, hostname: cutText(str(lan.hostname), 120), ipv4, addresses, loopback: str(lan.loopback) || "127.0.0.1", internet: lan.internet === true, port, suggestedOrigin: ipv4 && port ? `http://${ipv4}:${port}` : "" };
  }
  /** Whether a local port is free right now (to choose a gateway port), and whether a loopback or LAN
   * port answers, optionally naming a Magpie gateway origin. @param {Input} [input] @returns {Promise<Result>} */
  async function portCheck(input = {}) {
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("INPUT_INVALID", "port must be 1-65535");
    if (input.mode === "free") {
      const free = await nativeRequired("portIsFree", "NATIVE_FAILED", "The port check is not available", { port }, NATIVE_TIMEOUT_MS);
      if (free.code) return free;
      return { version: 1, port, free: free.free === true };
    }
    const host = str(input.host).trim() || "127.0.0.1";
    if (!/^[A-Za-z0-9.:[\]-]{1,253}$/.test(host)) return fail("INPUT_INVALID", "Invalid host");
    const probe = await nativeRequired("probe", "NATIVE_FAILED", "The port check is not available", { host, port }, NATIVE_TIMEOUT_MS);
    if (probe.code) return probe;
    /** @type {Result} */ const out = { version: 1, host, port, open: probe.open === true, latencyMs: num(probe.latencyMs) || 0, reason: str(probe.reason) };
    const origin = input.origin ? originOf(input.origin) : null;
    if (origin) {
      const health = await nativeCall("gatewayProbe", { origin }, NATIVE_TIMEOUT_MS + 1000);
      if (health) out.gateway = { origin, reason: cutText(str(health.reason), 40), reachable: health.reachable === true, status: num(health.status) || 0, magpie: health.magpie === true, latencyMs: num(health.latencyMs) || 0 };
    }
    return out;
  }
  /** The proxy switches of this computer (environment + Windows registry), with any sign-in removed. */
  async function proxyInfo() {
    const got = await nativeRequired("proxy", "NATIVE_FAILED", "Proxy settings are not available", {}, NATIVE_TIMEOUT_MS);
    if (got.code) return got;
    const system = object(got.system) ? got.system : {};
    const env = object(got.environment) ? got.environment : {};
    /** @type {Record<string, string>} */ const cleanEnv = {};
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]) if (typeof env[key] === "string" && env[key]) cleanEnv[key] = cutText(key === "NO_PROXY" ? env[key] : safeProxyText(env[key]), 200);
    return { version: 1, environment: cleanEnv, httpProxy: cutText(safeProxyText(got.httpProxy), 200), httpsProxy: cutText(safeProxyText(got.httpsProxy), 200), noProxy: cutText(str(got.noProxy), 200), system: { enabled: system.enabled === true, server: cutText(safeProxyText(system.server), 200), override: cutText(str(system.override), 300), autoConfig: cutText(str(system.autoConfig), 200) } };
  }
  /** Export text for the panel's Export button: the current module's data as Markdown (default) or
   * as JSON, bounded to EXPORT_MAX_BYTES so one file stays small.  Read-only gateway reads. */
  /** @param {string} module @param {Input} [input] @returns {Promise<Result>} */
  async function exportPayload(module, input = {}) {
    const id = MODULES.some((item) => item.id === module) ? module : "quotas";
    const form = input.format === "json" ? "json" : "md";
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    /** @param {string} slug @param {unknown} payload */
    const offer = (slug, payload) => {
      const text = form === "json" ? JSON.stringify(payload, null, 2) : str(payload);
      const bytes = utf8Length(text);
      if (bytes > EXPORT_MAX_BYTES) return fail("EXPORT_TOO_LARGE", "Export text exceeds the file size limit", { limit: EXPORT_MAX_BYTES });
      return { version: 1, module: id, format: form, slug, name: exportBaseName(`magpie-${slug}-${stamp}`) + (form === "json" ? ".json" : ".md"), text, bytes };
    };
    const line = (/** @type {unknown} */ v) => str(v).replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").trim();
    if (id === "quotas") {
      const result = await readQuotas({ fresh: input.fresh === true });
      if (result.code) return result;
      const groups = quotaPageGroups(result.entries, result.entries.length);
      if (form === "json") return offer("quotas", { at: new Date().toISOString(), groups });
      const lines = ["# Magpie 额度", "", `导出时间：${new Date().toISOString()}`, ""];
      const account = (/** @type {string} */ name, /** @type {boolean} */ failed, /** @type {boolean} */ cached) =>
        `- 账号 ${line(name)}${failed ? "（读取失败）" : cached ? "（缓存）" : ""}`;
      for (const group of groups) {
        lines.push(`## ${line(group.name)}${group.plan ? `（${line(group.plan)}）` : ""}`);
        if (group.account) lines.push(account(group.account, !!group.errors, group.cached));
        for (const bar of group.bars) lines.push(`- ${bar.name || "额度"}：已用 ${fmtAmount(bar.used)}%，剩余 ${fmtAmount(bar.remaining)}%${bar.resetsAt ? `，重置 ${fmtTime(bar.resetsAt)}` : ""}`);
        for (const item of group.items) {
          lines.push(account(item.name, item.failed, item.cached) + (item.balance ? `：${line(item.balance)}` : ""));
          for (const bar of item.bars) lines.push(`  - ${bar.name || "额度"}：已用 ${fmtAmount(bar.used)}%，剩余 ${fmtAmount(bar.remaining)}%`);
        }
        if (group.balance && !group.bars.length) lines.push(`- 余额：${line(group.balance)}`);
        lines.push("");
      }
      return offer("quotas", lines.join("\n"));
    }
    if (id === "usage") {
      const result = await getUsage({ fresh: input.fresh === true });
      if (result.code) return result;
      const usage = result.usage;
      if (form === "json") return offer("usage", { at: new Date().toISOString(), usage });
      const lines = ["# Magpie 今日用量", "", `统计时间：${new Date().toISOString()}`, "", `- 调用：${fmtInt(usage.calls)} 次`, `- 错误：${fmtInt(usage.errors)} 次`, `- 花费：$${Number(usage.cost).toFixed(2)}`, `- 积分：${fmtAmount(usage.credits)}`, `- Token：输入 ${fmtAmount(usage.input)}，输出 ${fmtAmount(usage.output)}，缓存读取 ${fmtAmount(usage.cache_read)}，缓存写入 ${fmtAmount(usage.cache_write)}`, "", "## 按模型", "", "| 模型 | 供应商 | 调用 | 花费 | 积分 | 输入 | 输出 |", "| --- | --- | --- | --- | --- | --- | --- |"];
      for (const model of [...usage.models].sort((a, b) => b.calls - a.calls)) lines.push(`| ${line(model.name)} | ${line(model.provider)} | ${fmtInt(model.calls)} | $${Number(model.cost).toFixed(2)} | ${fmtAmount(model.credits)} | ${fmtInt(model.input)} | ${fmtInt(model.output)} |`);
      return offer("usage", lines.join("\n"));
    }
    if (id === "models") {
      const result = await listModels();
      if (result.code) return result;
      if (form === "json") return offer("models", { at: new Date().toISOString(), models: result.models });
      const lines = ["# Magpie 模型目录", "", `导出时间：${new Date().toISOString()}`, ""];
      for (const model of result.models) {
        const extra = [model.owned_by ? `供应商 ${line(model.owned_by)}` : "", model.context_window ? `上下文 ${fmtTokens(model.context_window)}` : "", model.max_output_tokens ? `输出 ${fmtTokens(model.max_output_tokens)}` : "", modelCapabilities(model)].filter(Boolean).join(" · ");
        lines.push(`- \`${line(model.id)}\`${model.name && model.name !== model.id ? `（${line(model.name)}）` : ""}${extra ? ` — ${extra}` : ""}`);
      }
      return offer("models", lines.join("\n"));
    }
    if (id === "skill") {
      const name = str(input.name).trim();
      if (name) {
        const result = await readSkill(name);
        if (result.code) return result;
        return offer("skill-" + exportBaseName(name), result.content);
      }
      const result = await adapter("library", "listSkills", { timeoutMs: 10000 });
      if (result.code) return result;
      const skills = result.resources;
      if (form === "json") return offer("skills", { at: new Date().toISOString(), skills: skills.map((/** @type {Result} */ s) => ({ name: str(s.name), source: skillSourceKey(s), description: str(s.description), version: str(s.version), repo: str(s.repo) })) });
      const lines = ["# Magpie Skill", "", `导出时间：${new Date().toISOString()}`, ""];
      for (const skill of skills) lines.push(`- ${line(skill.name)}${skillSourceKey(skill) ? `（${line(skillSourceKey(skill))}）` : ""}${skill.description ? `：${line(skill.description)}` : ""}`);
      return offer("skills", lines.join("\n"));
    }
    if (id === "mcp") {
      const result = await mcpTools(10000, undefined, input.fresh === true);
      if (result.code) return result;
      const servers = Object.keys(result.tools).sort().map(name => ({ name, description: "", transport: "", tools: result.tools[name] }));
      if (form === "json") return offer("mcp", { at: new Date().toISOString(), servers });
      const lines = ["# Magpie MCP 服务", "", `导出时间：${new Date().toISOString()}`, ""];
      for (const server of servers) {
        lines.push(`## ${line(server.name)}`);
        for (const tool of server.tools) lines.push(`- \`${line(tool.name)}\`${tool.description ? `：${line(tool.description)}` : ""}`);
        lines.push("");
      }
      return offer("mcp", lines.join("\n"));
    }
    const result = await recentMemory({ limit: 100 });
    if (result.code) return result;
    const entries = result.entries.map((/** @type {Result} */ entry) => panelMemoryEntry(entry, "export"));
    const partial = !!result.partial;
    if (form === "json") return { ...offer("memory", { at: new Date().toISOString(), entries, partial }), partial };
    const lines = ["# Magpie 记忆", "", `导出时间：${new Date().toISOString()}`, ""];
    if (result.partial) lines.push("> 仅导出部分记忆 / Partial memory export", "");
    for (const entry of entries) {
      lines.push(`## ${line(entry.title)}`, `- 类型：${line(entry.kind)}`, `- 层：${line(entry.layer)}`, `- 更新时间：${fmtTime(entry.updated)}${entry.tags && entry.tags.length ? `\n- 标签：${entry.tags.map(line).join(" ")}` : ""}`, "", str(entry.text), "");
      if (entry.why) lines.push(`原因：${entry.why}`, "");
    }
    return { ...offer("memory", lines.join("\n")), partial };
  }
  /** Save an export the user clicked Export for: the companion writes it to the export folder chosen
   * in settings, or the program's default folder (Downloads, else home).  The path is returned so
   * the panel can show it; the user sees the result of their own click. */
  /** @param {Input} input @returns {Promise<Result>} */
  async function saveExport(input = {}) {
    const text = str(input.text);
    const name = str(input.name);
    if (!text || utf8Length(text) > EXPORT_MAX_BYTES) return fail("EXPORT_TOO_LARGE", "Export text exceeds the file size limit", { limit: EXPORT_MAX_BYTES });
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(name)) return fail("INPUT_INVALID", "Invalid export file name");
    const dir = str(input.dir).trim();
    if (dir && !/^(?:[A-Za-z]:[\\/]|\\\\(?!\.{1,2}[\\/])[^\\/:*?"<>|\x00-\x1f]+[\\/](?!\.{1,2}(?:[\\/]|$))[^\\/:*?"<>|\x00-\x1f]+(?:[\\/]|$)|\/)/.test(dir)) return fail("INPUT_INVALID", "Export folder must be an absolute path");
    const got = await nativeRequired("writeFile", "EXPORT_FAILED", "The file could not be written", { dir, name, text }, 9000);
    if (got.code) return got;
    if (!str(got.path)) return fail("EXPORT_FAILED", "The file could not be written");
    return { version: 1, ok: true, path: str(got.path), bytes: num(got.bytes) || utf8Length(text) };
  }
  /** Read a local UTF-8 text file the user named in settings (a Skill's SKILL.md, a memory list)
   * after an explicit click.  Only reads; never changes the file. @param {Input} [input] @returns {Promise<Result>} */
  async function importText(input = {}) {
    const path = str(input.path || input.file).trim();
    if (!path || path.length > 1000) return fail("INPUT_INVALID", "Name a local text file in the plugin settings first");
    const got = await nativeRequired("readFile", "IMPORT_FAILED", "The local file could not be read", { path }, NATIVE_TIMEOUT_MS + 2000);
    if (got.code) return got;
    const content = str(got.text);
    if (!content.trim()) return fail("IMPORT_EMPTY", "The file is empty");
    const base = exportBaseName(path.split(/[\\/]/).pop() || "import", "import");
    return { version: 1, path: str(got.path), name: base, bytes: num(got.bytes) || bytes(content), text: content };
  }
  /** Copy text to the system clipboard through the companion, only as the answer to a click. */
  /** @param {string} value @returns {Promise<Result>} */
  async function copyText(value) {
    const said = str(value);
    if (!said) return fail("INPUT_INVALID", "Nothing to copy");
    const got = await nativeRequired("copy", "COPY_FAILED", "The clipboard is not available", { text: said }, NATIVE_TIMEOUT_MS);
    if (got.code) return got;
    if (got.copied !== true) return fail("COPY_FAILED", "The clipboard is not available");
    return { version: 1, ok: true, bytes: num(got.bytes) || bytes(said) };
  }

  return {
    memoryBackend, memorySearch,
    get quotaRevision() { return revisions.get("quotas") || 0; },
    loadCredentials: async () => { const off = disabled(); if (off) return off; const value = await credential(); return value.code ? value : { version: 1, ok: true }; },
    buildRequest, request, fetchJson, parseResponse, listModels, invokeModel, listResources, readSkill, skillAttachment, queryMemory, writeMemory, mcpTools, mcpToolCall, callMcp, listMcpTools,
    listQuotas, planQuotas, getUsage, recentMemory, groupQuotas, viewData, viewAction, panelData, panelMessage, panelState, resolvePanelState, quotasStatus, cnyRate, commandCatalog, injectModels,
    nativeStatus, nativeGatewayHealth, lanInfo, portCheck, proxyInfo, exportPayload, saveExport, importText, copyText,
    getCapabilities: async () => ({ version: 1, tools: tools.map(name => ({ name, exposedName: `magpie-gateway__${name}` })) }),
    /** @param {Input} [input] */
    getStatus: async (input = {}) => input.models ? { version: 1, initialized, enabled, ...input } : ({ version: 1, initialized, enabled, ...states }),
    inspectState: async () => ({ version: 1, enabled, initialized, modelCount: models.size, cacheKeys: [...cache.keys()] }),
    close: async () => { enabled = false; for (const cancel of cancellations) cancel(); models.clear(); clientModels.clear(); cache.clear(); return { ok: true }; },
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
  /** @param {Input} [input] @returns {Promise<Result>} */
  async function listSkills(input = {}) {
    const result = await api.fetchJson({ path: "/v1/magpie/admin/library/skills", client: input.client, timeoutMs: input.timeoutMs, deadline: input.deadline });
    if (result.code) return result;
    if (!Array.isArray(result.skills) || result.skills.some((/** @type {unknown} */ s) => !object(s) || !str(s.name).trim())) return fail("RESPONSE_INVALID", "Expected a list of named skills");
    return { resources: result.skills.map((/** @type {Input} */ skill) => ({
      type: "skill", name: skill.name, description: typeof skill.description === "string" ? skill.description : "",
      version: skill.check && skill.check.commit ? String(skill.check.commit).slice(0, 12) : "", repo: typeof skill.repo === "string" ? skill.repo : ""
    })) };
  }
  return {
    library: {
      confirmed: true,
      documentation: "Magpie gateway key APIs: GET /v1/magpie/admin/library/skills, GET /v1/magpie/admin/library/instructions, POST /mcp/magpie/hub (tools/list, get_skill)",
      listSkills,
      /** @param {Input} [input] @returns {Promise<Result>} */
      list: async (input = {}) => {
        const timeoutMs = Math.min(Math.max(Number(input && input.timeoutMs) || 10000, 1000), 30000);
        const { deadline, client } = input;
        const [skills, instructions, tools] = await Promise.all([
          listSkills({ timeoutMs, deadline, client }),
          api.fetchJson({ path: "/v1/magpie/admin/library/instructions", timeoutMs, deadline, client }),
          api.mcpTools(timeoutMs, deadline, false, client)
        ]);
        if (skills.code) return skills;
        if (instructions.code) return instructions;
        /** @type {Result[]} */ const resources = skills.resources;
        const add = (/** @type {string} */ type, /** @type {unknown} */ name, /** @type {Input} */ extra = {}) => { if (typeof name === "string" && name.trim()) resources.push({ type, name, ...extra }); };
        const sets = object(instructions.instructions) && Array.isArray(instructions.instructions.sets) ? instructions.instructions.sets : [];
        for (const set of sets) add("instruction", set.name || set.id, { description: "instruction set" });
        if (!tools.code && object(tools.tools)) {
          for (const server of Object.keys(tools.tools).sort()) add("mcp", server, { toolCount: Array.isArray(tools.tools[server]) ? tools.tools[server].length : 0 });
        }
        return { resources, ...(tools.code ? { hubError: tools.code } : { hub: tools }) };
      },
      /** @param {Input} input @returns {Promise<Result>} */
      readSkill: async (input) => {
        const name = String(input && input.name || "");
        const result = await api.mcpToolCall("/mcp/magpie/hub", "get_skill", { name }, undefined, input.client);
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
        const result = await api.memorySearch({ query: str(input.query), limit: wanted, deadline: input.deadline, client: input.client }, input.timeoutMs);
        if (result.code) return result;
        const entries = panelMemories(result.entries);
        if (input && input.recent === true) entries.sort((a, b) => String(b.updated || "").localeCompare(String(a.updated || "")));
        const sliced = entries.slice(0, wanted);
        return { entries: sliced, partial: result.partial, query: input && input.query, total: sliced.length };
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
exports.PLUGIN_VERSION = PLUGIN_VERSION;
exports.VIEW_ID_PATTERN = VIEW_ID_PATTERN;
exports.ACTION_ID_PATTERN = ACTION_ID_PATTERN;
/** Checks what a plugin answers with, against the kind of view Kettu declared for it.
 * Returns null when it fits, else the reason it does not. Mirrors Kettu's own checks.
 * @param {string} kind @param {unknown} value @param {string[]} views @returns {string|null} */
function validateView(kind, value, views) {
  const L = VIEW_LIMITS;
  if (!object(value)) return "The answer must be an object";
  const viewSet = new Set(views);
  /** @param {unknown} list @param {number} max */
  const arr = (list, max) => { if (list === undefined || list === null) return []; if (!Array.isArray(list)) return null; return list.length > max ? null : list; };
  const opt = (/** @type {unknown} */ v, /** @type {number} */ max) => (v === undefined || v === null ? undefined : typeof v === "string" ? v.slice(0, max) : null);
  const req = (/** @type {unknown} */ v, /** @type {number} */ max) => { const t = opt(v, max); return typeof t !== "string" || t.trim() === "" ? null : t; };
  const flag = (/** @type {unknown} */ v) => (v === undefined || v === null ? undefined : typeof v === "boolean" ? v : null);
  /** @param {unknown} list @param {number} max */
  const badges = (list, max) => {
    const items = arr(list, max); if (!items) return null;
    return items.map((/** @type {unknown} */ item) => { if (!object(item) || req(item.text, L.badgeText) === null) return null; if (item.tone !== undefined && !["neutral", "info", "success", "warning", "danger"].includes(String(item.tone))) return null; return item; }).every(Boolean) ? items : null;
  };
  /** @param {unknown} list @param {number} max */
  const actions = (list, max) => {
    const items = arr(list, max); if (!items) return null;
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
  /** @param {unknown} list */
  const rows = (list) => {
    const items = arr(list, L.rows); if (!items) return null;
    const ids = new Set();
    for (const item of items) {
      if (!object(item) || typeof item.id !== "string" || item.id === "" || item.id.length > L.rowId) return null;
      if (ids.has(item.id)) return null;
      ids.add(item.id);
      if (req(item.title, L.title) === null) return null;
      for (const key of ["subtitle", "end"]) if (opt(item[key], key === "end" ? L.end : L.subtitle) === null) return null;
      if (flag(item.mono) === null) return null;
      if (item.icon !== undefined && !VIEW_ICONS.includes(String(item.icon))) return null;
      if (badges(item.badges, L.badges) === null) return null;
      if (actions(item.actions, L.rowActions) === null) return null;
    }
    return items;
  };
  const commonActions = actions(value.actions, L.actions);
  if (commonActions === null) return "actions do not fit";
  if (value.scope !== undefined && value.scope !== null) {
    const scope = arr(value.scope, L.scope);
    if (!scope || scope.some((/** @type {unknown} */ item) => typeof item !== "string")) return "scope does not fit";
  }
  if (kind === "list") {
    if (rows(value.rows) === null) return "rows do not fit";
    if (value.empty !== undefined && value.empty !== null && (!object(value.empty) || req(value.empty.title, L.emptyTitle) === null || opt(value.empty.description, L.emptyDescription) === null)) return "empty does not fit";
    return null;
  }
  if (kind === "detail") {
    for (const key of ["title", "subtitle"]) if (opt(value[key], key === "title" ? L.title : L.subtitle) === null) return `${key} does not fit`;
    if (value.icon !== undefined && !VIEW_ICONS.includes(String(value.icon))) return "icon does not fit";
    if (badges(value.badges, L.badges) === null) return "badges do not fit";
    if (opt(value.body, L.body) === null) return "body does not fit";
    if (value.fields !== undefined && value.fields !== null) {
      const fields = arr(value.fields, L.fields);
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
    const fields = arr(value.fields, L.formFields);
    if (!fields || fields.length === 0) return "fields do not fit";
    const keys = new Set();
    for (const field of fields) {
      if (!object(field) || typeof field.key !== "string" || !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(field.key) || keys.has(field.key)) return "fields do not fit";
      keys.add(field.key);
      if (req(field.label, L.formLabel) === null || opt(field.description, L.formDescription) === null) return "fields do not fit";
      if (field.type === "switch") { if (flag(field.value) === null) return "fields do not fit"; continue; }
      if (field.type === "choice") {
        const options = arr(field.options, L.options);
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
exports.INJECT_PROTOCOLS = INJECT_PROTOCOLS;
exports.INJECT_MINUTES_MAX = INJECT_MINUTES_MAX;
exports.INJECT_SCHEDULE = INJECT_SCHEDULE;
exports.ISLAND_SLOT = ISLAND_SLOT;
exports.injectState = injectState;
exports.injectProviderBase = injectProviderBase;
exports.injectIntervalText = injectIntervalText;
exports.injectIntervalMinutes = injectIntervalMinutes;
exports.providerModelsFromGateway = providerModelsFromGateway;
exports.providerRegistration = providerRegistration;
exports.buildCommandPlan = buildCommandPlan;
exports.skillCommandText = skillCommandText;
exports.mcpCommandText = mcpCommandText;
exports.validateView = validateView;
exports.validateActionResult = validateActionResult;
// The following is the only Kettu binding. No Node/browser-only globals run here.
if (typeof kettu !== "undefined") {
  /** @type {ReturnType<typeof createPluginApi>|undefined} */ let api;
  let settingsRevision = 0;
  const allViews = ["status", "quota", "skill-search", "skill-group", "mcp-search", "memory-search", "skill", "resource-detail", "memory-detail", PANEL_LIST];
  // ---- Tier 3 native companion client (lazy start, id correlation, timeout, bounded restart) ----
  /** Whether this Kettu host offers the native program calls at all. */
  const hasNativeApi = () => typeof kettu.call === "function";
  /** @type {Map<string, { resolve: (value: any) => void, timer: any, write: boolean, expire: () => void }>} */ const nativePending = new Map();
  let nativeSeq = 0;
  /** Running state as the script understands it from native.start/exit events. */
  let nativeRunning = false, nativeStopped = false;
  let nativeEpoch = 0, nativePid = 0;
  /** @type {Promise<boolean>|null} */ let nativeStarting = null;
  let nativeUnavailableUntil = 0;
  let nativeRestarts = 0;
  /** @type {any} */ let nativeRestartTimer = null;
  /** The companion's answers are local and small; a timeout rejects the request, never the plugin. */
  /** @param {Input} message @param {number} [timeoutMs] @returns {Promise<Result|null>} */
  function nativeRequest(message, timeoutMs = NATIVE_TIMEOUT_MS) {
    if (!hasNativeApi() || !object(message) || typeof message.type !== "string" || !NATIVE_REQUESTS.includes(message.type)) return Promise.resolve(null);
    if (nativeStopped || (!nativeRunning && (nativeRestartTimer || Date.now() < nativeUnavailableUntil))) return Promise.resolve(null);
    const epoch = nativeEpoch;
    const ensure = nativeRunning ? Promise.resolve(true) : (nativeStarting || (nativeStarting = (async () => {
      try {
        await kettu.call("native.start");
        if (epoch !== nativeEpoch) return false;
        nativeRunning = true;
        return true;
      } catch {
        if (epoch === nativeEpoch) nativeUnavailableUntil = Date.now() + 60000;
        return false;
      } finally {
        if (epoch === nativeEpoch) nativeStarting = null;
      }
    })()));
    return new Promise((resolve) => {
      const id = `n${++nativeSeq}`;
      const write = message.type === "writeFile";
      let sent = false;
      const expire = () => {
        nativePending.delete(id);
        if (sent && write) return resolve(fail("EXPORT_UNCONFIRMED", "Write not confirmed"));
        if (sent && message.type === "copy") return resolve(fail("COPY_UNCONFIRMED", "Copy not confirmed"));
        resolve(null);
      };
      const timer = setTimeout(expire, timeoutMs);
      nativePending.set(id, { resolve, timer, write, expire });
      ensure.then((ok) => {
        if (!nativePending.has(id)) return;
        if (!ok) throw new Error("Native start failed");
        sent = true;
        return kettu.call("native.send", { id, ...message });
      }).catch(() => {
        clearTimeout(timer);
        nativePending.delete(id);
        resolve(null);
      });
    });
  }
  /** A reply from the companion: resolve the waiting request by its id; ignore anything unknown. */
  /** @param {unknown} raw */
  function onNativeMessage(raw) {
    const message = object(raw) && "message" in raw ? raw.message : raw;
    if (!object(message)) return;
    if (message.type === "hello") {
      // Kettu delivers the stopped process's last message before its exit event. Only a
      // fresh identity from the host's native event can reopen a stopped demand program.
      if (!object(raw) || raw.message !== message || message.program !== "magpie-companion" || !Number.isSafeInteger(message.pid) || message.pid <= 0) return;
      if (nativeStopped) {
        if (message.pid === nativePid) return;
        allowNativeRetry();
      }
      nativePid = message.pid;
      nativeRunning = true;
      return;
    }
    if (message.type !== "reply") return;
    const id = typeof message.id === "string" ? message.id : typeof message.id === "number" ? String(message.id) : "";
    const held = id ? nativePending.get(id) : null;
    if (!held) return;
    clearTimeout(held.timer);
    nativePending.delete(id);
    if (message.ok === true && object(message.data)) held.resolve(message.data);
    else held.resolve(held.write ? fail("EXPORT_FAILED", "The companion refused the export", { reason: str(message.error?.code) }) : null);
  }
  /** Crash restarts have bounded backoff; a requested stop has no passive retry deadline. */
  /** @param {unknown} raw */
  function onNativeExited(raw) {
    const info = object(raw) ? raw : {};
    nativeEpoch++;
    nativeStarting = null;
    nativeRunning = false;
    for (const held of nativePending.values()) { clearTimeout(held.timer); held.expire(); }
    const outcome = str(info.outcome) || "ended";
    if (nativeRestartTimer) { clearTimeout(nativeRestartTimer); nativeRestartTimer = null; }
    if (outcome === "stopped") nativeStopped = true;
    if (nativeStopped) return;
    if (outcome === "down") { nativeUnavailableUntil = Date.now() + 60000; return; }
    if (nativeRestarts >= NATIVE_RESTART_MAX) { nativeUnavailableUntil = Date.now() + 60000; nativeRestarts = 0; return; }
    nativeRestarts += 1;
    nativeRestartTimer = setTimeout(() => {
      nativeRestartTimer = null;
      nativeRequest({ type: "lan" }, NATIVE_TIMEOUT_MS).catch(() => {});
    }, NATIVE_RESTART_BASE_MS * Math.pow(2, nativeRestarts - 1));
  }
  /** The native client passed to createPluginApi: same request, no host knowledge. */
  const nativeClient = { request: (/** @type {Input} */ message, /** @type {number} [timeoutMs] */ timeoutMs) => nativeRequest(message, timeoutMs) };
  /** Reopen on an explicit action or a fresh host-delivered hello, not a passive read. */
  function allowNativeRetry() {
    nativeStopped = false;
    if (nativeRestartTimer) clearTimeout(nativeRestartTimer);
    nativeRestartTimer = null;
    nativeUnavailableUntil = 0;
    nativeRestarts = 0;
  }
  nativeRetryHook = allowNativeRetry;
  kettu.on("native.message", (/** @type {unknown} */ payload) => onNativeMessage(payload));
  kettu.on("native.exited", (/** @type {unknown} */ payload) => onNativeExited(payload));
  /** Panel/user-triggered companion abilities (after a click): reply on the originating frame only. */
  /** @param {Input} message @param {string} locale @param {string} frame @returns {Promise<Result>} */
  async function nativePanelOp(message, locale, frame) {
    const zh = !/^en/i.test(locale);
    const op = str(message.op);
    allowNativeRetry();
    const runtimeApi = await runtime();
    const token = typeof message.token === "string" ? message.token.slice(0, 64) : "";
    /** @param {Result} payload */
    const reply = async (payload) => {
      try { await kettu.call("ui.postMessage", { type: "native", op, ...(token ? { token } : {}), ...payload }, { frame }); } catch {}
      return { sent: true };
    };
    if (op === "status" || op === "lan" || op === "proxy") {
      const status = await runtimeApi.nativeStatus({ internet: message.internet === true });
      let lan = null;
      if (op === "lan" && status.available) { const got = await runtimeApi.lanInfo({ internet: message.internet === true }); lan = got.code ? null : got; }
      let proxy = null;
      if (op === "proxy" && status.available) { const got = await runtimeApi.proxyInfo(); proxy = got.code ? null : got; }
      return reply({ ok: status.available === true, status, lan, proxy, error: status.available ? "" : "NATIVE_UNAVAILABLE" });
    }
    if (op === "portCheck") {
      const got = await runtimeApi.portCheck({ port: message.port, host: message.host, origin: message.origin, mode: message.mode });
      return reply({ ok: !got.code, result: got.code ? null : got, error: got.code ? str(got.code) : "" });
    }
    if (op === "export") {
      // Budget: 20s to prepare (no writes), 9s to confirm the write, 30s in the panel.
      /** @type {ReturnType<typeof setTimeout>|undefined} */ let timer;
      const ready = await Promise.race([
        Promise.all([runtimeApi.exportPayload(str(message.module), { format: message.format, name: message.name, fresh: message.fresh === true }), kettu.call("settings.get", EXPORT_DIR_SETTING)]),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 20000); })
      ]).catch(() => null).finally(() => clearTimeout(timer));
      if (!ready) return reply({ ok: false, error: "EXPORT_PREPARE_FAILED" });
      const [built, folder] = ready;
      if (built.code) return reply({ ok: false, error: str(built.code) });
      const exportDir = str(folder).trim();
      const saved = await runtimeApi.saveExport({ dir: exportDir, name: built.name, text: built.text });
      if (saved.code) return reply({ ok: false, error: str(saved.code), reason: str(saved.reason) });
      const prefix = built.partial ? (zh ? "仅部分记忆 · " : "Partial memories · ") : "";
      kettu.call("ui.toast", prefix + (zh ? `已导出到 ${saved.path}` : `Exported to ${saved.path}`), "success").catch(() => {});
      return reply({ ok: true, partial: !!built.partial, path: saved.path, bytes: saved.bytes, module: built.module, format: built.format });
    }
    if (op === "import") {
      let file = "";
      try { file = str(await kettu.call("settings.get", IMPORT_FILE_SETTING)).trim(); } catch {}
      const got = await runtimeApi.importText({ path: file });
      if (got.code) return reply({ ok: false, error: str(got.code), hint: got.code === "INPUT_INVALID" ? "先在插件设置中选择要导入的本地文本文件" : "" });
      return reply({ ok: true, name: got.name, bytes: got.bytes, path: got.path, text: cutText(got.text, 60000), cut: got.text.length > 60000 });
    }
    if (op === "copy") {
      let text = str(message.text);
      if (!text && Array.isArray(message.lines)) text = message.lines.filter((/** @type {unknown} */ item) => typeof item === "string").slice(0, 16).join("\n");
      const got = await runtimeApi.copyText(text);
      if (got.code) return reply({ ok: false, error: str(got.code) });
      try { await kettu.call("ui.toast", zh ? "已复制到剪贴板" : "Copied to clipboard", "success"); } catch {}
      return reply({ ok: true, bytes: got.bytes });
    }
    return reply({ ok: false, error: "INPUT_INVALID" });
  }
  /** @type {Record<string, string>} */ const viewKinds = { status: "detail", [PANEL_LIST]: "list", quota: "list", "skill-search": "form", "skill-group": "list", "mcp-search": "form", "memory-search": "form", skill: "detail", "resource-detail": "detail", "memory-detail": "detail" };
  /** An answer of the right shape that says why a view could not be read.
   * @param {string} kind @param {string} message @returns {Result} */
  function failedView(kind, message) {
    const line = cutText(message, VIEW_LIMITS.subtitle);
    if (kind === "detail") return { title: "读取失败", badges: [{ text: "ERROR", tone: "danger" }], fields: [{ label: "错误", value: line }] };
    if (kind === "actions") return { text: line, actions: [{ id: "list", label: "打开额度列表", icon: "chart", open: { view: PANEL_LIST } }] };
    return { rows: [{ id: "problem", title: "读取失败", subtitle: line, badges: [{ text: "ERROR", tone: "danger" }] }] };
  }
  /** @returns {Promise<ReturnType<typeof createPluginApi>>} */
  async function runtime() {
    if (!api) {
      const revision = settingsRevision;
      const configured = await kettu.call("settings.get", "origin");
      if (revision !== settingsRevision) return runtime();
      if (api) return api; // Concurrent first events share the same memory queue and caches.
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
        network: {
          request: async (/** @type {Input} */ req) => kettu.call("network.fetch", req.url, networkInit(req)),
          stream: {
            open: async (/** @type {Input} */ req) => kettu.call("network.open", req.url, networkInit(req)),
            read: async (/** @type {string} */ handle) => kettu.call("network.read", handle, { encoding: "text" }),
            close: async (/** @type {string} */ handle) => kettu.call("network.close", handle)
          }
        },
        fx: { rate: async () => {
          try {
            const response = await kettu.call("network.fetch", FX_URL, { method: "GET", headers: { Accept: "application/json" }, timeoutMs: 8000 });
            if (!response || response.status !== 200) return null;
            const data = JSON.parse(response.body);
            const value = data && data.rates ? data.rates.CNY : null;
            return typeof value === "number" ? value : null;
          } catch { return null; }
        } },
        providers: {
          register: async (/** @type {Input} */ registration) => kettu.call("providers.register", registration),
          unregister: async (/** @type {string} */ id) => kettu.call("providers.unregister", id),
          list: async () => kettu.call("providers.list")
        }
      };
      api = createPluginApi({ defaultOrigin: configured, host, native: nativeClient });
      Object.assign(host, createGatewayAdapters(api));
    }
    return api;
  }
  /** @param {Input} req */
  function networkInit(req) {
    return { method: req.method, headers: req.headers, body: req.body, redirect: "manual", timeoutMs: Math.min(Math.max(Number(req.timeoutMs) || 20000, 1000), 60000) };
  }
  // Serialize only storage edits, never quota reads or module loading.
  let panelWrites = Promise.resolve();
  let preferenceRevision = 0;
  /** @type {Set<string>} */ const panelFrames = new Set();
  async function pushGrouping() {
    const state = await panelStored().catch(() => null);
    if (!state) return;
    for (const frame of panelFrames) {
      try { await kettu.call("ui.postMessage", { type: "status", state: { grouping: state.grouping }, prefRevision: preferenceRevision }, { frame }); } catch { panelFrames.delete(frame); }
    }
  }
  /** @returns {Promise<Result>} */
  async function panelStored() {
    // A missing key has defaults. A rejected read must never become a writable empty snapshot.
    const saved = await kettu.call("storage.get", PANEL_KEY);
    const state = panelState(saved);
    if (state.grouping) return state;
    // 0.22.9 stored the effective panel choice; setting-only installs fall back to its legacy value.
    const legacy = await kettu.call("settings.get", "quotaGrouping").catch(() => null);
    return { ...state, grouping: legacy === "providers" || saved?.groupingDefault === "providers" ? "providers" : "accounts" };
  }
  /** @param {Input} changes @param {string} [module] @param {string} [query] */
  function updatePanel(changes, module, query) {
    if (Object.keys(changes).length) preferenceRevision++;
    const write = panelWrites.then(async () => {
      let stored = null;
      try {
        stored = await panelStored();
        const next = panelState({ ...stored, ...changes, ...(module ? { module, query: { ...stored.query, [module]: query || "" } } : {}) });
        await kettu.call("storage.set", PANEL_KEY, next);
        return { state: next, rollback: null };
      } catch {
        /** @type {Result|null} */ const previous = stored && resolvePanelState(stored, null);
        const rollback = Object.fromEntries(Object.keys(panelState(changes)).map(key => [key, previous ? previous[key] : null]));
        return { state: stored, rollback };
      }
    });
    panelWrites = write.then(() => {}, () => {});
    return write;
  }
  /** Reuse the reading, but not stale preferences, after an overlapping write.
   * @param {string} locale @param {number} [revision] @param {Result} [answer] @param {boolean} [usage] */
  async function currentStatus(locale, revision = -1, answer = /** @type {Result} */ ({}), usage = false) {
    for (;;) {
      if (revision !== preferenceRevision) {
        revision = preferenceRevision;
        await panelWrites;
        const state = await panelStored();
        answer = { ...await (await runtime()).quotasStatus({ state, locale }), state: resolvePanelState(state, null) };
        if (revision !== preferenceRevision) continue;
      }
      const reading = api?.quotaRevision;
      const rate = usage && answer.state.currency === "cny" ? await (await runtime()).cnyRate() : FX_FALLBACK;
      if (revision === preferenceRevision) return { revision, reading, state: answer.state, status: panelStatusValue(answer), rate };
    }
  }
  /** The injection switches and last results, kept apart from the panel's own switches. */
  async function injectStored() {
    return injectState(await kettu.call("storage.get", INJECT_KEY));
  }
  // Only serialize the short read/modify/write step, never the gateway or provider call.
  let injectionWrites = Promise.resolve();
  /** @param {Input} patch */
  function updateInject(patch) {
    const write = injectionWrites.then(async () => {
      const previous = await injectStored();
      const next = injectState({ ...previous, ...patch });
      const schedule = patch.autoMinutes !== undefined;
      if (schedule) await applySchedule(next.autoMinutes);
      try { await kettu.call("storage.set", INJECT_KEY, next); }
      catch (error) {
        if (schedule) await applySchedule(previous.autoMinutes);
        throw error;
      }
      return next;
    });
    injectionWrites = write.then(() => {}, () => {});
    return write;
  }
  // A late postMessage or slot write must not publish an older reading or preference.
  let slotWrites = Promise.resolve();
  /** @param {unknown} status @param {number} version @param {number|undefined} reading */
  function pushStatusSlots(status, version, reading) {
    slotWrites = slotWrites.then(async () => {
      if (version !== preferenceRevision || (status && reading !== api?.quotaRevision)) return;
      try { await kettu.call("ui.setItem", QUOTA_STATUS_SLOT, status || null, status ? { refreshSeconds: 15 } : undefined); } catch {}
    });
    return slotWrites;
  }
  // Registration replaces one provider. Order the whole job, not preference edits or read-only fetches.
  let registrations = Promise.resolve();
  /** @param {"manual"|"auto"|"fetch"} reason @param {string} [locale] */
  function runInjection(reason, locale = "zh-CN") {
    if (reason === "fetch") return injectOnce(reason, locale);
    const job = registrations.then(() => injectOnce(reason, locale));
    registrations = job.then(() => {}, () => {});
    return job;
  }
  /** @param {"manual"|"auto"|"fetch"} reason @param {string} locale @returns {Promise<Result>} */
  async function injectOnce(reason, locale) {
    const state = await injectStored();
    if (reason === "auto" && state.autoMinutes <= 0) return { ok: true, skipped: true, state };
    const runtimeApi = await runtime();
    const listed = await runtimeApi.listModels();
    const result = reason === "fetch" || listed.code ? listed : await runtimeApi.injectModels({ protocol: state.protocol }, listed);
    const ok = !result.code;
    const outcome = { at: new Date().toISOString(), ok, count: ok ? (reason === "fetch" ? listed.models.length : result.count) : 0,
      provider: reason === "fetch" ? "" : result.provider || INJECT_ID, reason, error: ok ? "" : hideInjectError(result, locale) };
    const next = await updateInject(reason === "fetch" ? { fetched: outcome } : {
      last: { ...outcome, protocol: state.protocol }, ...(ok ? { lastProtocol: state.protocol } : {})
    });
    return { ok, state: next, listed, code: result.code || "" };
  }
  /** An injection failure as the user reads it: the gateway's code and hint, never a secret or raw detail.
   * @param {Input} result @param {string} locale @returns {string} */
  function hideInjectError(result, locale = "zh-CN") {
    const code = str(result && result.code) || "INJECT_FAILED";
    if (code === "INJECT_FAILED" || code === "PROVIDERS_UNAVAILABLE") return cutText(str(result.message) || code, 160);
    return cutText(`${code} · ${failureHint(code, locale)}`, 160);
  }
  /** @param {number} minutes */
  async function applySchedule(minutes) {
    if (minutes > 0) await kettu.call("background.schedule", INJECT_SCHEDULE, { every: `${minutes}m` });
    else await kettu.call("background.cancel", INJECT_SCHEDULE);
  }
  /** At script start the schedule is only added or fixed when it differs, so the interval is not restarted. */
  async function initBackground() {
    try {
      const state = await injectStored();
      const listed = await kettu.call("background.list");
      const schedules = object(listed) && Array.isArray(listed.schedules) ? listed.schedules : [];
      const held = schedules.find((/** @type {Input} */ item) => object(item) && item.name === INJECT_SCHEDULE);
      if (state.autoMinutes > 0) {
        if (!held || injectIntervalMinutes(held.every) !== state.autoMinutes) await applySchedule(state.autoMinutes);
      } else if (held) await applySchedule(0);
    } catch {}
  }
  // Frame-local sequence numbers cannot order command changes shared by all panels.
  let commandRevision = 0, pendingCatalog = 0;
  const changedCommands = new Set();
  /** Runs at most one command sync at a time; a later force waits for the next call. */
  /** @type {Promise<any>|null} */
  let syncing = null;
  /** Maps the gateway's Library skills and MCP servers to Kettu slash commands (the script's own added commands
   * only), keeps what changed and drops what left the Library. Everything runs through the gateway tools.
   * @param {boolean} force @param {Result} [snapshot] @returns {Promise<Result>} */
  async function syncCommands(force, snapshot, revision = force ? ++commandRevision : commandRevision) {
    const stale = () => revision !== commandRevision;
    const skipped = { ok: true, skipped: true };
    if (stale() || (!force && pendingCatalog)) return skipped;
    if (syncing) return force ? syncing.then(() => syncCommands(true, snapshot, revision)) : syncing;
    syncing = (async () => {
      /** @type {Result} */ let state = {};
      try { const kept = await kettu.call("storage.get", COMMANDS_KEY); if (object(kept)) state = kept; } catch {}
      if (!force && state && typeof state.at === "string" && Date.now() - Date.parse(state.at) < COMMAND_SYNC_MS) { syncing = null; return { ok: true, skipped: true }; }
      const stamp = new Date().toISOString();
      try {
        const runtimeApi = await runtime();
        if (stale()) return skipped;
        const catalog = await runtimeApi.commandCatalog(snapshot);
        if (stale()) return skipped;
        if (catalog.code) { await kettu.call("storage.set", COMMANDS_KEY, { ...state, at: stamp, error: hideInjectError(catalog) }); return { ok: false, code: catalog.code }; }
        const plan = buildCommandPlan(catalog);
        const existingRaw = await kettu.call("extensions.list", { kind: "command" });
        const existing = (Array.isArray(existingRaw) ? existingRaw : []).filter(object).map((/** @type {Input} */ item) => str(item.name));
        const previous = object(state.hashes) ? state.hashes : {};
        /** @type {Record<string, string>} */ const hashes = {};
        let added = 0, removed = 0;
        for (const command of plan) {
          const hash = shortHash(command.text);
          hashes[command.name] = hash;
          if (stale()) return skipped;
          if (!changedCommands.has(command.name) && previous[command.name] === hash && existing.includes(command.name)) continue;
          // An in-flight add may succeed after supersession, before its hash was recorded.
          changedCommands.add(command.name);
          await kettu.call("extensions.addCommand", { name: command.name, text: command.text });
          added += 1;
        }
        const wanted = new Set(plan.map((command) => command.name));
        for (const name of existing) if (!wanted.has(name)) {
          if (stale()) return skipped;
          await kettu.call("extensions.remove", { kind: "command", name });
          removed += 1;
        }
        if (stale()) return skipped;
        await kettu.call("storage.set", COMMANDS_KEY, { at: stamp, count: plan.length, added, removed, hashes, error: "" });
        changedCommands.clear();
        return { ok: true, count: plan.length, added, removed };
      } catch (error) {
        if (stale()) return skipped;
        const text = cutText((error instanceof Error ? error.message : String(error)).replace(/\s+/g, " "), 160);
        try { await kettu.call("storage.set", COMMANDS_KEY, { ...state, at: stamp, error: text }); } catch {}
        return { ok: false, error: text };
      } finally { syncing = null; }
    })();
    return syncing;
  }
  /** Only look up an id supplied by Kettu, never one in the tool's arguments.
   * @param {unknown} id */
  async function sessionProduct(id) {
    if (typeof id !== "string" || !id) return "";
    try {
      const session = await kettu.call("sessions.get", id);
      return session?.id === id ? callerProduct(session.agent) : "";
    } catch { return ""; }
  }
  /** @param {Input} request */
  async function memorySource(request) {
    const source = request?.source;
    return source?.agentId == null && source?.sessionId
      ? { agentId: await sessionProduct(source.sessionId) } : source;
  }
  /** One of the plugin's agent tools, exported by name as Kettu expects, over the same gateway API.
   * @param {string} name @returns {(input: Input, context?: Input) => Promise<Result>} */
  function exportedTool(name) {
    return async (input, context) => {
      const client = await sessionProduct(context?.session);
      try { return await (await runtime()).invokeTool(name, object(input) ? input : {}, client); }
      catch (error) { return fail("TOOL_FAILED", cutText(error instanceof Error ? error.message : String(error), 300)); }
    };
  }
  let quotaNotified = -Infinity, quotaReported = "";
  /** @type {ReturnType<typeof setTimeout>|null} */ let quotaNotifyTimer = null;
  function notifyQuotaChange(force = false) {
    const now = Date.now();
    if (now - quotaNotified < 5000) {
      // The host throttles invalidations: preserve the final choice after rapid switches.
      if (force && quotaNotifyTimer === null) quotaNotifyTimer = setTimeout(() => { quotaNotifyTimer = null; notifyQuotaChange(); }, 5000 - (now - quotaNotified));
      return;
    }
    if (quotaNotifyTimer !== null) { clearTimeout(quotaNotifyTimer); quotaNotifyTimer = null; }
    quotaNotified = now;
    kettu.call("quota.invalidate").catch(() => {});
  }
  kettu.on("quota.read", async (/** @type {Input} */ request) => {
    // Kettu's 10 s deadline includes settings, credentials, hashing and provider lookup.
    const deadline = Date.now() + STATUS_BUDGET_MS, revision = settingsRevision;
    const result = await beforeDeadline(deadline, async () => {
      const runtimeApi = await runtime();
      await panelWrites;
      const state = await panelStored();
      return runtimeApi.planQuotas({ grouping: state.grouping, fresh: request?.force === true || request?.reason === "manual", now: request?.now, deadline, timeoutMs: STATUS_READ_TIMEOUT_MS, injectStored },
        async data => (await kettu.call("crypto.sha256", { data })).hex);
    }).catch(() => null);
    if (revision !== settingsRevision) return { version: 1, cards: [] };
    if (!result || result.code) {
      const error = failureHint(result?.code || "GATEWAY_UNAVAILABLE");
      return { version: 1, nextRefreshSeconds: CACHE_MS / 1000, cards: [
        { id: "gateway", title: "Magpie", state: "error", error, observedAt: Date.now(), limits: [] }
      ] };
    }
    const signature = JSON.stringify(result.cards.map((/** @type {Input} */ card) =>
      [card.id, card.pooled?.count, card.state, card.limits.length, card.balances.length, card.route?.providerId]));
    if (signature !== quotaReported) {
      quotaReported = signature;
      const cards = result.cards;
      const limits = cards.flatMap((/** @type {Input} */ card) => card.limits);
      console.log("Magpie quota.read v1", cards.length, "cards", limits.length, "limits",
        cards.filter((/** @type {Input} */ card) => card.balances.length).length, "wallets",
        cards.filter((/** @type {Input} */ card) => card.route).length, "provider matches",
        cards.filter((/** @type {Input} */ card) => card.id.startsWith("summary-")).length, "provider summaries");
    }
    return result;
  });
  kettu.on("view.data", async (/** @type {Input} */ request) => {
    const view = request && typeof request.view === "string" ? request.view : "";
    if (!allViews.includes(view)) return undefined;
    /** @type {Input} */ const options = { locale: str(request && request.locale) || "zh-CN" };
    try {
      if (view === STATUS_VIEW) {
        const deadline = Date.now() + STATUS_BUDGET_MS;
        const setup = await beforeDeadline(deadline, () => Promise.all([runtime(), injectStored().catch(() => null)]));
        if (!setup || Date.now() >= deadline) {
          const en = /^en/i.test(options.locale);
          const subtitle = en ? "Status unavailable: settings timed out" : "设置读取超时，暂时无法获取状态";
          return { title: "Magpie", icon: "info", refreshSeconds: STATUS_REFRESH_SECONDS, subtitle,
            badges: [{ text: en ? "Unavailable" : "暂不可用", tone: "warning" }], fields: [{ label: en ? "Status" : "运行状态", value: subtitle }] };
        }
        const [runtimeApi, inject] = setup;
        return await runtimeApi.viewData(view, {}, { ...options, deadline, includeNative: true, inject, injectUnavailable: !inject });
      }
      return await (await runtime()).viewData(view, object(request && request.params) ? request.params : {}, options);
    } catch (error) { return failedView(viewKinds[view] || "list", String(error)); }
  });
  kettu.on("view.action", async (/** @type {Input} */ request) => {
    const view = request && typeof request.view === "string" ? request.view : "";
    const action = request && typeof request.action === "string" ? request.action : "";
    if (!allViews.includes(view)) return undefined;
    try { return await (await runtime()).viewAction(view, action, request); }
    catch (error) { return { error: cutText(String(error), VIEW_LIMITS.error) }; }
  });
  kettu.on("ui.message", async (/** @type {Input} */ request) => {
    // Only the plugin's own HTML panel (`dashboard`) talks by messages; the plugin page is a native view.
    if (!object(request) || request.view !== PANEL_VIEW || typeof request.frame !== "string" || !/^[0-9a-f]{32}$/.test(request.frame)) return undefined;
    panelFrames.add(request.frame);
    const message = object(request.message) ? request.message : {};
    const locale = str(request.locale) || "zh-CN";
    const route = object(message.route) ? message.route : null;
    const prefSeq = Number.isSafeInteger(message.prefSeq) ? message.prefSeq : undefined;
    const refreshing = message.type === "refresh" && (route?.module === "skill" || route?.module === "mcp");
    const revision = refreshing ? ++commandRevision : 0;
    if (refreshing) pendingCatalog = revision;
    try {
      const runtimeApi = await runtime();
      const query = typeof message.query === "string" ? message.query : undefined;
      if (message.type === "inject") {
        const op = str(message.op);
        let state, listed;
        if (op === "protocol") {
          if (!INJECT_PROTOCOLS.includes(str(message.protocol))) return { ignored: true };
          state = await updateInject({ protocol: str(message.protocol) });
        } else if (op === "auto") {
          const minutes = Number(message.minutes);
          if (!Number.isInteger(minutes) || minutes < 0 || minutes > INJECT_MINUTES_MAX) return { ignored: true };
          state = await updateInject({ autoMinutes: minutes });
        } else if (op === "read" || op === "inject") {
          ({ state, listed } = await runInjection(op === "read" ? "fetch" : "manual", locale));
        } else return { ignored: true };
        // Registration can outlive navigation. Only route/state events persist preferences and change slots.
        const version = preferenceRevision;
        await panelWrites;
        const said = await runtimeApi.panelMessage(await panelStored(), { route: { module: "models" } }, locale, { fresh: true, inject: state, listed });
        const current = await currentStatus(locale, version, said);
        await kettu.call("ui.postMessage", { ...said, state: { ...current.state, module: said.module }, status: current.status, seq: message.seq, prefSeq, prefRevision: current.revision }, { frame: request.frame });
        return { sent: true };
      }
      if (message.type === "native") return await nativePanelOp(message, locale, request.frame);
      const changing = message.type === "state";
      if (!changing && message.type !== "ready" && message.type !== "route" && message.type !== "refresh") return { ignored: true };
      const changes = object(message.state) ? message.state : {};
      const writing = changing ? updatePanel(changes) : message.type === "route" && route
        ? updatePanel(changes, MODULES.some(item => item.id === route.module) ? str(route.module) : "quotas", query)
        : panelWrites.then(async () => ({ state: await panelStored(), rollback: null }));
      const version = preferenceRevision;
      const { state: next, rollback } = await writing;
      if (rollback) {
        try { await kettu.call("ui.postMessage", { type: "prefError", code: "PREF_WRITE_FAILED", state: rollback, seq: message.seq, prefSeq, prefRevision: version }, { frame: request.frame }); } catch {}
        if (changing) return { failed: true };
      }
      if (!next) return { failed: true };
      if (changing) {
        if (changes.grouping === "providers" || changes.grouping === "accounts") { notifyQuotaChange(true); await pushGrouping(); }
        const seen = await runtimeApi.quotasStatus({ state: next, locale });
        const usage = message.module === "usage";
        const current = await currentStatus(locale, version, { ...seen, state: resolvePanelState(next, null) }, usage);
        try { await kettu.call("ui.postMessage", { type: "status", status: current.status, state: current.state, ...(usage ? { rate: current.rate } : {}), prefSeq, prefRevision: current.revision }, { frame: request.frame }); } catch {}
        if (version === current.revision) await pushStatusSlots(current.status, version, current.reading);
        return { saved: true };
      }
      let library;
      if (refreshing) {
        library = revision === commandRevision ? await runtimeApi.listResources({ fresh: true })
          : fail("GATEWAY_UNAVAILABLE", "Library refresh superseded");
      }
      const module = route?.module || (object(next) && next.module);
      const inject = module === "models" ? await injectStored() : undefined;
      const said = await runtimeApi.panelMessage(next, { route, query }, locale, { library, fresh: message.type === "refresh", inject, deferRate: true });
      const usage = said.ok && said.module === "usage";
      const current = await currentStatus(locale, version, said, usage);
      await kettu.call("ui.postMessage", { ...said, state: { ...current.state, module: said.module }, status: current.status, ...(usage ? { rate: current.rate } : {}), seq: message.seq, prefSeq, prefRevision: current.revision }, { frame: request.frame });
      if (message.type === "ready" || message.type === "refresh") {
        runtimeApi.nativeStatus().then((/** @type {Result} */ native) => {
          if (native.available) return kettu.call("ui.postMessage", { type: "nativeStatus", seq: message.seq, native }, { frame: request.frame });
        }).catch(() => {});
      }
      await pushStatusSlots(current.status, current.revision, current.reading);
      if (message.type === "refresh" && said.ok && (said.module === "quotas" || said.module === "accounts")) notifyQuotaChange();
      if (message.type === "ready") syncCommands(false).catch(() => {});
      else if (library) syncCommands(true, library, revision).catch(() => {});
      return { sent: true };
    } catch (error) {
      // The page is told why, so it can show it; the listener still answers, or the page is stopped.
      const injecting = message.type === "inject" || message.route?.module === "models";
      const module = injecting ? "models" : message.route?.module;
      const hint = injecting ? (/^en/i.test(locale) ? "Cannot confirm injection settings or schedule. Refresh and retry." : "无法确认注入设置或调度，请刷新后重试。") : "PAGE_FAILED";
      try { await kettu.call("ui.postMessage", { type: "panel", module, query: message.query, seq: message.seq, ok: false, code: injecting ? "INJECT_STATE_FAILED" : "PAGE_FAILED", hint }, { frame: request.frame }); } catch {}
      return { failed: true };
    } finally {
      if (refreshing && pendingCatalog === revision) pendingCatalog = 0;
    }
  });
  /** Clicking the composer status line opens the Magpie panel: Kettu asks slot.run because the
   * statusbar entry declares no view, which keeps it visible under the composer by default.
   * @param {Input} request @returns {Result|undefined} */
  function statusSlotRun(request) {
    if (!object(request) || request.slot !== "statusbar.item") return undefined;
    if (request.id !== QUOTA_STATUS_SLOT) return undefined;
    return { open: { view: PANEL_VIEW } };
  }
  kettu.on("slot.run", async (/** @type {Input} */ request) => statusSlotRun(request));
  /** Actions in Search (shown as buttons on the plugin page too): open the panel or refresh the
   * native status view. @param {Input} request @returns {Promise<Result|undefined>} */
  async function actionRun(request) {
    if (!object(request)) return undefined;
    const action = str(request.action);
    const locale = str(request.locale) || "zh-CN";
    if (action === "open-magpie-panel") return { open: { view: PANEL_VIEW } };
    if (action === "refresh-magpie-status") {
      try {
        const response = await (await runtime()).viewAction(STATUS_VIEW, "refresh", { locale });
        notifyQuotaChange();
        return response;
      }
      catch (error) { return { error: cutText(String(error), VIEW_LIMITS.error) }; }
    }
    return undefined;
  }
  kettu.on("action.run", async (/** @type {Input} */ request) => actionRun(request));
  kettu.on("slot.item", async (/** @type {Input} */ request) => {
    if (!object(request)) return undefined;
    const bar = request.slot === "statusbar.item" && request.id === QUOTA_STATUS_SLOT;
    const island = request.slot === "island.item" && request.id === ISLAND_SLOT;
    if (!bar && !island) return undefined;
    const locale = str(request.locale) || "zh-CN";
    try {
      const { status: item } = await currentStatus(locale);
      return item ? { ...item, refreshSeconds: 15 } : null;
    } catch {
      // Gateway errors have their own status item. Do not assume visibility if preferences are unreadable.
      return null;
    }
  });
  /** Recent sessions that already got the project memory tag hint, when storage could not keep it. */
  /** @type {Map<string, number>} */ const memoryTagNotified = new Map();
  /** A reminder for the agent on how to keep Magpie memories tagged with this session's project.
   * Attached on a project session's first message and again only for memory-related messages after
   * half an hour, so it stays a small, rare context block.
   * @param {Input} request @returns {Promise<{ title: string, text: string }|null>} */
  async function memoryTagAttachment(request, remaining = 32000) {
    const session = object(request && request.session) ? request.session : null;
    const key = str(session && session.projectKey).trim();
    if (!key || key.length > 500) return null;
    const name = cutText(str(session && session.projectName).trim() || key, 60);
    const tag = reservedMemoryTag(MEMORY_PROJECT_PREFIX, key);
    const sessionId = str(request && request.sessionId);
    const keyword = MEMORY_TAG_WORDS.test(str(request && request.text));
    if (!sessionId && !keyword) return null;
    const now = Date.now();
    /** @type {Record<string, unknown>} */ let stored = {};
    try { const kept = await kettu.call("storage.get", MEMORY_TAG_KEY); if (object(kept) && object(kept.sessions)) stored = /** @type {Record<string, unknown>} */ (kept.sessions); } catch {}
    const hint = {
      title: `Magpie 项目标签 · ${name}`,
      text: `Magpie memory project tag: ${tag} (project: ${name}). Project-related memories should carry this tag. Kettu's own remember tool adds it automatically in this session; if you save through Magpie's memory_save tool, pass tags: ["${tag}"]. Keep cross-project user facts untagged (global).`
    };
    if (hint.text.length > remaining) return null;
    const savedAt = num(stored[sessionId]) || 0;
    const memoryAt = sessionId ? memoryTagNotified.get(sessionId) || 0 : 0;
    const last = Math.max(savedAt, memoryAt);
    if (last && !(keyword && now - last >= MEMORY_TAG_REFRESH_MS)) return null;
    if (sessionId) {
      memoryTagNotified.set(sessionId, now);
      if (memoryTagNotified.size > 200) { const first = memoryTagNotified.keys().next().value; if (first !== undefined) memoryTagNotified.delete(first); }
      /** @type {Record<string, number>} */ const sessions = {};
      for (const [oldId, at] of Object.entries(stored)) { const value = num(at); if (value) sessions[oldId] = value; }
      sessions[sessionId] = now;
      const keys = Object.keys(sessions);
      if (keys.length > 200) {
        keys.sort((a, b) => (num(sessions[a]) || 0) - (num(sessions[b]) || 0));
        for (const old of keys.slice(0, keys.length - 200)) delete sessions[old];
      }
      try { await kettu.call("storage.set", MEMORY_TAG_KEY, { sessions }); } catch {}
    }
    return hint;
  }
  kettu.on("session.beforeSend", async (/** @type {Input} */ request) => {
    const out = { attach: /** @type {{ title: string, text: string }[]} */ ([]) };
    try {
      const client = request?.session || !/magpie/i.test(str(request?.text)) ? "" : await sessionProduct(request?.sessionId);
      const said = await (await runtime()).skillAttachment(request || {}, client);
      if (said && Array.isArray(said.attach)) out.attach.push(...said.attach);
    } catch {}
    let remaining = 32000;
    for (const item of out.attach) {
      item.text = item.text.slice(0, Math.min(16000, remaining)).replace(/[\uD800-\uDBFF]$/, "");
      remaining -= item.text.length;
    }
    out.attach = out.attach.filter((item) => item.text).slice(0, 5);
    if (out.attach.length < 5 && remaining) {
      try { const hint = await memoryTagAttachment(request || {}, remaining); if (hint) out.attach.push(hint); } catch {}
    }
    return out;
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
    try { return await (await runtime()).memoryBackend.create(request && request.scope, request && request.draft, await memorySource(request)); }
    catch (error) { return { ok: false, code: "failed", message: cutText((error instanceof Error ? error.message : String(error)), 500) }; }
  });
  kettu.on("memory.update", async (/** @type {Input} */ request) => {
    try { return await (await runtime()).memoryBackend.update(request && request.scope, request && request.id, request && request.draft, await memorySource(request)); }
    catch (error) { return { ok: false, code: "failed", message: cutText((error instanceof Error ? error.message : String(error)), 500) }; }
  });
  kettu.on("memory.delete", async (/** @type {Input} */ request) => {
    try { return await (await runtime()).memoryBackend.delete(request && request.scope, request && request.id); }
    catch (error) { return { ok: false, code: "failed", message: cutText((error instanceof Error ? error.message : String(error)), 500) }; }
  });
  kettu.on("background.wake", async (/** @type {Input} */ event) => {
    const name = object(event) ? str(event.name) : "";
    if (name !== INJECT_SCHEDULE && name !== "default") return;
    try { await runInjection("auto", "zh-CN"); } catch {}
  });
  kettu.on("settings.changed", async (/** @type {Input} */ event) => {
    settingsRevision++;
    const previous = api;
    api = undefined;
    if (previous) await previous.close();
    if (object(event) && (event.key === "origin" || event.key === "credential")) {
      notifyQuotaChange();
      syncCommands(true).catch(() => {});
    }
  });
  // The agent tools Kettu exposes as magpie_gateway__<name>; the script itself is a CommonJS module there.
  /** @type {Record<string, any>} */ const exported = typeof module === "object" && module && module.exports ? module.exports : {};
  for (const name of ["list_models", "invoke_model", "list_resources", "read_skill", "query_memory", "list_quotas", "get_usage", "call_mcp", "list_mcp_tools"]) exported[name] = exportedTool(name);
  // With Kettu's background start the script is already loaded: keep the schedule and the command map fresh.
  injectionWrites = initBackground().catch(() => {});
  syncCommands(false).catch(() => {});
}
