// Node development adapter only. Kettu runs sh.kettu/main.js directly.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const core = require("../sh.kettu/main.js");
const { VIEW_ICONS } = core;

/** @param {string} code @param {string} message @param {Record<string, any>} [extra] */
function error(code, message, extra = {}) { return { code, message, ...extra }; }
/** @param {unknown} name */
function unsafe(name) {
  return typeof name !== "string" || /[\\:\x00-\x1f<>"|?*]/.test(name) || name.startsWith("/") || name.split("/").some(p => !p || p === ".." || p === "." || /[ .]$/.test(p));
}
/** @param {string} content */
function hasSecret(content) {
  return /(?:^|[\s"'=])sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{12,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/m.test(content);
}
/** @param {string} packageDir @param {Record<string, any>} [options] */
async function validatePackage(packageDir, options = {}) {
  let root = packageDir;
  if (!path.isAbsolute(root) && !fs.existsSync(root)) root = path.resolve(__dirname, "..", root);
  try {
    if (fs.lstatSync(root).isSymbolicLink()) return error("PATH_INVALID", "Package root must not be a symbolic link");
    root = fs.realpathSync(root);
    /** @type {string[]} */ const files = [];
    let total = 0;
    /** @param {string} dir */
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full).split(path.sep).join("/");
        if (unsafe(rel) || entry.isSymbolicLink()) throw error("PATH_INVALID", "Unsafe package path", { file: rel });
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) walk(full);
        else if (stat.isFile()) {
          total += stat.size; files.push(rel);
          if (files.length > 400 || total > 10 * 1024 * 1024) throw error("PACKAGE_TOO_LARGE", "Package exceeds local limits");
          if (hasSecret(fs.readFileSync(full, "utf8"))) throw error("SECRET_FOUND", "Suspected credential literal in package", { file: rel });
        } else throw error("PATH_INVALID", "Unsupported filesystem entry", { file: rel });
      }
    }
    walk(root);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "plugin.json"), "utf8"));
    const ext = manifest.extensions && manifest.extensions["sh.kettu"];
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(manifest.name || "") || !/^\d+\.\d+\.\d+$/.test(manifest.version || "") || !manifest.description || !ext || ext.format !== 1 || ext.api !== 1) return error("MANIFEST_INVALID", "Invalid standard manifest or sh.kettu extension");
    const script = String(ext.script || "").replace(/^\.\//, "");
    if (unsafe(script)) return error("PATH_INVALID", "Unsafe script path");
    if (!files.includes(script)) return error("ENTRY_MISSING", "Required entry sh.kettu/main.js is missing");
    if (fs.statSync(path.join(root, script)).size > 256 * 1024) return error("PACKAGE_TOO_LARGE", "Script exceeds 256 KiB");
    // Kettu shows assets/icon.png only when it is a PNG, square, 256 to 1024 px a side and at most 512 KB.
    if (files.includes("assets/icon.png")) {
      const icon = fs.readFileSync(path.join(root, "assets", "icon.png"));
      const size = icon.length > 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => icon[i] === byte) ? [icon.readUInt32BE(16), icon.readUInt32BE(20)] : null;
      if (icon.length > 512 * 1024 || !size || size[0] !== size[1] || size[0] < 256 || size[0] > 1024) return error("MANIFEST_INVALID", "Plugin icon must be a square 256-1024 px PNG of at most 512 KB", { file: "assets/icon.png" });
    }
    const allowedPermissions = ["tools", "network.custom", "prompt.attach", "sessions.content"];
    if (!Array.isArray(ext.permissions) || ext.permissions.some((/** @type {string} */ p) => !(allowedPermissions.includes(p) || /^network:(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(p))) || !ext.permissions.includes("tools") || !ext.permissions.includes("network.custom")) return error("NETWORK_PERMISSION_INVALID", "Only tools, network.custom, prompt.attach, sessions.content and network:<domain> permissions are permitted");
    if (!Array.isArray(ext.settings) || !ext.settings.some((/** @type {Record<string, any>} */ s) => s.key === "origin" && s.type === "url" && s.required === true) || ext.settings.some((/** @type {Record<string, any>} */ s) => s.type === "secret" && "default" in s)) return error("NETWORK_PERMISSION_INVALID", "Explicit user URL setting required; secrets cannot have defaults");
    if (options.network) return error("NETWORK_PERMISSION_INVALID", "Static host permissions are not valid network.custom grants");
    if (!Array.isArray(ext.tools) || ext.tools.length > 16) return error("MANIFEST_INVALID", "Invalid tool list");
    const names = new Set();
    for (const tool of ext.tools) {
      const schema = tool.inputSchema;
      if (!/^[a-z0-9_]{1,24}$/.test(tool.name) || names.has(tool.name) || typeof tool.description !== "string" || !schema || schema.type !== "object" || !schema.properties || Object.keys(schema.properties).length > 16 || Object.values(schema.properties).some(p => !["string", "number", "integer", "boolean"].includes(p.type))) return error("MANIFEST_INVALID", "Invalid tool definition");
      names.add(tool.name);
    }
    // Views and Search actions follow Kettu's own limits; a declaration it would refuse must not pass here.
    const viewIds = new Set();
    for (const view of Array.isArray(ext.views) ? ext.views : []) {
      if (!view || typeof view !== "object" || !/^[a-z][a-z0-9-]{0,39}$/.test(view.id || "") || viewIds.has(view.id) || !["list", "detail", "form", "actions"].includes(view.kind) || (view.pane && view.page) || (view.icon !== undefined && !VIEW_ICONS.includes(view.icon)) || !view.title) return error("MANIFEST_INVALID", "Invalid view declaration");
      viewIds.add(view.id);
    }
    if ((ext.views || []).length > 16 || (ext.actions || []).length > 24 || (ext.actions || []).some((/** @type {any} */ a) => !a || !/^[A-Za-z0-9_.:-]{1,64}$/.test(a.id || "") || !a.title)) return error("MANIFEST_INVALID", "Invalid view or action declaration");
    for (const file of options.files || []) if (hasSecret(file.content)) return error("SECRET_FOUND", "Suspected credential literal", { file: file.path });
    return { ok: true, manifest: { id: manifest.name, entry: script }, scannedFiles: files.length, bytes: total };
  } catch (err) {
    /** @type {any} */ const caught = err;
    if (caught && caught.code && ["PATH_INVALID", "PACKAGE_TOO_LARGE", "SECRET_FOUND"].includes(caught.code)) return caught;
    return error("MANIFEST_INVALID", "Package cannot be validated");
  }
}

// Explicit local adapter: containment and symlink checks precede all credential reads.
// It is NOT automatically available to Kettu's QuickJS sandbox.
/** @param {string} projectDir @param {string} relativeFile */
function localCredentials(projectDir, relativeFile) {
  return { async read() {
    if (unsafe(relativeFile)) throw new Error("credential path invalid");
    const root = fs.realpathSync(projectDir);
    const parts = relativeFile.split("/");
    let current = root;
    for (const part of parts) {
      current = path.join(current, part);
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error("credential path invalid");
    }
    const target = fs.realpathSync(current);
    if (!target.startsWith(root + path.sep) || fs.statSync(target).size > 8192) throw new Error("credential path invalid");
    const raw = await fs.promises.readFile(target, "utf8");
    try { return JSON.parse(raw); } catch {
      /** @type {Error & {code?: string}} */ const err = new Error("credentials JSON invalid");
      err.code = "CREDENTIALS_INVALID";
      throw err;
    }
  } };
}
/** @param {Record<string, any>} [options] */
function createPluginApi(options = {}) {
  /** @type {any} */ const adapter = core.createPluginApi(options);
  return { ...adapter, validatePackage };
}
module.exports = { createPluginApi, validatePackage, localCredentials, statusError: core.statusError };
