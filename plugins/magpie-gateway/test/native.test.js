// @ts-nocheck
"use strict";
// Tier 3 tests: the native companion program (protocol, bounds, fallback) and the script's
// native client (lazy start, id correlation, timeout, bounded restart, graceful degradation).
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const core = require("../sh.kettu/main.js");
const { createPluginApi, createGatewayAdapters } = core;
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugin.json"), "utf8"));
const ext = manifest.extensions["sh.kettu"];
const ROOT = path.join(__dirname, "..");
const BIN = path.join(ROOT, "sh.kettu", "bin", "magpie-companion-win32-x64.exe");

const QUOTAS = {
  data: [
    { provider: "codex", name: "ChatGPT", user: "codex@example.test", windows: [{ name: "5 hours", used: 69, remaining: 31, resetsAt: "2026-12-19T09:00:47Z" }] },
    { provider: "ac", name: "AC", kind: "balance", balance: "$10.00", windows: [] }
  ]
};
const MODELS = { data: [{ id: "group/china", display_name: "国产开发", owned_by: "workbuddy", context_window: 1048576, max_output_tokens: 128000 }] };
const USAGE = { period: "today", calls: 3, errors: 0, cost: 1.5, input: 10, output: 20, cache_read: 30, reasoning: 0, models: [{ name: "M4", provider: "workbuddy", calls: 3, cost: 1.5, input: 10, output: 20, cache_read: 30 }] };
const MEMORY = "[m_1] fact, everywhere, #kettu, 2026-12-20T10:00+08:00: 用户偏好绿色额度 (why: 用户明确要求)\n";

function makeHarness(nativeOverrides = null) {
  const requests = [];
  const host = {
    credentials: { async read() { return { authorization: "Bearer test-key" }; } },
    network: { async request(request) {
      requests.push(request);
      const p = request.url.replace(/^https?:\/\/[^/]+/, "");
      const body = p.startsWith("/v1/magpie/quotas") ? QUOTAS : p.startsWith("/v1/magpie/usage") ? USAGE : p === "/v1/models" ? MODELS
        : p === "/v1/magpie/admin/library/skills" ? { skills: [{ name: "magpie-api", description: "Read magpie API", repo: "magpie-community/plugins" }] }
        : p === "/v1/magpie/admin/library/instructions" ? { instructions: { sets: [] } }
        : p === "/mcp/magpie/hub" ? { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "github__get_me", description: "who" }] } }
        : p === "/mcp/magpie/memory" ? { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: MEMORY }] } }
        : {};
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    } }
  };
  if (nativeOverrides) host.native = nativeOverrides;
  const api = createPluginApi({ defaultOrigin: "http://192.0.2.10:3430", host, native: nativeOverrides || undefined });
  Object.assign(host, createGatewayAdapters(api));
  return { api, host, requests };
}

/** A scripted native client: answers each request from a handler; records requests. */
function fakeNative(handler) {
  const calls = [];
  return {
    calls,
    request: async (message, timeoutMs) => { calls.push({ ...message, timeoutMs }); return handler(message, calls.length - 1); }
  };
}

test("N-001 the manifest declares a Tier 3 native companion with its permission and a packaged path", () => {
  assert.equal(manifest.version, "0.22.1");
  assert.ok(ext.permissions.includes("native"), "native permission declared");
  assert.equal(ext.permissions[ext.permissions.length - 1], "native");
  const native = ext.native;
  assert.equal(native.source, "https://github.com/FJCPC-EDU/kettu-magpie-connector");
  assert.equal(native.start, "demand", "started on demand, never with Kettu");
  assert.equal(native.headless, true);
  const win = native.programs.find((p) => p.platform === "win32" && p.arch === "x64");
  assert.ok(win && win.path === "./sh.kettu/bin/magpie-companion-win32-x64.exe");
  assert.ok(fs.existsSync(path.join(ROOT, win.path)), "the packaged binary is present");
  assert.equal(fs.existsSync(path.join(ROOT, "..", "..", "native", "magpie-companion", "main.go")), true, "Go source lives in the repository");
  assert.equal(ext.kettu, ">=0.1.98");
  assert.deepEqual(ext.settings.map((s) => [s.key, s.type]), [["origin", "url"], ["credential", "secret"], ["exportDir", "folder"], ["importFile", "file"]]);
  for (const locale of Object.values(ext.locales)) {
    assert.ok(locale.about.length <= 4000, `about ${locale.about.length} <= 4000`);
    assert.match(locale.about, /native|Tier 3/);
  }
  // The one companion process is not in the published-listing model yet: path entries stay local.
  assert.ok(win.path.startsWith("./sh.kettu/bin/"));
});

test("N-002 the packaged companion speaks the JSON line protocol: hello, ids, unknown types, exited on stdin EOF", { timeout: 20000 }, async () => {
  if (process.platform !== "win32" || !fs.existsSync(BIN)) return; // the exe is the Windows build
  const child = spawn(BIN, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const lines = [];
  let buffered = "";
  child.stdout.on("data", (chunk) => {
    buffered += chunk.toString("utf8");
    let at;
    while ((at = buffered.indexOf("\n")) >= 0) { lines.push(JSON.parse(buffered.slice(0, at))); buffered = buffered.slice(at + 1); }
  });
  const waitFor = async (predicate) => {
    const started = Date.now();
    while (!lines.some(predicate)) { if (Date.now() - started > 8000) throw new Error(`timeout; got ${JSON.stringify(lines)}`); await new Promise((r) => setTimeout(r, 20)); }
    return lines.find(predicate);
  };
  const hello = await waitFor((m) => m.type === "hello");
  assert.equal(hello.program, "magpie-companion");
  assert.equal(hello.version, "0.22.1");
  assert.equal(hello.os, "windows", "runtime.GOOS is reported");
  // An unknown type gets no reply; ids (number and string) come back unchanged.
  child.stdin.write(JSON.stringify({ id: 1, type: "somethingNewer" }) + "\n");
  child.stdin.write(JSON.stringify({ id: 7, type: "portIsFree", port: 65534 }) + "\n");
  child.stdin.write(JSON.stringify({ id: "n2", type: "probe", host: "127.0.0.1", port: 1 }) + "\n");
  child.stdin.write(JSON.stringify({ id: 3, type: "lan" }) + "\n");
  child.stdin.write(JSON.stringify({ id: 4, type: "proxy" }) + "\n");
  const seven = await waitFor((m) => m.id === "7");
  assert.equal(seven.ok, true);
  assert.equal(typeof seven.data.free, "boolean");
  const strId = await waitFor((m) => m.id === "n2");
  assert.equal(strId.ok, true);
  assert.equal(strId.data.open, false, "port 1 is not open");
  const lan = await waitFor((m) => m.id === "3");
  assert.equal(lan.ok, true);
  assert.ok(Array.isArray(lan.data.addresses));
  assert.ok(typeof lan.data.hostname === "string");
  const proxy = await waitFor((m) => m.id === "4");
  assert.equal(proxy.ok, true);
  assert.equal(typeof proxy.data.system.enabled, "boolean");
  assert.equal(lines.filter((m) => m.id === "1").length, 0, "an unknown request type is passed over with no reply");
  // A bad request is answered with a structured error, never a crash.
  child.stdin.write(JSON.stringify({ id: 5, type: "probe", host: "bad host!", port: 80 }) + "\n");
  const bad = await waitFor((m) => m.id === "5");
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "INPUT_INVALID");
  // Ending stdin ends the program (Kettu stops it that way).
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  child.stdin.end();
  const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("timeout"), 5000))]);
  assert.equal(code, 0, "the companion leaves with exit code 0 when its input ends");
});

test("N-003 the packaged companion writes a bounded export to a real temp folder and refuses traversal", { timeout: 20000 }, async () => {
  if (process.platform !== "win32" || !fs.existsSync(BIN)) return;
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-companion-test-"));
  try {
    const run = (messages) => new Promise((resolve, reject) => {
      const child = spawn(BIN, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let out = "";
      child.stdout.on("data", (c) => { out += c.toString("utf8"); });
      child.once("error", reject);
      child.once("exit", () => resolve(out.trim().split("\n").map((l) => JSON.parse(l))));
      child.stdin.end(messages.map((m) => JSON.stringify(m)).join("\n") + "\n");
    });
    const replies = await run([
      { id: 1, type: "writeFile", dir, name: "export.md", text: "# 导出\n正文" },
      { id: 2, type: "writeFile", dir, name: "../outside.md", text: "no" },
      { id: 3, type: "writeFile", dir, name: "big.md", text: "x".repeat(310000) },
      { id: 4, type: "readFile", path: path.join(dir, "export.md") }
    ]);
    const byId = Object.fromEntries(replies.filter((m) => m.id).map((m) => [m.id, m]));
    assert.equal(byId["1"].ok, true);
    assert.equal(byId["1"].data.path, path.join(dir, "export.md"));
    assert.equal(fs.readFileSync(path.join(dir, "export.md"), "utf8"), "# 导出\n正文");
    assert.equal(byId["2"].ok, false);
    assert.equal(byId["2"].error.code, "INPUT_INVALID");
    assert.equal(byId["3"].ok, false);
    assert.equal(byId["3"].error.code, "INPUT_TOO_LARGE");
    assert.equal(byId["4"].ok, true);
    assert.equal(byId["4"].data.text, "# 导出\n正文");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("N-004 without the native client every feature degrades to the existing logic unchanged", async () => {
  const { api } = makeHarness(null);
  const status = await api.nativeStatus();
  assert.equal(status.version, 1);
  assert.equal(status.available, false);
  assert.equal(status.companion, false);
  assert.equal((await api.lanInfo()).code, "NATIVE_UNAVAILABLE");
  assert.equal((await api.portCheck({ port: 3425 })).code, "NATIVE_UNAVAILABLE");
  assert.equal((await api.proxyInfo()).code, "NATIVE_UNAVAILABLE");
  assert.equal((await api.saveExport({ name: "a.md", text: "x" })).code, "NATIVE_UNAVAILABLE");
  assert.equal((await api.importText({ path: "/x" })).code, "NATIVE_UNAVAILABLE");
  assert.equal((await api.copyText("x")).code, "NATIVE_UNAVAILABLE");
  assert.equal(await api.nativeGatewayHealth(), null);
  const panel = await api.panelMessage({ module: "quotas" }, {}, "zh-CN");
  assert.equal("native" in panel, false, "no native key is added to the panel message without a companion");
  const statusView = await api.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(statusView.fields.some((f) => f.label === "本机探测"), false);
  const failed = makeHarness(null);
  failed.host.network = { async request() { throw new Error("offline"); } };
  const api2 = createPluginApi({ defaultOrigin: "http://192.0.2.10:3430", host: failed.host });
  const view = await api2.viewData("status", {}, { locale: "zh-CN" });
  assert.equal(view.fields.some((f) => f.label === "本机探测"), false);
});

test("N-005 native status, LAN info, proxy info and port checks flow through the companion client", async () => {
  const native = fakeNative((m) => {
    if (m.type === "lan") return { hostname: "my-pc", ipv4: "192.168.1.20", addresses: ["192.168.1.20", "10.0.0.7"], loopback: "127.0.0.1", internet: true };
    if (m.type === "proxy") return { environment: {}, httpProxy: "http://user:secret@127.0.0.1:7890", httpsProxy: "", noProxy: "localhost", system: { enabled: true, server: "127.0.0.1:7890", override: "localhost", autoConfig: "" } };
    if (m.type === "gatewayProbe") return { reachable: true, status: 401, magpie: true, latencyMs: 4, reason: "" };
    if (m.type === "probe") return { host: m.host, port: m.port, open: true, latencyMs: 2 };
    if (m.type === "portIsFree") return { port: m.port, free: m.port === 3426 };
    return null;
  });
  const { api } = makeHarness(native);
  const status = await api.nativeStatus({ internet: true });
  assert.equal(status.available, true);
  assert.equal(status.lan.ipv4, "192.168.1.20");
  assert.deepEqual(status.lan.addresses, ["192.168.1.20", "10.0.0.7"]);
  assert.equal(status.health.magpie, true);
  assert.equal(status.health.status, 401);
  assert.equal(status.proxy.httpProxy, "http://127.0.0.1:7890", "a proxy sign-in is stripped before display");
  assert.equal(JSON.stringify(status).includes("secret"), false);
  const lan = await api.lanInfo();
  assert.equal(lan.ipv4, "192.168.1.20");
  assert.equal(lan.suggestedOrigin, "http://192.168.1.20:3430", "the gateway port is reused for the LAN origin");
  const proxy = await api.proxyInfo();
  assert.equal(proxy.system.enabled, true);
  assert.equal(JSON.stringify(proxy).includes("secret"), false);
  const open = await api.portCheck({ port: 3430, host: "127.0.0.1", origin: "http://127.0.0.1:3430" });
  assert.equal(open.open, true);
  assert.equal(open.gateway.magpie, true);
  const free = await api.portCheck({ port: 3426, mode: "free" });
  assert.equal(free.free, true);
  const busy = await api.portCheck({ port: 3430, mode: "free" });
  assert.equal(busy.free, false);
  assert.equal((await api.portCheck({ port: 0 })).code, "INPUT_INVALID");
  assert.equal((await api.portCheck({ port: 80, host: "bad host" })).code, "INPUT_INVALID");
  // The panel reply carries the native info only when the companion answered.
  const panel = await api.panelMessage({ module: "quotas" }, {}, "zh-CN", { native: status });
  assert.equal(panel.native.available, true);
  assert.equal(panel.native.lan.ipv4, "192.168.1.20");
  assert.equal(JSON.stringify(panel).includes("test-key"), false);
});

test("N-006 a failed gateway read is explained by the companion's keyless probe on the status page", async () => {
  const native = fakeNative((m) => m.type === "gatewayProbe" ? { reachable: true, status: 401, magpie: true, latencyMs: 5 } : m.type === "lan" ? { hostname: "my-pc", ipv4: "192.168.1.20", addresses: ["192.168.1.20"], loopback: "127.0.0.1" } : null);
  const { api, host } = makeHarness(native);
  host.network = { async request() { return { status: 401, headers: {}, body: "{}" }; } };
  const view = await api.viewData("status", {}, { locale: "zh-CN", native: await api.nativeStatus() });
  assert.equal(view.badges[0].text, "连接失败");
  const probe = view.fields.find((f) => f.label === "本机探测");
  assert.ok(probe, "a reachable gateway with a refused key is named by the probe");
  assert.match(probe.value, /已响应/);
  assert.match(probe.value, /HTTP 401/);
  for (const status of [200, 401]) {
    const other = await api.viewData("status", {}, { native: { health: { reachable: true, status, magpie: false } } });
    const hint = other.fields.find(f => f.label === "本机探测").value;
    assert.match(hint, /未验证网关类型/);
    assert.doesNotMatch(hint, /Magpie/);
  }
  const tcp = await api.viewData("status", {}, { native: { health: { reachable: true, reason: "https-tcp-only" } } });
  assert.equal(tcp.fields.find(f => f.label === "本机探测").value, "仅 TCP 端口可连接，未验证网关类型");
  assert.equal(view.fields.find((f) => f.label === "本机局域网地址").value, "my-pc · 192.168.1.20");
  assert.equal(JSON.stringify(view).includes("test-key"), false);
});

test("Usage caches the newest successful read without restamping a late response", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100000 });
  for (const scenario of ["refresh", "cold", "old-first", "new-failed", "old-failed"]) {
    const { api, host } = makeHarness();
    const gates = [Promise.withResolvers(), Promise.withResolvers()];
    let reads = 0;
    host.network.request = async () => {
      const index = reads++;
      if (index < 2) await gates[index].promise;
      const failed = index === 0 && scenario === "old-failed" || index === 1 && scenario === "new-failed";
      return { status: failed ? 503 : 200, headers: {}, body: JSON.stringify({ ...USAGE, calls: (index + 1) * 10 }) };
    };
    const old = api.getUsage();
    const newer = api.getUsage({ fresh: scenario !== "cold" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 2);
    if (scenario === "old-first") { gates[0].resolve(); assert.equal((await old).usage.calls, 10); }
    gates[1].resolve();
    if (scenario === "new-failed") assert.ok((await newer).code);
    else assert.equal((await newer).usage.calls, 20);
    t.mock.timers.tick(2000);
    gates[0].resolve();
    const expected = scenario === "new-failed" ? 10 : 20;
    if (scenario !== "old-first") assert.equal((await old).usage.calls, expected);
    const json = JSON.parse((await api.exportPayload("usage", { format: "json" })).text);
    assert.equal(json.usage.calls, expected, scenario);
    assert.ok((await api.exportPayload("usage")).text.includes(`- 调用：${expected} 次`));
    assert.equal(reads, 2);
    t.mock.timers.tick(scenario === "new-failed" ? 60000 : 58000);
    assert.equal((await api.getUsage()).usage.calls, 30, "TTL starts at the winning success");
  }
});

test("Late quota reads cannot change export data, refresh time or cache expiry", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T01:02:59Z") });
  const { api, host } = makeHarness();
  const pending = Promise.withResolvers();
  let reads = 0;
  host.network.request = async () => {
    const used = [10, 90, 33][reads++];
    if (used === 10) await pending.promise;
    const data = [{ provider: "sample", windows: [{ name: "week", used, remaining: 100 - used, resetsAt: "2026-12-21T00:00:00Z" }] }];
    return { status: 200, headers: {}, body: JSON.stringify({ data }) };
  };
  const older = api.quotasStatus({ fresh: true });
  await new Promise(resolve => setImmediate(resolve));
  const newest = await api.quotasStatus({ fresh: true });
  assert.equal(newest.status.progress, 10);
  t.mock.timers.tick(2000);
  pending.resolve();
  const late = await older;
  assert.equal(late.status.progress, 10);
  assert.equal(late.status.detail.split(" · ")[0], newest.status.detail.split(" · ")[0]);
  const report = async () => JSON.parse((await api.exportPayload("quotas", { format: "json" })).text).groups[0].bars[0].used;
  assert.equal(await report(), 90);
  assert.equal(reads, 2);
  t.mock.timers.tick(58000);
  assert.equal(await report(), 33, "late completion did not extend the newer cache lifetime");
});

test("Single-account Markdown shows the read state with exactly one set of bars", async () => {
  for (const [state, suffix, bars] of [[{ error: "offline" }, "（读取失败）", 0], [{ readError: "offline" }, "（缓存）", 1], [{}, "", 1]]) {
    const { api, host } = makeHarness();
    const data = [{ ...QUOTAS.data[0], user: "only-account", ...state }];
    host.network.request = async () => ({ status: 200, headers: {}, body: JSON.stringify({ data }) });
    const report = await api.exportPayload("quotas");
    assert.deepEqual(report.text.split("\n").filter(line => line.startsWith("- 账号")), ["- 账号 only-account" + suffix]);
    assert.equal((report.text.match(/已用/g) || []).length, bars);
    assert.equal(report.bytes, Buffer.byteLength(report.text));
  }
});

test("Cold Skill reads keep the winning directory and its own Hub snapshot together", async () => {
  for (const scenario of ["new-first", "old-first", "new-failed", "forced"]) {
    const { api, host } = makeHarness();
    const gates = [Promise.withResolvers(), Promise.withResolvers()];
    let skillReads = 0, hubReads = 0;
    host.network.request = async req => {
      const reply = (body, status = 200) => ({ status, headers: {}, body: JSON.stringify(body) });
      if (req.path.endsWith("/skills")) {
        const i = skillReads++;
        await gates[i].promise;
        return reply({ skills: [{ name: `skill${i}`, repo: `repo/${i}` }] }, i === 1 && scenario === "new-failed" ? 503 : 200);
      }
      if (req.path.endsWith("/hub")) {
        const i = hubReads++;
        await gates[i].promise;
        return reply({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: `server${i}__read` }] } });
      }
      return reply({});
    };
    const first = api.panelData({ module: "skill" });
    const second = api.panelData({ module: "skill" }, { fresh: scenario === "forced" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([skillReads, hubReads], [2, 2]);
    if (scenario === "old-first") { gates[0].resolve(); assert.ok((await first).ok); }
    gates[1].resolve();
    assert.equal((await second).ok, scenario !== "new-failed");
    gates[0].resolve();
    await first;
    const winner = scenario === "new-failed" ? 0 : 1;
    const search = await api.panelData({ module: "skill", query: `skill${winner}` });
    assert.equal(search.sources.length, 1, scenario);
    const mcp = await api.panelData({ module: "mcp", query: "read" });
    assert.deepEqual(mcp.servers.map(server => server.matched), [[`server${winner}__read`]], scenario);
    if (winner === 1) assert.deepEqual(Object.keys((await api.mcpTools()).tools), ["server1"]);
    assert.deepEqual([skillReads, hubReads], [2, 2]);
  }
});

test("MCP export and search use the same Hub snapshot even if it expires during the Skill read", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100000 });
  for (const op of ["json", "md", "search", "list"]) {
    const { api, host } = makeHarness();
    let reads = 0;
    const slow = Promise.withResolvers();
    const original = host.network.request;
    host.network.request = async req => {
      if (req.path.endsWith("/hub") && ++reads > 1) return { status: 503, headers: {}, body: "{}" };
      if (req.path.endsWith("/skills")) await slow.promise;
      return original(req);
    };
    await api.mcpTools();
    t.mock.timers.tick(59900);
    if (op === "list") await api.viewAction("dashboard-list", "module-mcp");
    const result = op === "search" ? api.panelData({ module: "mcp", query: "get_me" })
      : op === "list" ? api.viewData("dashboard-list", { mcpQuery: "get_me" }) : api.exportPayload("mcp", { format: op });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(250);
    slow.resolve();
    const value = await result;
    assert.equal(reads, 1, op);
    if (op === "search") assert.deepEqual(value.servers[0].matched, ["github__get_me"]);
    else if (op === "list") assert.match(value.rows.find(row => row.id === "mcp:github").subtitle, /github__get_me/);
    else if (op === "json") assert.equal(JSON.parse(value.text).servers[0].tools[0].name, "github__get_me");
    else assert.match(value.text, /github__get_me/);
  }
});

test("Skill and MCP exports read only their sources, respect refresh, and leave catalog safety intact", async () => {
  const { api, host, requests } = makeHarness();
  const original = host.network.request;
  const paths = [];
  let label = "before", outage = false;
  host.network.request = req => {
    paths.push(req.path);
    if (req.path.endsWith("/instructions") && outage) return { status: 503, headers: {}, body: "{}" };
    const body = req.path.endsWith("/skills") ? { skills: [{ name: `skill-${label}`, repo: "fixture/catalog" }] }
      : req.path.endsWith("/hub") ? { jsonrpc: "2.0", id: 1, result: { tools: [{ name: `${label}__read` }] } } : null;
    return body ? { status: 200, headers: {}, body: JSON.stringify(body) } : original(req);
  };
  assert.equal((await api.panelData({ module: "skill" })).ok, true);
  assert.equal((await api.panelData({ module: "mcp" })).ok, true);
  outage = true;
  label = "after";
  paths.length = 0;
  const skill = await api.exportPayload("skill", { format: "json" });
  assert.equal(JSON.parse(skill.text).skills[0].name, "skill-after");
  assert.deepEqual(paths.splice(0), ["/v1/magpie/admin/library/skills"]);
  const mcp = await api.exportPayload("mcp", { format: "json" });
  assert.equal(JSON.parse(mcp.text).servers[0].tools[0].name, "before__read");
  assert.deepEqual(paths.splice(0), [], "MCP export can reuse the warm Hub cache");
  const fresh = await api.exportPayload("mcp", { fresh: true });
  assert.match(fresh.text, /after__read/);
  assert.deepEqual(paths.splice(0), ["/mcp/magpie/hub"]);
  label = "fresh-skill";
  assert.match((await api.exportPayload("skill", { fresh: true })).text, /skill-fresh-skill/);
  assert.deepEqual(paths.splice(0), ["/v1/magpie/admin/library/skills"]);
  assert.ok(requests.every(req => !req.path.includes("/memory")));
  assert.equal((await api.commandCatalog()).code, "GATEWAY_SERVER_ERROR");
  assert.ok(paths.includes("/v1/magpie/admin/library/instructions"), "complete catalogs still read Instructions");
});

test("JSON usage export does not format a Markdown table", async (t) => {
  const { api, host } = makeHarness();
  const models = Array.from({ length: 300 }, (_, i) => ({ ...USAGE.models[0], name: `model-${i}`, calls: i }));
  host.network.request = async () => ({ status: 200, headers: {}, body: JSON.stringify({ ...USAGE, models }) });
  const formatting = t.mock.method(Number.prototype, "toFixed");
  const result = await api.exportPayload("usage", { format: "json" });
  assert.equal(formatting.mock.callCount(), 0);
  formatting.mock.restore();
  const exported = JSON.parse(result.text).usage.models;
  assert.equal(exported.length, 300);
  assert.equal(exported[0].name, "model-0");
  assert.match((await api.exportPayload("usage")).text, /model-299/);
});

test("Export preparation counts UTF-8 bytes once", async (t) => {
  const { api } = makeHarness();
  const count = t.mock.method(String.prototype, "codePointAt");
  const report = await api.exportPayload("models");
  const calls = count.mock.callCount();
  count.mock.restore();
  assert.equal(calls, [...report.text].length);
  assert.equal(report.bytes, Buffer.byteLength(report.text));
});

test("Markdown export is not capped at the 600 accounts shown in the panel", async () => {
  const { api, host } = makeHarness();
  const data = Array.from({ length: 601 }, (_, i) => ({ ...QUOTAS.data[0], user: `account-${i}` }));
  host.network.request = async () => ({ status: 200, headers: {}, body: JSON.stringify({ data }) });
  const report = await api.exportPayload("quotas");
  assert.equal(report.code, undefined);
  assert.equal(report.text.match(/^- 账号 /gm).length, 601);
  assert.match(report.text, /account-600/);
  assert.equal((await api.panelMessage({ module: "quotas" })).groups[0].items.length, 600);
});

test("N-007 exports cover every module as Markdown or JSON, bounded in size, with safe file names", async () => {
  const written = [];
  const native = fakeNative((m) => {
    if (m.type === "writeFile") { written.push(m); return { path: `C:\\Users\\me\\Downloads\\${m.name}`, bytes: Buffer.byteLength(m.text, "utf8"), append: false }; }
    return null;
  });
  const { api } = makeHarness(native);
  for (const module of ["quotas", "usage", "models", "skill", "mcp", "memory"]) {
    const md = await api.exportPayload(module, {});
    assert.equal(md.code, undefined, `${module} md: ${md.code}`);
    assert.match(md.name, /^magpie-[a-z-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.md$/);
    assert.ok(md.text.length > 0 && md.text.length <= 200000);
    const json = await api.exportPayload(module, { format: "json" });
    assert.equal(json.code, undefined, `${module} json: ${json.code}`);
    assert.match(json.name, /\.json$/);
    assert.doesNotThrow(() => JSON.parse(json.text));
    const saved = await api.saveExport({ name: md.name, text: md.text });
    assert.equal(saved.ok, true);
    assert.equal(saved.path, `C:\\Users\\me\\Downloads\\${md.name}`);
  }
  // Unsafe names, oversize text and relative folders are refused before any companion call.
  const before = written.length;
  assert.equal((await api.saveExport({ name: "../evil.md", text: "x" })).code, "INPUT_INVALID");
  assert.equal((await api.saveExport({ name: "ok.md", text: "x".repeat(200001) })).code, "EXPORT_TOO_LARGE");
  assert.equal((await api.saveExport({ name: "ok.md", text: "x", dir: "relative/path" })).code, "INPUT_INVALID");
  assert.equal((await api.saveExport({ name: "ok.md", text: "字".repeat(66667) })).code, "EXPORT_TOO_LARGE");
  assert.equal(written.length, before);
  assert.equal((await api.saveExport({ name: "ok.md", text: "😀".repeat(50000) })).bytes, 200000);
  const withDir = await api.saveExport({ name: "ok.md", text: "hello", dir: "C:\\Users\\me\\Documents" });
  assert.equal(withDir.ok, true);
  assert.equal(written[written.length - 1].dir, "C:\\Users\\me\\Documents");
});

test("Export accepts a complete Windows UNC folder including the share root", async () => {
  const native = fakeNative(m => ({ path: m.dir + "\\fixture.md", bytes: 1 }));
  const { api } = makeHarness(native);
  const root = "\\\\fixture-server\\fixture-share";
  for (const dir of [root, root + "\\", root + "\\subfolder"]) {
    const saved = await api.saveExport({ dir, name: "fixture.md", text: "x" });
    assert.equal(saved.ok, true, dir);
    assert.equal(native.calls.at(-1).type, "writeFile");
    assert.equal(native.calls.at(-1).dir, dir);
  }
  for (const dir of ["\\\\fixture-server", "\\\\fixture-server\\", "\\\\fixture-server\\\\subfolder", "\\\\fixture-server\\bad?share", "\\\\fixture-server\\..", "\\\\.\\fixture-share", "\\subfolder", "C:subfolder", "subfolder\\child"]) {
    assert.equal((await api.saveExport({ dir, name: "fixture.md", text: "x" })).code, "INPUT_INVALID", dir);
  }
  assert.equal(native.calls.length, 3, "invalid folders never reach the companion");
});

test("N-008 import reads a local text file the user named and refuses empty or non-text files", async () => {
  const native = fakeNative((m) => {
    if (m.type !== "readFile") return null;
    if (m.path === "C:\\skill\\SKILL.md") return { path: m.path, text: "\n# Skill\n内容", bytes: 14 };
    if (m.path === "C:\\empty.txt") return { path: m.path, text: "   ", bytes: 3 };
    return null;
  });
  const { api } = makeHarness(native);
  const got = await api.importText({ path: "C:\\skill\\SKILL.md" });
  assert.equal(got.code, undefined);
  assert.equal(got.name, "SKILL.md");
  assert.equal(got.text, "\n# Skill\n内容");
  assert.equal((await api.importText({ path: "C:\\empty.txt" })).code, "IMPORT_EMPTY");
  assert.equal((await api.importText({ path: "" })).code, "INPUT_INVALID");
  assert.equal((await api.importText({ path: "C:\\missing.txt" })).code, "IMPORT_FAILED");
});

test("N-009 copy puts text on the clipboard through the companion and reports refusal", async () => {
  const sent = [];
  const native = fakeNative((m) => { if (m.type === "copy") { sent.push(m.text); return { copied: true, bytes: Buffer.byteLength(m.text, "utf8") }; } return null; });
  const { api } = makeHarness(native);
  const ok = await api.copyText("192.168.1.20");
  assert.equal(ok.ok, true);
  assert.deepEqual(sent, ["192.168.1.20"]);
  assert.equal((await api.copyText("")).code, "INPUT_INVALID");
  const refusing = makeHarness(fakeNative(() => null));
  assert.equal((await refusing.api.copyText("x")).code, "COPY_FAILED");
});

test("A requested native stop survives passive refresh and late start completion until user recovery", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const listeners = new Map();
  let starts = 0, panelRead = null;
  const start = Promise.withResolvers(), sent = [];
  const emit = (event, payload) => listeners.get(event)(payload);
  globalThis.kettu = {
    on: (event, handler) => listeners.set(event, handler),
    async call(name, key) {
      if (name === "settings.get") return "http://192.0.2.10:3430";
      if (name === "settings.secret") return "fixture-key";
      if (name === "storage.get") return key === "panel" && panelRead ? panelRead.promise : null;
      if (name === "native.start") { if (++starts === 1) await start.promise; return; }
      if (name === "native.send") {
        sent.push(key.type);
        await emit("native.message", { message: { type: "reply", id: key.id, ok: true, data: key.type === "lan" ? { hostname: "fixture-box", ipv4: "192.0.2.55" } : {} } });
      }
      if (name === "network.fetch") return { status: 503, headers: {}, body: "{}" };
      return null;
    }
  };
  const file = require.resolve("../sh.kettu/main.js");
  delete require.cache[file];
  t.after(() => { delete globalThis.kettu; delete require.cache[file]; require(file); });
  require(file);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const read = () => emit("view.data", { view: "status", locale: "en" });
  const refresh = () => emit("ui.message", { view: "dashboard", frame: "a".repeat(32), message: { type: "refresh", route: { module: "quotas" } } });
  const hello = (pid, program = "magpie-companion") => emit("native.message", { message: { type: "hello", program, pid } });
  const exit = outcome => emit("native.exited", { outcome });
  const initial = read();
  await tick();
  assert.equal(starts, 1);
  hello(11);
  panelRead = Promise.withResolvers();
  const lateRefresh = refresh();
  await tick();
  exit("stopped");
  const held = panelRead;
  panelRead = null;
  t.mock.timers.tick(59000);
  await read();
  assert.deepEqual(sent, []);
  t.mock.timers.tick(2000);
  start.resolve();
  held.resolve(null);
  await Promise.all([initial, lateRefresh]);
  hello(11); // The stopped instance cannot reopen itself.
  hello(12, "unknown-program");
  await read();
  await refresh();
  await emit("background.wake", { name: "default" });
  t.mock.timers.tick(120000);
  await read();
  assert.equal(starts, 1, "passive reads must not restart a stopped companion after 60 seconds");
  assert.deepEqual(sent, [], "neither the late start nor a duplicate hello marked the program running");

  await emit("action.run", { action: "refresh-magpie-status", locale: "en" });
  await read();
  assert.equal(starts, 2, "an explicit Status retry permits a start");
  hello(12);
  exit("stopped");
  hello(13);
  const manual = await read();
  assert.equal(starts, 2, "the user-started instance does not need a plugin start");
  assert.match(manual.fields.find(row => row.label === "This computer's LAN address").value, /192\.0\.2\.55/);

  exit("ended");
  t.mock.timers.tick(999);
  await read();
  assert.equal(starts, 2);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(starts, 3);
  exit("ended");
  t.mock.timers.tick(1999);
  assert.equal(starts, 3);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(starts, 4);
  exit("ended");
  t.mock.timers.tick(59999);
  await read();
  assert.equal(starts, 4, "the existing crash cooldown still applies");
  t.mock.timers.tick(1);
  await read();
  assert.equal(starts, 5, "only the crash cooldown expires");
});

test("N-010 the script's native client starts on demand, correlates ids, times out, ignores unknown and restarts with backoff", async () => {
  const listeners = new Map();
  const storage = new Map();
  const posted = [];
  const calls = [];
  let failingStart = false, configured = false, holdProbe = false;
  const native = { running: false, starts: 0, sent: [] };
  globalThis.kettu = {
    on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); return () => listeners.get(name).delete(listener); },
    async call(name, ...args) {
      calls.push([name, ...args]);
      if (name === "settings.get") return args[0] === "origin" ? "http://192.0.2.10:3430" : "";
      if (name === "settings.secret") return configured ? "test-key" : "";
      if (name === "storage.get") return storage.has(args[0]) ? storage.get(args[0]) : null;
      if (name === "storage.set") { storage.set(args[0], args[1]); return null; }
      if (name === "ui.postMessage") { posted.push(args); return 1; }
      if (name === "ui.setItem" || name === "ui.toast") return null;
      if (name === "native.start") { if (failingStart) throw new Error("The program did not start"); native.running = true; native.starts += 1; return null; }
      if (name === "native.send") {
        if (!native.running) throw new Error("The program does not run; start it with native.start");
        native.sent.push(args[0]);
        const m = args[0];
        if (m.type === "lan" && m.id) setTimeout(() => emit("native.message", { message: { type: "reply", id: m.id, ok: true, data: { hostname: "pc", ipv4: "192.168.1.20", addresses: ["192.168.1.20"], loopback: "127.0.0.1" } } }), 1);
        if (m.type === "copy" && m.id) setTimeout(() => emit("native.message", { message: { type: "reply", id: m.id, ok: true, data: { copied: true, bytes: 5 } } }), 1);
        if (m.type === "writeFile" && m.id) setTimeout(() => emit("native.message", { message: { type: "reply", id: m.id, ok: true, data: { path: "C:\\Users\\me\\Downloads\\" + m.name, bytes: Buffer.byteLength(m.text, "utf8"), append: false } } }), 1);
        if (m.type === "gatewayProbe" && m.id && !holdProbe) setTimeout(() => emit("native.message", { message: { type: "reply", id: m.id, ok: true, data: { reachable: true, status: 401, magpie: true, latencyMs: 3, reason: "" } } }), 1);
        if (m.type === "proxy" && m.id) setTimeout(() => emit("native.message", { message: { type: "reply", id: m.id, ok: true, data: { httpProxy: "", httpsProxy: "", noProxy: "", system: { enabled: false, server: "", autoConfig: "" } } } }), 1);
        return null;
      }
      if (name === "network.fetch") {
        const p = args[0].replace(/^https?:\/\/[^/]+/, "");
        const body = p.startsWith("/v1/magpie/quotas") ? QUOTAS : p === "/v1/models" ? MODELS : {};
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
      }
      throw new Error(`unexpected call ${name}`);
    }
  };
  const emit = (name, payload) => Promise.all([...(listeners.get(name) || [])].map((listener) => listener(payload)));
  const file = require.resolve("../sh.kettu/main.js");
  delete require.cache[file];
  try {
    storage.set("panel", { module: "quotas", pinned: "auto" });
    require(file);
    const frame = "c".repeat(32);
    const page = (message) => emit("ui.message", { view: "dashboard", frame, message, locale: "zh-CN" }).then((list) => list.find((item) => item !== null && item !== undefined));
    // Before any panel opens the companion was never started: demand start only.
    assert.equal(native.starts, 0, "the script does not start the companion at load");
    const status = () => emit("view.data", { view: "status", locale: "en" }).then(list => list.find(Boolean));
    assert.equal((await status()).badges[0].text, "Not configured");
    assert.equal(calls.some(([name]) => name === "network.fetch"), false);
    assert.equal(native.sent.some(m => m.type === "gatewayProbe"), false);
    assert.equal(native.starts, 0);
    configured = true;
    // The panel's ready opens the panel; the script asks the companion for its status.
    await page({ type: "ready" });
    assert.equal(native.starts, 1, "started once on demand");
    const panelReply = posted[posted.length - 1][0];
    assert.equal(native.sent.filter((m) => m.type === "lan" && m.id).length >= 1, true);
    assert.equal(panelReply.type, "panel");
    assert.equal(panelReply.native, undefined, "M15 ready completes before the delayed native answers");
    await new Promise(resolve => setTimeout(resolve, 30));
    const [diagnostics, target] = posted.find(([msg]) => msg.type === "nativeStatus");
    assert.deepEqual(target, { frame });
    assert.equal(diagnostics.native.available, true);
    assert.equal(diagnostics.native.lan.ipv4, "192.168.1.20");
    const probes = () => native.sent.filter(m => m.type === "gatewayProbe").length;
    const before = probes();
    assert.equal((await status()).badges[0].text, "Connected");
    assert.equal(probes(), before + 1);
    holdProbe = true;
    await page({ type: "refresh", route: { module: "quotas" }, seq: 2 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(probes(), before + 2);
    assert.equal(posted.at(-1)[0].type, "panel", "refresh paints without waiting for diagnostics");
    const delayed = native.sent.filter(m => m.type === "gatewayProbe").at(-1);
    await emit("native.message", { message: { type: "reply", id: delayed.id, ok: true, data: { reachable: true, status: 200 } } });
    await new Promise(resolve => setTimeout(resolve, 15));
    const update = posted.at(-1)[0];
    assert.equal(update.type, "nativeStatus");
    assert.equal(update.seq, 2);
    assert.equal(update.native.health.reachable, true);
    holdProbe = false;
    configured = false;
    await page({ type: "refresh", route: { module: "quotas" }, seq: 3 });
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(probes(), before + 2, "refresh without a key never probes");
    configured = true;
    // A reply for an unknown id is ignored; an unknown message type is ignored.
    await emit("native.message", { message: { type: "reply", id: "n999999", ok: true, data: { hostname: "evil" } } });
    await emit("native.message", { message: { type: "hello", program: "magpie-companion" } });
    await emit("native.message", { message: null });
    // Panel ops: copy and port check go through the companion and answer only the asking frame.
    const copied = await page({ type: "native", op: "copy", token: "t1", text: "hello" });
    assert.deepEqual(copied, { sent: true });
    const copyReply = posted[posted.length - 1][0];
    assert.equal(copyReply.type, "native");
    assert.equal(copyReply.op, "copy");
    assert.equal(copyReply.ok, true, "the script reports the companion's clipboard answer back to the page");
    assert.equal(copyReply.token, "t1", "the panel's correlation token is echoed");
    assert.deepEqual(posted[posted.length - 1][1], { frame });
    // Export op: the script builds the payload, asks for the folder setting, has the companion write the file and toasts the path.
    const exported = await page({ type: "native", op: "export", module: "quotas", format: "md", token: "t3" });
    assert.deepEqual(exported, { sent: true });
    const expReply = posted[posted.length - 1][0];
    assert.equal(expReply.type, "native");
    assert.equal(expReply.op, "export");
    assert.equal(expReply.token, "t3");
    assert.equal(expReply.ok, true, "export writes through the companion and answers ok");
    assert.match(expReply.path, /magpie-quotas-/, "the companion's written path is returned to the page");
    const writeCall = native.sent.filter((m) => m.type === "writeFile" && m.id).pop();
    assert.ok(writeCall && writeCall.name.endsWith(".md") && writeCall.text.includes("Magpie"));
    // Import op: without a configured file setting the script answers ok:false with a hint.
    await page({ type: "native", op: "import", token: "t4" });
    const impReply = posted[posted.length - 1][0];
    assert.equal(impReply.ok, false);
    assert.equal(impReply.error, "INPUT_INVALID");
    assert.match(impReply.hint, /设置/);
    // native.exited: a demand-started program is restarted with backoff, at most twice.
    await new Promise(resolve => setTimeout(resolve, 20)); // auto-probe answered before this exit
    native.running = false;
    await emit("native.exited", { exitCode: 1, signal: null, outcome: "ended" });
    const waitStarts = async (want) => {
      const started = Date.now();
      while (native.starts < want) { if (Date.now() - started > 6000) break; await new Promise((resolve) => setTimeout(resolve, 50)); }
      return native.starts;
    };
    assert.equal(await waitStarts(2), 2, "the first restart happens after about a second");
    await new Promise(resolve => setTimeout(resolve, 20)); // auto-probe answered before this exit
    native.running = false;
    await emit("native.exited", { exitCode: 1, signal: null, outcome: "ended" });
    assert.equal(await waitStarts(3), 3, "the second restart happens after about two seconds");
    await new Promise(resolve => setTimeout(resolve, 20)); // auto-probe answered before this exit
    native.running = false;
    await emit("native.exited", { exitCode: 1, signal: null, outcome: "ended" });
    await new Promise((resolve) => setTimeout(resolve, 4200));
    assert.equal(native.starts, 3, "no third restart: the script gives up and falls back");
    await emit("native.exited", { exitCode: 1, signal: null, outcome: "down" });
    // Kettu kept it down: no immediate restart.
    const startsBefore = native.starts;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(native.starts, startsBefore, "down is not restarted by the script");
    // A failed start degrades: the panel still answers, without native info.
    failingStart = true;
    native.running = false;
    await page({ type: "native", op: "copy", token: "t2", text: "x" });
    const failedCopy = posted[posted.length - 1][0];
    assert.equal(failedCopy.op, "copy");
    assert.equal(failedCopy.ok, false);
    await page({ type: "ready" });
    const degraded = posted[posted.length - 1][0];
    assert.equal(degraded.type, "panel");
    assert.equal(degraded.ok, true, "the panel works without the companion");
    assert.equal("native" in degraded, false);
  } finally {
    delete globalThis.kettu;
    delete require.cache[file];
    require(file);
  }
});

test("A sent export without confirmation reports once on timeout or exit and ignores late success", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const listeners = new Map(), writes = [], replies = [];
  const frame = "c".repeat(32);
  const file = require.resolve("../sh.kettu/main.js");
  globalThis.kettu = {
    on(name, fn) { listeners.set(name, fn); },
    async call(name, arg) {
      if (name === "settings.get") return arg === "origin" ? "http://192.0.2.10:3430" : "";
      if (name === "settings.secret") return "test-key";
      if (name === "network.fetch") return { status: 200, headers: {}, body: JSON.stringify(QUOTAS) };
      if (name === "native.send") writes.push(arg);
      if (name === "ui.postMessage") replies.push(arg);
      return null;
    }
  };
  delete require.cache[file];
  t.after(() => { delete globalThis.kettu; delete require.cache[file]; require(file); });
  require(file);
  const copy = listeners.get("ui.message")({ view: "dashboard", frame, message: { type: "native", op: "copy", text: "fixture", token: "copy" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes[0].type, "copy");
  t.mock.timers.tick(4000);
  await copy;
  assert.equal(replies[0].error, "COPY_UNCONFIRMED");
  for (const token of ["timeout", "exit"]) {
    const pending = listeners.get("ui.message")({ view: "dashboard", frame, message: { type: "native", op: "export", module: "quotas", token } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, replies.length + 1);
    const write = writes.at(-1);
    assert.equal(write.type, "writeFile");
    if (token === "exit") await listeners.get("native.exited")({ outcome: "down" });
    else t.mock.timers.tick(9000);
    assert.deepEqual(await pending, { sent: true });
    await listeners.get("native.message")({ message: { type: "reply", id: write.id, ok: true, data: { path: write.name, bytes: 42 } } });
    t.mock.timers.tick(10000);
    assert.deepEqual(replies.filter(r => r.token === token).map(r => [r.ok, r.error]), [[false, "EXPORT_UNCONFIRMED"]]);
  }
});

test("N-011 the panel draws the native card only when the companion answered, and its copy button asks the script", async () => {
  // The card lives in panel.js; the pure DOM check runs in panel.test.js (mini DOM).  Here the
  // wording and the model contract are checked.
  const model = require("../sh.kettu/ui/panel-model.js");
  assert.equal(typeof model.createModel("zh-CN").t("nativeTitle"), "string");
  for (const key of ["nativeTitle", "nativeThis", "nativeCopyIp", "nativePortCheck", "nativeExportMd", "nativeImportDone"]) {
    assert.notEqual(model.TEXT.zh[key], undefined, key);
    assert.notEqual(model.TEXT.en[key], undefined, key);
  }
  const { mountPanel } = require("./support/mini-dom.js");
  const source = fs.readFileSync(path.join(ROOT, "sh.kettu", "ui", "panel.js"), "utf8");
  const boot = () => mountPanel({ model, source });
  const state = { module: "quotas", mode: "remaining", currency: "usd", auto: false, onlyWarn: false, opened: [], pinned: "auto", query: { skill: "", mcp: "", memory: "" } };
  const base = { type: "panel", ok: true, module: "quotas", query: "", state, status: null, at: "2026-12-25T10:00:00.000Z", groups: [] };
  // Without native data the card is absent.
  const plain = boot();
  plain.sendPanel(base);
  assert.equal(plain.doc.querySelector(".native-card"), null, "no native card without a companion");
  assert.equal(plain.doc.querySelector("main").textContent.includes("This computer") || plain.doc.querySelector("main").textContent.includes("本机地址"), false);
  // With native data the card shows the LAN address and its buttons; copy posts a native op to the script.
  const page = boot();
  page.sendPanel({ ...base, native: {
    version: 1, available: true, companion: true,
    lan: { hostname: "my-pc", ipv4: "192.168.1.20", addresses: ["192.168.1.20", "10.0.0.7"], loopback: "127.0.0.1" },
    proxy: { httpProxy: "http://127.0.0.1:7890", httpsProxy: "", noProxy: "localhost", system: { enabled: true, server: "127.0.0.1:7890", autoConfig: "" } },
    health: { origin: "http://192.0.2.10:3430", reachable: true, status: 401, magpie: true, latencyMs: 3, reason: "" }
  } });
  const card = page.doc.querySelector(".native-card");
  assert.ok(card, "the native card is drawn when the companion answered");
  const cardText = card.textContent;
  assert.match(cardText, /my-pc · 192\.168\.1\.20/);
  assert.match(cardText, /127\.0\.0\.1:7890/);
  const copy = page.doc.querySelector('button[data-act="native-copy"][data-copy="192.168.1.20"]');
  assert.ok(copy, "a copy-IP button exists");
  page.fire(copy, "click", { bubbles: true });
  const sent = page.posted.find((m) => m.type === "native");
  assert.ok(sent, "copy asks the script for the native op");
  assert.equal(sent.op, "copy");
  assert.equal(sent.text, "192.168.1.20");
  // Export button posts an export op for the current module.
  const exportMd = page.doc.querySelector('button[data-act="native-export"][data-format="md"]');
  assert.ok(exportMd);
  page.fire(exportMd, "click", { bubbles: true });
  const exp = page.posted.filter((m) => m.type === "native").pop();
  assert.equal(exp.op, "export");
  assert.equal(exp.module, "quotas");
  assert.equal(exp.format, "md");
  // Export reply echoes the token and settles into the card; the script echoes it too.
  assert.ok(exp.token, "the panel sends a token with each native op");
  page.sendPanel({ type: "native", op: "export", token: exp.token, ok: true, path: "C:\\Downloads\\x.md", module: "quotas" });
  return Promise.resolve().then(() => new Promise((r) => setTimeout(r, 0))).then(() => {
    assert.match(page.doc.querySelector(".native-card").textContent, /x\.md|已保存|Exported/);
    // A port check posts its op and settles the answer into the card (token correlated).
    const num = page.doc.querySelector(".native__num");
    assert.ok(num, "the port number input exists");
    num.value = "3430";
    const probeBtn = page.doc.querySelector('button[data-act="native-port-check"]');
    page.fire(probeBtn, "click", { bubbles: true });
    const portOp = page.posted.filter((m) => m.type === "native").pop();
    assert.equal(portOp.op, "portCheck");
    assert.equal(portOp.port, 3430);
    assert.ok(portOp.token);
    page.sendPanel({ type: "native", op: "portCheck", token: portOp.token, ok: true, result: { port: 3430, host: "127.0.0.1", open: true, latencyMs: 2 } });
    return Promise.resolve().then(() => new Promise((r) => setTimeout(r, 0)));
  }).then(() => {
    assert.match(page.doc.querySelector(".native-card").textContent, /3430 · 端口已开放/);
    page.sendPanel({ type: "nativeStatus", native: { available: true, health: { reachable: true, reason: "https-tcp-only" } } });
    assert.match(card.textContent, /仅 TCP 端口可连接，未验证网关类型/);
    assert.doesNotMatch(card.textContent, /HTTP \?|不像 Magpie/);
    page.fire(exportMd, "click", { bubbles: true });
    assert.doesNotMatch(card.textContent, /x\.md/);
    page.sendPanel({ type: "native", token: page.posted.at(-1).token, ok: false, error: "EXPORT_TOO_LARGE" });
    return new Promise(resolve => setImmediate(resolve));
  }).then(async () => {
    assert.match(card.textContent, /导出失败.*UTF-8/);
    page.fire(exportMd, "click", { bubbles: true });
    page.win.runTimeouts();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(card.textContent, /未确认/);
    assert.doesNotMatch(card.textContent, /导出失败|x\.md/);
  });
});


test("M03 --check compares in isolation, reporting a missing or stale target without repairing it", () => {
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "magpie-check-"));
  const file = path.join(dir, "plugins/magpie-gateway/sh.kettu/bin", path.basename(BIN));
  try {
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.copyFileSync(path.join(ROOT, "../../scripts/build-native.mjs"), path.join(dir, "scripts/build-native.mjs"));
    fs.cpSync(path.join(ROOT, "../../native"), path.join(dir, "native"), { recursive: true });
    fs.mkdirSync(path.join(dir, "plugins/magpie-gateway"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "plugin.json"), path.join(dir, "plugins/magpie-gateway/plugin.json"));
    const run = (...flags) => spawnSync(process.execPath, [path.join(dir, "scripts/build-native.mjs"), "--all", ...flags], { encoding: "utf8" });
    const missing = run("--check");
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /ENOENT/);
    assert.ok(!fs.existsSync(path.dirname(file)));
    const build = run();
    assert.equal(build.status, 0, build.stderr);
    const stamp = fs.statSync(file).mtimeMs;
    assert.equal(run("--check").status, 0);
    assert.equal(fs.statSync(file).mtimeMs, stamp);
    fs.appendFileSync(file, "stale");
    const expected = fs.readFileSync(file);
    const stale = run("--check");
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /outdated native program/);
    assert.deepEqual(fs.readFileSync(file), expected);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("M15 status does not wait for hung diagnostics beyond its remaining budget", async () => {
  const { api } = makeHarness();
  const start = Date.now();
  const view = await api.viewData("status", {}, { deadline: start + 40, nativeRead: new Promise(() => {}) });
  assert.ok(Date.now() - start < 500);
  assert.equal(view.badges[0].text, "已连接");
  assert.equal(view.fields.some(field => field.label === "本机探测"), false);
});
