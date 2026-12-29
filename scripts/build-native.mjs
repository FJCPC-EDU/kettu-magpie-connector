#!/usr/bin/env node
// Builds the Magpie plugin's native companion (Tier 3) with Go.
// Usage: node scripts/build-native.mjs [--all] [--check]
//   default  builds the program for this computer into plugins/magpie-gateway/sh.kettu/bin/
//   --all    builds every declared target (currently win32/x64; add Linux targets to the list when shipped)
//   --check  compare the built bytes with the manifest's path entry without writing
// Go is looked up at GO_BIN, then the per-user Go install on Windows, then PATH.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "native", "magpie-companion");
const manifestPath = path.join(root, "plugins", "magpie-gateway", "plugin.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const programs = manifest.extensions?.["sh.kettu"]?.native?.programs ?? [];
const args = new Set(process.argv.slice(2));

const ALL = [
  { platform: "win32", arch: "x64", goos: "windows", goarch: "amd64", file: "magpie-companion-win32-x64.exe" }
];

function goBinary() {
  if (process.env.GO_BIN && fs.existsSync(process.env.GO_BIN)) return process.env.GO_BIN;
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Go", "bin", "go.exe") : "";
    if (local && fs.existsSync(local)) return local;
  }
  return "go";
}

function targets() {
  if (args.has("--all")) return ALL;
  const { platform, arch } = process;
  const own = ALL.find((target) => target.platform === platform && target.arch === arch);
  if (!own) throw new Error(`no build target for ${platform}/${arch}`);
  return [own];
}

const check = args.has("--check");
for (const target of targets()) {
  const declared = programs.find((entry) => entry.platform === target.platform && entry.arch === target.arch);
  if (!declared?.path || declared.path !== `./sh.kettu/bin/${target.file}`) throw new Error(`missing local manifest target: ${target.file}`);
  const outRel = declared.path;
  const out = path.resolve(root, "plugins", "magpie-gateway", outRel);
  if (!out.startsWith(path.join(root, "plugins", "magpie-gateway") + path.sep)) throw new Error(`refusing to write outside the plugin: ${outRel}`);
  const tmp = check ? fs.mkdtempSync(path.join(os.tmpdir(), "magpie-build-")) : null;
  try {
    const dest = tmp ? path.join(tmp, target.file) : out;
    if (!check) fs.mkdirSync(path.dirname(out), { recursive: true });
    execFileSync(goBinary(), ["build", "-buildvcs=false", "-trimpath", "-ldflags", "-s -w", "-o", dest, "."], {
      cwd: source,
      stdio: "inherit",
      env: { ...process.env, CGO_ENABLED: "0", GOOS: target.goos, GOARCH: target.goarch }
    });
    const bytes = fs.readFileSync(dest);
    if (check && !bytes.equals(fs.readFileSync(out))) throw new Error(`outdated native program: ${outRel}`);
    console.log(`${check ? "verified" : "built"} ${outRel} (${bytes.length} bytes, sha256 ${sha256(bytes)})`);
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}
