// Tests for model-provider injection, slash-command mapping and the gateway MCP tools.
const assert = require("node:assert/strict");
const { withStreams } = require("./support/streams.js");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const core = require("../sh.kettu/main.js");
const { createPluginApi, createGatewayAdapters, providerRegistration, providerModelsFromGateway, injectState, injectIntervalText, injectIntervalMinutes, buildCommandPlan, skillCommandText, mcpCommandText, injectProviderBase, validateView, validateActionResult } = core;

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugin.json"), "utf8"));
const ext = manifest.extensions["sh.kettu"];
const ORIGIN = "http://192.0.2.10:3430";

const MODELS = {
  data: [
    { id: "group/china", display_name: "国产开发", owned_by: "workbuddy", context_window: 1048576, max_output_tokens: 128000, reasoning: true },
    { id: "ar/gemini-4-neon", owned_by: "ar", context_length: 200000, max_input_tokens: 180000, max_output_tokens: 32768 },
    { id: "text-embedding-3-small", owned_by: "openai" },
    { id: "has space", owned_by: "bad" },
    { id: "group/china", owned_by: "dup" }
  ]
};
const HUB_TOOLS = {
  jsonrpc: "2.0", id: 1, result: { tools: [
    { name: "github__get_me", description: "Who am I" },
    { name: "github__list_issues", description: "List issues" },
    { name: "magpie-memory__memory_search", description: "Search memory" },
    { name: "run_code", description: "Magpie's own tool" }
  ] }
};

/** A host with the gateway reads the injection and command mapping need, and a recording providers bridge. */
function makeHost(overrides = {}) {
  const registered = [];
  const requests = [];
  const host = {
    credentials: { async read() { return { authorization: "Bearer test-key" }; } },
    providers: { async register(registration) { registered.push(registration); return { provider: `p0123456789ab-${registration.id}` }; } },
    network: { async request(request) {
      requests.push(request);
      const p = request.url.replace(/^https?:\/\/[^/]+/, "");
      let rpc = null;
      if (p === "/mcp/magpie/hub") { try { rpc = JSON.parse(request.body || "{}"); } catch {} }
      const body = p.startsWith("/v1/magpie/quotas") ? { data: [{ provider: "codex", name: "ChatGPT", user: "u", windows: [{ name: "5 hours", used: 50, remaining: 50 }] }, { provider: "ac", name: "AC", balance: "$1.00", windows: [] }] }
        : p === "/v1/models" ? MODELS
        : p === "/v1/magpie/admin/library/skills" ? { skills: [{ name: "ponytail", description: "Keep code small", repo: "acme/skills" }, { name: "bad name!", description: "skipped" }] }
        : p === "/v1/magpie/admin/library/instructions" ? { instructions: { sets: [] } }
        : p === "/mcp/magpie/hub" ? (rpc && rpc.method === "tools/call" ? { jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: `answer for ${rpc.params.name}` }] } } : HUB_TOOLS)
        : {};
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    } },
    ...overrides
  };
  const api = createPluginApi({ defaultOrigin: ORIGIN, host });
  Object.assign(host, createGatewayAdapters(api));
  return { api, host, registered, requests };
}

test("I-001 the manifest declares injection, background and command mapping within Kettu's limits", () => {
  assert.equal(manifest.version, "0.22.11");
  for (const permission of ["tools", "network.custom", "prompt.attach", "sessions.summary", "sessions.content", "providers.read", "providers.register", "background", "extensions.register"]) assert.ok(ext.permissions.includes(permission), `permission ${permission}`);
  assert.deepEqual(ext.background, { start: true });
  assert.equal(ext.tools.length, 9);
  for (const tool of ext.tools) {
    assert.match(tool.name, /^[a-z0-9_]{1,24}$/);
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const [key, arg] of Object.entries(tool.inputSchema.properties || {})) {
      assert.match(key, /^[a-z][a-zA-Z0-9_]{0,63}$/);
      assert.ok(["string", "number", "integer", "boolean"].includes(arg.type));
    }
    for (const required of tool.inputSchema.required || []) assert.ok(Object.hasOwn(tool.inputSchema.properties, required));
  }
  assert.deepEqual(ext.tools.slice(-2).map((tool) => tool.name), ["call_mcp", "list_mcp_tools"]);
  assert.ok(manifest.description.length <= 2000);
  for (const locale of Object.values(ext.locales)) assert.ok(locale.about.length <= 4000);
});

test("I-002 the provider registration uses each protocol's gateway base and keeps only chat models Kettu accepts", () => {
  const built = providerRegistration(MODELS.data, { origin: ORIGIN, protocol: "anthropic" });
  assert.equal(built.code, undefined);
  const reg = built.registration;
  assert.deepEqual({ id: reg.id, name: reg.name, protocol: reg.protocol, baseUrl: reg.baseUrl, auth: reg.auth, keySetting: reg.keySetting }, { id: "magpie", name: "Magpie", protocol: "anthropic", baseUrl: `${ORIGIN}/v1`, auth: "bearer", keySetting: "credential" });
  assert.deepEqual(reg.models, [
    { id: "group/china", name: "国产开发", contextWindow: 1048576, maxOutputTokens: 128000, reasoning: true },
    { id: "ar/gemini-4-neon", contextWindow: 200000, maxOutputTokens: 32768 }
  ], "non-chat, invalid and duplicate ids are left out, and Kettu's field names are used");
  for (const protocol of ["anthropic", "chat", "responses"]) assert.equal(injectProviderBase(ORIGIN, protocol), `${ORIGIN}/v1`);
  assert.equal(injectProviderBase(ORIGIN, "gemini"), `${ORIGIN}/v1beta`);
  assert.equal(providerRegistration(MODELS.data, { origin: "", protocol: "anthropic" }).code, "CONFIG_INVALID");
  assert.equal(providerRegistration([{ id: "text-embedding-3-small" }], { origin: ORIGIN, protocol: "chat" }).count, 0);
  const capped = providerModelsFromGateway(Array.from({ length: 600 }, (_, index) => ({ id: `m/${index}` })));
  assert.equal(capped.length, 500);
});

test("I-003 one-click injection closes over the gateway catalogue and registers or updates the provider", async () => {
  const { api, registered, requests } = makeHost();
  assert.equal(typeof api.injectModels, "function");
  const result = await api.injectModels({ protocol: "chat" });
  assert.equal(result.code, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.count, 2);
  assert.equal(result.provider, "p0123456789ab-magpie");
  assert.equal(registered.length, 1);
  assert.equal(registered[0].baseUrl, `${ORIGIN}/v1`);
  assert.equal(registered[0].protocol, "chat");
  assert.deepEqual(registered[0].models.map((model) => model.id), ["group/china", "ar/gemini-4-neon"]);
  assert.ok(requests.some((request) => request.url.endsWith("/v1/models")));
  assert.equal(JSON.stringify(result).includes("test-key"), false);

  const noKey = makeHost({ providers: undefined });
  assert.equal((await noKey.api.injectModels({})).code, "PROVIDERS_UNAVAILABLE");
  const refused = makeHost({ providers: { async register() { throw new Error("providers.register needs the permission"); } } });
  const failed = await refused.api.injectModels({});
  assert.equal(failed.code, "INJECT_FAILED");
  assert.equal(failed.detail.includes("permission"), true);
});

test("I-004 injection switches are stored in a small bounded shape and intervals are exact minutes", () => {
  assert.deepEqual(injectState(null), { protocol: "anthropic", autoMinutes: 0, last: null, fetched: null });
  assert.deepEqual(injectState({ protocol: "gemini", autoMinutes: 30, last: { at: "2026-12-24T10:00:00Z", ok: true, count: 4, provider: "p-magpie", reason: "manual", error: "", extra: 1 }, junk: true }), {
    protocol: "gemini", autoMinutes: 30, last: { at: "2026-12-24T10:00:00Z", ok: true, count: 4, provider: "p-magpie", reason: "manual", error: "" }, fetched: null
  });
  assert.equal(injectState({ protocol: "bogus", autoMinutes: 99999, last: { at: "never", error: "x".repeat(500) } }).protocol, "anthropic");
  assert.equal(injectState({ autoMinutes: 99999 }).autoMinutes, 0);
  assert.equal(injectState({ last: { at: "never", error: "x".repeat(500) } }).last.error.length, 200);
  assert.equal(injectIntervalText(15), "15m");
  assert.equal(injectIntervalText(0), null);
  assert.equal(injectIntervalText(1441), null);
  assert.equal(injectIntervalText(1.5), null);
  assert.equal(injectIntervalMinutes("15m"), 15);
  assert.equal(injectIntervalMinutes("2h"), 120);
  assert.equal(injectIntervalMinutes("bad"), null);
});

test("I-005 every Library skill and MCP server becomes one safe slash command that routes through the gateway tools", async () => {
  const { api } = makeHost();
  const catalog = await api.commandCatalog();
  assert.equal(catalog.code, undefined);
  assert.deepEqual(catalog.skills, [{ name: "ponytail", description: "Keep code small" }, { name: "bad name!", description: "skipped" }]);
  assert.deepEqual(catalog.servers.map((server) => server.name).sort(), ["github", "magpie-memory"]);
  const plan = buildCommandPlan(catalog);
  assert.deepEqual(plan.map((command) => command.name), ["ponytail", "mcp-github", "mcp-magpie-memory"], "invalid names are skipped and MCP commands keep their prefix");
  for (const command of plan) {
    assert.match(command.name, /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/);
    const front = /^---\ndescription: ("(?:[^"\\]|\\.)*")\n---\n/.exec(command.text);
    assert.ok(front, `${command.name} has a quoted description line in plain front matter`);
    assert.equal(typeof JSON.parse(front[1]), "string");
    assert.doesNotMatch(command.text, /allowed-tools|permissionMode|hooks|!`/i, "Kettu refuses commands that grant tools or run commands");
    assert.doesNotMatch(command.text, /<\/script/i);
  }
  const skill = plan[0].text;
  assert.match(skill, /magpie_gateway__read_skill/);
  assert.match(skill, /\{\{arguments\}\}/);
  assert.match(plan[1].text, /magpie_gateway__list_mcp_tools/);
  assert.match(plan[1].text, /magpie_gateway__call_mcp/);
  assert.match(plan[1].text, /mcp-github|"github"/);
  assert.match(mcpCommandText("a\"b", 1), /description: "Magpie MCP server a\\"b/);
  assert.match(skillCommandText("x", "line\nbreak"), /description: "Magpie skill x: line break"/);
  const many = buildCommandPlan({ skills: [{ name: "Same", description: "" }, { name: "same", description: "dup" }, { name: "a.b-c_d", description: "" }], servers: [{ name: "srv", toolCount: 2 }] });
  assert.deepEqual(many.map((command) => command.name), ["Same", "a.b-c_d", "mcp-srv"]);
});

test("list_mcp_tools filters before paging and rejects invalid options before fetching", async () => {
  const { api, requests } = makeHost();
  const list = options => api.invokeTool("list_mcp_tools", { server: "github", ...options });
  for (const options of [{ query: 3 }, { query: "x".repeat(101) }, { limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 0.5 }]) {
    assert.equal((await list(options)).code, "INPUT_INVALID");
  }
  assert.equal(requests.length, 0);
  const all = await list({});
  assert.equal("total" in all, false);
  const first = await list({ limit: 1 });
  assert.equal(first.total, 2);
  assert.equal(first.nextOffset, 1);
  const last = await list({ limit: 1, offset: first.nextOffset });
  assert.equal(last.nextOffset, null);
  assert.deepEqual([...first.tools, ...last.tools], all.tools);
  const filtered = await list({ query: "  ISSues  list ", limit: 1 });
  assert.deepEqual(filtered.tools, last.tools);
  assert.equal(filtered.total, 1);
  assert.deepEqual((await list({ query: "github" })).tools, []);
  assert.deepEqual((await list({ offset: 2 })).tools, []);
});

test("I-006 the gateway MCP tools check the hub and pass one tool call through it", async () => {
  const { api, requests } = makeHost();
  const tools = await api.invokeTool("list_mcp_tools", { server: "github" });
  assert.equal(tools.code, undefined);
  assert.deepEqual(tools.tools.map((tool) => tool.name), ["github__get_me", "github__list_issues"]);
  assert.equal((await api.invokeTool("list_mcp_tools", { server: "nope" })).code, "NOT_FOUND");
  assert.equal((await api.invokeTool("list_mcp_tools", { server: "../x" })).code, "INPUT_INVALID");

  const called = await api.invokeTool("call_mcp", { server: "github", tool: "get_me", arguments: "{\"x\":1}" });
  assert.equal(called.code, undefined);
  assert.equal(called.text, "answer for github__get_me");
  const call = requests.filter((request) => request.url.endsWith("/mcp/magpie/hub")).map((request) => JSON.parse(request.body || "{}")).find((rpc) => rpc.method === "tools/call");
  assert.equal(call.params.name, "github__get_me");
  assert.deepEqual(call.params.arguments, { x: 1 });
  assert.equal((await api.invokeTool("call_mcp", { server: "github", tool: "missing" })).code, "NOT_FOUND");
  assert.equal((await api.invokeTool("call_mcp", { server: "github", tool: "get_me", arguments: "not json" })).code, "INPUT_INVALID");
  assert.equal((await api.invokeTool("call_mcp", { server: "run_code", tool: "x" })).code, "NOT_FOUND", "Magpie's own hub tools are not MCP servers");
});

test("I-007 the models panel carries the injection state", async () => {
  const { api } = makeHost();
  const message = await api.panelMessage({ module: "models", pinned: "auto" }, { route: { module: "models" } }, "zh-CN", { fresh: true, inject: { protocol: "gemini", autoMinutes: 15, last: { at: "2026-12-24T10:00:00Z", ok: true, count: 2, provider: "p-magpie", reason: "manual", error: "" } } });
  assert.deepEqual(message.inject, { protocol: "gemini", autoMinutes: 15, last: { at: "2026-12-24T10:00:00Z", ok: true, count: 2, provider: "p-magpie", reason: "manual", error: "" }, fetched: null });
  assert.equal(message.models.length, 5, "the models panel still lists the gateway's catalogue");
});

test("Shared bindings order catalog writes and apply current quota preferences across frames", async (t) => {
  const file = require.resolve("../sh.kettu/main.js");
  const handlers = new Map(), installed = new Map(), edits = [], posted = [], slots = [];
  const storage = new Map([["commands", { at: new Date().toISOString() }]]);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let skills = [], hub = { tools: [] }, listGate, addGate, quotaGate, failInstructions = false;
  let quotaUsed = 12, failPanelRead = false, panelWrites = 0;
  globalThis.kettu = {
    on(name, fn) { handlers.set(name, fn); },
    async call(name, arg, value) {
      if (name === "settings.get") return ORIGIN;
      if (name === "settings.secret") return "test-key";
      if (name === "storage.get" && arg === "panel" && failPanelRead) throw new Error("read unavailable");
      if (name === "storage.get") return storage.get(arg);
      if (name === "storage.set") { if (arg === "panel") panelWrites++; storage.set(arg, value); return; }
      if (name === "ui.postMessage") { posted.push(arg); return 1; }
      if (name === "ui.setItem") { slots.push(value); return; }
      if (name === "extensions.list") { await listGate; return [...installed.values()]; }
      if (name === "extensions.addCommand") { edits.push("+" + arg.name); await addGate; installed.set(arg.name, arg); return; }
      if (name === "extensions.remove") { edits.push("-" + arg.name); installed.delete(arg.name); return; }
      if (name === "network.fetch" || name === "network.open") {
        const path = new URL(arg).pathname;
        if (failInstructions && path.endsWith("/instructions")) return { status: 503, headers: {}, body: "{}" };
        const used = quotaUsed;
        if (path.endsWith("/quotas")) await quotaGate;
        const rpc = path.endsWith("/hub") && JSON.parse(value.body);
        const body = path.endsWith("/skills") ? { skills: await skills }
          : rpc ? { jsonrpc: "2.0", id: rpc.id, result: typeof hub === "function" ? hub(rpc.params.cursor) : await hub }
          : path.endsWith("/quotas") ? { data: [{ provider: "sample", name: "Sample", windows: [{ used, remaining: 100 - used, name: "week" }] }] } : {};
        return { status: 200, headers: {}, body: JSON.stringify(body) };
      }
      if (name === "native.start") throw new Error("mock has no companion");
      return null;
    }
  };
  withStreams(globalThis.kettu);
  delete require.cache[file];
  t.after(() => { delete globalThis.kettu; delete require.cache[file]; require(file); });
  require(file);
  const page = (message, frame = "a") => handlers.get("ui.message")({ view: "dashboard", frame: frame.repeat(32), message, locale: "en" });
  const refresh = async (module = "skill", frame) => {
    assert.deepEqual(await page({ type: "refresh", route: { module }, seq: 1 }, frame), { sent: true });
    await tick();
  };
  hub = cursor => cursor === "more" ? { tools: [{ name: "two__read" }] } : { tools: [{ name: "one__read" }], nextCursor: "more" };
  await refresh();
  assert.deepEqual([...installed.keys()].sort(), ["mcp-one", "mcp-two"]);
  for (hub of [
    { tools: [{ name: "one__read" }, {}] },
    { tools: [{ name: "one__read" }], nextCursor: "more" }, // cursor loop
    cursor => cursor ? {} : { tools: [{ name: "one__read" }], nextCursor: "more" }
  ]) {
    edits.length = 0;
    await refresh();
    assert.ok(storage.get("commands").error);
    assert.deepEqual(edits, []);
    assert.equal(installed.size, 2);
  }
  hub = { tools: [] };
  failInstructions = true;
  edits.length = 0;
  await refresh();
  assert.match(storage.get("commands").error, /GATEWAY_SERVER_ERROR/);
  assert.deepEqual(edits, [], "an incomplete catalog cannot remove existing commands");
  assert.equal(installed.size, 2);
  failInstructions = false;
  await refresh();
  assert.equal(installed.size, 0);
  assert.equal(storage.get("commands").error, "");

  for (const oldFirst of [false, true]) {
    const oldName = oldFirst ? "old-a" : "old-b", latest = oldFirst ? "current-a" : "current-b";
    const oldSkills = Promise.withResolvers(), oldHub = Promise.withResolvers(), newSkills = Promise.withResolvers();
    skills = oldSkills.promise;
    hub = oldHub.promise;
    edits.length = 0;
    const old = refresh();
    await tick();
    skills = newSkills.promise;
    hub = { tools: [{ name: latest + "__read" }] };
    const newer = refresh("skill", "b");
    await tick();
    const releaseOld = async () => {
      oldSkills.resolve([{ name: oldName }]);
      oldHub.resolve({ tools: [{ name: oldName + "__read" }] });
      await old;
    };
    if (oldFirst) { await releaseOld(); assert.deepEqual(edits, []); }
    newSkills.resolve([{ name: latest }]);
    await newer;
    if (!oldFirst) await releaseOld();
    assert.deepEqual([...installed.keys()].sort(), [latest, "mcp-" + latest].sort());
    assert.ok(edits.every(edit => !edit.includes(oldName)));
    assert.equal(storage.get("commands").count, 2);
    await page({ type: "route", route: { module: "mcp" }, query: "read" });
    assert.deepEqual(posted.at(-1).servers.map(s => s.name), [latest], "library and tool caches agree");
  }
  // Supersede a sync in extensions.list and another one already waiting in the queue.
  const blocked = Promise.withResolvers();
  listGate = blocked.promise;
  hub = { tools: [] };
  edits.length = 0;
  for (const name of ["first", "second", "last"]) { skills = [{ name }]; await refresh(); }
  blocked.resolve();
  await tick();
  assert.deepEqual([...installed.keys()], ["last"]);
  assert.deepEqual(edits.filter(edit => edit.startsWith("+")), ["+last"]);
  const adding = Promise.withResolvers();
  addGate = adding.promise;
  skills = [{ name: "last", description: "temporary" }, { name: "stale" }];
  await refresh();
  assert.equal(edits.at(-1), "+last");
  skills = [{ name: "last" }];
  await refresh();
  adding.resolve();
  await tick();
  assert.equal(edits.includes("+stale"), false);
  assert.equal(installed.get("last").text.includes("temporary"), false);

  for (const changes of [{ pinned: "none" }, { pinned: "auto", mode: "used" }]) {
    const gate = Promise.withResolvers();
    quotaGate = gate.promise;
    const slow = refresh("quotas");
    await tick();
    await page({ type: "state", state: changes }, "b");
    gate.resolve();
    await slow;
    const response = posted.at(-1);
    assert.equal(response.module, "quotas");
    assert.equal(response.groups.length, 1);
    assert.equal(response.state.pinned, changes.pinned);
    assert.deepEqual(response.status, slots.at(-1));
    if (changes.pinned === "none") assert.equal(response.status, null);
    else assert.equal(response.status.value, "used 12%");
  }

  const slowQuota = Promise.withResolvers();
  quotaGate = slowQuota.promise;
  quotaUsed = 10;
  const first = refresh("quotas");
  await tick();
  quotaGate = null;
  quotaUsed = 90;
  await refresh("quotas", "b");
  assert.equal(slots.at(-1).value, "used 90%");
  slowQuota.resolve();
  await first;
  assert.equal(posted.at(-1).groups[0].bars[0].used, 90);
  assert.equal(slots.at(-1).value, "used 90%");
  const slot = () => handlers.get("slot.item")({ slot: "statusbar.item", id: "quota-status", locale: "en" });
  quotaUsed = 33;
  assert.equal((await slot()).value, "used 90%");

  await page({ type: "state", state: { pinned: "none", mode: "used", currency: "cny" } });
  const previous = storage.get("panel"), writesBefore = panelWrites;
  failPanelRead = true;
  assert.deepEqual(await page({ type: "route", route: { module: "models" } }), { failed: true });
  assert.equal(panelWrites, writesBefore);
  assert.deepEqual(storage.get("panel"), previous);
  assert.equal(slots.at(-1), null);
  assert.equal(await slot(), null, "a failed read cannot assume the slot is visible");
  failPanelRead = false;
  await page({ type: "route", route: { module: "quotas" } });
  assert.deepEqual(storage.get("panel"), { ...previous, module: "quotas" });
  assert.equal(await slot(), null);
  storage.delete("panel");
  assert.deepEqual(await page({ type: "route", route: { module: "quotas" } }), { sent: true });
  assert.equal(storage.get("panel").module, "quotas");
});

test("I-008 the Kettu binding injects providers, schedules auto injection, maps commands and answers the status bar", async () => {
  const listeners = new Map();
  const storage = new Map();
  const posted = [];
  const setItems = [];
  const calls = [];
  const registered = [];
  const addedCommands = [];
  const removedCommands = [];
  const scheduled = [];
  const cancelled = [];
  let networkCalls = 0;
  const paths = [];
  let blockRegister, failCall, hubTimeout = false, modelReply = MODELS;
  let skillResponse = { skills: [{ name: "ponytail", description: "Keep it small", repo: "acme/skills" }] };
  const emit = (name, payload) => Promise.all([...(listeners.get(name) || [])].map((listener) => listener(payload)));
  globalThis.kettu = {
    on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); return () => listeners.get(name).delete(listener); },
    async call(name, ...args) {
      calls.push(name);
      if (failCall === name && (!name.startsWith("storage.") || args[0] === "inject")) throw new Error("simulated failure");
      if (name === "settings.get") return ORIGIN;
      if (name === "settings.secret") return "test-key";
      if (name === "storage.get") return storage.has(args[0]) ? JSON.parse(JSON.stringify(storage.get(args[0]))) : null;
      if (name === "storage.set") { storage.set(args[0], JSON.parse(JSON.stringify(args[1]))); return null; }
      if (name === "ui.postMessage") { posted.push(args); return 1; }
      if (name === "ui.setItem") { setItems.push(args); return null; }
      if (name === "providers.register") { registered.push(args[0]); if (blockRegister) await blockRegister; return { provider: `p0123456789ab-${args[0].id}` }; }
      if (name === "providers.list") return [{ id: "p0123456789ab-magpie", name: "Magpie", endpoints: {}, models: [] }];
      if (name === "extensions.list") return addedCommands.map((item) => ({ kind: "command", name: item.name, description: "", on: true, agents: "all" }));
      if (name === "extensions.addCommand") { addedCommands.push(args[0]); return { kind: "command", name: args[0].name, description: "", on: true, agents: "all" }; }
      if (name === "extensions.remove") { removedCommands.push(args[0]); return true; }
      if (name === "background.list") return { lastWoke: null, schedules: [] };
      if (name === "background.schedule") { scheduled.push(args); return { name: args[0], every: args[1].every, next: Date.now() + 60000 }; }
      if (name === "background.cancel") { cancelled.push(args[0]); return true; }
      if (name === "network.fetch" || name === "network.open") {
        networkCalls += 1;
        const p = args[0].replace(/^https?:\/\/[^/]+/, "");
        paths.push(p);
        if (hubTimeout && p === "/mcp/magpie/hub") throw new Error("timeout");
        let rpc = null;
        if (p === "/mcp/magpie/hub" || p === "/mcp/magpie/memory") { try { rpc = JSON.parse(args[1].body || "{}"); } catch {} }
        const body = p.startsWith("/v1/magpie/quotas") ? { data: [{ provider: "codex", name: "ChatGPT", user: "u", windows: [{ name: "5 hours", used: 12, remaining: 88 }] }] }
          : p === "/v1/models" ? await modelReply
          : p === "/v1/magpie/admin/library/skills" ? skillResponse
          : p === "/v1/magpie/admin/library/instructions" ? { instructions: { sets: [] } }
          : p === "/mcp/magpie/hub" ? (rpc && rpc.method === "tools/call" ? { jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: "ok" }] } } : HUB_TOOLS)
          : p === "/mcp/magpie/memory" ? { jsonrpc: "2.0", id: rpc && rpc.id, result: { content: [{ type: "text", text: "[m_1] fact, everywhere, 2026-12-20T10:00+08:00: 记忆正文\n" }] } }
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
    // A sync just happened, so the startup sync is skipped and the test drives the next ones itself.
    storage.set("commands", { at: new Date().toISOString(), count: 2, hashes: {}, error: "" });
    const loaded = require(file);
    for (const tool of ["list_models", "invoke_model", "list_resources", "read_skill", "query_memory", "list_quotas", "get_usage", "call_mcp", "list_mcp_tools"]) assert.equal(typeof loaded[tool], "function", `the script exports the ${tool} tool`);
    const frame = "b".repeat(32);
    const page = (message) => emit("ui.message", { view: "dashboard", frame, message, locale: "zh-CN" }).then((list) => list.find((item) => item !== null && item !== undefined));

    assert.deepEqual(await page({ type: "ready" }), { sent: true });
    assert.equal(posted[posted.length - 1][0].module, "quotas");

    // One-click injection registers the provider with the gateway address and the catalogue's models.
    assert.deepEqual(await page({ type: "inject", op: "inject" }), { sent: true });
    assert.equal(registered.length, 1);
    assert.equal(registered[0].baseUrl, `${ORIGIN}/v1`);
    assert.equal(registered[0].keySetting, "credential");
    assert.deepEqual(registered[0].models.map((model) => model.id), ["group/china", "ar/gemini-4-neon"]);
    assert.equal(paths.filter(path => path === "/v1/models").length, 1, "M19 inject and redraw use one catalogue");
    const injected = posted[posted.length - 1][0];
    assert.equal(injected.module, "models");
    assert.equal(injected.inject.last.ok, true);
    assert.equal(injected.inject.last.count, 2);
    assert.equal(storage.get("inject").last.ok, true);
    assert.equal(JSON.stringify(storage).includes("test-key"), false);

    assert.deepEqual(await page({ type: "inject", op: "protocol", protocol: "responses" }), { sent: true });
    assert.equal(storage.get("inject").protocol, "responses");
    paths.length = 0;
    assert.deepEqual(await page({ type: "inject", op: "read" }), { sent: true });
    assert.equal(paths.filter(path => path === "/v1/models").length, 1, "M19 fetch and redraw use one catalogue");
    assert.equal(posted[posted.length - 1][0].inject.fetched.ok, true);
    assert.equal(posted[posted.length - 1][0].inject.fetched.count, 5, "the fetch reports the gateway catalogue as listed; injection later keeps the chat models Kettu accepts");

    // Auto injection stores minutes and schedules the background wake.
    assert.deepEqual(await page({ type: "inject", op: "auto", minutes: 30 }), { sent: true });
    assert.equal(storage.get("inject").autoMinutes, 30);
    assert.deepEqual(scheduled[0], ["magpie-auto-inject", { every: "30m" }]);
    assert.deepEqual(await page({ type: "inject", op: "auto", minutes: 0 }), { sent: true });
    assert.equal(cancelled[0], "magpie-auto-inject");
    assert.deepEqual(await page({ type: "inject", op: "auto", minutes: 99999 }), { ignored: true });
    assert.deepEqual(await page({ type: "inject", op: "protocol", protocol: "bogus" }), { ignored: true });
    // A background wake injects only while auto injection is on.
    const before = registered.length;
    await emit("background.wake", { name: "magpie-auto-inject", due: Date.now(), missed: 0 });
    assert.equal(registered.length, before, "auto injection is off");
    await page({ type: "inject", op: "auto", minutes: 15 });
    await emit("background.wake", { name: "magpie-auto-inject", due: Date.now(), missed: 0 });
    assert.equal(registered.length, before + 1);
    assert.equal(registered[registered.length - 1].protocol, "responses");

    // The one composer status bar line and the macOS island line answer; clicking the bar opens the panel.
    const statusItem = (await emit("slot.item", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN" })).find(Boolean);
    assert.equal(statusItem.text, "ChatGPT");
    assert.equal(statusItem.value, "剩余 88%");
    assert.equal("icon" in statusItem, false, "the slot's Magpie mark is the icon");
    assert.equal("detail" in statusItem, false, "a window without a reset time adds no plugin tooltip");
    assert.deepEqual((await emit("slot.run", { slot: "statusbar.item", id: "quota-status", locale: "zh-CN", subject: { kind: "item" } })).find(Boolean), { open: { view: "dashboard" } }, "clicking the composer quota line opens the Magpie panel");
    assert.equal((await emit("slot.run", { slot: "statusbar.item", id: "quota-status-2", locale: "zh-CN" })).find(Boolean), undefined, "the removed second slot is no longer handled");
    assert.equal((await emit("slot.item", { slot: "statusbar.item", id: "quota-status-2", locale: "zh-CN" })).find(Boolean), undefined, "the removed second slot returns no item");
    assert.equal((await emit("slot.run", { slot: "statusbar.item", id: "other" })).find(Boolean), undefined);
    const islandItem = (await emit("slot.item", { slot: "island.item", id: "quota-island", locale: "zh-CN" })).find(Boolean);
    assert.equal(islandItem.text, "ChatGPT");
    assert.equal(islandItem.value, "剩余 88%");
    assert.equal(islandItem.refreshSeconds, 15, "the macOS island line answers with the same compact quota");
    assert.equal((await emit("slot.item", { slot: "island.item", id: "other", locale: "zh-CN" })).find(Boolean), undefined);

    paths.length = 0;
    // A refresh of the Skill module forces a command sync: the Library's skills and MCP servers become /commands.
    assert.deepEqual(await page({ type: "refresh", route: { module: "skill" } }), { sent: true });
    for (let i = 0; i < 100 && !(storage.get("commands") && storage.get("commands").added); i++) await new Promise((done) => setTimeout(done, 5));
    assert.deepEqual(addedCommands.map((command) => command.name).sort(), ["mcp-github", "mcp-magpie-memory", "ponytail"]);
    assert.equal(storage.get("commands").count, 3);
    assert.equal(removedCommands.length, 0);
    for (const path of ["/mcp/magpie/hub", "/v1/magpie/admin/library/skills", "/v1/magpie/admin/library/instructions"]) {
      assert.equal(paths.filter(p => p === path).length, 1, `M18 refresh and command sync share ${path}`);
    }
    hubTimeout = true;
    await page({ type: "refresh", route: { module: "skill" } });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(posted.at(-1)[0].sources.length, "M07 skills remain readable");
    assert.ok(storage.get("commands").error);
    assert.equal(removedCommands.length, 0);
    assert.equal(storage.get("commands").count, 3);
    hubTimeout = false;

    // The plugin page is a native detail view carrying the stored injection state, while the HTML panel no longer answers it.
    const ids = ext.views.map((view) => view.id);
    assert.equal((await emit("ui.message", { view: "status", frame, message: { type: "ready" }, locale: "zh-CN" })).find(Boolean), undefined, "the plugin page is not the HTML panel");
    const status = (await emit("view.data", { view: "status", params: {}, locale: "zh-CN" })).find(Boolean);
    assert.equal(validateView("detail", status, ids), null, "the status view answers a native detail view");
    assert.equal(status.title, "Magpie");
    assert.deepEqual(status.badges, [
      { text: "已连接", tone: "success" },
      { text: "已注入 2 个模型", tone: "success" }
    ]);
    assert.equal(status.fields.find((field) => field.label === "额度读数").value, "1 个供应商 · 1 个账号（上次读数）");
    assert.equal(status.fields.find((field) => field.label === "Skill").value, "1 个来源 · 1 个 Skill");
    assert.equal(status.fields.find((field) => field.label === "MCP 服务").value, "2 个");
    assert.equal(status.fields.find((field) => field.label === "记忆（最近）").value, "1 条");
    assert.equal(status.fields.find((field) => field.label === "模型注入").value, "已注入 2 个模型 · 协议 responses · 每 15m 自动注入");
    assert.equal(status.fields.find((field) => field.label === "插件版本").value, "0.22.11");
    assert.equal("actions" in status, false, "the status view draws no buttons of its own");
    assert.deepEqual(ext.actions.map((action) => action.id), ["open-magpie-panel", "refresh-magpie-status"]);

    // The Search actions open the side panel or refresh the status view's caches.
    assert.deepEqual((await emit("action.run", { action: "open-magpie-panel", locale: "zh-CN" })).find(Boolean), { open: { view: "dashboard" } });
    const refreshed = (await emit("action.run", { action: "refresh-magpie-status", locale: "zh-CN" })).find(Boolean);
    assert.equal(validateActionResult(refreshed, ids), null);
    assert.equal(refreshed.notice, "状态已刷新");
    assert.equal((await emit("action.run", { action: "unknown", locale: "zh-CN" })).find(Boolean), undefined);
    const beforeRefreshRead = networkCalls;
    const reread = (await emit("view.data", { view: "status", params: {}, locale: "zh-CN" })).find(Boolean);
    assert.equal(validateView("detail", reread, ids), null);
    assert.ok(networkCalls > beforeRefreshRead, "a refresh drops the status snapshot so the view reads again");

    // The exported tool answers through the same gateway API.
    const listed = await loaded.list_mcp_tools({ server: "github" });
    assert.equal(listed.code, undefined);
    assert.equal(listed.tools.length, 2);
    assert.equal(JSON.stringify(posted).includes("test-key"), false);

    // M09/M11: complete an old auto registration after changing both controls.
    let release;
    blockRegister = new Promise(resolve => { release = resolve; });
    const wake = emit("background.wake", { name: "magpie-auto-inject" });
    await new Promise(resolve => setImmediate(resolve));
    const registrations = registered.length;
    await page({ type: "inject", op: "protocol", protocol: "chat" });
    await page({ type: "inject", op: "auto", minutes: 0 });
    release();
    await wake;
    assert.equal(storage.get("inject").last.protocol, "responses");
    assert.equal(storage.get("inject").protocol, "chat");
    assert.equal(storage.get("inject").autoMinutes, 0);
    await page({ type: "refresh", route: { module: "models" } });
    await emit("background.wake", { name: "magpie-auto-inject" });
    assert.equal(registered.length, registrations, "refresh is read-only and auto stays off");
    for (const failure of ["storage.get", "background.schedule", "storage.set"]) {
      failCall = failure;
      const previous = storage.get("inject");
      assert.deepEqual(await page({ type: "inject", op: "auto", minutes: 7 }), { failed: true });
      assert.equal(posted.at(-1)[0].code, "INJECT_STATE_FAILED");
      assert.deepEqual(storage.get("inject"), previous);
    }
    assert.equal(cancelled.length, 3, "M10 failed persistence cancels the new schedule");
    failCall = null;
    await page({ type: "inject", op: "auto", minutes: 7 });
    failCall = "background.cancel";
    assert.deepEqual(await page({ type: "inject", op: "auto", minutes: 0 }), { failed: true });
    assert.equal(storage.get("inject").autoMinutes, 7);
    failCall = null;
    await page({ type: "inject", op: "auto", minutes: 0 });
    assert.equal(storage.get("inject").autoMinutes, 0);
    assert.equal(JSON.stringify(storage).includes("test-key"), false);

    await page({ type: "route", route: { module: "models" }, state: { pinned: "auto" } });
    blockRegister = new Promise(resolve => { release = resolve; });
    const previousRegistrations = registered.length;
    const pending = page({ type: "inject", op: "inject", seq: 50 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(registered.length, previousRegistrations + 1);
    await page({ type: "route", route: { module: "quotas" }, seq: 51 });
    await page({ type: "state", state: { pinned: "none" } });
    assert.equal(setItems.at(-1)[1], null);
    const pushes = setItems.length;
    release();
    assert.deepEqual(await pending, { sent: true });
    assert.equal(storage.get("panel").module, "quotas");
    assert.equal(storage.get("panel").pinned, "none");
    assert.equal(posted.at(-1)[0].state.pinned, "none");
    assert.equal(setItems.length, pushes, "late injection cannot re-show the slot");

    // The automatic job is still reading its catalog. Only registrations share its queue.
    await page({ type: "inject", op: "auto", minutes: 15 });
    const oldModels = Promise.withResolvers();
    modelReply = oldModels.promise;
    const start = registered.length;
    const auto = emit("background.wake", { name: "magpie-auto-inject" });
    await new Promise(resolve => setImmediate(resolve));
    modelReply = { data: [{ id: "new-model" }] };
    await page({ type: "inject", op: "protocol", protocol: "gemini" });
    const manual = page({ type: "inject", op: "inject" });
    await page({ type: "inject", op: "read" });
    assert.equal(storage.get("inject").protocol, "gemini");
    assert.equal(storage.get("inject").fetched.count, 1);
    assert.equal(registered.length, start, "manual registration waits but fetch and preferences do not");
    oldModels.resolve({ data: [{ id: "old-model" }] });
    await Promise.all([auto, manual]);
    assert.deepEqual(registered.slice(start).map(r => [r.protocol, r.models[0].id]), [["chat", "old-model"], ["gemini", "new-model"]]);
    assert.equal(storage.get("inject").lastProtocol, "gemini");
    assert.equal(storage.get("inject").last.reason, "manual");

    for (skillResponse of [{}, { skills: {} }, { skills: [{}] }, { skills: [] }]) {
      await page({ type: "refresh", route: { module: "skill" } });
      await new Promise(resolve => setImmediate(resolve));
      if (skillResponse.skills?.length === 0) {
        assert.deepEqual(removedCommands, [{ kind: "command", name: "ponytail" }]);
        assert.equal(storage.get("commands").count, 2);
      } else {
        assert.equal(posted.at(-1)[0].code, "RESPONSE_INVALID");
        assert.equal(removedCommands.length, 0);
        assert.equal(storage.get("commands").count, 3);
      }
    }
  } finally {
    delete globalThis.kettu;
    delete require.cache[file];
    require(file);
  }
});
