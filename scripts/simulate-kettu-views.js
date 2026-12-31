// @ts-nocheck
"use strict";
// Exercises the real Kettu binding in sh.kettu/main.js against the real gateway, read-only.
// A stand-in `kettu` global answers settings, secrets, network and status.set the way
// Kettu's sandbox does, so the listeners registered with kettu.on are the ones under test.
const fs = require("node:fs");
const path = require("node:path");

const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "magpie-gateway.local.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugins", "magpie-gateway", "plugin.json"), "utf8"));
const ext = manifest.extensions["sh.kettu"];

const listeners = new Map();
const calls = [];
const statuses = [];
const storage = new Map();
const posted = [];
const setItems = [];
const readers = new Map();
let streamId = 0;
globalThis.kettu = {
  on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); return () => listeners.get(name).delete(listener); },
  async call(name, ...args) {
    calls.push({ name, args });
    if (name === "settings.get") return args[0] === "origin" ? config.origin : null;
    if (name === "settings.secret") return args[0] === "credential" ? config.gatewayKey : null;
    if (name === "status.set") { statuses.push(args[0]); return null; }
    if (name === "storage.get") return storage.has(args[0]) ? storage.get(args[0]) : null;
    if (name === "storage.set") { storage.set(args[0], args[1]); return null; }
    if (name === "ui.postMessage") { posted.push(args); return 1; }
    if (name === "ui.setItem") { setItems.push(args); return null; }
    if (name === "network.read") {
      const reader = readers.get(args[0]);
      const part = reader ? await reader.read() : { done: true };
      if (part.done) readers.delete(args[0]);
      return { data: part.value || "", done: part.done };
    }
    if (name === "network.close") {
      const reader = readers.get(args[0]);
      readers.delete(args[0]);
      await reader?.cancel();
      return null;
    }
    if (name === "network.fetch" || name === "network.open") {
      const [url, init] = args;
      if (name === "network.open" && (url !== config.origin.replace(/\/$/, "") + "/mcp/magpie/hub" || init.method !== "POST" || JSON.parse(init.body).method !== "tools/list")) throw new Error("Unexpected stream request");
      const response = await fetch(url, { method: init.method || "GET", headers: init.headers || {}, body: init.body, redirect: "manual", signal: AbortSignal.timeout(init.timeoutMs || 20000) });
      const headers = {};
      for (const [key, value] of response.headers.entries()) headers[key] = value;
      if (typeof response.headers.getSetCookie === "function") {
        const cookies = response.headers.getSetCookie();
        if (cookies.length) headers["set-cookie"] = cookies.join(", ");
      }
      if (name === "network.open") {
        const handle = String(++streamId);
        readers.set(handle, response.body?.pipeThrough(new TextDecoderStream()).getReader());
        return { handle, status: response.status, headers, url: response.url };
      }
      return { status: response.status, headers, body: await response.text() };
    }
    throw new Error(`unexpected call ${name}`);
  }
};

const core = require("../plugins/magpie-gateway/sh.kettu/main.js");
const { validateView, validateActionResult, textWidth, PHONE_TEXT_WIDTH } = core;
/** The tags of every row fit the text column a narrow phone leaves beside its chevron and right-hand
 * text. The footer buttons and pager order are pinned by the unit tests; only the widths depend on
 * live gateway data, so this is the phone check the live run adds. */
function widthProblem(data) {
  for (const row of data.rows || []) {
    const primary = (row.actions || [])[0];
    const column = PHONE_TEXT_WIDTH - (primary && primary.open ? 26 : 0) - (row.end ? textWidth(row.end) + 12 : 0);
    const used = (row.badges || []).reduce((sum, badge, index) => sum + textWidth(badge.text) + 16 + (index ? 6 : 0), 0);
    if (used > column) return `the tags of ${row.id} are ${Math.round(used)}pt wide in a ${column}pt column`;
  }
  return null;
}

const kinds = Object.fromEntries(ext.views.map((view) => [view.id, view.kind]));
const ids = ext.views.map((view) => view.id);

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
    const input = tool.name === "invoke_model" ? { model: "group/free-gpt", prompt: "只回复 OK" } : tool.name === "read_skill" ? { name: "magpie-api" } : tool.name === "query_memory" ? { query: "插件" } : tool.name === "list_mcp_tools" ? { server: "github" } : {};
    if (tool.name === "call_mcp") { console.log("tool call_mcp: skipped (would call an external MCP tool)"); continue; }
    const exported = core[tool.name];
    if (typeof exported !== "function") { fail(`tool ${tool.name}`, "not exported"); continue; }
    if (tool.name === "invoke_model") { await core.list_models(); }
    const result = await exported(input);
    console.log(`tool ${tool.name}:`, result && result.code ? `code ${result.code}` : "ok");
    if (result && result.code) fail(`tool ${tool.name}`, result.code);
  }

  for (const id of ids.filter((view) => kinds[view] !== "custom")) {
    const params = id === "quota" ? { provider: "codex" } : id === "skill" ? { name: "magpie-api" } : id === "resource-detail" ? { type: "mcp", name: "github" } : {};
    const data = await answer("view.data", { view: id, params, locale: "zh-CN" });
    const problem = validateView(kinds[id], data, ids) || (kinds[id] === "list" ? widthProblem(data) : null);
    const size = data && data.rows ? data.rows.length : data && data.fields ? data.fields.length : data && data.actions ? data.actions.length : 0;
    console.log(`view.data ${id} (${kinds[id]}):`, problem ? `DOES NOT FIT: ${problem}` : `ok (${size} items)`);
    if (problem) fail(`view.data ${id}`, problem);
  }

  // The plugin's own HTML panel and the compact status bar under the composer.
  const frame = "a".repeat(32);
  await answer("ui.message", { view: "dashboard", frame, message: { type: "ready" }, locale: "zh-CN" });
  const said = posted[0] && posted[0][0];
  const pageProblem = !said || said.type !== "panel" || !said.ok || !Array.isArray(said.groups) || !said.status || JSON.stringify(posted[0][1]) !== JSON.stringify({ frame }) ? "the panel was not sent one reading with its status preview" : null;
  console.log("html panel:", pageProblem ? `FAILED ${pageProblem}` : `ok (${said.groups.length} providers, status ${said.status.text} ${said.status.value})`);
  if (pageProblem) fail("html panel", pageProblem);
  const statusItem = await answer("slot.item", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN" });
  const statusProblem = !statusItem || typeof statusItem.text !== "string" || typeof statusItem.value !== "string" || statusItem.refreshSeconds !== 15 ? "the status bar item is missing or malformed" : null;
  console.log("composer status:", statusProblem ? `FAILED ${statusProblem}` : `ok (${statusItem.text} ${statusItem.value})`);
  if (statusProblem) fail("composer status", statusProblem);

  for (const module of ["quotas", "usage", "models", "skill", "mcp", "memory"]) {
    const change = await answer("view.action", { view: "dashboard-list", action: `module-${module}` });
    const data = await answer("view.data", { view: "dashboard-list", params: {} });
    // Usage rows carry their details as badges on purpose (wider than the phone estimate), so the
    // width check covers the other modules; validateView still caps the badge count at four.
    const problem = validateActionResult(change, ids) || validateView("list", data, ids) || (module === "usage" ? null : widthProblem(data));
    const failedRead = data.rows && data.rows.some((row) => row.id === "problem");
    console.log(`dashboard/${module}:`, problem || failedRead ? "FAILED" : `ok (${data.rows.length} rows, scope ${JSON.stringify(data.scope || [])})`);
    if (problem || failedRead) fail(`dashboard/${module}`, problem || "gateway read failed");
  }
  await answer("view.action", { view: "dashboard-list", action: "module-quotas" });
  const anonymous = await core.list_quotas();
  for (const provider of [...new Set((anonymous.entries || []).map((entry) => entry.provider))]) {
    const detail = await answer("view.data", { view: "quota", params: { provider } });
    // A provider's accounts are a pushed secondary list: no module buttons, but the same width limit.
    const problem = validateView("list", detail, ids) || widthProblem(detail);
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
  await answer("view.action", { view: "dashboard-list", action: "module-mcp" });
  const mcpView = await answer("view.data", { view: "dashboard-list", params: {} });
  const githubRow = (mcpView.rows || []).find((row) => row.id === "mcp:github");
  console.log("mcp/github tags:", githubRow ? githubRow.badges.map((badge) => badge.text).join(" | ") : "MISSING");
  if (!githubRow || !githubRow.badges.some((badge) => /^今日调用 [\d,]+$/.test(badge.text))) fail("mcp/github", "today's MCP call count tag is missing");
  await answer("view.action", { view: "dashboard-list", action: "module-skill" });
  const skillView = await answer("view.data", { view: "dashboard-list", params: {} });
  console.log("skill module:", `${(skillView.rows || []).length} rows, scope ${JSON.stringify(skillView.scope || [])}`);
  const skillPages = skillView && skillView.scope && Number(/第 1\/(\d+) 页/.exec(skillView.scope[0] || "")?.[1] || 1);
  if (!skillView || (skillView.rows || []).length > 11) fail("skill module", "more than the find row and ten sources");
  const skillPager = skillView && (skillView.actions || []).some((action) => action.id === "skill-next");
  if (!skillView || skillPager !== (skillPages > 1)) fail("skill module", "the pager does not match the page count");
  const skillPhone = skillView && widthProblem(skillView);
  if (skillPhone) fail("skill module", skillPhone);
  if ((skillView.rows || [])[0] && (skillView.rows || [])[0].id !== "skill-find") fail("skill module", "the find row is not the first row");
  const sourceRow = (skillView.rows || []).find((row) => row.id.startsWith("skill-source:"));
  const source = sourceRow && sourceRow.actions && sourceRow.actions[0] && sourceRow.actions[0].open && sourceRow.actions[0].open.params && sourceRow.actions[0].open.params.source;
  const groupView = await answer("view.data", { view: "skill-group", params: { source } });
  console.log("skill source:", source, `${(groupView.rows || []).length} rows, scope ${JSON.stringify(groupView.scope || [])}`);
  if (!source || !groupView || (groupView.rows || []).length === 0 || (groupView.rows || []).length > 11) fail("skill-group", "source group did not list skills within one page");
  const groupPhone = groupView && widthProblem(groupView);
  if (groupPhone) fail("skill-group", groupPhone);
  if ((groupView.rows || [])[0] && (groupView.rows || [])[0].id !== "skill-find") fail("skill-group", "the find row is not the first row");
  if (!(groupView.actions || []).some((action) => action.id === "back")) fail("skill-group", "the way back to the panel is missing");
  const searchForm = await answer("view.data", { view: "skill-search", params: {} });
  const formProblem = validateView("form", searchForm, ids);
  console.log("skill find form:", formProblem ? `FAILED ${formProblem}` : `ok (${searchForm.fields.length} field)`);
  if (formProblem) fail("skill-search", formProblem);
  const applied = await answer("view.action", { view: "skill-search", action: "skill-filter-apply", params: {}, values: { query: "magpie" } });
  if (!applied || !applied.open || applied.open.view !== "dashboard-list") fail("skill-search/apply", JSON.stringify(applied));
  else {
    const filteredView = await answer("view.data", { view: "dashboard-list", params: applied.open.params || {} });
    const filteredProblem = validateView("list", filteredView, ids);
    console.log("skill find apply:", filteredProblem ? `FAILED ${filteredProblem}` : `ok (${(filteredView.rows || []).length} rows, first ${JSON.stringify((filteredView.rows || [])[0] && filteredView.rows[0].title)}, scope ${JSON.stringify(filteredView.scope || [])})`);
    const filteredFind = (filteredView.rows || []).find((row) => row.id === "skill-find");
    if (filteredProblem || widthProblem(filteredView) || !filteredFind || filteredFind.title !== "查找 Skill：magpie") fail("skill-search/filtered", filteredProblem || widthProblem(filteredView) || "the find row does not show the keyword");
  }
  await answer("view.action", { view: "dashboard-list", action: "module-mcp" });
  const mcpForm = await answer("view.data", { view: "mcp-search", params: {} });
  const mcpFormProblem = validateView("form", mcpForm, ids);
  console.log("mcp find form:", mcpFormProblem ? `FAILED ${mcpFormProblem}` : `ok (${mcpForm.fields.length} field)`);
  if (mcpFormProblem) fail("mcp-search", mcpFormProblem);
  const mcpApplied = await answer("view.action", { view: "mcp-search", action: "mcp-filter-apply", params: {}, values: { query: "memory_search" } });
  if (!mcpApplied || !mcpApplied.open || mcpApplied.open.view !== "dashboard-list") fail("mcp-search/apply", JSON.stringify(mcpApplied));
  else {
    const mcpView = await answer("view.data", { view: "dashboard-list", params: mcpApplied.open.params || {} });
    const mcpProblem = validateView("list", mcpView, ids);
    console.log("mcp find apply:", mcpProblem ? `FAILED ${mcpProblem}` : `ok (${(mcpView.rows || []).length} rows, first ${JSON.stringify((mcpView.rows || [])[0] && mcpView.rows[0].title)}, scope ${JSON.stringify(mcpView.scope || [])})`);
    const mcpFind = (mcpView.rows || []).find((row) => row.id === "mcp-find");
    if (mcpProblem || widthProblem(mcpView) || !mcpFind || mcpFind.title !== "查找 MCP：memory_search") fail("mcp-search/found", mcpProblem || widthProblem(mcpView) || "the find row does not show the keyword");
  }
  await answer("view.action", { view: "dashboard-list", action: "module-memory" });
  const memoryForm = await answer("view.data", { view: "memory-search", params: {} });
  const memoryFormProblem = validateView("form", memoryForm, ids);
  console.log("memory find form:", memoryFormProblem ? `FAILED ${memoryFormProblem}` : `ok (${memoryForm.fields.length} field)`);
  if (memoryFormProblem) fail("memory-search", memoryFormProblem);
  const memoryApplied = await answer("view.action", { view: "memory-search", action: "memory-filter-apply", params: {}, values: { query: "开发" } });
  if (!memoryApplied || !memoryApplied.open || memoryApplied.open.view !== "dashboard-list") fail("memory-search/apply", JSON.stringify(memoryApplied));
  else {
    const memoryView = await answer("view.data", { view: "dashboard-list", params: memoryApplied.open.params || {} });
    const memoryProblem = validateView("list", memoryView, ids);
    console.log("memory find apply:", memoryProblem ? `FAILED ${memoryProblem}` : `ok (${(memoryView.rows || []).length} rows, first ${JSON.stringify((memoryView.rows || [])[0] && memoryView.rows[0].title)}, scope ${JSON.stringify(memoryView.scope || [])})`);
    const memoryFind = (memoryView.rows || []).find((row) => row.id === "memory-find");
    if (memoryProblem || widthProblem(memoryView) || !memoryFind || memoryFind.title !== "查找记忆：开发") fail("memory-search/found", memoryProblem || widthProblem(memoryView) || "the find row does not show the keyword");
  }

  const unknown = await answer("view.data", { view: "not-declared", params: {}, locale: "zh-CN" });
  console.log("view.data not-declared:", unknown === undefined ? "ok (no answer)" : "FAILED answered");
  if (unknown !== undefined) fail("view.data not-declared", "answered a view it does not declare");

  for (const id of ids) {
    const result = await answer("view.action", { view: id, params: {}, locale: "zh-CN", action: "refresh" });
    const problem = validateActionResult(result, ids);
    console.log(`view.action ${id}/refresh:`, problem ? `DOES NOT FIT: ${problem}` : `ok (${JSON.stringify(result)})`);
    if (problem) fail(`view.action ${id}`, problem);
  }

  if (!listeners.has("session.beforeSend")) fail("listeners", "session.beforeSend is not registered");
  else {
    for (const name of ["ponytail", "magpie-sessions"]) {
      const started = Date.now();
      const hooked = await answer("session.beforeSend", { sessionId: "sim", text: `用 Magpie 的技能 ${name} 来实现` });
      const items = hooked && Array.isArray(hooked.attach) ? hooked.attach : [];
      console.log(`session.beforeSend ${name}:`, `${items.length} item(s), ${Date.now() - started}ms`, items[0] ? `(${String(items[0].title).slice(0, 60)}, ${String(items[0].text || "").length} chars)` : "MISSING");
      if (!items.some((item) => typeof item.text === "string" && item.text.includes(name) && item.text.length > 200)) fail(`session.beforeSend/${name}`, "skill content was not attached");
    }
    const noSkillWord = await answer("session.beforeSend", { sessionId: "sim", text: "用 Magpie 的 ponytail 来实现" });
    const noSkillItems = noSkillWord && Array.isArray(noSkillWord.attach) ? noSkillWord.attach : [];
    console.log("session.beforeSend no-技能:", noSkillItems.length, noSkillItems[0] ? String(noSkillItems[0].title) : "MISSING");
    if (!noSkillItems.some((item) => String(item.title).includes("ponytail"))) fail("session.beforeSend/no-skill-word", "the optional 技能 phrase did not attach ponytail");
    const tokenOnly = await answer("session.beforeSend", { sessionId: "sim", text: "mAgPiE ponytail" });
    const tokenItems = tokenOnly && Array.isArray(tokenOnly.attach) ? tokenOnly.attach : [];
    console.log("session.beforeSend token-only:", tokenItems.length, tokenItems[0] ? String(tokenItems[0].title) : "MISSING");
    if (!tokenItems.some((item) => String(item.title).includes("ponytail"))) fail("session.beforeSend/token-only", "a case-insensitive Magpie mention with a skill token did not attach");
    const noSkill = await answer("session.beforeSend", { sessionId: "sim", text: "Magpie 网关正常吗" });
    if (!noSkill || !Array.isArray(noSkill.attach) || noSkill.attach.length !== 0) fail("session.beforeSend/no-skill", "attached a skill without a Library skill name");
    const plain = await answer("session.beforeSend", { sessionId: "sim", text: "今天天气怎么样" });
    if (!plain || !Array.isArray(plain.attach) || plain.attach.length !== 0) fail("session.beforeSend/plain", "attached something without a Magpie mention");
  }

  const memoryEvents = ["memory.getStatus", "memory.getSessionContext", "memory.list", "memory.get", "memory.create", "memory.update", "memory.delete"];
  for (const event of memoryEvents) if (!listeners.has(event)) fail("listeners", `${event} is not registered`);
  if (listeners.has("memory.getStatus")) {
    const status = await answer("memory.getStatus", {});
    console.log("memory.getStatus:", status && status.healthy ? "ok" : "not healthy", status && status.summary ? `(${String(status.summary).slice(0, 80)})` : "");
    if (!status || typeof status.healthy !== "boolean") fail("memory.getStatus", "answer does not have a healthy boolean");
  }
  if (listeners.has("memory.list")) {
    const shape = (entry) => entry && typeof entry.id === "string" && typeof entry.title === "string" && entry.title.length > 0 && entry.title.length <= 80 && typeof entry.description === "string" && entry.description.length <= 200 && typeof entry.body === "string" && typeof entry.createdAt === "number" && typeof entry.updatedAt === "number";
    const global = await answer("memory.list", { scope: { layer: "global" }, offset: 0, limit: 10 });
    console.log("memory.list global:", global && Array.isArray(global.items) ? `${global.items.length} items, hasMore ${global.hasMore}` : "FAILED");
    if (!global || !Array.isArray(global.items) || typeof global.hasMore !== "boolean" || !global.items.every(shape)) fail("memory.list", "global list does not fit Kettu entries");
    const project = await answer("memory.list", { scope: { layer: "project", projectKey: "kettu-magpie", projectName: "kettu-magpie" }, offset: 0, limit: 5 });
    if (!project || !Array.isArray(project.items)) fail("memory.list", "project list failed");
    else console.log("memory.list project:", `${project.items.length} items`);
    const context = await answer("memory.getSessionContext", { scope: { layer: "global" }, maxBytes: 4000 });
    if (!context || context.kind !== "entries" || !Array.isArray(context.entries)) fail("memory.getSessionContext", "did not return entries");
    else console.log("memory.getSessionContext global:", `${context.entries.length} entries`);
  }
  const shown = JSON.stringify([...listeners.keys()]);
  console.log("listeners:", shown);
  // The composer line is pushed through ui.setItem for the one statusbar slot (0.20+).
  console.log("ui.setItem:", setItems.map((call) => JSON.stringify([call[0], call[1] && call[1].text, call[1] && call[1].value])).join(", "));
  const pushed = setItems.filter((call) => call[0] === "quota-status");
  if (!pushed.length) fail("ui.setItem", "no statusbar item was pushed");
  for (const call of pushed) {
    const item = call[1];
    if (item !== null && (typeof item.text !== "string" || [...item.text].length > 80 || typeof item.value !== "string" || [...item.value].length > 24)) fail("ui.setItem", "item is not compact");
  }

  const network = calls.filter((call) => call.name === "network.fetch" || call.name === "network.open");
  if (readers.size) fail("network", "unclosed response stream");
  const posts = network.filter((call) => call.args[1].method !== "GET");
  console.log("network requests:", network.length, "| non-GET:", posts.length);
  // Model calls are opt-in. The only other POSTs are documented read-only MCP calls:
  // hub tools/list, hub get_skill and memory_search.
  const mcpReads = posts.filter((call) => {
    const pathname = new URL(call.args[0]).pathname;
    const rpc = JSON.parse(call.args[1].body);
    const tool = rpc.method === "tools/call" && rpc.params ? rpc.params.name : "";
    return (pathname === "/mcp/magpie/hub" && (rpc.method === "tools/list" || tool === "get_skill"))
      || (pathname === "/mcp/magpie/memory" && (tool === "memory_search" || tool === "memory_context"));
  });
  if (posts.length !== mcpReads.length + (process.argv.includes("--invoke") ? 1 : 0)) fail("network", "a view or refresh made a request that is not a read");
  if (!process.argv.includes("--invoke") && posts.some((call) => new URL(call.args[0]).pathname === "/v1/chat/completions")) fail("network", "an unrequested model call was sent");
  const secrets = [config.gatewayKey];
  const leak = calls.filter((call) => !network.includes(call) && call.name !== "settings.secret").some((call) => secrets.some((secret) => JSON.stringify(call.args).includes(secret)));
  if (leak) fail("secrets", "a key was passed to a non-network host call");

  if (bad) process.exitCode = 1;
  else console.log("\nALL BINDING CHECKS PASSED");
})().catch((error) => { console.error("SIMULATION FAILED:", error.name, error.message); process.exitCode = 1; });
