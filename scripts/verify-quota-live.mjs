// Read-only live-data replay of the plugin core. This is NOT Kettu's native host/bridge.
// node scripts/verify-quota-live.mjs <local-config.json> [port]
// Only GET kept quotas/models is allowed; preferences live in this process, never in Kettu.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { createPluginApi } = require("../plugins/magpie-gateway/sh.kettu/main.js");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ui = join(root, "plugins/magpie-gateway/sh.kettu/ui");
if (!process.argv[2]) throw new Error("Pass a private local config file; never put credentials on the command line");
const config = JSON.parse(readFileSync(resolve(process.argv[2]), "utf8").replace(/^﻿/, ""));
const origin = new URL(config.origin).origin;
const providerFile = join(process.env.APPDATA, "Kettu/state/providers.json");
const providers = JSON.parse(readFileSync(providerFile, "utf8")).providers.map(p => ({
  id: p.id, kind: p.kind, presetId: p.presetId, endpoints: p.endpoints,
  models: p.models.filter(m => m.enabled).map(m => m.id)
}));
const api = createPluginApi({ defaultOrigin: origin, host: {
  credentials: { read: async () => ({ authorization: "Bearer " + config.gatewayKey.replace(/^Bearer\s+/i, "") }) },
  providers: { list: async () => providers },
  network: { request: async req => {
    const url = new URL(req.url);
    if (url.origin !== origin || req.method !== "GET" || !["/v1/models", "/v1/magpie/quotas"].includes(url.pathname)) throw new Error("Read-only verifier boundary");
    const response = await fetch(url, { headers: req.headers, redirect: "manual", signal: AbortSignal.timeout(5000) });
    return { status: response.status, headers: {}, body: await response.text() };
  } }
} });
const digest = async data => createHash("sha256").update(data).digest("hex");
let state = { module: "accounts", grouping: "accounts", mode: "used" };
let revision = 0;
const native = await api.planQuotas({ grouping: "providers", now: Date.now() }, digest);
if (native.code) throw new Error("Quota read failed: " + native.code);
const panel = await api.panelMessage(state);
console.log(JSON.stringify({ kind: "live-data core replay; not host UI", at: new Date().toISOString(), cards: native.cards,
  groups: panel.groups.map(g => ({ provider: g.provider, accounts: g.accounts, failed: g.errors, bars: g.bars })) }, null, 2));
const stub = `<script>
const listeners=[]; let pending=Promise.resolve();
window.kettu={locale:'zh-CN',onMessage(fn){listeners.push(fn)},onLocale(){},onTheme(){},postMessage(message){
 pending=pending.then(async()=>{const res=await fetch('/bridge',{method:'POST',body:JSON.stringify(message)});
 const reply=await res.json();for(const fn of listeners)fn(reply)});
}};
document.documentElement.style.setProperty('--ui-bg','#fff');
document.documentElement.style.setProperty('--ui-text','#242424');
</script>`;
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/bridge" && req.method === "POST") {
      let body = ""; for await (const chunk of req) { body += chunk; if (body.length > 8192) throw new Error("Too large"); }
      const message = JSON.parse(body);
      if (!["state", "ready", "route", "refresh"].includes(message.type)) throw new Error("Read-only page bridge");
      const changes = message.state || {};
      for (const key of ["grouping", "mode", "auto", "onlyWarn", "pinned"]) if (key in changes) state[key] = changes[key];
      if (message.route?.module) state.module = message.route.module;
      if (!["accounts", "quotas"].includes(state.module)) state.module = "accounts";
      const answer = await api.panelMessage(state);
      answer.prefSeq = message.prefSeq; answer.prefRevision = ++revision; answer.seq = message.seq;
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(answer)); return;
    }
    if (url.pathname === "/cards") {
      const cards = await api.planQuotas({ grouping: "providers", now: Date.now() }, digest);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(cards)); return;
    }
    const name = url.pathname === "/" ? "panel.html" : url.pathname.slice(1);
    if (!["panel.html", "panel.js", "panel-model.js"].includes(name)) { res.writeHead(404); res.end(); return; }
    let text = readFileSync(join(ui, name), "utf8");
    if (name === "panel.html") text = text.replace("<body>", "<body>" + stub);
    res.writeHead(200, { "content-type": name.endsWith(".js") ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8" }); res.end(text);
  } catch { res.writeHead(500); res.end("Read-only verification failed"); }
});
server.listen(Number(process.argv[3] || 4186), "127.0.0.1", () => console.log("Live quota replay: http://127.0.0.1:" + server.address().port));
