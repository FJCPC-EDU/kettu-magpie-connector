"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const { StringDecoder } = require("node:string_decoder");
const { DEFAULT_ORIGIN } = require("./support/harness.js");
const { withStreams } = require("./support/streams.js");
const { mountPanel } = require("./support/mini-dom.js");

const script = fs.readFileSync(require.resolve("../sh.kettu/main.js"), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const page = (id, tools, nextCursor) => JSON.stringify({ jsonrpc: "2.0", id, result: { tools, nextCursor } });
const sample = { name: "sample__find_book", description: "查找中文书籍📚" };

// Real plugin entry, listeners, credential and network adapters. Like the sandbox,
// this context has no Node globals, TextDecoder, URL, fetch or AbortController.
function boot(respond, { secret = () => "synthetic", fetchReply } = {}) {
  const handlers = new Map(), items = new Map([["commands", { at: new Date().toISOString() }]]);
  const posted = [], opened = [], closed = [], reads = [], ordinary = [];
  const host = {
    on(name, fn) { handlers.set(name, fn); },
    async call(name, arg, init) {
      if (name === "settings.get") return DEFAULT_ORIGIN;
      if (name === "settings.secret") return secret();
      if (name === "storage.get") return items.get(arg);
      if (name === "storage.set") { items.set(arg, init); return; }
      if (name === "ui.postMessage") { posted.push(structuredClone(arg)); return 1; }
      if (name === "extensions.list") return [];
      if (name === "sessions.get") return { id: arg, agent: arg };
      if (name === "native.start") throw new Error("no companion");
      if (name !== "network.fetch") return null;
      const path = new URL(arg).pathname;
      const rpc = init.body && JSON.parse(init.body);
      ordinary.push(rpc?.method || path);
      if (rpc?.method === "tools/list") {
        // Reproduce the old host boundary before the response reaches parseResponse.
        const reply = await respond(rpc, init);
        const body = reply.body ?? reply.chunks.join("");
        if (Buffer.byteLength(body) > 256 * 1024) throw new Error("The response exceeds 256 KB; read it in parts with network.open");
        return { status: 200, headers: {}, body };
      }
      if (fetchReply) return fetchReply(path, init);
      const body = path.endsWith("/skills") ? { skills: [] } : path.endsWith("/requests") ? { total: 0, rows: [] } : { data: [] };
      return { status: 200, headers: {}, body: JSON.stringify(body) };
    }
  };
  const streams = withStreams(host, (address, init) => {
    const rpc = JSON.parse(init.body);
    opened.push({ rpc, init, sameOrigin: address === DEFAULT_ORIGIN + "/mcp/magpie/hub" });
    return respond(rpc, init);
  });
  const call = host.call;
  host.call = (name, arg, init) => {
    if (name === "network.close") closed.push(arg);
    if (name === "network.read") reads.push(arg);
    return call(name, arg, init);
  };
  const exported = {};
  vm.runInNewContext(script, { kettu: host, exports: exported, module: { exports: exported }, setTimeout, clearTimeout, Date });
  let seq = 0;
  async function panel(type = "route", query = "", name = "", locale = "zh-CN") {
    const message = { seq: ++seq, type, route: { module: "mcp", name }, query };
    await handlers.get("ui.message")({ view: "dashboard", frame: "a".repeat(32), locale, message });
    await tick();
    return posted.find(item => item.type === "panel" && item.seq === message.seq);
  }
  return { panel, exported, handlers, items, streams, opened, closed, reads, ordinary };
}

test("MCP panel streams 234 tools past the fetch limit, preserves UTF-8, searches its snapshot and refreshes", async () => {
  const tools = Array.from({ length: 234 }, (_, i) => ({
    name: "sample__book_" + i, description: "中文说明📚 第" + i + "项",
    inputSchema: { type: "object", description: "仅供测试的输入参数".repeat(48) }
  }));
  const body = page(1, tools);
  assert.ok(body.length < 256 * 1024 && Buffer.byteLength(body) > 256 * 1024);
  // Cut the wire bytes inside 中 and 📚. Kettu text mode buffers incomplete
  // code points on the host side before returning each string to the plugin.
  const wire = Buffer.from(body);
  const at = wire.indexOf("中文") + 1, emoji = wire.indexOf("📚") + 2;
  const decoder = new StringDecoder("utf8");
  const chunks = [decoder.write(wire.subarray(0, at)), "", decoder.write(wire.subarray(at, emoji)), decoder.end(wire.subarray(emoji))];
  let first = true;
  const h = boot(rpc => first ? { chunks: [...chunks] }
    : { body: page(rpc.id, [sample]) });
  const list = await h.panel();
  assert.equal(list.ok, true, list.code);
  assert.equal(list.servers[0].toolCount, 234);
  assert.equal(h.reads.length, 4);
  assert.equal(h.closed.length, 1);
  const detail = await h.panel("route", "", "sample");
  assert.deepEqual(detail.tools[0], { name: tools[0].name, description: tools[0].description });
  assert.equal(detail.tools.at(-1).description, tools.at(-1).description);
  assert.ok(!JSON.stringify(detail).includes("inputSchema"));
  const hit = await h.panel("route", "233　 BOOK");
  assert.deepEqual(hit.servers[0].matched, ["sample__book_233"]);
  assert.deepEqual((await h.panel("route", "233 222")).servers, [], "terms must match one tool");
  assert.deepEqual((await h.panel("route", "sample")).servers, []);
  assert.equal(h.opened.length, 1, "search reuses the library and hub snapshot");
  first = false;
  const fresh = await h.panel("refresh", "book find");
  assert.deepEqual(fresh.servers[0].matched, [sample.name]);
  assert.equal(fresh.servers[0].toolCount, 1);
  assert.equal(h.opened.length, 2);
  assert.equal(h.closed.length, 2);
  assert.equal(h.streams.size, 0);
  assert.ok(h.ordinary.every(path => path.startsWith("/")));
  for (const { rpc, init, sameOrigin } of h.opened) {
    assert.ok(sameOrigin && init.redirect === "manual" && init.method === "POST");
    assert.equal(rpc.method, "tools/list");
    assert.equal(rpc.jsonrpc, "2.0");
    assert.deepEqual(rpc.params, {});
    assert.ok(init.headers.Authorization === "Bearer " + "synthetic");
  }
});

test("MCP follows the opaque cursor, deduplicates tools and preserves a session only on that listing", async () => {
  const cursor = "第二页/+=?";
  const h = boot(({ id, params }) => !params.cursor
    ? { body: page(id, [sample, sample], cursor), headers: { "mcp-session-id": "fixture-only" } }
    : { body: page(id, [sample, { name: "second__read" }]) });
  const list = await h.panel();
  assert.equal(list.ok, true, list.code);
  assert.deepEqual(list.servers.map(s => [s.name, s.toolCount]), [["sample", 1], ["second", 1]]);
  assert.deepEqual((await h.panel("route", "read")).servers.map(s => s.name), ["second"]);
  assert.equal(h.opened.length, 2);
  assert.equal(h.opened[1].rpc.params.cursor, cursor);
  assert.notEqual(h.opened[0].rpc.id, h.opened[1].rpc.id);
  await h.panel("refresh");
  assert.deepEqual(h.opened.map(o => o.init.headers["Mcp-Session-Id"]), [undefined, "fixture-only", undefined, "fixture-only"]);
  assert.equal(h.closed.length, 4);
});

test("MCP errors are classified without disclosing response data or caching a partial page", async () => {
  const cases = [
    [() => ({ body: "{invalid-private" }), "MCP_LIST_BAD_JSON"],
    [({ id }) => ({ body: page(id, [sample, {}]) }), "MCP_LIST_INVALID"],
    [({ id }) => ({ body: JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "invalid-private" } }) }), "MCP_LIST_RPC_ERROR"],
    [({ id }) => ({ body: page(id, [sample], "same") }), "MCP_LIST_INCOMPLETE"],
    [({ id, params }) => params.cursor ? { status: 503, body: "invalid-private" } : { body: page(id, [sample], "more") }, "MCP_LIST_INCOMPLETE"]
  ];
  for (const [reply, code] of cases) {
    let fixed = false;
    const h = boot(rpc => fixed ? { body: page(rpc.id, [sample]) } : reply(rpc));
    const failed = await h.panel();
    assert.equal(failed.code, code);
    assert.equal(failed.ok, false);
    assert.equal(failed.servers, undefined);
    assert.doesNotMatch(JSON.stringify(failed), /invalid-private|synthetic/);
    assert.equal(h.opened.length, code === "MCP_LIST_INCOMPLETE" ? 2 : 1);
    assert.equal(h.closed.length, h.opened.length);
    fixed = true;
    assert.equal((await h.panel()).ok, true);
  }
});

test("MCP event streams handle split CRLF, comments, notifications and multiline data without awaiting EOF", async () => {
  const h = boot(({ id }) => {
    const chunks = ["\uFEFF: ready\r", "\n\r\nevent: message\r\nda", "ta: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\n",
      "id: 27\r\ndata: {\"jsonrpc\":\"2.0\",\r", "\ndata: \"id\":" + id + ",\"result\":{\"tools\":[{\"name\":\"sample__find_book\",\"description\":\"查找中",
      "文书籍📚\"}]}}\r\n\r", "\n"];
    return {
      headers: { "content-type": "text/event-stream; charset=utf-8" },
      read() {
        if (!chunks.length) throw new Error("read past the matching reply");
        return { data: chunks.shift(), done: false };
      }
    };
  });
  const detail = await h.panel("route", "", "sample");
  assert.equal(detail.ok, true, detail.code);
  assert.deepEqual(detail.tools, [sample]);
  assert.match(h.opened[0].init.headers.Accept, /application\/json, text\/event-stream/);
  assert.equal(h.closed.length, 1);
  assert.equal(h.streams.size, 0);
  assert.equal(h.ordinary.includes("tools/call"), false);
});

test("MCP validates the RPC envelope, page shape, names, headers and SDK parts", async () => {
  const result = { tools: [sample] };
  for (const reply of [
    { body: page(9, [sample]) }, { body: page(1, {}) }, { body: page(1, [sample], 42) },
    { body: page(1, [sample], "  ") }, { body: page(1, [{ name: "__no_server" }]) },
    { body: page(1, [{ name: "bad__" }]) }, { body: page(1, [{ name: "bad name" }]) },
    { body: JSON.stringify({ id: 1, result }) }, { body: JSON.stringify({ jsonrpc: "2.0", result }) },
    { body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 42, message: "private" }, result }) },
    { body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ...result, isError: true } }) },
    { body: page(1, [sample], "next"), headers: { "mcp-session-id": "abc\r\ninvalid" } },
    { body: page(1, []), headers: { "content-type": "text/html" } },
    { body: ":ping\n\n", headers: { "content-type": "text/event-stream" } },
    { read: () => ({ data: page(1, [sample]), done: 1 }) }, { read: () => ({ done: true }) }
  ]) {
    const h = boot(() => reply);
    const failed = await h.panel();
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "MCP_LIST_INVALID");
    assert.equal(h.opened.length, 1);
    assert.equal(h.closed.length, 1);
  }
});

test("MCP rejects redirects, HTTP failures and oversized headers before reading the body", async () => {
  const foreign = new URL(DEFAULT_ORIGIN);
  foreign.hostname = "other.invalid";
  for (const [reply, code] of [
    [{ url: foreign.href }, "REDIRECT_ORIGIN_REJECTED"],
    [{ status: 302 }, "REDIRECT_ORIGIN_REJECTED"], [{ status: 401 }, "AUTH_UNAUTHORIZED"],
    [{ status: 403 }, "AUTH_UNAUTHORIZED"], [{ status: 429 }, "GATEWAY_RATE_LIMITED"],
    [{ status: 503 }, "GATEWAY_SERVER_ERROR"],
    [{ headers: { "content-length": String(4 * 1024 * 1024 + 1) } }, "MCP_LIST_TOO_LARGE"]
  ]) {
    const h = boot(() => reply);
    const failed = await h.panel();
    assert.equal(failed.code, code);
    assert.equal(h.reads.length, 0);
    assert.equal(h.closed.length, 1);
    assert.equal(h.streams.size, 0);
  }
  const missing = boot(() => { throw new Error("unexpected open"); }, { secret: () => "" });
  assert.match((await missing.panel()).code, /^CREDENTIALS_/);
  assert.equal(missing.opened.length, 0);
});

test("MCP budgets span pages and count UTF-8 bytes even without Content-Length", async () => {
  const schema = { description: "字".repeat(760000) };
  const h = boot(({ id }) => {
    const body = page(id, [{ ...sample, name: "sample__read" + id, inputSchema: schema }], "next" + id);
    assert.ok(Buffer.byteLength(body) < 4 * 1024 * 1024 && Buffer.byteLength(body) > 2 * 1024 * 1024);
    return { chunks: body.match(/[\s\S]{1,100000}/g) };
  });
  const result = await h.panel();
  assert.equal(result.code, "MCP_LIST_TOO_LARGE");
  assert.equal(h.opened.length, 2);
  assert.equal(h.closed.length, 2);
  assert.equal(h.streams.size, 0);
  const many = boot(({ id }) => ({ body: page(id, Array(4097).fill(sample)) }));
  assert.equal((await many.panel()).code, "MCP_LIST_TOO_LARGE");
  const endless = boot(({ id }) => ({ body: page(id, [], "cursor" + id) }));
  assert.equal((await endless.panel()).code, "MCP_LIST_INCOMPLETE");
  assert.equal(endless.opened.length, 32);
  assert.equal(endless.closed.length, 32);
});

test("A different library response hitting the fetch cap is not reported as an oversized Hub", async () => {
  const h = boot(({ id }) => ({ body: page(id, [sample]) }), { fetchReply(path) {
    if (path.endsWith("/instructions")) throw new Error("The response exceeds 256 KB; read it in parts with network.open");
    return { status: 200, body: JSON.stringify({ skills: [], data: [] }) };
  } });
  const failed = await h.panel("refresh");
  assert.equal(failed.code, "LIBRARY_TOO_LARGE");
  assert.match(failed.hint, /资源库.*256 KiB/);
  assert.deepEqual(h.opened.map(o => o.rpc.method), ["tools/list"]);
  assert.equal(h.closed.length, 1);
  assert.ok(h.items.get("commands").error);
});

test("MCP releases a stalled read or late open on the shared deadline without AbortController", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 50000 });
  for (const stall of ["open", "read", "page2"]) {
    const gate = Promise.withResolvers();
    const h = boot(({ id }) => {
      if (stall === "open") return gate.promise;
      if (stall === "page2" && id === 1) {
        t.mock.timers.tick(7000);
        return { body: page(id, [sample], "next") };
      }
      return { read: () => gate.promise };
    });
    const pending = h.panel();
    await tick();
    assert.equal(h.opened.at(-1).init.timeoutMs, stall === "page2" ? 3000 : 10000);
    t.mock.timers.tick(stall === "page2" ? 3000 : 10000);
    const result = await pending;
    assert.equal(result.code, stall === "page2" ? "MCP_LIST_INCOMPLETE" : "MCP_LIST_TIMEOUT");
    assert.equal(h.streams.size, 0);
    gate.resolve(stall === "open" ? { body: page(1, [sample]) } : { data: "", done: false });
    await tick();
    assert.equal(h.closed.length, h.opened.length);
    assert.equal(h.streams.size, 0);
    assert.equal(h.reads.length, stall === "open" ? 0 : h.opened.length);
  }
});

test("MCP closes on settings changes and exceptions, and never forwards a cursor to new credentials", async () => {
  const gate = Promise.withResolvers();
  const h = boot(() => ({ read: () => gate.promise }));
  const pending = h.panel();
  await tick();
  await h.handlers.get("settings.changed")({});
  assert.equal((await pending).ok, false);
  assert.equal(h.closed.length, 1);
  gate.resolve({ data: "", done: false });
  await tick();
  assert.equal(h.reads.length, 1);
  const broken = boot(() => ({ read() { throw new Error("private-host-error"); } }));
  const result = await broken.exported.list_mcp_tools({ server: "sample" });
  assert.equal(result.code, "GATEWAY_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(result), /private-host-error|origin|synthetic/);
  assert.equal(broken.closed.length, 1);
  let account = "first";
  const changed = boot(({ id }) => {
    account = "second";
    return { body: page(id, [sample], "next"), headers: { "mcp-session-id": "session-one" } };
  }, { secret: () => account });
  assert.equal((await changed.panel()).code, "MCP_LIST_INCOMPLETE");
  assert.equal(changed.opened.length, 1);
});

test("MCP sessions and clients stay isolated from each other and the panel", async () => {
  const h = boot(({ id, params }, init) => {
    const who = init.headers["User-Agent"] || "panel";
    return {
      body: page(id, [{ name: "sample__" + who }], params.cursor ? undefined : "next"),
      headers: { "mcp-session-id": "session-" + who }
    };
  });
  await h.panel();
  for (const session of ["codex", "claude-code", "codex"]) {
    const listed = await h.exported.list_mcp_tools({ server: "sample", client: "spoof", headers: { "Mcp-Session-Id": "spoof" } }, { session });
    assert.equal(listed.tools[0].name, "sample__" + session);
    const [first, second] = h.opened.slice(-2);
    assert.equal(first.init.headers["Mcp-Session-Id"], undefined);
    assert.equal(second.init.headers["Mcp-Session-Id"], "session-" + session);
    assert.equal(second.init.headers["User-Agent"], session);
    assert.ok(!JSON.stringify(listed).includes("session-"));
  }
  assert.equal((await h.panel("route", "", "sample")).tools[0].name, "sample__panel");
  assert.equal(h.opened.length, 8);
  assert.equal(h.ordinary.includes("tools/call"), false);
  assert.equal(h.closed.length, 8);
  const anonymous = await h.exported.list_resources({}, { session: "unrecognized-client" });
  assert.equal(anonymous.resources[0].toolCount, 1);
  assert.doesNotMatch(JSON.stringify(anonymous), /session-|sample__|inputSchema/);
  assert.equal(h.opened.length, 10, "unrecognized sessions cannot borrow the panel cache");
  assert.equal(h.opened.at(-1).init.headers["User-Agent"], undefined);
});

test("MCP detail is complete beyond 500 names, or reports the bridge limit without sending an oversized message", async () => {
  for (const total of [501, 2600]) {
    const tools = Array.from({ length: total }, (_, i) => ({ name: "sample__item_" + i, description: "字".repeat(119) + "📚" }));
    const h = boot(({ id }) => ({ chunks: page(id, tools).match(/[\s\S]{1,100000}/gu) }));
    const list = await h.panel();
    assert.equal(list.servers[0].toolCount, total);
    const detail = await h.panel("route", "", "sample");
    assert.ok(Buffer.byteLength(JSON.stringify(detail)) < 1024 * 1024);
    if (total === 501) {
      assert.equal(detail.tools.length, total);
      assert.equal(detail.tools.at(-1).description, "字".repeat(119));
    } else {
      assert.equal(detail.code, "MCP_LIST_TOO_LARGE");
      assert.equal(detail.tools, undefined);
      const tail = await h.exported.list_mcp_tools({ server: "sample", query: "item", offset: 2599 });
      assert.equal(tail.total, total);
      assert.equal(tail.nextOffset, null);
      assert.deepEqual(Array.from(tail.tools, tool => tool.name), ["sample__item_2599"]);
    }
  }
});

test("MCP auto-refresh and Retry keep the query, skip busy frames and recover in both languages", async () => {
  const model = require("../sh.kettu/ui/panel-model.js");
  const source = fs.readFileSync(require.resolve("../sh.kettu/ui/panel.js"), "utf8");
  for (const locale of ["zh-CN", "en"]) {
    const ui = mountPanel({ model, source, locale });
    let broken = true;
    const h = boot(({ id }) => ({ body: broken ? "{" : page(id, [sample]) }));
    const query = "BOOK find";
    h.items.set("panel", { module: "mcp", query: { mcp: query }, auto: true });
    ui.sendPanel(await h.panel("ready", query, "", locale));
    const main = ui.doc.getElementById("main");
    assert.match(main.textContent, locale === "en" ? /Invalid JSON/ : /JSON 无法解析/);
    assert.match(main.textContent, /MCP_LIST_BAD_JSON/);
    ui.win.runIntervals(60000);
    ui.win.runIntervals(60000);
    assert.equal(ui.refreshes().length, 1);
    assert.equal(ui.refreshes()[0].query, query);
    ui.sendPanel(await h.panel("refresh", query, "", locale));
    broken = false;
    ui.fire(ui.doc.querySelector('button[data-act="retry"]'), "click", { bubbles: true });
    assert.equal(ui.refreshes().length, 2);
    assert.equal(ui.refreshes()[1].query, query);
    ui.sendPanel(await h.panel("refresh", query, "", locale));
    assert.match(main.textContent, /sample__find_book/);
    assert.doesNotMatch(main.textContent, /MCP_LIST_BAD_JSON/);
    assert.equal(h.closed.length, 3);
  }
});

test("Only the list streams. An explicit mock call still uses fetch once and a failed list authorizes nothing", async () => {
  const h = boot(({ id }) => ({ body: page(id, [sample]) }), { fetchReply() {
    throw new Error("The response exceeds 256 KB; read it in parts with network.open");
  } });
  const input = { server: "sample", tool: "find_book" };
  const result = await h.exported.call_mcp(input);
  assert.equal(result.code, "RESPONSE_INVALID");
  assert.equal(result.tooLarge, true);
  assert.deepEqual(h.ordinary, ["tools/call"]);
  assert.deepEqual(h.opened.map(o => o.rpc.method), ["tools/list"]);
  const incomplete = boot(({ id }) => ({ body: page(id, [sample], "again") }));
  assert.equal((await incomplete.exported.call_mcp(input)).code, "MCP_LIST_INCOMPLETE");
  assert.deepEqual(incomplete.ordinary, []);
});
