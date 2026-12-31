"use strict";
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const { DEFAULT_ORIGIN } = require("./support/harness");
const ext = require("../plugin.json").extensions["sh.kettu"];
const script = fs.readFileSync(require.resolve("../sh.kettu/main.js"), "utf8");
const digest = data => createHash("sha256").update(data).digest("hex");
const tick = () => new Promise(resolve => setImmediate(resolve));
const endpoint = DEFAULT_ORIGIN + "/v1/magpie/quotas?kept=1";
const sub = { provider: "remote-magpie/codex", name: "Remote / ChatGPT", plan: "Plus", kind: "subscription",
  user: "A@example.test", alias: "private alias", pin: "codex/private-id", readAt: "2026-12-31T04:20:00Z",
  windows: [{ name: "5 hours", used: 17, remaining: 83, resetsAt: "2026-12-31T12:00:00+08:00" }, { name: "7 days", remaining: 6 }] };

// Exercise the real QuickJS entry with no browser/Node globals in the script.
function boot(data, { providers = [], respond, secret = "synthetic", hash = digest } = {}) {
  const listeners = new Map(), calls = [], reads = [], logs = [], exposed = {};
  const host = {
    on(name, fn) { assert.ok(!listeners.has(name), name); listeners.set(name, fn); },
    async call(name, arg, init) {
      calls.push(name);
      if (name === "settings.get") return DEFAULT_ORIGIN;
      if (name === "settings.secret") return secret;
      if (name === "storage.get" && arg === "commands") return { at: new Date().toISOString() };
      if (name === "providers.list") return providers;
      if (name === "crypto.sha256") return { hex: await hash(arg.data) };
      if (name === "network.fetch" && arg === endpoint) {
        reads.push(init);
        return respond ? respond(reads.length) : { status: 200, body: JSON.stringify({ data }) };
      }
      return null;
    }
  };
  const log = (...items) => logs.push(items.join(" "));
  vm.runInNewContext(script, { kettu: host, exports: exposed, module: { exports: exposed }, Date, setTimeout, clearTimeout, console: { log, info: log } });
  const fire = async (event, input) => {
    assert.ok(listeners.has(event), event + " must be registered");
    return structuredClone(await listeners.get(event)(input));
  };
  const read = (request = {}) => fire("quota.read", { reason: "open", force: false, now: Date.now(), ...request });
  return { exposed, calls, reads, logs, read, fire };
}

test("one native quota source shares the authorized kept reading with the panel and preserves privacy", async () => {
  assert.equal(ext.quotaSource?.id, "magpie");
  assert.equal(ext.quotaSource.minRefreshSeconds, 60);
  assert.equal(ext.slots.filter(s => s.slot === "statusbar.item").length, 1);
  const h = boot([sub]);
  const slot = await h.fire("slot.item", { slot: "statusbar.item", id: "quota-status" });
  assert.ok(slot);
  const result = await h.read();
  assert.equal(result.version, 1);
  assert.equal(result.nextRefreshSeconds, 60);
  assert.equal(h.reads.length, 1);
  const [card] = result.cards;
  assert.equal(card.brand, "codex");
  assert.equal(card.accountIdentityHash, digest("kettu:quota-account:v1\0codex\0a@example.test"));
  assert.equal(card.observedAt, Date.parse(sub.readAt));
  assert.deepEqual(card.limits.map(w => [w.window, w.usedPercent, w.state, w.resetsAt, w.observedAt]), [
    ["five_hour", 17, "ok", Date.parse("2026-12-31T04:00:00Z"), card.observedAt],
    ["seven_day", 94, "warning", null, card.observedAt]
  ]);
  assert.ok(card.limits.every(w => !w.amount));
  assert.doesNotMatch(JSON.stringify([result, h.logs, await h.exposed.list_quotas({})]), /@|private|synthetic|Bearer/i);
  assert.equal(h.calls.includes("providers.register"), false);
  assert.equal(h.calls.includes("quota.invalidate"), false);
});

test("credit packs and model token windows retain their own counts and recognized Kettu scopes", async () => {
  const h = boot([{ provider: "workbuddy", windows: [
    { name: "Credits", aside: true, used: 0, remaining: 100, limit: 500, unit: "credits" },
    { name: "Extra credits", aside: true, limit: 1500, amount: 240, unit: "points" },
    { name: "Total credits", used: 12, amount: 240, limit: 2000, unit: "credits", display: "1,760 / 2,000" },
    { name: "签到", aside: true, amount: 200, limit: 200, unit: "credits" },
    { name: "token estimate", used: 99, limit: 10000, amount: 9900, unit: "tokens" }
  ] }, { provider: "remote-magpie/officeace", windows: [
    { name: "总积分", used: 85.6, limit: 350, amount: 300, unit: "积分", display: "50 / 350" },
    { name: "基础积分", used: 80, limit: 300, amount: 250, unit: "积分" },
    { name: "额外积分", remaining: 0, limit: 50, amount: 50, unit: "积分" }
  ] }, { provider: "test", windows: [
    { name: "model-a", amount: 2100, limit: 2000, unit: "tokens", resetsAt: 1800000000 },
    { name: "model-a", used: 0, unit: "tokens" },
    { name: "Tokens", model: "model-b", models: ["model-b", "model-c"], used: 30, remaining: 70, unit: "tokens", resetsAt: 1800000000123 },
    { name: "Tokens", model: "model-d", amount: 0, limit: 1000, unit: "tokens" }
  ] }]);
  const { cards: [english, chinese, tokens] } = await h.read();
  for (const card of [english, chinese]) {
    assert.deepEqual(card.limits.map(w => w.window), ["resource_pack", "base_resource_pack", "extra_resource_pack"]);
    assert.deepEqual(card.limits.map(w => !!w.extraUsage), [false, true, true]);
    assert.ok(card.limits.every(w => w.amount.unit === "credits"));
    for (const side of card.limits.slice(1)) assert.match(side.label, / · /);
  }
  assert.deepEqual(english.limits.map(w => w.amount.used), [240, 0, 240]);
  assert.deepEqual(chinese.limits.map(w => w.usedPercent), [85.71, 83.33, 100]);
  assert.equal(tokens.limits.length, 3);
  assert.ok(tokens.limits.every(w => w.window.endsWith("_usage") && w.label.includes(" · ")));
  assert.deepEqual(tokens.limits.map(w => w.models), [["model-a"], ["model-b", "model-c"], ["model-d"]]);
  assert.deepEqual(tokens.limits.map(w => w.usedPercent), [100, 30, 0]);
  assert.deepEqual(tokens.limits.map(w => w.resetsAt), [1800000000000, 1800000000123, null]);
  assert.equal(tokens.limits[0].state, "reached");
  assert.deepEqual(tokens.limits[0].amount, { used: 2100, total: 2000, unit: "tokens" });
  assert.equal(tokens.limits[1].amount, undefined);
});

test("balances stay balances, with explicit units, no shared duplicates or accidental sums", async () => {
  const { cards } = await boot([
    { provider: "ac", balance: "$1,234.56", sharedBalance: "private", windows: [
      { name: "wallet", balance: 1234.56, unit: "USD", used: 0, remaining: 100 },
      { name: "top-up", balance: 0, unit: "积分", used: 0, remaining: 100 }
    ] },
    { provider: "ac", balance: "$1,234.56", sharedBalance: "private" },
    { provider: "ac", balance: "￥ 45.63", maybeShared: true },
    { provider: "ac", balance: "45.63 CNY", maybeShared: true },
    { provider: "other", balance: "USD -7.01" },
    { provider: "unknown", balance: "3322" },
    { provider: "unknown", balance: "€3 / 5" },
    { provider: "invalid", windows: [{ name: "text", balance: 9, used: 0 }] }
  ]).read();
  assert.equal(cards.length, 4);
  assert.equal(cards.every(c => c.limits.length === 0), true);
  assert.deepEqual(cards.flatMap(c => c.balances.map(b => [b.currency, b.amount])), [
    ["USD", 1234.56], ["credits", 0], ["CNY", 45.63], ["CNY", 45.63], ["USD", -7.01]
  ]);
  assert.equal(new Set(cards.map(c => c.id)).size, cards.length);
});

test("same-brand accounts deduplicate by identity, retain the fresher reading and route only an unambiguous card", async () => {
  const providers = [{ id: "magpie-demo", kind: "plugin", endpoints: { chat: DEFAULT_ORIGIN + "/v1/" } }];
  const other = { ...sub, user: "b@example.test", pin: "codex/second" };
  const latest = { ...sub, provider: "openai", user: "a@example.test", readAt: 1800000000, windows: [{ name: "5h", used: 78 }], last: true };
  const { cards } = await boot([sub, other, latest, { ...sub, error: "private", readAt: 1900000000 }], { providers }).read();
  assert.equal(cards.length, 2);
  assert.equal(cards[0].limits[0].usedPercent, 78);
  assert.equal(cards[0].observedAt, 1800000000000);
  assert.deepEqual(cards[0].route, { providerId: "magpie-demo" });
  assert.ok(!cards[1].route);
  assert.notEqual(cards[0].title, cards[1].title);
  assert.notEqual(cards[0].id, cards[1].id);
  const again = await boot([other, sub], { providers }).read();
  assert.deepEqual(again.cards.map(c => c.id).reverse(), cards.map(c => c.id));
  assert.ok(again.cards.every(c => !c.route));
  for (const list of [[...providers, { ...providers[0], id: "another" }], [{ id: "custom", endpoints: { chat: DEFAULT_ORIGIN + "/other/v1" } }], []]) {
    const result = await boot([latest], { providers: list }).read();
    assert.equal(result.cards[0].route, undefined);
  }
  const noHash = await boot([sub, other], { hash() { throw new Error("no digest"); } }).read();
  assert.ok(noHash.cards.every(c => !c.accountIdentityHash));
  assert.equal(new Set(noHash.cards.map(c => c.id)).size, 2);
  assert.doesNotMatch(JSON.stringify([cards, noHash]), /@|private|remote-magpie/);
});

test("no invented limits for unlimited, unread, empty or failed accounts", async () => {
  const empty = boot([{ provider: "free", windows: [
    { name: "Free", unlimited: true, used: 0, remaining: 100 },
    { name: "Unknown", text: true, used: 0, remaining: 100, display: "private" },
    { name: "5 hours", used: 0, remaining: 100, notReadSince: sub.readAt },
    { name: "Total credits", amount: 0, limit: 0, used: 0 },
    { name: "No limit", amount: 20, unit: "tokens" },
    { name: "No data", limit: 2000, unit: "tokens" }
  ] }, { provider: "other", windows: [] }]);
  assert.deepEqual((await empty.read()).cards, []);
  const h = boot([{ ...sub, error: "Bearer private", balance: "$5" },
    { provider: "other", user: "private", readError: "private", asOf: sub.readAt, windows: [{ name: "Credits", used: 6, limit: 20, unit: "credits" }] }]);
  const { cards } = await h.read();
  assert.deepEqual(cards.map(c => c.state), ["stale", "error"]);
  assert.equal(cards[0].observedAt, Date.parse(sub.readAt));
  assert.equal(cards[0].limits[0].amount, undefined, "a rounded percentage is insufficient for absolute counts");
  assert.deepEqual(cards[1].limits, []);
  assert.deepEqual(cards[1].balances, []);
  assert.doesNotMatch(JSON.stringify([cards, h.logs]), /@|private|Bearer/);
  for (const opts of [{ secret: "" }, { respond: () => ({ status: 401, body: "private" }) }, { respond: () => ({ status: 200, body: "{}" }) },
    { respond() { throw new Error("private detail"); } }]) {
    const result = await boot([], opts).read();
    assert.equal(result.cards[0].state, "error");
    assert.deepEqual(result.cards[0].limits, []);
    assert.doesNotMatch(JSON.stringify(result), /private|synthetic/);
  }
});

test("native reads honor the request deadline, reuse cached results and invalidate only on relevant changes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-31T05:00:00Z") });
  const gate = Promise.withResolvers();
  const h = boot([], { respond: async n => {
    if (n === 1) await gate.promise;
    return { status: 200, body: JSON.stringify({ data: [sub] }) };
  } });
  const pending = [h.read(), h.read({ reason: "poll" })];
  await tick();
  assert.equal(h.reads.length, 1);
  const [req] = h.reads;
  assert.equal(req.method, "GET");
  assert.equal(req.redirect, "manual");
  assert.equal(req.headers.Authorization, "Bearer synthetic");
  assert.ok(req.timeoutMs <= 5000 && req.timeoutMs > 0);
  gate.resolve();
  await Promise.all(pending);
  t.mock.timers.tick(59999);
  await h.read({ reason: "poll" });
  assert.equal(h.reads.length, 1);
  t.mock.timers.tick(1);
  await h.read({ reason: "poll" });
  await h.read({ force: true });
  await h.read({ reason: "manual" });
  assert.equal(h.reads.length, 4);
  assert.equal(h.calls.includes("quota.invalidate"), false);
  await h.fire("settings.changed", { key: "credential" });
  await h.fire("settings.changed", { key: "origin" });
  await h.read({ reason: "invalidate" });
  assert.equal(h.reads.length, 5);
  t.mock.timers.tick(5100);
  await h.fire("settings.changed", { key: "exportDir" });
  assert.equal(h.calls.filter(c => c === "quota.invalidate").length, 1);
  await h.fire("action.run", { action: "refresh-magpie-status" });
  assert.equal(h.calls.filter(c => c === "quota.invalidate").length, 2);
  const stalled = boot([], { respond: () => new Promise(() => {}) });
  const timeout = stalled.read();
  await tick();
  t.mock.timers.tick(5001);
  assert.equal((await timeout).cards[0].state, "error");
});

test("a separate wallet for a subscription survives identity deduplication in either order", async () => {
  const wallet = { ...sub, kind: "balance", windows: [], balance: "$2.00", readAt: "2026-12-31T05:00:00Z" };
  for (const data of [[wallet, sub], [sub, wallet]]) {
    const { cards } = await boot(data).read();
    assert.equal(cards.length, 1);
    assert.equal(cards[0].limits.length, 2);
    assert.equal(cards[0].observedAt, Date.parse(sub.readAt));
    assert.equal(cards[0].balances[0].amount, 2);
  }
});

test("an old connection cannot deliver a pending result after settings changed", async () => {
  const gate = Promise.withResolvers();
  const h = boot([sub], { hash: async key => { await gate.promise; return digest(key); } });
  const older = h.read();
  await tick();
  assert.ok(h.calls.includes("crypto.sha256"));
  await h.fire("settings.changed", { key: "origin" });
  gate.resolve();
  assert.deepEqual((await older).cards, []);
  assert.equal((await h.read()).cards.length, 1);
  assert.equal(h.reads.length, 2);
});

test("Kettu caps are applied after deduplication, preserving usable windows and account separation", async () => {
  const many = Array.from({ length: 65 }, (_, i) => ({ provider: "example", pin: "private/" + i, user: "hidden", windows: [{ name: "5h", used: i }] }));
  const windows = [
    ...Array.from({ length: 18 }, (_, i) => ({ name: "model-" + i, amount: i, limit: 300, unit: "tokens" })),
    ...Array.from({ length: 10 }, (_, i) => ({ balance: i, unit: "USD" }))
  ];
  const data = [{ ...sub, error: "private" }, ...many, { provider: "example", pin: "private/last", windows, last: true }];
  const { cards } = await boot(data).read();
  assert.equal(cards.length, 64);
  assert.equal(cards[0].limits.length, 16);
  assert.equal(cards[0].balances.length, 8);
  assert.ok(cards.every(c => c.state === "ready"));
  assert.equal(new Set(cards.map(c => c.id)).size, cards.length);
  assert.doesNotMatch(JSON.stringify(cards), /private|hidden/);
});
