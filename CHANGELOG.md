# Changelog

## 0.22.3 — Panel cleanup

- Removed the “This computer” card and its controls from all six panel tabs and gateway error screens. The native companion and status view are unchanged.

## 0.22.2 — Request attribution and native release

- Derive the gateway User-Agent from the trusted Kettu session client, not tool input. Send X-Magpie-Mcp-Client only to Memory. Do not forward account suffixes or session IDs.
- Isolate client-specific catalogues and keep panel/background calls separate.
- Publish the Windows x64 companion (version handshake updated) with GitHub Actions build provenance. Local development still uses the source build.

## 0.22.1 — Reliability fixes

- Fail closed on memory checks, serialize matching creates and label partial reads and exports.
- Preserve commands on incomplete catalogues, reuse model and tool results, and separate injection settings from registration outcomes.
- Ignore stale panel replies, avoid double-counted reasoning tokens and bound combined prompt attachments.
- Keep optional diagnostics off the first paint, bound retries and distinguish TCP reachability from gateway identity.
- Create UTF-8 exports exclusively and verify native builds without replacing them. Build from source before a folder install or test run.

## 0.22.0 — Tier 3 native companion

- **Kettu Tier 3**: the plugin now ships its own small native program (`sh.kettu/bin/magpie-companion-win32-x64.exe`, Go source in `native/magpie-companion/`, MIT) with `native` (High) permission. It starts on demand (`native.start`), speaks JSON lines over stdin/stdout with the script (ids, unknown types ignored, flushed replies, stderr in the plugin log), holds no account key, runs no timers and exits when its input ends.
- **New native abilities** (all gracefully fall back to the previous sandbox behaviour when the companion is missing or fails):
  - this computer's LAN IPv4 addresses and host name, with a suggested `http://<ip>:<port>` origin for phones / other computers;
  - local HTTP(S) proxy detection (environment + Windows registry, sign-ins stripped);
  - local port probing and availability checks, and a keyless health probe of the Magpie gateway (`GET /v1/models`) that explains a failed gateway read (gateway down vs. key refused);
  - panel **Export**: write the current module (quotas, usage, models, Skill, MCP, memory) as Markdown or JSON to the export folder chosen in settings (default Downloads, ≤~200 KB per file);
  - panel **Import**: read a local UTF-8 text file named in settings (a Skill or memory list, ≤200 KB) without installing anything;
  - panel **Copy**: copy on-screen summaries to the Windows clipboard after a click;
  - status page shows the local LAN address and, when the gateway read failed but the companion's keyless probe answered, that the gateway is up.
- Settings add `exportDir` (optional folder) and `importFile` (optional file); the manifest gains `native` with a packaged `path` program (win32/x64 only; Linux falls back to the sandbox) and `kettu: ">=0.1.98"`.
- Local validator (`src/index.js` / `scripts/validate-plugin.js`) understands `native`, skips secret-text scanning of the declared binary, and accepts Kettu's 8 MB script limit.
- Tests: new `test/native.test.js` (companion protocol/bounds/flags, client start/id/timeout/restart/fallback, every new feature, panel card); Go unit tests in `native/magpie-companion/main_test.go`. All previous behaviour and tests unchanged.

## 0.21.13 and earlier

See git history (`73d90bf` is the last 0.21.x commit): dual-window quota status line, native status detail view, panel redesign, model injection, command mapping, memory backend and contract suite.
