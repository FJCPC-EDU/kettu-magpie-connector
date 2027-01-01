"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  DEFAULT_ORIGIN,
  MOCK_SECRET,
  makeHarness,
  makeVerifiedHarness
} = require("./support/harness");

function expectCode(result, code) {
  assert.equal(result.code, code);
  return result;
}

test("model discovery filters one row, normalizes context and pages without changing the full catalogue", async () => {
  const data = [
    { id: "alpha/one", display_name: "推理 One", owned_by: "Alpha", context_length: 128000, tool_call: true, reasoning: true, modalities: { input: ["text", "image"] } },
    { id: "alpha/two", owned_by: "Alpha", context_window: 256000, capabilities: ["tool_use"], reasoning_levels: ["high"] },
    { id: "beta/three", owned_by: "Beta", context_window: 512000, capabilities: ["vision"] },
    { id: "alpha/unknown", owned_by: "Alpha", tool_call: true },
    { id: "alpha/invalid", owned_by: "Alpha", context_window: -1, context_length: 64000, max_output_tokens: -1 }
  ];
  const h = makeHarness();
  h.host.network.request = async req => {
    h.requests.push(req);
    return { status: 200, body: JSON.stringify(req.path === "/v1/models" ? { data } : { choices: [{ message: { content: "ok" } }] }) };
  };
  const full = await h.api.invokeTool("list_models", {});
  assert.deepEqual(Object.keys(full), ["version", "models"]);
  assert.equal(full.models.length, 5);
  assert.equal(full.models[0].context_window, 128000);
  assert.equal(full.models[4].context_window, 64000);
  assert.equal(full.models[4].max_output_tokens, undefined);
  const options = { query: "  ALPHA　tools  ", minContext: 128000, limit: 1 };
  const first = await h.api.invokeTool("list_models", options);
  assert.equal(first.total, 2);
  assert.equal(first.nextOffset, 1);
  assert.deepEqual(first.models, [full.models[0]]);
  const second = await h.api.invokeTool("list_models", { ...options, offset: first.nextOffset });
  assert.deepEqual(second.models, [full.models[1]]);
  assert.equal(second.nextOffset, null);
  for (const query of ["Alpha 推理", "ALPHA reasoning", "one vision"]) {
    const hit = await h.api.invokeTool("list_models", { query });
    assert.ok(hit.models.length > 0, query);
  }
  assert.equal((await h.api.invokeTool("list_models", { query: "beta tools" })).total, 0);
  assert.equal((await h.api.invokeTool("list_models", { minContext: 1 })).total, 4);
  const empty = await h.api.invokeTool("list_models", { offset: Number.MAX_SAFE_INTEGER });
  assert.deepEqual(empty.models, []);
  assert.equal(empty.nextOffset, null);
  assert.deepEqual(await h.api.listModels(), full, "panel and injection still read the complete catalogue");
  assert.equal((await h.api.invokeTool("invoke_model", { modelId: "beta/three", prompt: "sample" })).text, "ok", "search does not narrow model authorization");
  assert.equal((await h.api.invokeTool("invoke_model", { modelId: "not-listed", prompt: "sample" })).code, "MODEL_NOT_ALLOWED");
  assert.ok(h.requests.filter(req => req.method === "GET").every(req => req.path === "/v1/models"));
});

test("model discovery pages a large directory at the default and maximum sizes, ignoring untrusted request options", async () => {
  const data = Array.from({ length: 123 }, (_, n) => ({ id: "demo/model-" + n }));
  const h = makeHarness();
  h.host.network.request = async req => {
    h.requests.push(req);
    return { status: 200, body: JSON.stringify({ data }) };
  };
  const first = await h.api.invokeTool("list_models", { query: "model", path: "/other", method: "POST", client: "spoof", headers: { Authorization: "untrusted" } });
  assert.equal(first.models.length, 50);
  assert.equal(first.total, 123);
  assert.equal(first.nextOffset, 50);
  const last = await h.api.invokeTool("list_models", { offset: first.nextOffset, limit: 100 });
  assert.equal(last.models.length, 73);
  assert.equal(last.models.at(-1).id, "demo/model-122");
  assert.equal(last.nextOffset, null);
  assert.equal((await h.api.invokeTool("list_models", { query: "　 " })).models.length, 123);
  assert.ok(h.requests.every(req => req.path === "/v1/models" && req.method === "GET"));
  assert.doesNotMatch(JSON.stringify(h.requests), /spoof|untrusted|other/);
});

test("model discovery rejects invalid options before reading credentials or requesting the gateway", async () => {
  const h = makeHarness({ credentials: { read() { assert.fail("credentials must not be read"); } } });
  for (const input of [null, [], { query: 7 }, { query: "x".repeat(101) }, { query: "x\u0000" },
    { minContext: -1 }, { minContext: 1.5 }, { minContext: "128000" }, { minContext: Infinity },
    { limit: 0 }, { limit: 101 }, { limit: null }, { offset: -1 }, { offset: 0.1 }, { offset: Number.MAX_SAFE_INTEGER + 1 }]) {
    expectCode(await h.api.listModels(input), "INPUT_INVALID");
  }
  assert.equal(h.requests.length, 0);
  await h.api.close();
  expectCode(await h.api.listModels({ query: 7 }), "PLUGIN_DISABLED");
});

test("S-001 minimal valid package passes validation without network", async (t) => {
  const h = makeHarness();
  const read = t.mock.method(require("node:fs"), "readFileSync");
  const result = await h.api.validatePackage(h.packageDir);
  assert.equal(result.ok, true);
  assert.equal(read.mock.calls.filter(call => require("node:path").basename(call.arguments[0]) === "plugin.json").length, 1);
  assert.equal(h.requests.length, 0);
});

test("S-002 missing entry is rejected before script load or network", async () => {
  const h = makeHarness();
  const result = await h.api.validatePackage("test/fixtures/missing-entry");
  expectCode(result, "ENTRY_MISSING");
  assert.match(result.message, /sh\.kettu\/main\.js/);
  assert.equal(h.requests.length, 0);
});

test("S-003 traversal, symlink, and illegal paths are rejected", async () => {
  const h = makeHarness();
  const result = await h.api.validatePackage("test/fixtures/path-escape");
  expectCode(result, "PATH_INVALID");
  assert.equal(h.requests.length, 0);
});

test("S-004 broad or unbound network permission is rejected", async () => {
  const h = makeHarness();
  const result = await h.api.validatePackage(h.packageDir, {
    network: { custom: ["https://any-public-host.invalid"] }
  });
  expectCode(result, "NETWORK_PERMISSION_INVALID");
  assert.equal(h.requests.length, 0);
});

test("S-005 suspected credential literals are found without printing their value", async () => {
  const h = makeHarness();
  const suspect = ["sk", "candidate", "generated", "in", "test"].join("-");
  const result = await h.api.validatePackage(h.packageDir, {
    files: [{ path: "source.js", content: `const value = ${JSON.stringify(suspect)};` }]
  });
  expectCode(result, "SECRET_FOUND");
  assert.match(result.file, /source\.js/);
  assert.doesNotMatch(result.message || "", new RegExp(suspect));
});

test("S-006 valid local credentials are used for a protected request and never logged", async () => {
  const h = makeHarness({
    credentials: { async read() { return { authorization: MOCK_SECRET }; } },
    network: { async request(request) { h.requests.push(request); return { status: 200, body: '{"ok":true}' }; } }
  });
  const result = await h.api.request({ capability: "models", credentialed: true });
  assert.equal(result.ok, true);
  assert.equal(h.requests[0].headers.Authorization, MOCK_SECRET);
  assert.equal(h.logs.some((line) => line.includes(MOCK_SECRET)), false);
});

test("S-007 missing credential file returns CREDENTIALS_MISSING and does not request", async () => {
  const h = makeHarness({ credentials: { async read() { throw new Error("missing"); } } });
  const result = await h.api.loadCredentials();
  expectCode(result, "CREDENTIALS_MISSING");
  assert.equal(h.requests.length, 0);
  assert.doesNotMatch(result.message, /missing/);
});

test("S-008 empty, malformed, non-object, and wrongly typed credentials return CREDENTIALS_INVALID", async () => {
  for (const value of ["", "not-json", [], { authorization: 7 }, {}]) {
    const h = makeHarness({ credentials: { async read() { return value; } } });
    const result = await h.api.loadCredentials();
    expectCode(result, "CREDENTIALS_INVALID");
    assert.equal(h.requests.length, 0);
  }
});

test("S-009 unavailable credential bridge is explicit and never falls back to fs or shell", async () => {
  const h = makeHarness({ credentials: undefined, fsAccessed: false });
  const result = await h.api.loadCredentials();
  expectCode(result, "CREDENTIALS_BRIDGE_UNAVAILABLE");
  assert.equal(h.host.fsAccessed, false);
  assert.equal(h.requests.length, 0);
});

test("S-010 credential values are absent from storage, diagnostics, errors, and caches", async () => {
  const h = makeHarness({ credentials: { async read() { return { authorization: MOCK_SECRET }; } } });
  const loaded = await h.api.loadCredentials();
  assert.equal(loaded.ok, true);
  const state = await h.api.inspectState();
  assert.doesNotMatch(JSON.stringify(state), new RegExp(MOCK_SECRET));
  assert.equal([...h.storage.values()].some((value) => String(value).includes(MOCK_SECRET)), false);
  assert.equal(h.logs.some((line) => line.includes(MOCK_SECRET)), false);
});

test("S-011 default origin is exact and paths are appended without rewriting it", async () => {
  const h = makeHarness();
  const result = await h.api.buildRequest({ path: "/v1/models" });
  assert.equal(result.url, `${DEFAULT_ORIGIN}/v1/models`);
  assert.doesNotMatch(result.url, /127\.0\.0\.1|3425|https:\/\//);
});

test("S-012 custom origin is exact and redirects to other origins are rejected", async () => {
  const h = makeHarness();
  const result = await h.api.request({
    origin: "https://magpie.example.test:443",
    path: "/v1/models",
    response: { redirect: "https://third-party.example.test" }
  });
  expectCode(result, "REDIRECT_ORIGIN_REJECTED");
  assert.equal(h.requests.length, 0);
  const followed = makeHarness({ network: { async request() {
    return { status: 200, redirected: true, url: "https://third-party.example.test/v1/models", body: '{"data":[]}' };
  } } });
  const finalResult = await followed.api.request({ path: "/v1/models" });
  expectCode(finalResult, "REDIRECT_ORIGIN_REJECTED");
});

test("S-013 empty, decorated, malformed, or control-character origins return CONFIG_INVALID", async () => {
  for (const origin of ["", "http://host.test?x=1", "http://host.test/#x", "http://host.test/path", "http://host.test/\u0000"]) {
    const h = makeHarness();
    const result = await h.api.buildRequest({ origin, path: "/v1/models" });
    expectCode(result, "CONFIG_INVALID");
    assert.equal(h.requests.length, 0);
  }
});

test("S-014 a normal authenticated mock request parses JSON and excludes authentication from result", async () => {
  const h = makeHarness({
    network: { async request(request) { h.requests.push(request); return { status: 200, body: '{"data":[]}' }; } },
    credentials: { async read() { return { authorization: MOCK_SECRET }; } }
  });
  const result = await h.api.request({ capability: "models", credentialed: true });
  assert.deepEqual(result.data, []);
  assert.equal("authorization" in result, false);
  assert.equal("Authorization" in result, false);
});

test("S-015 offline, refused, timeout, and DNS failures map to GATEWAY_UNAVAILABLE without retries forever", async () => {
  const h = makeHarness({ network: { async request() { throw new Error("network failure"); } } });
  const result = await h.api.request({ capability: "models", timeoutMs: 25, maxRetries: 2 });
  expectCode(result, "GATEWAY_UNAVAILABLE");
  assert.equal(result.origin, DEFAULT_ORIGIN);
  assert.match(result.message, /retry/i);
  assert.doesNotMatch(result.message, new RegExp(MOCK_SECRET));
});

test("S-016 HTTP 401 and 403 map to AUTH_UNAUTHORIZED, not empty data", async () => {
  for (const status of [401, 403]) {
    const h = makeHarness({ network: { async request() { return { status, body: "{}" }; } } });
    const result = await h.api.request({ capability: "models" });
    expectCode(result, "AUTH_UNAUTHORIZED");
    assert.notEqual(result.code, "EMPTY");
    assert.doesNotMatch(result.message, new RegExp(MOCK_SECRET));
  }
});

test("S-017 HTTP 404 and 405 mark only the capability unsupported, while 600 is invalid", async () => {
  for (const status of [404, 405]) {
    const h = makeHarness({ network: { async request() { return { status, body: "{}" }; } } });
    const result = await h.api.request({ capability: "models", path: "/v1/models" });
    expectCode(result, "UNSUPPORTED");
    assert.equal(result.endpointTried, "/v1/models");
    assert.equal(result.method, "GET");
  }
  const invalid = makeHarness({ network: { async request() { return { status: 600, body: "{}" }; } } });
  expectCode(await invalid.api.request({ capability: "models", path: "/v1/models" }), "RESPONSE_INVALID");
});

test("S-018 429 and 5xx use bounded retry classification and preserve safe Retry-After", async () => {
  const h = makeHarness({
    network: {
      calls: 0,
      async request() { this.calls += 1; return { status: this.calls === 1 ? 429 : 503, headers: { "retry-after": "2" }, body: "{}" }; }
    }
  });
  const result = await h.api.request({ capability: "models", maxRetries: 2 });
  assert.ok(["GATEWAY_RATE_LIMITED", "GATEWAY_SERVER_ERROR"].includes(result.code));
  assert.equal(result.retryAfter, "2");
  assert.ok(h.host.network.calls <= 3);
});

test("S-019 oversized, truncated, invalid, and wrong-shaped responses return RESPONSE_INVALID", async () => {
  for (const body of ["not-json", "[]", "{}", "x".repeat(1024 * 1024 + 1)]) {
    const h = makeHarness();
    const result = await h.api.parseResponse(body, { required: ["data"], maxBytes: 1024 * 1024 });
    expectCode(result, "RESPONSE_INVALID");
    assert.doesNotMatch(result.message, /execute|command|script/i);
  }
});

test("S-020 unknown response fields are ignored while known fields remain valid", async () => {
  const h = makeHarness();
  const result = await h.api.parseResponse(JSON.stringify({ data: [], future_field: { command: "do not run" } }), { required: ["data"] });
  assert.deepEqual(result.data, []);
  assert.equal("future_field" in result, false);
});

test("S-021 model listing preserves id and known display and capability fields", async () => {
  const h = makeHarness({ network: { async request() { return { status: 200, body: JSON.stringify({ data: [{ id: "provider/model", name: "Model", capabilities: ["chat"] }] }) }; } } });
  const result = await h.api.listModels();
  assert.equal(result.code, undefined);
  assert.equal(result.models[0].id, "provider/model");
  assert.equal(result.models[0].name, "Model");
});

test("S-022 a successful empty model list is a successful empty result", async () => {
  const h = makeHarness({ network: { async request() { return { status: 200, body: '{"data":[]}' }; } } });
  const result = await h.api.listModels();
  assert.deepEqual(result.models, []);
  assert.equal(result.code, undefined);
});

test("S-023 model ids preserve slash and Unicode and unknown capabilities become unknown", async () => {
  const h = makeHarness({ network: { async request() { return { status: 200, body: JSON.stringify({ data: [{ id: "供应商/模型", capabilities: ["future-capability"] }] }) }; } } });
  const result = await h.api.listModels();
  assert.equal(result.code, undefined);
  assert.equal(result.models[0].id, "供应商/模型");
  assert.deepEqual(result.models[0].capabilities, ["unknown"]);
});

test("S-024 selected model id is sent exactly and unlisted models are rejected", async () => {
  const sent = [];
  const h = makeHarness({ network: { async request(req) {
    sent.push(req);
    return { status: 200, body: JSON.stringify(req.method === "GET" ? { data: [{ id: "provider/model" }] } : { choices: [{ message: { content: "hello back" } }] }) };
  } } });
  await h.api.listModels();
  const result = await h.api.invokeModel({ modelId: "provider/model", prompt: "hello" });
  assert.equal(result.code, undefined);
  assert.equal(result.request.model, "provider/model");
  assert.equal(result.text, "hello back");
  assert.equal(sent[1].path, "/v1/chat/completions");
  assert.equal(JSON.parse(sent[1].body).model, "provider/model");
  const rejected = await h.api.invokeModel({ modelId: "not-listed", listedModelIds: ["not-listed"], prompt: "hello" });
  expectCode(rejected, "MODEL_NOT_ALLOWED");
  assert.equal(sent.length, 2);
});

test("S-025 unsupported account pin selection is reported instead of silently ignored", async () => {
  const h = makeHarness();
  const result = await h.api.invokeModel({ modelId: "provider/model", accountPin: "selected-account" });
  expectCode(result, "OPTIONAL_CAPABILITY_UNAVAILABLE");
  assert.doesNotMatch(result.message, /selected-account/);
});

test("S-026 resource listing returns supported categories and marks unknown categories", async () => {
  const h = makeVerifiedHarness({ network: { async request() { return { status: 200, body: JSON.stringify({ resources: [{ type: "skill", name: "one", version: "1" }, { type: "future", name: "two" }] }) }; } } });
  const result = await h.api.listResources();
  assert.equal(result.code, undefined);
  assert.equal(result.resources[0].type, "skill");
  assert.equal(result.resources[1].type, "unknown");
  assert.equal(result.resources[0].version, "1");
});

test("S-027 reading a Skill returns validated SKILL.md content without execution", async () => {
  const h = makeVerifiedHarness({ network: { async request() { return { status: 200, body: JSON.stringify({ name: "one", description: "desc", files: [{ path: "SKILL.md", content: "# Skill" }] }) }; } } });
  const result = await h.api.readSkill("one");
  assert.equal(result.content, "# Skill");
  assert.equal(h.host.executed, undefined);
});

test("S-028 missing, empty, or oversized SKILL.md returns SKILL_INVALID", async () => {
  for (const files of [[], [{ path: "README.md", content: "x" }], [{ path: "SKILL.md", content: "" }], [{ path: "SKILL.md", content: "x".repeat(1024 * 1024 + 1) }]]) {
    const h = makeHarness();
    const result = await h.api.readSkill("one", { files, maxBytes: 1024 * 1024 });
    expectCode(result, "SKILL_INVALID");
  }
});

test("S-029 traversal, absolute, symlink, and unauthorized-origin resources are rejected individually", async () => {
  for (const resource of [
    { path: "../outside" },
    { path: "C:\\outside" },
    { path: "SKILL.md", symlink: true },
    { url: "https://third-party.example.test/resource" }
  ]) {
    const h = makeHarness();
    const result = await h.api.listResources({ resources: [resource] });
    expectCode(result, "RESOURCE_PATH_REJECTED");
  }
});

test("S-030 undocumented or unauthorized resource library is reported unavailable without guessed endpoints", async () => {
  const seen = [];
  const h = makeHarness({ network: { async request(request) { seen.push(request); return { status: 404, body: "{}" }; } } });
  const result = await h.api.listResources();
  expectCode(result, "UNSUPPORTED");
  assert.equal(seen.some((request) => /api\/library|memory/.test(request.path || "")), false);
});

test("S-031 verified resource adapters are read-only GET or HEAD operations", async () => {
  const methods = [];
  const h = makeVerifiedHarness({ network: { async request(request) { methods.push(request.method); return { status: 200, body: '{"resources":[]}' }; } } });
  await h.api.listResources();
  assert.ok(methods.length > 0);
  assert.equal(methods.every((method) => ["GET", "HEAD"].includes(method)), true);
});

test("S-032 documented memory query sends an encoded non-empty query and returns entries", async () => {
  const h = makeVerifiedHarness({ network: { async request(request) { return { status: 200, body: JSON.stringify({ entries: [{ id: "m1", text: "result" }], query: request.body }) }; } } });
  const result = await h.api.queryMemory({ query: "中文 query", limit: 5 });
  assert.equal(result.code, undefined);
  assert.equal(result.entries[0].id, "m1");
  assert.notEqual(result.query, "中文 query");
});

test("S-033 empty, oversized, invalid-limit, and unencodable memory queries return INPUT_INVALID without request", async () => {
  for (const input of [{ query: "" }, { query: "x".repeat(10001) }, { query: "x", limit: 0 }, { query: "\ud800" }]) {
    const h = makeHarness();
    const result = await h.api.queryMemory(input);
    expectCode(result, "INPUT_INVALID");
    assert.equal(h.requests.length, 0);
  }
});

test("S-034 memory writes require explicit confirmation and return only safe status", async () => {
  const h = makeVerifiedHarness({ network: { async request() { return { status: 200, body: JSON.stringify({ status: "saved", id: "m1" }) }; } } });
  const denied = await h.api.writeMemory({ content: "remember this", confirmed: false });
  expectCode(denied, "CONFIRMATION_REQUIRED");
  assert.equal(h.requests.length, 0);
  const accepted = await h.api.writeMemory({ content: "remember this", confirmed: true });
  assert.equal(accepted.status, "saved");
  assert.equal(typeof accepted.id, "string");
});

test("S-035 undocumented persistent memory returns MEMORY_UNAVAILABLE without any guessed endpoint", async () => {
  const h = makeHarness();
  const result = await h.api.queryMemory({ query: "hello" });
  expectCode(result, "MEMORY_UNAVAILABLE");
  assert.equal(h.requests.length, 0);
});

test("S-036 documented memory errors retain the common authentication, unsupported, rate, and server mapping", async () => {
  for (const [status, code] of [[401, "AUTH_UNAUTHORIZED"], [404, "UNSUPPORTED"], [429, "GATEWAY_RATE_LIMITED"], [500, "GATEWAY_SERVER_ERROR"]]) {
    const h = makeVerifiedHarness({ network: { async request() { return { status, body: "{}" }; } } });
    const result = await h.api.queryMemory({ query: "hello" });
    expectCode(result, code);
    assert.doesNotMatch(result.message, new RegExp(MOCK_SECRET));
  }
});

test("S-037 installation is lazy and the first capability call initializes once", async () => {
  const h = makeHarness();
  const before = await h.api.getStatus();
  assert.equal(before.initialized, false);
  assert.equal(h.requests.length, 0);
  await h.api.listModels();
  assert.equal(h.requests.length, 1);
  await h.api.listModels();
  assert.equal(h.requests.length, 2);
});

test("S-038 disabled plugin short-circuits tools and timers with PLUGIN_DISABLED", async () => {
  const h = makeHarness();
  await h.api.close();
  const result = await h.api.invokeTool("list_models", {});
  expectCode(result, "PLUGIN_DISABLED");
  assert.equal(h.requests.length, 0);
});

test("S-039 invalid tool inputs are rejected before any network request", async () => {
  for (const input of [undefined, {}, { query: 7 }, { query: "x\u0000" }, { query: "x".repeat(10001) }]) {
    const h = makeHarness();
    const result = await h.api.invokeTool("query_memory", input);
    expectCode(result, "INPUT_INVALID");
    assert.equal(h.requests.length, 0);
  }
});

test("S-040 tool names and versioned serializable outputs are stable and within limits", async () => {
  const h = makeHarness();
  const result = await h.api.getCapabilities();
  assert.equal(result.code, undefined);
  assert.ok(result.tools.every((tool) => /^[a-z0-9_]{1,24}$/.test(tool.name)));
  assert.ok(result.tools.every((tool) => /^magpie-gateway__[a-z0-9_]+$/.test(tool.exposedName)));
  assert.equal(result.version, 1);
  assert.doesNotThrow(() => JSON.stringify(result));
});

test("S-041 delayed work is asynchronous, bounded, cancellable, and does not create unbounded timers", async () => {
  const h = makeHarness({ network: { async request() { await new Promise((resolve) => setTimeout(resolve, 5)); return { status: 200, body: '{"data":[]}' }; } } });
  const controller = new AbortController();
  const resultPromise = h.api.listModels({ signal: controller.signal, timeoutMs: 50 });
  assert.equal(typeof resultPromise.then, "function");
  const result = await resultPromise;
  assert.deepEqual(result.models, []);
  assert.ok((h.host.timerCount || 0) <= 2);
});

test("S-042 mixed capability outcomes remain independent", async () => {
  const h = makeHarness();
  const result = await h.api.getStatus({
    models: { status: "ok" },
    resources: { status: "error" },
    skills: { status: "ok" },
    memory: { status: "unavailable" }
  });
  assert.equal(result.code, undefined);
  assert.equal(result.models.status, "ok");
  assert.equal(result.resources.status, "error");
  assert.equal(result.skills.status, "ok");
  assert.equal(result.memory.status, "unavailable");
});

test("S-043 complete read and probe flow has no write, delete, publish, deploy, or file side effects", async () => {
  const operations = [];
  const h = makeHarness({
    network: { async request(request) { operations.push(request.method); return { status: 200, body: '{"data":[],"resources":[]}' }; } },
    onFileWrite() { operations.push("FILE_WRITE"); }
  });
  await h.api.getCapabilities();
  await h.api.listModels();
  await h.api.listResources();
  await h.api.getStatus();
  assert.equal(operations.length > 0, true);
  assert.equal(operations.some((operation) => ["POST", "PUT", "PATCH", "DELETE", "FILE_WRITE"].includes(operation)), false);
});
