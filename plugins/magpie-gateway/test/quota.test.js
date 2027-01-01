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
const sub = { provider: "remote-magpie/codex", name: "Remote / ChatGPT", plan: "Plus", kind: "subscription",
  user: "A@example.test", alias: "private alias", pin: "codex/private-id", readAt: "2026-12-31T04:20:00Z",
  windows: [{ name: "5 hours", used: 17, remaining: 83, resetsAt: "2026-12-31T12:00:00+08:00" }, { name: "7 days", remaining: 6 }] };

// Exercise the real QuickJS entry with no browser/Node globals in the script.
function boot(data, { providers = [], models = [], injected, origin = DEFAULT_ORIGIN, respond, secret = "synthetic", hash = digest, settings = {}, storage = new Map() } = {}) {
  const listeners = new Map(), calls = [], reads = [], logs = [], exposed = {};
  const catalog = [];
  const host = {
    on(name, fn) { assert.ok(!listeners.has(name), name); listeners.set(name, fn); },
    async call(name, arg, init) {
      calls.push(name);
      if (name === "settings.get") return arg === "origin" ? origin : settings[arg];
      if (name === "settings.secret") return secret;
      if (name === "storage.get" && arg === "commands") return { at: new Date().toISOString() };
      if (name === "storage.get" && arg === "inject") return { last: injected };
      if (name === "storage.get") return storage.get(arg);
      if (name === "storage.set") { storage.set(arg, init); return null; }
      if (name === "providers.list") return providers;
      if (name === "crypto.sha256") return { hex: await hash(arg.data) };
      if (name === "network.fetch" && arg === origin + "/v1/models") {
        catalog.push(init);
        return typeof models === "function" ? models() : { status: 200, body: JSON.stringify({ data: models }) };
      }
      if (name === "network.fetch" && arg === origin + "/v1/magpie/quotas?kept=1") {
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
  return { exposed, calls, reads, catalog, logs, read, fire, settings, storage };
}

test("provider mode sums weighted capacities, preserves metric scopes, counts failures and isolates routing", async () => {
  const credits = (user, amount, limit, rest = {}) => ({ provider: "raccoon", user, windows: [{ name: "Total credits", amount, limit, unit: "credits" }], ...rest });
  const a = credits("a", 50, 100), b = credits("b", 90, 900);
  const h = boot([a, b, { ...a }, credits("broken", 0, 100, { error: "private vendor error" }),
    credits("old", 50, 100, { readError: "private stale error" }),
    credits("other", 200, 300, { provider: "Raccoon" }),
    { provider: "raccoon", user: "wallet", balance: "$2.50" },
    { provider: "raccoon", user: "euro", balance: "€3" },
    { provider: "chatgpt", user: "sub1", windows: [{ name: "5 hours", used: 10 }, { name: "7 days", used: 60 }] },
    { provider: "chatgpt", user: "sub2", windows: [{ name: "5 hours", used: 90 }, { name: "7 days", used: 20 }] }
  ], { settings: { quotaGrouping: "providers" } });
  const result = await h.read(), card = result.cards.find(c => c.title.startsWith("raccoon ·"));
  assert.equal(result.cards.length, 3, "case-sensitive upstream IDs never alias by brand");
  assert.deepEqual(card.pooled, { count: 6 });
  assert.match(card.title, /成功 4 · 失败 1 · 陈旧 1 · 未纳入 2/);
  assert.equal(card.state, "stale");
  assert.deepEqual(card.limits[0].amount, { used: 140, total: 1000, unit: "credits" });
  assert.equal(card.limits[0].usedPercent, 14, "ratio is computed from totals, not the mean 30%");
  assert.deepEqual(card.balances.map(b => [b.amount, b.currency]), [[2.5, "USD"], [3, "EUR"]]);
  assert.ok(result.cards.every(c => c.brand === "magpie-summary" && !c.route && !c.accountIdentityHash));
  const subCard = result.cards.find(c => c.title.startsWith("chatgpt ·"));
  assert.equal(subCard.limits.length, 4);
  assert.ok(subCard.limits.every(w => !w.amount && /#[12]/.test(w.label)));
  assert.doesNotMatch(JSON.stringify(result), /private|sub1|sub2/);
});

test("grouping migrates 0.22.9 choices, survives reload and has one effective stored value", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const data = [sub, { ...sub, user: "b@example.test" }], h = boot(data);
  assert.equal((await h.read()).cards.length, 2);
  const page = message => h.fire("ui.message", { view: "dashboard", frame: "a".repeat(32), message });
  await page({ type: "state", state: { grouping: "providers" } });
  assert.equal((await h.read()).cards.length, 1);
  assert.ok(h.calls.includes("quota.invalidate"));
  const reload = boot(data, { storage: h.storage, settings: h.settings });
  assert.equal((await reload.read()).cards.length, 1);
  h.settings.quotaGrouping = "providers";
  await h.fire("settings.changed", { key: "quotaGrouping" });
  h.settings.quotaGrouping = "accounts";
  await h.fire("settings.changed", { key: "quotaGrouping" });
  assert.equal((await h.read()).cards.length, 1, "removed settings never override the account-column choice");
  assert.equal(h.storage.get("panel").grouping, "providers");
  await page({ type: "state", state: { grouping: "accounts" } });
  assert.equal((await h.read()).cards.length, 2);
  assert.equal(h.calls.filter(c => c === "quota.invalidate").length, 1);
  t.mock.timers.tick(5000);
  assert.equal(h.calls.filter(c => c === "quota.invalidate").length, 2, "final rapid switch refreshes after the host throttle");
  assert.equal("groupingDefault" in h.storage.get("panel"), false);
  const migrated = boot(data, { settings: { quotaGrouping: "accounts" }, storage: new Map([["panel", { grouping: "providers", groupingDefault: "accounts" }]]) });
  assert.equal((await migrated.read()).cards.length, 1);
});

test("different currencies, models, zero and unlimited capacities stay meaningful while reset dates merge", async () => {
  const data = [0, 1].map(i => ({ provider: "meter", user: String(i), windows: [
    { name: "Tokens", model: "model-a", amount: 10, limit: 100, unit: "tokens", resetsAt: i ? "2028-01-02T00:00:00Z" : "2028-01-01T00:00:00Z" },
    { name: "Tokens", model: "model-b", amount: 20, limit: 200, unit: "tokens" },
    { name: "Total credits", amount: 0, limit: 0, unit: "credits" },
    { name: "Usage", unlimited: true }
  ] }));
  const card = (await boot(data, { settings: { quotaGrouping: "providers" } }).read()).cards[0];
  assert.equal(card.limits.filter(w => w.amount?.unit === "tokens").length, 2);
  assert.deepEqual(card.limits.find(w => w.models?.includes("model-b")).amount, { used: 40, total: 400, unit: "tokens" });
  const zero = card.limits.find(w => w.amount?.unit === "credits");
  assert.deepEqual(zero.amount, { used: 0, total: 0, unit: "credits" });
  assert.equal(zero.usedPercent, 100);
  assert.equal(card.limits.filter(w => w.usedPercent === null).length, 2);
  assert.ok(card.limits.every(w => w.usedPercent === null || Number.isFinite(w.usedPercent)));
});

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
  const injected = { ok: true, provider: "demo-magpie", protocol: "chat" };
  const models = [{ id: "openai/model", owned_by: "openai" }];
  const providers = [{ id: injected.provider, kind: "plugin", models: [models[0].id], endpoints: { chat: DEFAULT_ORIGIN + "/v1/" } }];
  const other = { ...sub, user: "b@example.test", pin: "codex/second" };
  const latest = { ...sub, provider: "openai", user: "a@example.test", readAt: 1800000000, windows: [{ name: "5h", used: 78 }], last: true };
  const { cards } = await boot([sub, other, latest, { ...sub, error: "private", readAt: 1900000000 }], { providers, models, injected }).read();
  assert.equal(cards.length, 2);
  assert.equal(cards[0].limits[0].usedPercent, 78);
  assert.equal(cards[0].observedAt, 1800000000000);
  assert.deepEqual(cards[0].route, { providerId: injected.provider });
  assert.ok(!cards[1].route);
  assert.notEqual(cards[0].title, cards[1].title);
  assert.notEqual(cards[0].id, cards[1].id);
  const again = await boot([other, sub], { providers, models, injected }).read();
  assert.deepEqual(again.cards.map(c => c.id).reverse(), cards.map(c => c.id));
  assert.ok(again.cards.every(c => !c.route));
  const preset = { ...providers[0], id: "magpie", kind: "preset", presetId: "magpie" };
  for (const list of [[...providers, preset], [{ ...providers[0], id: "another-magpie" }],
    [{ ...providers[0], kind: "custom" }], [{ ...providers[0], endpoints: { responses: DEFAULT_ORIGIN + "/v1" } }],
    [{ ...providers[0], endpoints: { chat: DEFAULT_ORIGIN + "/other/v1" } }], []]) {
    const result = await boot([latest], { providers: list, models, injected }).read();
    assert.equal(result.cards[0].route, undefined);
  }
  assert.equal((await boot([latest], { providers, models }).read()).cards[0].route, undefined);
  assert.equal((await boot([latest], { providers, models: [...models, { ...models[0], owned_by: "other" }], injected }).read()).cards[0].route, undefined);
  const noHash = await boot([sub, other], { hash() { throw new Error("no digest"); } }).read();
  assert.ok(noHash.cards.every(c => !c.accountIdentityHash));
  assert.equal(new Set(noHash.cards.map(c => c.id)).size, 2);
  assert.doesNotMatch(JSON.stringify([cards, noHash]), /@|private|remote-magpie/);
});

// Kettu 0.2.1's Magpie preset uses an Anthropic root and a versioned chat base.
// Only the topology and counts of the deployment are reproduced here.
const origin = "http://10.0.0.42:4130", presetBase = "http://10.0.0.42:3425";
const ids = ["ar/gpt-6.3-astra", "wallet/gpt-6.3-astra", "codex/gpt-6.3-astra", "codex/gpt-alt",
  "office/basic", "empty/mini", "other/gpt-6.3-astra", "other/gpt-alt", "work/standard"];
const models = ids.map(id => ({ id, owned_by: id.split("/")[0] }));
const preset = { kind: "preset", id: "magpie", presetId: "magpie", name: "Magpie", models: ids,
  endpoints: { anthropic: presetBase, chat: presetBase + "/v1" } };
const snapshot = [
  { ...sub, provider: "codex" },
  ...Array.from({ length: 11 }, (_, i) => ({ provider: i < 7 ? "office" : "work", windows: [{ name: "Credits", used: i }] })),
  ...["office", "empty", "ar"].map(provider => ({ provider, error: "private", last: provider === "ar" })),
  ...["wallet", "other", "other"].map(provider => ({ provider, balance: "$1" }))
];
const setup = { providers: [preset], origin, models };

test("the ring keeps a single-account summary alongside multi-account providers after Kettu normalizes pools", async () => {
  const data = [snapshot[0], { provider: "ar", kind: "balance", error: "404" }, { provider: "wallet", balance: "$1" },
    ...[10, 20].map(amount => ({ provider: "office", user: "account-" + amount,
      windows: [{ name: "Credits", amount, limit: 50, unit: "credits" }] }))];
  const h = boot(data, { ...setup, storage: new Map([["panel", { grouping: "providers" }]]) });
  const { cards } = await h.read();
  // Kettu 0.2.4 drops count:1, then prefers pooled or active cards across the whole source.
  const preferred = cards.filter(c => c.pooled?.count >= 2 || c.route?.active);
  const candidates = (preferred.length ? preferred : cards).filter(c => c.route);
  assert.deepEqual(candidates.map(c => c.title.split(" · ")[0]), ["codex", "office"]);
  assert.ok(candidates.every(c => !c.route.active && !c.accountIdentityHash));
  assert.ok(candidates[0].limits.every(w => w.label.endsWith(" · codex models") && !w.models));
  assert.deepEqual(candidates[1].limits[0].amount, { used: 30, total: 100, unit: "credits" });
  assert.match(candidates[1].title, /2 账号/);
  assert.equal(cards.find(c => c.title.startsWith("ar ·")).limits.length, 0);
  assert.ok(cards.every(c => !c.route || c.limits.length));
  assert.deepEqual((await h.read()).cards, cards, "ring formatting leaves cached summaries intact");
});

test("missing enabled models disable only their own upstream in account mode, without widening the last scope", async () => {
  const data = [snapshot[0], { ...sub, provider: "ar", user: "other" }];
  const missing = id => models.filter(m => m.id !== id);
  const h = boot(data, { ...setup, models: missing("wallet/gpt-6.3-astra") });
  assert.deepEqual((await h.read()).cards.filter(c => c.route).map(c => c.brand), ["codex", "ar"]);
  const partial = boot(data, { ...setup, models: missing("codex/gpt-alt") });
  assert.deepEqual((await partial.read()).cards.filter(c => c.route).map(c => c.brand), ["ar"]);
  const one = boot(data, { origin, providers: [{ ...preset, endpoints: { chat: origin + "/v1" } }],
    models: models.filter(m => m.owned_by === "codex") });
  const [card] = (await one.read()).cards.filter(c => c.route);
  assert.ok(card.limits.every(w => w.label.endsWith(" · codex models")));
  assert.equal(card.accountIdentityHash, undefined, "a native overlay must not inherit an unscoped route");
  for (const bad of ["unqualified", "bad/", "Bad/model", "nested/owner/model"]) {
    const invalid = boot(data, { ...setup, providers: [{ ...preset, models: [...ids, bad] }] });
    assert.ok((await invalid.read()).cards.every(c => !c.route));
  }
});

test("refresh reports a routing change even when the quota readings do not change", async () => {
  const providers = [preset];
  const h = boot([snapshot[0]], { ...setup, providers });
  const matches = () => h.logs.filter(line => line.includes("provider matches"));
  await h.read();
  await h.read({ reason: "poll" });
  assert.equal(matches().length, 1);
  providers.length = 0;
  assert.ok(!(await h.read()).cards[0].route);
  assert.match(matches().at(-1), /0 provider matches/);
  providers.push(preset);
  await h.read();
  assert.equal(matches().length, 3);
  assert.match(matches().at(-1), /1 provider matches/);
  assert.doesNotMatch(JSON.stringify(h.logs), /private|@|astra|Bearer/);
});

test("refreshing Accounts or Quotas invalidates the ring so the host can force a new catalog check", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const module of ["accounts", "quotas"]) {
    const catalog = models.filter(m => m.owned_by !== "codex");
    const h = boot([snapshot[0]], { ...setup, models: catalog });
    assert.equal((await h.read()).cards[0].route, undefined);
    catalog.push(...models.filter(m => m.owned_by === "codex"));
    await h.fire("ui.message", { view: "dashboard", frame: "a".repeat(32), message: { type: "refresh", route: { module } } });
    assert.ok(h.calls.includes("quota.invalidate"), module);
    assert.deepEqual((await h.read({ reason: "invalidate", force: true })).cards[0].route, { providerId: "magpie" });
    assert.equal(h.catalog.length, 2);
  }
});

test("summary combines reset dates and routes each provider pool without same-model siblings", async () => {
  const owners = ["codearts", "raccoon", "codex", "other"];
  const catalog = owners.map(owner => ({ id: owner + "/same-model", owned_by: owner }));
  const provider = { ...preset, models: catalog.map(m => m.id) };
  const dates = ["2027-01-09T16:00:00Z", "2027-01-05T16:00:00Z", "invalid", "2026-12-01T00:00:00Z", "2027-01-11T00:00:00Z"];
  const data = [400, 50, 100, 50, 350].map((limit, i) => ({ provider: "codearts", user: "account-" + i,
    windows: [{ name: "Total credits", amount: i ? 0 : 286.32, limit, unit: "credits", resetsAt: dates[i] }] }));
  data.push({ provider: "raccoon", user: "r", windows: [{ name: "Credits", amount: 20, limit: 80, unit: "credits" }] });
  data.push({ ...sub, provider: "codex" });
  const h = boot(data, { origin, providers: [provider], models: catalog, settings: { quotaGrouping: "providers" } });
  const result = await h.read({ now: Date.parse("2027-01-01T00:00:00Z") });
  const card = result.cards.find(c => c.title.startsWith("codearts ·"));
  assert.equal(card.limits.length, 1, "different reset dates never split one metric");
  assert.deepEqual(card.limits[0].amount, { used: 286.32, total: 950, unit: "credits" });
  assert.equal(card.limits[0].usedPercent, 30.14);
  assert.equal(card.limits[0].resetsAt, Date.parse(dates[1]));
  assert.doesNotMatch(card.limits[0].label, /2027-|T16:/);
  for (const c of result.cards) {
    assert.deepEqual(c.route, { providerId: "magpie" });
    assert.ok(c.limits.every(w => /_(resource_pack|five_hour|seven_day)$/.test(w.window)));
    assert.ok(c.limits.every(w => w.label.endsWith(c.title.split(" ·")[0] + " models")));
    assert.equal(c.accountIdentityHash, undefined);
  }
  const missingSibling = boot(data, { origin, providers: [provider], models: catalog.filter(m => m.owned_by !== "other"), settings: { quotaGrouping: "providers" } });
  assert.ok((await missingSibling.read()).cards.every(c => c.route), "an absent unrelated upstream does not disable verified pools");
  const partialOwner = boot(data, { origin, providers: [{ ...provider, models: [...provider.models, "codearts/missing"] }], models: catalog, settings: { quotaGrouping: "providers" } });
  const partialCards = (await partialOwner.read()).cards;
  assert.equal(partialCards.find(c => c.title.startsWith("codearts ·")).route, undefined, "incomplete owner coverage cannot route its aggregate");
  assert.ok(partialCards.find(c => c.title.startsWith("raccoon ·")).route);
  const lastOwner = boot(data, { origin, providers: [{ ...provider, endpoints: { chat: origin + "/v1" } }],
    models: catalog.filter(m => m.owned_by === "codearts"), settings: { quotaGrouping: "providers" } });
  const lastCards = (await lastOwner.read()).cards;
  const lastRouted = lastCards.filter(c => c.route);
  assert.equal(lastRouted.length, 1);
  assert.ok(lastRouted[0].limits.every(w => w.label.endsWith(" · codearts models")),
    "the last complete upstream stays scoped while sibling models remain enabled");
});

test("the LAN preset maps only verified owner pools, never the failed route's same-name sibling", async () => {
  const h = boot(snapshot, setup);
  const { cards } = await h.read();
  assert.deepEqual([cards.length, cards.flatMap(c => c.limits).length, cards.filter(c => c.balances.length).length], [18, 13, 3]);
  assert.deepEqual(cards.filter(c => c.route).map(c => c.brand), ["codex"]);
  assert.deepEqual(cards[0].route, { providerId: "magpie" });
  assert.deepEqual(cards[0].limits.map(w => [w.label, w.usedPercent]), [["5h · codex models", 17], ["7d · codex models", 94]]);
  assert.ok(cards[0].limits.every(w => !w.models && /_(five_hour|seven_day)$/.test(w.window)));
  assert.equal(cards.find(c => c.brand === "ar").state, "error");
  assert.equal(h.calls.includes("providers.register"), false);
  assert.equal(h.calls.includes("storage.set"), false);
  assert.equal(h.catalog[0].method, "GET");
  assert.equal(h.catalog[0].redirect, "manual");
  await h.read({ reason: "poll" });
  assert.equal(h.catalog.length, 1);
  assert.equal(h.calls.filter(c => c === "network.fetch").length, 2);
  await h.read({ reason: "manual" });
  assert.equal(h.catalog.length, 2);
  assert.doesNotMatch(JSON.stringify([cards, h.logs]), /private|@|10\.0\.|Bearer|astra/);

  const repaired = snapshot.map(row => row.provider === "ar" ? { provider: "ar", windows: [{ name: "5h", used: 42 }] } : row);
  const routed = (await boot(repaired, setup).read()).cards.filter(c => c.route);
  assert.deepEqual(routed.map(c => [c.route.providerId, c.brand, c.limits[0].label, c.limits[0].usedPercent]),
    [["magpie", "codex", "5h · codex models", 17], ["magpie", "ar", "5h · ar models", 42]]);
});

test("a model pool cannot transfer its route to a newer, unscoped native subscription", async () => {
  const account = snapshot[0];
  const { cards: [plain] } = await boot([account]).read();
  const { cards } = await boot([account, account], setup).read();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, plain.id);
  assert.ok(plain.accountIdentityHash);
  assert.equal(cards[0].route.providerId, "magpie");
  assert.equal(cards[0].accountIdentityHash, undefined);
  assert.doesNotMatch(JSON.stringify(cards), /@|private/);
});

test("an unrelated provider, endpoint or catalog never inherits the preset's route", async () => {
  const row = { ...sub, provider: "ar" };
  for (const options of [
    { providers: [{ ...preset, kind: "custom" }] }, { providers: [{ ...preset, presetId: "another" }] }, { providers: [{ ...preset, id: "other" }] },
    { providers: [preset, { ...preset, id: "magpie-2" }] }, { providers: [{ ...preset, models: ids.slice(1) }] },
    { providers: [{ ...preset, models: [ids[0]] }], models: [models[0]] },
    { origin: "http://10.0.0.43:4130" }, { origin: "https://10.0.0.42:4130" },
    { providers: [{ ...preset, endpoints: { anthropic: origin, chat: presetBase + "/v1" } }] },
    { providers: [{ ...preset, endpoints: { ...preset.endpoints, chat: presetBase + "/proxy/v1" } }] },
    { origin: "http://127.0.0.1:4130", providers: [{ ...preset, endpoints: { anthropic: "http://127.0.0.1:3425", chat: "http://127.0.0.1:3425/v1" } }] },
    { models: [{ ...models[0], owned_by: "codex" }, ...models.slice(1)] }, { models: [...models, models[0]] },
    { models: [] }, { models: () => { throw new Error("offline"); } }
  ]) {
    const { cards: [card] } = await boot([row], { ...setup, ...options }).read();
    assert.equal(card.route, undefined);
    assert.deepEqual(card.limits.map(w => w.window), ["five_hour", "seven_day"]);
  }
});

test("only a unique ready account within the exact upstream may provide a model pool", async () => {
  const a = { provider: "ar", pin: "first", windows: [{ name: "5h", used: 20 }] };
  const b = { ...a, pin: "second", last: true, windows: [{ name: "5h", used: 55 }] };
  const other = { ...a, provider: "remote/ar", last: true };
  const { cards } = await boot([a, b, other], setup).read();
  assert.deepEqual(cards.filter(c => c.route).map(c => c.limits[0].usedPercent), [55]);
  for (const rows of [[a, { ...b, last: false }], [{ ...a, last: true }, b], [a, { ...b, error: "failed" }],
    [a, { ...b, readError: "bad cache" }], [other], [{ ...a, windows: [{ name: "Tokens", model: "gpt-6.3-astra", used: 10 }] }]]) {
    assert.ok((await boot(rows, setup).read()).cards.every(c => !c.route));
  }
  // The host tokenizes the whole route, including the model suffix, when matching pool names.
  const collision = [...models, { id: "other/model-ar", owned_by: "other" }];
  const ambiguous = { origin, providers: [{ ...preset, models: collision.map(m => m.id) }], models: collision };
  assert.equal((await boot([a], ambiguous).read()).cards[0].route, undefined);
});

test("a stalled catalog leaves quota cards intact and does not extend the event deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const h = boot(snapshot, { ...setup, models: () => new Promise(() => {}) });
  const pending = h.read();
  await tick();
  assert.equal(h.catalog.length, 1);
  t.mock.timers.tick(2001);
  const { cards } = await pending;
  assert.equal(cards.length, 18);
  assert.equal(cards.flatMap(c => c.limits).length, 13);
  assert.ok(cards.every(c => !c.route));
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

test("account numbering stays per brand with interleaved accounts and unavailable digests", async () => {
  const account = (provider, user) => ({ provider, user, pin: provider + "/" + user, windows: [{ name: "5h", used: 10 }] });
  const data = [account("codex", "one"), account("claude", "two"), account("codex", "three"), account("gemini", "four")];
  for (const hash of [async key => { await tick(); return digest(key); }, async () => ""]) {
    const { cards } = await boot(data, { hash }).read();
    assert.equal(cards.length, 4);
    assert.deepEqual(cards.filter(c => c.brand === "codex").map(c => c.title), ["ChatGPT #1", "ChatGPT #2"]);
    assert.equal(cards.find(c => c.brand === "claude").title, "Claude");
    assert.equal(cards.find(c => c.brand === "gemini").title, "Gemini");
    assert.equal(new Set(cards.map(c => c.id)).size, 4);
  }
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
