// @ts-nocheck
"use strict";
// Read-only end-to-end check of the plugin core against the real LAN gateway.
// Reads keys from config/magpie-gateway.local.json; never prints them.
const fs = require("node:fs");
const path = require("node:path");
const { createPluginApi, createGatewayAdapters, validateView, validateActionResult } = require("../plugins/magpie-gateway/sh.kettu/main.js");

const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "magpie-gateway.local.json"), "utf8"));

async function fetchRequest(request) {
  const response = await fetch(request.url, {
    method: request.method || "GET",
    headers: request.headers || {},
    body: request.body,
    redirect: "manual",
    signal: AbortSignal.timeout(20000)
  });
  const headers = {};
  for (const [name, value] of response.headers.entries()) headers[name] = value;
  if (typeof response.headers.getSetCookie === "function") {
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers["set-cookie"] = cookies.join(", ");
  }
  return { status: response.status, headers, body: await response.text() };
}

const host = {
  credentials: { async read() { return { authorization: "Bearer " + config.gatewayKey }; } },
  network: { request: fetchRequest }
};
const api = createPluginApi({ defaultOrigin: config.origin, host });
Object.assign(host, createGatewayAdapters(api));

(async () => {
  const models = await api.listModels();
  console.log("listModels:", models.code || `ok (${models.models.length} models)`);
  if (models.models) console.log("  first ids:", models.models.slice(0, 5).map((m) => m.id).join(", "));

  const resources = await api.listResources();
  console.log("listResources:", resources.code || `ok (${resources.resources.length} resources)`);
  if (resources.resources) console.log("  types:", resources.resources.reduce((out, item) => (out[item.type] = (out[item.type] || 0) + 1, out), {}));

  const skill = await api.readSkill("magpie-api");
  console.log("readSkill(magpie-api):", skill.code || `ok (${skill.content.length} chars, starts ${JSON.stringify(skill.content.slice(0, 20))})`);

  const memory = await api.queryMemory({ query: "插件", limit: 5 });
  console.log("queryMemory(插件):", memory.code || `ok (${memory.entries.length} entries)`);
  // Do not log private memory content or account display names during UI checks.

  if (process.argv.includes("--invoke") && models.models) {
    const chosen = models.models.find((m) => m.id.includes("free-gpt")) || models.models[0];
    const reply = await api.invokeModel({ modelId: chosen.id, prompt: "只回复 OK" });
    console.log(`invokeModel(${chosen.id}):`, reply.code || `ok (${JSON.stringify(reply.text.slice(0, 80))})`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugins", "magpie-gateway", "plugin.json"), "utf8"));
  const views = manifest.extensions["sh.kettu"].views;
  const kinds = Object.fromEntries(views.map((v) => [v.id, v.kind]));
  const ids = views.map((v) => v.id);
  let bad = 0;
  for (const id of ids) {
    const data = await api.viewData(id, id === "quota" ? { provider: "codex" } : id === "skill" ? { name: "magpie-api" } : {});
    const problem = validateView(kinds[id], data, ids);
    if (problem && process.argv.includes("--debug")) console.log(JSON.stringify(data, null, 1).slice(0, 3000));
    const size = data.rows ? data.rows.length : data.fields ? data.fields.length : data.actions ? data.actions.length : 0;
    console.log(`view ${id} (${kinds[id]}):`, problem ? `DOES NOT FIT: ${problem}` : `ok (${size} items)`);
    if (problem) bad += 1;
  }
  const refresh = await api.viewAction("dashboard", "refresh");
  const refreshProblem = validateActionResult(refresh, ids);
  console.log("viewAction dashboard/refresh:", refreshProblem ? `DOES NOT FIT: ${refreshProblem}` : `ok (${JSON.stringify(refresh)})`);
  if (refreshProblem) bad += 1;
  if (bad) process.exitCode = 1;
})().catch((error) => { console.error("E2E error:", error.name, error.message); process.exitCode = 1; });
