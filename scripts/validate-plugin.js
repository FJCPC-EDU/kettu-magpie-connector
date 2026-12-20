"use strict";

const path = require("node:path");
const { createPluginApi } = require("../plugins/magpie-gateway/src");

(async () => {
  const api = createPluginApi({ defaultOrigin: "http://192.0.2.10:3430" });
  const result = await api.validatePackage(path.join(__dirname, "..", "plugins", "magpie-gateway"));
  if (!result.ok) {
    console.error(`${result.code}: ${result.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`validated ${result.manifest.id} (${result.manifest.entry})`);
})().catch((error) => {
  console.error(`VALIDATE_FAILED: ${error.message}`);
  process.exitCode = 1;
});
