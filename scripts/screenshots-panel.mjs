// Renders the eight Marketplace screenshots of Magpie's own panel into .kettu/screenshots/
// (and mirrors them to assets/screenshots/ for the README) with headless Edge/Chrome at 880 CSS px, 1x.
// Run: node scripts/screenshots-panel.mjs
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "plugins", "magpie-gateway", ".kettu", "screenshots");
const readmeDir = join(root, "assets", "screenshots");
const previewPort = Number(process.env.PREVIEW_PORT || 4185);
const debugPort = Number(process.env.CDP_PORT || 9348);
const WIDTH = 880;
const SCALE = 1;

const browsers = [
  process.env.KETTU_ICON_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
].filter(Boolean);
const browser = browsers.find((p) => existsSync(p));
if (!browser) { console.error("No Edge/Chrome found for screenshots."); process.exit(1); }

const shots = [
  { file: "quotas.png", query: "module=quotas&mode=remaining&pin=auto", module: "quotas", must: ["Example Provider", "Acme Cloud", "Northwind AI", "Contoso Wallet"] },
  { file: "quotas-used.png", query: "module=quotas&mode=used&pin=provider:acme&opened=acme", module: "quotas", must: ["Acme Cloud", "已用", "team-account-a", "team-account-b", "重置"] },
  { file: "usage.png", query: "module=usage&currency=usd", module: "usage", must: ["调用", "花费", "积分", "Token", "缓存命中", "Nova 4 Pro"] },
  { file: "models.png", query: "module=models", module: "models", must: ["模型注入", "Nova 4 Pro", "Aster 3.2 Max", "Harbor Chat", "上下文 1M"] },
  { file: "library.png", query: "module=skill", module: "skill", must: ["来源", "example-org/skills", "sandbox-org/helpers", "24 个 Skill"] },
  { file: "mcp.png", query: "module=mcp", module: "mcp", must: ["MCP 服务", "docs-hub", "chat-bridge", "工具 18 个"] },
  { file: "memory.png", query: "module=memory", module: "memory", must: ["来自 Kettu", "偏好先给结论再给细节", "发布前核对截图尺寸", "项目 demo-app"] },
  { file: "dark.png", query: "module=models&theme=dark", module: "models", theme: "dark", must: ["模型注入", "Nova 4 Pro", "Harbor Chat"] }
];

// Screenshots are public listing assets: no real mailbox, token or private network address may show.
const FORBIDDEN = [
  ["email address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["private IPv4 address", /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/],
  ["loopback address", /\b(?:localhost|127\.0\.0\.1)\b/],
  ["token-like secret", /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/]
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs, what) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for " + what);
    await sleep(120);
  }
}
const pngSize = (buf) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length });

mkdirSync(outDir, { recursive: true });
mkdirSync(readmeDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "kettu-magpie-shots-"));
const preview = spawn(process.execPath, [join(root, "scripts", "preview-panel.mjs")], {
  env: Object.assign({}, process.env, { PORT: String(previewPort) }),
  stdio: ["ignore", "pipe", "inherit"]
});
let chrome;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("preview server did not start")), 8000);
    preview.stdout.on("data", (chunk) => { if (String(chunk).includes("preview")) { clearTimeout(timer); resolve(); } });
    preview.on("exit", (code) => reject(new Error("preview server exited with " + code)));
  });
  chrome = spawn(browser, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${join(work, "profile")}`, `--remote-debugging-port=${debugPort}`, "about:blank"
  ], { stdio: "ignore" });
  const page = await waitFor(async () => {
    try { const res = await fetch(`http://127.0.0.1:${debugPort}/json`); const list = await res.json(); return list.find((t) => t.type === "page"); } catch { return null; }
  }, 15000, "browser debug port");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", () => reject(new Error("could not connect to the browser")), { once: true }); });
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.text || "runtime exception");
    if (msg.method === "Log.entryAdded" && msg.params.entry && msg.params.entry.level === "error") errors.push(msg.params.entry.text);
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (msg) => (msg.error ? reject(new Error(method + ": " + msg.error.message)) : resolve(msg.result)));
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error("page evaluation failed: " + (result.exceptionDetails.text || "unknown error"));
    return result.result.value;
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  let total = 0;
  for (const shot of shots) {
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: 900, deviceScaleFactor: SCALE, mobile: false });
    await send("Page.navigate", { url: `http://127.0.0.1:${previewPort}/?${shot.query}` });
    await waitFor(async () => {
      try {
        return await evaluate(`(() => {
          const tab = document.querySelector('.tab[aria-selected="true"]');
          const stack = document.getElementById('stack');
          const refresh = document.getElementById('refresh');
          return !!tab && tab.getAttribute('data-module') === ${JSON.stringify(shot.module)} &&
            !!stack && stack.getAttribute('data-busy') === 'false' &&
            !!refresh && refresh.getAttribute('data-busy') !== 'true';
        })()`);
      } catch { return false; }
    }, 10000, "panel render for " + shot.file);
    await evaluate("document.fonts.ready.then(() => true)");
    await sleep(260);
    const height = await evaluate("Math.max(640, Math.ceil(document.getElementById('app').getBoundingClientRect().height))");
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height, deviceScaleFactor: SCALE, mobile: false });
    await sleep(160);
    const info = await evaluate(`(() => {
      const app = document.getElementById('app');
      const active = document.querySelector('.tab[aria-selected="true"]');
      return {
        theme: document.documentElement.dataset.theme,
        activeTab: active ? active.textContent : "",
        appHeight: Math.ceil(app.getBoundingClientRect().height),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        images: document.querySelectorAll("img").length,
        svgs: document.querySelectorAll("svg").length,
        cards: document.querySelectorAll("#main .card").length,
        placeholder: (document.getElementById("search") || {}).placeholder || "",
        text: document.body.innerText
      };
    })()`);
    if (info.activeTab === "" || info.scrollWidth > WIDTH) throw new Error(`${shot.file}: layout overflow (${info.scrollWidth}px wide) or missing active tab`);
    if (info.images !== 0) throw new Error(`${shot.file}: unexpected <img> element (all icons must be inline SVG)`);
    if (info.theme !== (shot.theme || "light")) throw new Error(`${shot.file}: expected theme ${shot.theme || "light"}, got ${info.theme}`);
    for (const needle of shot.must) {
      if (!info.text.includes(needle)) throw new Error(`${shot.file}: rendered text is missing ${JSON.stringify(needle)}`);
    }
    if (!info.placeholder.includes("查找")) throw new Error(`${shot.file}: search box placeholder does not say 查找 (${JSON.stringify(info.placeholder)})`);
    if (info.text.includes("筛选")) throw new Error(`${shot.file}: rendered text still says 筛选`);
    for (const [label, pattern] of FORBIDDEN) {
      const match = info.text.match(pattern);
      if (match) throw new Error(`${shot.file}: rendered text contains a forbidden ${label}: ${match[0]}`);
    }
    const shotResult = await send("Page.captureScreenshot", { format: "png" });
    const png = Buffer.from(shotResult.data, "base64");
    const size = pngSize(png);
    if (size.width !== WIDTH) throw new Error(`${shot.file}: expected ${WIDTH}px wide PNG, got ${size.width}px`);
    writeFileSync(join(outDir, shot.file), png);
    copyFileSync(join(outDir, shot.file), join(readmeDir, shot.file));
    total += size.bytes;
    console.log(`wrote plugins/magpie-gateway/.kettu/screenshots/${shot.file} (${size.width}x${size.height}, ${(size.bytes / 1024).toFixed(1)} KB, cards=${info.cards})`);
  }
  ws.close();
  if (errors.length) throw new Error("browser reported errors:\n" + errors.join("\n"));
  console.log(`total: ${(total / 1024).toFixed(1)} KB across ${shots.length} screenshots`);
} finally {
  if (chrome) chrome.kill();
  preview.kill();
  await sleep(300);
  rmSync(work, { recursive: true, force: true });
}
