// @ts-nocheck
"use strict";
// Diagnostic helper: prints only non-sensitive plugin registration fields.
const fs = require("node:fs");
const path = require("node:path");

const file = path.join(process.env.APPDATA || "", "Kettu", "state", "kettu-plugins.json");
const data = JSON.parse(fs.readFileSync(file, "utf8"));

console.log("top-level keys:", Object.keys(data).join(", "));
for (const [id, plugin] of Object.entries(data.plugins || {})) {
  const safe = { ...plugin };
  delete safe.values;
  console.log(`\nplugin ${id}:`);
  console.log(JSON.stringify(safe, null, 2));
  console.log("setting keys:", Object.keys(plugin.values || {}).join(", ") || "(none)");
}
