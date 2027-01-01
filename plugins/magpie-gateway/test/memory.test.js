// @ts-nocheck
"use strict";
// Kettu memory backend tests: the plugin exposes Magpie shared memory through the
// 7 `memory.*` hooks, mapping Kettu layers to reserved Magpie tags.
const assert = require("node:assert/strict");
const { withStreams } = require("./support/streams.js");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../sh.kettu/main.js");

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugin.json"), "utf8"));
const ext = manifest.extensions["sh.kettu"];

/** @param {any} m */
function formatLine(m) {
  let line = `[${m.id}] ${m.kind}, everywhere`;
  if (m.tags.length) line += ", #" + m.tags.join(" #");
  if (m.pinned) line += ", pinned";
  const text = m.text.split("\n").map((l, i) => i === 0 ? l.replace(/\s+$/, "") : (l.trim() ? "  " + l.replace(/\s+$/, "") : "")).join("\n");
  line += `, ${m.updated}: ${text}`;
  if (m.why) line += " (why: " + m.why.replace(/\s+/g, " ") + ")";
  return line;
}

/** Magpie CleanTags: trim, strip one '#', lower case, spaces to '-', at most 40 chars, unique. @param {any} tags */
function cleanTags(tags) {
  const out = [];
  for (const raw of Array.isArray(tags) ? tags : []) {
    let t = String(raw).trim();
    if (t.startsWith("#")) t = t.slice(1);
    t = t.toLowerCase().replace(/\s+/g, "-");
    if (t && [...t].length <= 40 && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Magpie norm: case, spacing and trailing sentence marks left out. @param {any} s */
function normText(s) {
  return String(s).toLowerCase().trim().replace(/\s+/g, " ").replace(/[.。!！ ]+$/, "");
}

/** A tiny in-memory Magpie memory MCP server for the plugin's network adapter.
 * It mirrors Magpie's active/archived statuses, normalized-text merge in one scope,
 * idempotent Forget and pinned/updated ordering. */
function makeMemoryHarness(seed = [], options = {}) {
  const memories = new Map();
  for (const m of seed) memories.set(m.id, { kind: "fact", why: "", tags: [], pinned: false, updated: "2026-12-20T10:00+08:00", scope: "global", status: "active", ...m });
  let created = 0;
  let stampMinute = 0;
  const nextStamp = () => { stampMinute += 1; return `2026-12-21T12:${String(stampMinute % 60).padStart(2, "0")}+08:00`; };
  const requests = [];
  const rpc = (result) => ({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result }) });
  const toolError = (text) => rpc({ content: [{ type: "text", text }], isError: true });
  const toolText = (text, structuredContent) => rpc({ content: [{ type: "text", text }], ...(structuredContent ? { structuredContent } : {}) });
  const state = { memories, requests, fail: options.fail || null };

  state.host = {
    credentials: { async read() { return { authorization: "Bearer test-key" }; } },
    network: { async request(request) {
      requests.push(request);
      if (state.fail) { const failure = state.fail(request); if (failure) return failure; }
      const pathname = new URL(request.url).pathname;
      if (pathname !== "/mcp/magpie/memory") return { status: 404, headers: {}, body: "{}" };
      const body = JSON.parse(request.body || "{}");
      const name = body.params && body.params.name;
      const args = (body.params && body.params.arguments) || {};
      if (name === "memory_context") return toolText("Agent: kettu", { agent: "kettu", project: null, scopes: ["global"], server: { name: "magpie-memory", version: "v-test" } });
      if (name === "memory_search") {
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 10));
        const tags = cleanTags(args.tags);
        const words = String(args.query || "").toLowerCase().split(/\s+/).filter(Boolean);
        // Magpie's Words() keeps letters, digits and CJK; a query of only emoji or punctuation matches nothing.
        if (words.length && !/[\p{L}\p{N}]/u.test(String(args.query))) return toolText(`Nothing remembered matches "${args.query}". (looked in: everywhere)`);
        let hits = [...memories.values()].filter((m) => {
          if (m.status !== "active") return false;
          if (tags.some((t) => !m.tags.includes(t))) return false;
          if (args.kind && m.kind !== args.kind) return false;
          const hay = [m.text, m.why, ...m.tags, m.kind].join("\n").toLowerCase();
          return words.every((w) => hay.includes(w));
        });
        hits.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || String(b.updated).localeCompare(String(a.updated)));
        hits = hits.slice(0, limit);
        if (!hits.length) return toolText((String(args.query || "").trim() ? `Nothing remembered matches "${args.query}". ` : "Nothing is remembered here yet. ") + "(looked in: everywhere)");
        return toolText(hits.map(formatLine).join("\n") + "\n(looked in: everywhere)");
      }
      if (name === "memory_save") {
        const text = String(args.text || "").trim();
        if (!text && !args.id) return toolError("memory_save needs the text to remember");
        if ([...text].length > 2000) return toolError("a memory is one fact, up to 2000 characters");
        if (args.id) {
          const held = memories.get(String(args.id));
          if (!held) return toolError("no memory with that id");
          if (text) held.text = text;
          if (args.kind) held.kind = String(args.kind).toLowerCase();
          if (args.why) held.why = String(args.why);
          if (Array.isArray(args.tags)) held.tags = cleanTags(args.tags);
          held.updated = nextStamp();
          return toolText("Changed: " + formatLine(held));
        }
        const scope = args.scope || "global";
        const kind = args.kind || "fact";
        const tags = cleanTags(args.tags);
        const why = String(args.why || "").trim();
        // Magpie merges same normalized text in the same scope, adding tags; Pinned memories keep kind/why.
        const dup = [...memories.values()].find((m) => m.scope === scope && m.status !== "archived" && m.status !== "superseded" && normText(m.text) === normText(text));
        if (dup) {
          for (const tag of tags) if (!dup.tags.includes(tag)) dup.tags.push(tag);
          if (!dup.pinned) { dup.kind = kind; if (why) dup.why = why; }
          dup.updated = nextStamp();
          return toolText("Already remembered, merged: " + formatLine(dup));
        }
        created += 1;
        const fresh = { id: `m_new${created}`, kind, text, scope, why, tags, pinned: false, updated: nextStamp(), status: "active" };
        memories.set(fresh.id, fresh);
        return toolText("Remembered: " + formatLine(fresh) + "\nThis project keeps its own instructions in CLAUDE.md. A rule or fact belongs there.");
      }
      if (name === "memory_forget") {
        const held = memories.get(String(args.id));
        if (!held) return toolError("no memory with that id");
        held.status = "archived";
        held.updated = nextStamp();
        return toolText("Forgotten: [" + held.id + "] " + held.text.replace(/\n/g, "\n  "));
      }
      return toolError("unknown tool " + name);
    } }
  };
  const api = core.createPluginApi({ defaultOrigin: "http://192.0.2.10:3430", host: state.host });
  return { api, ...state };
}

/** @param {any} h */
function calls(h, tool) { return h.requests.map((r) => JSON.parse(r.body).params).filter((p) => p.name === tool); }

const SEED = [
  { id: "m_g1", kind: "preference", text: "额度页用绿色表示剩余\n第二行说明", why: "用户明确要求", tags: ["配色"], updated: "2026-12-20T09:55+08:00" },
  { id: "m_g2", kind: "fact", text: "第二条全局记忆", tags: ["tagx"], pinned: true, updated: "2026-12-19T08:10+08:00" },
  { id: "m_p1", kind: "rule", text: "项目 A 和 B 共用", tags: ["kettu-project-alpha", "kettu-project-beta", "shared"], updated: "2026-12-18T07:00+08:00" },
  { id: "m_p2", kind: "rule", text: "只属于 alpha", tags: ["kettu-project-alpha"], updated: "2026-12-17T07:00+08:00" },
  { id: "m_b1", kind: "fact", text: "Bot 1 的记忆", tags: ["kettu-bot-bot1"], updated: "2026-12-16T07:00+08:00" }
];
const ALPHA = { layer: "project", projectKey: "alpha", projectName: "Alpha" };

test("M-001 the manifest declares the Magpie memory backend with all three layers", () => {
  const decl = ext.memoryBackend;
  assert.equal(decl.id, "magpie");
  assert.deepEqual(decl.layers, ["global", "project", "bot"]);
  assert.deepEqual(decl.capabilities, { semanticSearch: false, write: true, update: true, delete: true, sessionContext: true });
  assert.ok(decl.title["zh-CN"] && decl.title.en);
});

test("M-002 layers map to reserved tags and global hides tagged memories", async () => {
  const h = makeMemoryHarness(SEED);
  const global = await h.api.memoryBackend.list({ layer: "global" }, { offset: 0, limit: 20 });
  assert.deepEqual(global.items.map((e) => e.id), ["m_g1", "m_g2"], "no-query list is newest-updated-first");
  const g1 = global.items.find((e) => e.id === "m_g1");
  assert.equal(g1.title, "额度页用绿色表示剩余");
  assert.equal(g1.description, "用户明确要求");
  assert.equal(g1.body, "额度页用绿色表示剩余\n第二行说明");
  assert.equal(g1.createdAt, Date.parse("2026-12-20T09:55+08:00"));
  assert.equal(g1.updatedAt, Date.parse("2026-12-20T09:55+08:00"));
  const g2 = global.items.find((e) => e.id === "m_g2");
  assert.equal(g2.description, "事实 · #tagx");

  const alpha = await h.api.memoryBackend.list(ALPHA, { offset: 0, limit: 20 });
  assert.deepEqual(alpha.items.map((e) => e.id), ["m_p1", "m_p2"]);
  const beta = await h.api.memoryBackend.list({ layer: "project", projectKey: "beta", projectName: "Beta" }, {});
  assert.deepEqual(beta.items.map((e) => e.id), ["m_p1"], "a memory with two project tags appears in both projects");
  const bot = await h.api.memoryBackend.list({ layer: "bot", botId: "bot1", botName: "Bot One" }, {});
  assert.deepEqual(bot.items.map((e) => e.id), ["m_b1"]);

  const searchCalls = calls(h, "memory_search").map((p) => p.arguments);
  assert.deepEqual(searchCalls.find((a) => a.tags && a.tags[0] === "kettu-project-alpha").tags, ["kettu-project-alpha"]);
  assert.deepEqual(searchCalls.find((a) => a.tags && a.tags[0] === "kettu-bot-bot1").tags, ["kettu-bot-bot1"]);
  assert.equal(searchCalls.some((a) => a.scope !== undefined), false, "scope is not relied on");
  assert.equal(h.requests.every((r) => r.headers["X-Magpie-Mcp-Client"] === "Kettu"), true, "requests name the Kettu client");
  assert.equal(h.requests.every((r) => r.headers.Authorization === "Bearer test-key"), true);
});

test("M-003 project keys become safe reserved tags and listing paginates", async () => {
  const h = makeMemoryHarness(SEED);
  const longKey = "我的项目 " + "x".repeat(80) + "/Path";
  await h.api.memoryBackend.list({ layer: "project", projectKey: longKey, projectName: "Long" }, {});
  const search = calls(h, "memory_search").map((p) => p.arguments).find((a) => a.tags);
  assert.equal(search.tags.length, 1);
  assert.match(search.tags[0], /^kettu-project-[a-z0-9._-]+-[0-9a-f]{8}$/);
  assert.ok(search.tags[0].length <= 40);
  const plain = makeMemoryHarness([]);
  await plain.api.memoryBackend.list({ layer: "project", projectKey: "My_Repo", projectName: "Repo" }, {});
  const plainTag = calls(plain, "memory_search").map((p) => p.arguments).find((a) => a.tags).tags[0];
  assert.equal(plainTag, "kettu-project-my_repo");

  const paged = makeMemoryHarness([
    { id: "m_1", text: "one", updated: "2026-12-20T10:03+08:00" },
    { id: "m_2", text: "two", updated: "2026-12-20T10:02+08:00" },
    { id: "m_3", text: "three", updated: "2026-12-20T10:01+08:00" }
  ]);
  const page1 = await paged.api.memoryBackend.list({ layer: "global" }, { offset: 0, limit: 2 });
  assert.deepEqual(page1.items.map((e) => e.id), ["m_1", "m_2"]);
  assert.equal(page1.hasMore, true);
  const page2 = await paged.api.memoryBackend.list({ layer: "global" }, { offset: 2, limit: 2 });
  assert.deepEqual(page2.items.map((e) => e.id), ["m_3"]);
  assert.equal(page2.hasMore, false);
  const filtered = await paged.api.memoryBackend.list({ layer: "global" }, { query: "two" });
  assert.deepEqual(filtered.items.map((e) => e.id), ["m_2"]);
});

test("M-004 get revalidates entries from Magpie and only in their layer", async () => {
  const h = makeMemoryHarness(SEED);
  const found = await h.api.memoryBackend.get({ layer: "global" }, "m_g1");
  assert.equal(found.id, "m_g1");
  assert.equal(found.body, "额度页用绿色表示剩余\n第二行说明");

  h.memories.get("m_g1").text = "在 Magpie 里改过\n新行";
  h.memories.get("m_g1").updated = "2026-12-20T11:00+08:00";
  const fresh = await h.api.memoryBackend.get({ layer: "global" }, "m_g1");
  assert.equal(fresh.body, "在 Magpie 里改过\n新行", "an edit in Magpie is visible on the next get");
  assert.equal(fresh.updatedAt, Date.parse("2026-12-20T11:00+08:00"));

  h.memories.get("m_g2").status = "archived";
  assert.equal(await h.api.memoryBackend.get({ layer: "global" }, "m_g2"), null, "a memory archived in Magpie is gone");

  assert.equal(await h.api.memoryBackend.get(ALPHA, "m_g1"), null, "a global memory is not in a project layer");
  assert.equal(await h.api.memoryBackend.get({ layer: "project", projectKey: "gamma", projectName: "Gamma" }, "m_p1"), null, "wrong project returns null");
  assert.equal(await h.api.memoryBackend.get(ALPHA, "m_p1") !== null, true);
  assert.equal(await h.api.memoryBackend.get({ layer: "project", projectKey: "beta", projectName: "Beta" }, "m_p1") !== null, true);
  assert.equal(await h.api.memoryBackend.get({ layer: "global" }, "missing-id"), null);
  assert.equal(await h.api.memoryBackend.get({ layer: "global" }, "bad id"), null);
});

test("M-005 create maps drafts to memory_save with layer tags and kind fact", async () => {
  const h = makeMemoryHarness([]);
  const created = await h.api.memoryBackend.create({ layer: "global" }, { title: "标题", description: "为什么", body: "正文内容" }, { agentId: null, sessionId: null });
  assert.equal(created.ok, true);
  assert.equal(created.entry.id, "m_new1");
  assert.equal(created.entry.title, "正文内容");
  assert.equal(created.entry.description, "为什么");
  const saves = calls(h, "memory_save");
  assert.deepEqual(saves[0].arguments, { text: "正文内容", kind: "fact", scope: "global", why: "为什么", tags: ["kettu"] },
    "global memories get a visible Kettu source tag without a reserved layer tag");

  const project = await h.api.memoryBackend.create({ layer: "project", projectKey: "repo-1", projectName: "Repo" }, { title: "只有标题", description: "", body: "" }, {});
  assert.equal(project.ok, true);
  const projectArgs = calls(h, "memory_save")[1].arguments;
  assert.equal(projectArgs.text, "只有标题");
  assert.deepEqual(projectArgs.tags, ["kettu", "kettu-project-repo-1"]);
  assert.equal("why" in projectArgs, false);

  const bot = await h.api.memoryBackend.create({ layer: "bot", botId: "b9", botName: "Bot" }, { title: "x", description: "d", body: "b" }, {});
  assert.equal(bot.ok, true);
  assert.deepEqual(calls(h, "memory_save")[2].arguments.tags, ["kettu", "kettu-bot-b9"]);

  const before = h.requests.length;
  const tooLong = await h.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "", body: "字".repeat(2001) }, {});
  assert.deepEqual({ ok: tooLong.ok, code: tooLong.code }, { ok: false, code: "invalid_params" });
  assert.equal(h.requests.length, before, "an over-long draft is refused before any request");
  const noTitle = await h.api.memoryBackend.create({ layer: "global" }, { title: " ", description: "", body: "b" }, {});
  assert.equal(noTitle.code, "invalid_params");
  const badScope = await h.api.memoryBackend.create({ layer: "nope" }, { title: "t", description: "", body: "b" }, {});
  assert.equal(badScope.code, "invalid_params");
});

test("M-006 update edits text and why, adds the Kettu source tag, keeps tags, and respects layers", async () => {
  const h = makeMemoryHarness(SEED);
  await h.api.memoryBackend.list(ALPHA, {});
  const updated = await h.api.memoryBackend.update(ALPHA, "m_p1", { title: "新标题", description: "新原因", body: "新正文" }, {});
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(updated.entry.body, "新正文");
  assert.equal(updated.entry.description, "新原因");
  const save = calls(h, "memory_save")[0];
  assert.deepEqual(save.arguments, {
    id: "m_p1", text: "新正文", why: "新原因",
    tags: ["kettu-project-alpha", "kettu-project-beta", "shared", "kettu"]
  });
  assert.equal(h.memories.get("m_p1").tags.includes("kettu-project-beta"), true, "other project tags survive source-tag backfill");
  assert.equal(h.memories.get("m_p1").tags.includes("kettu"), true);

  const globalUpdate = await h.api.memoryBackend.update({ layer: "global" }, "m_g1", { title: "改", description: "", body: "改过的正文" }, {});
  assert.equal(globalUpdate.ok, true);
  const lastSave = calls(h, "memory_save").at(-1);
  assert.equal("why" in lastSave.arguments, false, "an empty description sends no why");
  assert.deepEqual(lastSave.arguments.tags, ["配色", "kettu"], "an existing global memory gets the Kettu tag without losing user tags");
  assert.equal(globalUpdate.entry.description, "用户明确要求", "Magpie keeps the existing why");
  assert.equal(globalUpdate.entry.title, "改过的正文");

  const savesBefore = calls(h, "memory_save").length;
  const wrongLayer = await h.api.memoryBackend.update({ layer: "global" }, "m_p1", { title: "x", description: "", body: "x" }, {});
  assert.deepEqual({ ok: wrongLayer.ok, code: wrongLayer.code }, { ok: false, code: "not_found" });
  assert.equal(calls(h, "memory_save").length, savesBefore, "a memory in another layer is not written");
  const missing = await h.api.memoryBackend.update({ layer: "global" }, "m_missing", { title: "x", description: "", body: "x" }, {});
  assert.equal(missing.code, "not_found");

  // A cached id that Magpie archived or removed elsewhere is no longer editable.
  await h.api.memoryBackend.list(ALPHA, {});
  h.memories.get("m_p2").status = "archived";
  const archived = await h.api.memoryBackend.update(ALPHA, "m_p2", { title: "x", description: "", body: "x" }, {});
  assert.deepEqual({ ok: archived.ok, code: archived.code }, { ok: false, code: "not_found" });
  h.memories.delete("m_p1");
  const removed = await h.api.memoryBackend.update(ALPHA, "m_p1", { title: "x", description: "", body: "x" }, {});
  assert.deepEqual({ ok: removed.ok, code: removed.code }, { ok: false, code: "not_found" });
});

test("M-007 delete forgets a memory and reports deleted", async () => {
  const h = makeMemoryHarness(SEED);
  await h.api.memoryBackend.list(ALPHA, {});
  const removed = await h.api.memoryBackend.delete(ALPHA, "m_p2");
  assert.deepEqual(removed, { ok: true, deleted: true });
  assert.equal(h.memories.get("m_p2").status, "archived", "Magpie forget archives");
  const forget = calls(h, "memory_forget")[0];
  assert.deepEqual(forget.arguments, { id: "m_p2" });
  const alphaAfter = await h.api.memoryBackend.list(ALPHA, {});
  assert.deepEqual(alphaAfter.items.map((e) => e.id), ["m_p1"], "archived memories leave searches");
  const again = await h.api.memoryBackend.delete(ALPHA, "m_p2");
  assert.deepEqual(again, { ok: true, deleted: false }, "forgetting an archived memory again reports deleted false");
  assert.equal(calls(h, "memory_forget").length, 1, "Magpie is not asked to forget it twice");
  const wrongLayer = await h.api.memoryBackend.delete({ layer: "global" }, "m_p1");
  assert.deepEqual(wrongLayer, { ok: true, deleted: false });
  assert.equal(h.memories.get("m_p1").status, "active");
  h.memories.delete("m_p1");
  const alreadyGone = await h.api.memoryBackend.delete(ALPHA, "m_p1");
  assert.deepEqual(alreadyGone, { ok: true, deleted: false }, "a cached id already gone in Magpie reports deleted false");
});

test("M-008 status and session context are bounded and never break a session", async () => {
  const h = makeMemoryHarness(SEED);
  const status = await h.api.memoryBackend.getStatus();
  assert.equal(status.healthy, true);
  assert.match(status.summary, /Magpie Memory/);
  assert.match(status.summary, /v-test/);
  const context = await h.api.memoryBackend.getSessionContext({ layer: "global" }, { maxBytes: 4000 });
  assert.equal(context.kind, "entries");
  assert.deepEqual(context.entries.map((e) => e.id), ["m_g1", "m_g2"], "session context is newest-updated-first");
  assert.equal(context.entries.every((e) => typeof e.updatedAt === "number"), true);
  assert.equal(context.total, 2);
  const alpha = await h.api.memoryBackend.getSessionContext(ALPHA, { maxBytes: 4000 });
  assert.deepEqual(alpha.entries.map((e) => e.id), ["m_p1", "m_p2"]);
  assert.equal(alpha.total, 2);
  const tiny = await h.api.memoryBackend.getSessionContext({ layer: "global" }, { maxBytes: 70 });
  assert.equal(tiny.entries.length, 1, "maxBytes stops after the first entry");
  assert.equal(tiny.entries[0].id, "m_g1");
  assert.equal(tiny.total, 2, "total keeps the omitted entries visible to Kettu");

  const many = makeMemoryHarness(Array.from({ length: 25 }, (_, i) => ({ id: `m_c${String(i).padStart(2, "0")}`, text: `记忆 ${i}`, updated: `2026-12-20T10:${String(i).padStart(2, "0")}+08:00` })));
  const capped = await many.api.memoryBackend.getSessionContext({ layer: "global" }, { maxBytes: 0 });
  assert.equal(capped.entries.length, 20, "at most 20 lines enter the context");
  assert.equal(capped.total, 25, "total reports every entry found before the cap");

  const offline = makeMemoryHarness(SEED, { fail: () => { throw new Error("timeout"); } });
  const empty = await offline.api.memoryBackend.getSessionContext({ layer: "global" }, { maxBytes: 4000 });
  assert.deepEqual(empty, { kind: "entries", entries: [], total: 0 }, "a failing search fails open");
  const badStatus = await offline.api.memoryBackend.getStatus();
  assert.equal(badStatus.healthy, false);
  assert.ok(badStatus.summary.length > 0 && badStatus.summary.length <= 500);
});

test("M-009 failures map to Kettu memory error codes", async () => {
  const auth = makeMemoryHarness(SEED, { fail: () => ({ status: 401, headers: {}, body: "{}" }) });
  const unauthorized = await auth.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "", body: "b" }, {});
  assert.deepEqual({ ok: unauthorized.ok, code: unauthorized.code }, { ok: false, code: "auth_failed" });
  const limited = makeMemoryHarness(SEED, { fail: () => ({ status: 429, headers: {}, body: "{}" }) });
  const rate = await limited.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "", body: "b" }, {});
  assert.equal(rate.code, "rate_limited");
  const timeout = makeMemoryHarness(SEED, { fail: () => { throw new Error("timeout"); } });
  const slow = await timeout.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "", body: "b" }, {});
  assert.equal(slow.code, "timeout");
  const toolError = makeMemoryHarness(SEED, { fail: () => ({ status: 200, headers: {}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "a memory is one fact, up to 2000 characters" }], isError: true } }) }) });
  const refused = await toolError.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "", body: "b" }, {});
  assert.equal(refused.ok, false);
  assert.match(refused.message, /2000 characters/);
  const listFailure = makeMemoryHarness(SEED, { fail: () => ({ status: 500, headers: {}, body: "{}" }) });
  await assert.rejects(() => listFailure.api.memoryBackend.list({ layer: "global" }, {}));
});

test("M-010 cross-layer duplicate text is refused instead of merging into the wrong layer", async () => {
  const h = makeMemoryHarness([
    { id: "m_glob", text: "共享的一句话。", tags: ["topic"] },
    { id: "m_proj", text: "项目里的话", tags: ["kettu-project-alpha"] }
  ]);
  const saves = () => calls(h, "memory_save").length;
  const toProject = await h.api.memoryBackend.create(ALPHA, { title: "t", description: "", body: "共享的一句话" }, {});
  assert.deepEqual({ ok: toProject.ok, code: toProject.code }, { ok: false, code: "duplicate" });
  assert.equal(saves(), 0, "the global memory is not written to");
  assert.deepEqual(h.memories.get("m_glob").tags, ["topic"], "no project tag leaks onto the global memory");
  const toGlobal = await h.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "", body: "项目里的话" }, {});
  assert.deepEqual({ ok: toGlobal.ok, code: toGlobal.code }, { ok: false, code: "duplicate" });
  assert.equal(saves(), 0);
  assert.deepEqual(h.memories.get("m_proj").tags, ["kettu-project-alpha"]);

  const emoji = makeMemoryHarness([{ id: "m_emoji", text: "👍👍", tags: [] }]);
  const noWords = await emoji.api.memoryBackend.create(ALPHA, { title: "t", description: "", body: "👍👍" }, {});
  assert.deepEqual({ ok: noWords.ok, code: noWords.code }, { ok: false, code: "duplicate" }, "a wordless text is checked by listing when search finds nothing");
  assert.equal(calls(emoji, "memory_save").length, 0);
  assert.deepEqual(emoji.memories.get("m_emoji").tags, []);

  for (const pinned of [49, 50]) {
    const full = makeMemoryHarness([
      { id: "m_old", text: "👍👍", tags: ["original"] },
      ...Array.from({ length: pinned }, (_, i) => ({ id: `m_pin${i}`, text: `pin ${i}`, pinned: true }))
    ]);
    const result = await full.api.memoryBackend.create(ALPHA, { title: "👍👍" });
    assert.equal(result.ok, false);
    assert.equal(result.code, pinned === 49 ? "duplicate" : "invalid_response");
    assert.equal(calls(full, "memory_save").length, 0);
    assert.deepEqual(full.memories.get("m_old").tags, ["original"]);
    assert.equal((await full.api.memoryBackend.create(ALPHA, { title: "普通新记忆" })).ok, true);
  }

  const same = await h.api.memoryBackend.create(ALPHA, { title: "t", description: "新原因", body: "项目里的话" }, {});
  assert.equal(same.ok, true, "the same text inside the same layer merges");
  assert.equal(same.entry.id, "m_proj");
  assert.equal(same.entry.description, "新原因");
  assert.equal(saves(), 1);
});

test("M-010 keyword saturation needs a conclusive fallback, not a blanket size ban", async () => {
  for (const pinned of [49, 50]) {
    const h = makeMemoryHarness([
      { id: "m_old", text: "release", tags: ["original"] },
      ...Array.from({ length: pinned }, (_, i) => ({ id: `m_pin${i}`, text: `release ${i}`, pinned: true }))
    ]);
    const create = title => h.api.memoryBackend.create(ALPHA, { title });
    assert.equal((await create("release")).code, pinned === 49 ? "duplicate" : "invalid_response");
    assert.equal(calls(h, "memory_save").length, 0);
    assert.deepEqual(h.memories.get("m_old").tags, ["original"]);
    const created = await create("unrelated");
    assert.ok(created.ok);
    assert.equal((await create("unrelated")).entry.id, created.entry.id);
    assert.equal((await h.api.memoryBackend.create({ layer: "global" }, { title: "release 0" })).entry.id, "m_pin0");
  }
});

test("M-010 literal reason suffixes are checked before any cross-layer write", async () => {
  for (const [body, description] of [["ship (why: ready)", ""], ["one\nship (why: ready)", "actual reason"], ["ship", "ready"]]) {
    const h = makeMemoryHarness();
    const draft = { title: "t", body, description };
    const first = await h.api.memoryBackend.create({ layer: "global" }, draft);
    assert.ok(first.ok);
    assert.equal((await h.api.memoryBackend.create(ALPHA, draft)).code, "duplicate");
    assert.equal(calls(h, "memory_save").length, 1);
    assert.deepEqual(h.memories.get(first.entry.id).tags, ["kettu"]);
    assert.equal((await h.api.memoryBackend.create({ layer: "global" }, draft)).entry.id, first.entry.id);
  }
});

test("M-011 Magpie line parsing keeps why markers and stored leading-# tags", async () => {
  const h = makeMemoryHarness([
    { id: "m_w", text: "B", why: "a (why: b", tags: ["#todo", "topic"] },
    { id: "m_m", text: "第一行 (why: 文字里的)\n第二行", why: "真正原因", tags: ["k"] }
  ]);
  const list = await h.api.memoryBackend.list({ layer: "global" }, { offset: 0, limit: 10 });
  const w = list.items.find((e) => e.id === "m_w");
  assert.equal(w.title, "B");
  assert.equal(w.description, "a (why: b", "a why containing the marker is read whole");
  const m = list.items.find((e) => e.id === "m_m");
  assert.equal(m.body, "第一行 (why: 文字里的)\n第二行");
  assert.equal(m.description, "真正原因");
  const tagOnly = await h.api.memoryBackend.get({ layer: "global" }, "m_w");
  assert.equal(tagOnly.description, "a (why: b");

  const plain = makeMemoryHarness([{ id: "m_t", text: "带井号的标签", tags: ["#todo", "topic"] }]);
  const tagged = await plain.api.memoryBackend.list({ layer: "global" }, { offset: 0, limit: 10 });
  assert.equal(tagged.items[0].description, "事实 · ##todo #topic", "a stored tag's own leading # survives parsing");

  const literal = await h.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "", body: "Do X (why: note)" }, {});
  assert.equal(literal.ok, true);
  assert.equal(literal.entry.title, "Do X (why: note)", "the write confirmation keeps the text sent");
  assert.equal(literal.entry.description, "事实 · #kettu", "the Kettu source tag is used in the fallback description");
  const why = await h.api.memoryBackend.create({ layer: "global" }, { title: "t", description: "outer (why: inner", body: "Why memory" }, {});
  assert.equal(why.ok, true);
  assert.equal(why.entry.description, "outer (why: inner");
});

test("M-012 get resolves a cached id past the layer's first 50 by searching its text", async () => {
  const seed = Array.from({ length: 55 }, (_, i) => ({ id: `m_x${String(i).padStart(2, "0")}`, text: i === 0 ? "needle target" : `filler ${i}`, updated: `2026-12-20T10:${String(i).padStart(2, "0")}+08:00` }));
  const h = makeMemoryHarness(seed);
  const queried = await h.api.memoryBackend.list({ layer: "global" }, { query: "needle" });
  assert.deepEqual(queried.items.map((e) => e.id), ["m_x00"]);
  const found = await h.api.memoryBackend.get({ layer: "global" }, "m_x00");
  assert.equal(found.id, "m_x00");
  assert.equal(found.title, "needle target");
});

test("M-013 oversized search pages retry with fewer lines under the 256 KiB cap", async () => {
  const big = "字".repeat(2000);
  const seed = Array.from({ length: 50 }, (_, i) => ({ id: `m_big${String(i).padStart(2, "0")}`, text: big, updated: `2026-12-20T10:${String(i).padStart(2, "0")}+08:00` }));
  const h = makeMemoryHarness(seed);
  const page = await h.api.memoryBackend.list({ layer: "global" }, { offset: 0, limit: 50 });
  assert.equal(page.items.length, 25, "50 lines overflow the response cap, the 25-line retry fits");
  assert.deepEqual(calls(h, "memory_search").map((p) => p.arguments.limit), [50, 25]);
  const context = await h.api.memoryBackend.getSessionContext({ layer: "global" }, { maxBytes: 0 });
  assert.equal(context.kind, "entries");
  assert.equal(context.entries.length, 20);
  assert.equal(context.total, 25);
});

test("Only oversized host responses shrink memory searches, down to one row at most", async () => {
  for (const size of [43, 44]) {
    const h = makeMemoryHarness(Array.from({ length: size }, (_, i) => ({ id: `m_${i}`, text: "字".repeat(2000) })));
    const request = h.host.network.request;
    h.host.network.request = async req => {
      const response = await request(req);
      if (Buffer.byteLength(response.body) > 256 * 1024) throw new Error("The response exceeds 256 KB; read it in parts with network.open");
      return response;
    };
    Object.assign(h.host, core.createGatewayAdapters(h.api));
    const page = await h.api.panelData({ module: "memory" });
    assert.equal(page.entries.length, size === 43 ? 43 : 25);
    assert.equal(!!page.partial, size === 44);
    assert.deepEqual(calls(h, "memory_search").map(p => p.arguments.limit), size === 43 ? [50] : [50, 25]);
    const json = await h.api.exportPayload("memory", { format: "json" });
    assert.equal(json.partial, size === 44);
    if (size === 43) assert.equal(json.code, "EXPORT_TOO_LARGE", "the complete page exceeds the independent 200000-byte file limit");
    else assert.equal(JSON.parse(json.text).entries.length, 25);
  }
  const large = makeMemoryHarness([], { fail() { throw new Error("Response body too large"); } });
  assert.equal((await large.api.memorySearch({ limit: 50 })).code, "RESPONSE_INVALID");
  assert.deepEqual(calls(large, "memory_search").map(p => p.arguments.limit), [50, 25, 12, 6, 3, 1]);
  for (const message of ["offline", "timeout", "The arguments are too large", "Request body too large", "Response time exceeds limit"]) {
    const h = makeMemoryHarness([], { fail() { throw new Error(message); } });
    assert.equal((await h.api.memorySearch({ limit: 50 })).code, "GATEWAY_UNAVAILABLE");
    assert.equal(calls(h, "memory_search").length, 1);
  }
  const invalid = makeMemoryHarness([], { fail: () => ({ status: 200, headers: {}, body: null }) });
  assert.equal((await invalid.api.memorySearch({ limit: 50 })).code, "RESPONSE_INVALID");
  assert.equal(calls(invalid, "memory_search").length, 1);
});

test("Cold memory lookup preserves partial after the 256 KiB retry and layer filter", async () => {
  const scope = { layer: "global" };
  for (const size of [43, 44]) {
    const seed = Array.from({ length: size }, (_, i) => ({
      id: `m_${i + 1}`, text: `row${i + 1}\n` + "字".repeat(1994),
      tags: i === 0 ? ["kettu-project-alpha"] : [],
      updated: `2026-12-20T10:${String(59 - i).padStart(2, "0")}+08:00`
    }));
    const h = makeMemoryHarness(seed);
    const backend = h.api.memoryBackend;
    if (size === 43) {
      assert.equal((await backend.get(scope, "m_31")).id, "m_31");
      assert.deepEqual(calls(h, "memory_search").map(p => p.arguments.limit), [50]);
      assert.equal(await backend.get(scope, "m_missing"), null);
      assert.equal((await backend.update(scope, "m_missing", { title: "edit" })).code, "not_found");
      assert.deepEqual(await backend.delete(scope, "m_missing"), { ok: true, deleted: false });
    } else {
      await assert.rejects(backend.get(scope, "m_31"), /incomplete/i);
      assert.deepEqual(calls(h, "memory_search").map(p => p.arguments.limit), [50, 25]);
      await assert.rejects(backend.update(scope, "m_31", { title: "edit" }), /incomplete/i);
      await assert.rejects(backend.delete(scope, "m_31"), /incomplete/i);
      assert.equal((await backend.get(scope, "m_2")).id, "m_2", "an exact hit on the partial page is usable");
      assert.equal((await backend.list(scope, { query: "row31" })).items[0].id, "m_31");
      assert.equal((await backend.get(scope, "m_31")).id, "m_31", "a cached first line enables a reliable retry");
    }
    assert.equal(calls(h, "memory_save").length, 0);
    assert.equal(calls(h, "memory_forget").length, 0);
    assert.equal(h.memories.get("m_31").text, seed[30].text);
    assert.equal(h.memories.get("m_31").status, "active");
  }
});

test("M01 each required duplicate read must succeed before any save", async () => {
  for (const step of [1, 2, 3]) {
    let reads = 0;
    const h = makeMemoryHarness([], { fail: req => JSON.parse(req.body).params.name === "memory_search" && ++reads === step ? { status: 429, headers: {}, body: "{}" } : null });
    const result = await h.api.memoryBackend.create(ALPHA, { title: "test", body: "😀" });
    assert.equal(result.code, "rate_limited");
    assert.equal(calls(h, "memory_save").length, 0);
  }
});

test("M04 normalized concurrent creates cannot move the first record across layers", async () => {
  const h = makeMemoryHarness();
  const create = (layer, body) => h.api.memoryBackend.create(layer, { title: "test", body });
  const [one, two] = await Promise.all([create({ layer: "global" }, "Same    Text!"), create(ALPHA, "same text。")]);
  assert.ok(one.ok);
  assert.equal(two.code, "duplicate");
  assert.equal(calls(h, "memory_save").length, 1);
  assert.deepEqual(h.memories.get(one.entry.id).tags, ["kettu"]);
});

test("A cached ID missing from a full first-line search is inconclusive, not deleted", async () => {
  const h = makeMemoryHarness([{ id: "m_old", text: "Project handbook\nneedle" },
    ...Array.from({ length: 50 }, (_, i) => ({ id: `m_pin${i}`, text: `Project handbook\n${i}`, pinned: true }))]);
  const scope = { layer: "global" }, backend = h.api.memoryBackend;
  assert.equal((await backend.list(scope, { query: "needle" })).items[0].id, "m_old");
  await assert.rejects(backend.get(scope, "m_old"), /incomplete/i);
  await assert.rejects(backend.delete(scope, "m_old"), /incomplete/i);
  assert.equal(calls(h, "memory_forget").length, 0);
  assert.equal(h.memories.get("m_old").status, "active");
  for (let i = 19; i < 50; i++) h.memories.get(`m_pin${i}`).text = `other ${i}`;
  assert.equal((await backend.get(scope, "m_old")).id, "m_old", "ID on a full 20-row search page still resolves");
  h.memories.delete("m_old");
  await assert.rejects(backend.get(scope, "m_old"), /incomplete/i, "a complete keyword miss cannot prove absence from a full layer");
  h.memories.delete("m_pin49"); // 49 remaining entries: now the layer read is complete.
  assert.equal(await backend.get(scope, "m_old"), null);
  assert.deepEqual(await backend.delete(scope, "m_old"), { ok: true, deleted: false });
});

test("An external rename cannot turn a partial layer lookup into a confirmed miss", async () => {
  for (const pinned of [49, 50]) {
    const h = makeMemoryHarness([{ id: "m_live", text: "former title" },
      ...Array.from({ length: pinned }, (_, i) => ({ id: `m_pin${i}`, text: `pin ${i}`, pinned: true }))]);
    const scope = { layer: "global" }, backend = h.api.memoryBackend;
    assert.equal((await backend.list(scope, { query: "former" })).items[0].id, "m_live");
    h.memories.get("m_live").text = "renamed record";
    if (pinned === 49) assert.equal((await backend.get(scope, "m_live")).title, "renamed record");
    else {
      await assert.rejects(backend.get(scope, "m_live"), /incomplete/i);
      await assert.rejects(backend.update(scope, "m_live", { title: "edit" }), /incomplete/i);
      await assert.rejects(backend.delete(scope, "m_live"), /incomplete/i);
      assert.equal(calls(h, "memory_search").at(-1).arguments.query, "former title");
      assert.equal((await backend.list(scope, { query: "renamed" })).items[0].id, "m_live");
      assert.equal((await backend.get(scope, "m_live")).id, "m_live");
    }
    assert.equal(calls(h, "memory_save").length, 0);
    assert.equal(calls(h, "memory_forget").length, 0);
    assert.equal(h.memories.get("m_live").status, "active");
  }
});

test("M05 a failed lookup beyond the first page never becomes not_found", async () => {
  let fail = false;
  const h = makeMemoryHarness([{ id: "m_old", text: "old" }], { fail: req => fail && JSON.parse(req.body).params.arguments.query ? { status: 503, headers: {}, body: "{}" } : null });
  const scope = { layer: "global" };
  await h.api.memoryBackend.list(scope);
  h.memories.clear();
  fail = true;
  await assert.rejects(h.api.memoryBackend.get(scope, "m_old"));
  await assert.rejects(h.api.memoryBackend.delete(scope, "m_old"));
  assert.equal(calls(h, "memory_forget").length, 0);
});

test("Memory exports keep ordinary tags and reasons beyond panel display limits", async () => {
  const tags = Array.from({ length: 13 }, (_, i) => `tag-${i + 1}`);
  const why = "x".repeat(500) + "终";
  const h = makeMemoryHarness([{ id: "m_meta", text: "handbook", why, tags: ["kettu", "kettu-project-alpha", ...tags] }]);
  Object.assign(h.host, core.createGatewayAdapters(h.api));
  const { entry } = await h.api.panelData({ module: "memory", id: "m_meta" });
  assert.equal(entry.tags.length, 12);
  assert.equal(entry.why.length, 500);
  const json = await h.api.exportPayload("memory", { format: "json" });
  const report = JSON.parse(json.text);
  assert.equal(json.partial, false);
  assert.equal(report.partial, false);
  assert.equal(report.entries[0].source, true);
  assert.deepEqual(report.entries[0].tags, tags);
  assert.equal(report.entries[0].why, why);
  const md = await h.api.exportPayload("memory");
  assert.equal(md.text.split("\n").find(s => s.startsWith("- 标签：")), "- 标签：" + tags.join(" "));
  assert.ok(md.text.includes("原因：" + why));
});

test("M06 panel, query and both export formats label reduced memory pages", async () => {
  const h = makeMemoryHarness(Array.from({ length: 50 }, (_, i) => ({ id: `m_big${i}`, text: "字".repeat(2000) })));
  Object.assign(h.host, core.createGatewayAdapters(h.api));
  const data = await h.api.panelData({ module: "memory", query: "字" });
  assert.equal(data.entries.length, 25);
  assert.equal(data.partial, true);
  assert.equal((await h.api.queryMemory({ query: "字", limit: 50 })).partial, true);
  assert.match((await h.api.exportPayload("memory")).text, /仅导出部分/);
  const json = await h.api.exportPayload("memory", { format: "json" });
  assert.equal(json.partial, true);
  assert.equal(JSON.parse(json.text).partial, true);
  await h.api.viewAction("dashboard-list", "module-memory");
  assert.match((await h.api.viewData("dashboard-list")).scope.join(" "), /部分/);
});


test("M-014 only the current host session identifies plugin requests on the wire", async t => {
  const http = require("node:http");
  const h = makeMemoryHarness();
  const other = [];
  const agents = new Map([["one", "codex~private-slot"], ["two", "claude-code"], ["three", "hermes"], ["four", "opencode"]]);
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url !== "/mcp/magpie/memory") {
      other.push({ url: req.url, headers: req.headers, body });
      const payload = req.url === "/v1/models" ? { data: [{ id: "synthetic" }] }
        : req.url === "/v1/chat/completions" ? { choices: [{ message: { content: "ok" } }] }
        : req.url === "/mcp/magpie/hub" ? { jsonrpc: "2.0", id: JSON.parse(body).id, result: { tools: [{ name: "sample__read" }], content: [{ type: "text", text: "ok" }] } }
        : req.url.endsWith("/skills") ? { skills: [{ name: "example" }] } : { data: [] };
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(payload));
    }
    const reply = await h.host.network.request({ url: origin + req.url, headers: req.headers, body });
    res.writeHead(reply.status, reply.headers).end(reply.body);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  t.after(() => server.close());
  const handlers = new Map();
  const host = {
    on(name, fn) { handlers.set(name, fn); },
    async call(name, arg, options) {
      if (name === "settings.get") return origin;
      if (name === "settings.secret") return "test-key";
      if (name === "storage.get" && arg === "commands") return { at: new Date().toISOString() };
      if (name === "sessions.get") {
        if (arg === "hidden") throw new Error("unavailable");
        return { id: arg === "mismatch" ? "different" : arg, agent: agents.get(arg) || "unknown", model: "codex" };
      }
      if (name === "network.fetch" || name === "network.open") {
        assert.equal(new URL(arg).origin, origin);
        assert.equal(options.redirect, "manual");
        const response = await fetch(arg, { method: options.method, headers: options.headers, body: options.body, redirect: "error" });
        return { status: response.status, headers: {}, body: await response.text() };
      }
      return null;
    }
  };
  withStreams(host);
  const exported = {};
  require("node:vm").runInNewContext(fs.readFileSync(require.resolve("../sh.kettu/main.js"), "utf8"), {
    kettu: host, exports: exported, module: { exports: exported }, setTimeout, clearTimeout
  });
  const headers = { Authorization: "Bearer untrusted", Cookie: "untrusted", "X-Magpie-Mcp-Client": "untrusted" };
  const source = { agentId: "codex~private-slot", sessionId: "private-session", headers };
  const scope = { layer: "global" };
  const draft = { title: "synthetic", body: "first" };
  function check(client, tools) {
    const batch = h.requests.splice(0);
    assert.deepEqual(batch.map(r => JSON.parse(r.body).params.name), tools);
    for (const request of batch) {
      assert.equal(request.headers["x-magpie-mcp-client"], client);
      if (client !== "Kettu") assert.equal(request.headers["user-agent"], client);
      assert.equal(request.headers.authorization, "Bearer test-key");
      assert.doesNotMatch(JSON.stringify(request), /private-slot|private-session|untrusted/);
    }
  }
  const created = await handlers.get("memory.create")({ scope, source, draft });
  assert.equal(created.ok, true);
  check("codex", ["memory_search", "memory_search", "memory_save"]);
  const edit = { scope, draft: { ...draft, body: "edited" }, id: created.entry.id };
  for (const agentId of ["codex", "claude", "claude-code~private-slot", "hermes", "opencode", "codex-other", "codex~", "codex\r\ninvalid", "other~codex", null]) {
    assert.equal((await handlers.get("memory.update")({ ...edit, source: { agentId, headers } })).ok, true);
    check(["codex", "claude", "claude-code~private-slot", "hermes", "opencode"].includes(agentId) ? agentId.split("~")[0] : "Kettu", ["memory_search", "memory_save"]);
  }
  assert.equal((await handlers.get("memory.update")({ ...edit, source: { agentId: null, sessionId: "two" } })).ok, true);
  check("claude-code", ["memory_search", "memory_save"]);
  agents.set("mismatch", "codex");
  const clients = { one: "codex", two: "claude-code", three: "hermes", four: "opencode" };
  const sessions = [...Object.keys(clients), "mismatch", "hidden", "unknown", null];
  await Promise.all(sessions.map(session => exported.query_memory({
    query: session || "none", source, headers, client: "codex", session: "one"
  }, { session })));
  assert.equal(h.requests.length, sessions.length);
  for (const request of h.requests) {
    const query = JSON.parse(request.body).params.arguments.query;
    assert.equal(request.headers["x-magpie-mcp-client"], clients[query] || "Kettu");
    assert.equal(request.headers.authorization, "Bearer test-key");
    assert.doesNotMatch(JSON.stringify(request), /private-slot|private-session|untrusted/);
  }
  h.requests.length = 0;
  await handlers.get("memory.getStatus")();
  check("Kettu", ["memory_context"]);
  const fake = { headers, client: "codex", agent: "codex", source, session: "one" };
  for (const session of sessions) {
    const context = { session };
    const product = clients[session];
    if (product) {
      const beforeList = await exported.invoke_model({ ...fake, modelId: "synthetic", prompt: "sample" }, context);
      assert.equal(beforeList.code, "MODEL_NOT_ALLOWED", "a different client's model list cannot authorize this call");
    }
    const found = await exported.list_models({ ...fake, query: "SYNTH", limit: 1 }, context);
    assert.equal(found.models[0].id, "synthetic");
    assert.equal(found.total, 1);
    assert.equal(found.nextOffset, null);
    assert.equal((await exported.invoke_model({ ...fake, modelId: "synthetic", prompt: "sample" }, context)).text, "ok");
    assert.equal((await exported.call_mcp({ ...fake, server: "sample", tool: "read" }, context)).ok, true);
    assert.equal((await exported.list_mcp_tools({ ...fake, server: "sample" }, context)).tools.length, 1);
    assert.equal((await exported.read_skill({ ...fake, name: "example" }, context)).content, "ok");
    assert.equal((await exported.list_resources(fake, context)).resources.length, 2);
    await exported.list_quotas(fake, context);
    await exported.get_usage(fake, context);
    const batch = other.splice(0);
    assert.ok(batch.some(r => r.url === "/v1/chat/completions"));
    assert.ok(batch.some(r => r.url === "/mcp/magpie/hub"));
    for (const row of batch) {
      if (product) assert.equal(row.headers["user-agent"], product, row.url);
      else assert.ok(!Object.values(clients).includes(row.headers["user-agent"]));
      assert.equal(row.headers["x-magpie-mcp-client"], undefined);
      assert.equal(row.headers.authorization, "Bearer test-key");
      assert.doesNotMatch(JSON.stringify(row), /private-slot|private-session|untrusted/);
    }
  }
  await handlers.get("session.beforeSend")({ sessionId: "three", session: { id: "three", agent: "hermes" }, text: "Magpie example" });
  assert.deepEqual(other.splice(0).map(r => r.headers["user-agent"]), ["hermes", "hermes"]);
  await handlers.get("session.beforeSend")({ sessionId: "two", text: "Magpie example" });
  assert.deepEqual(other.map(r => r.headers["user-agent"]), ["claude-code", "claude-code"]);
});
