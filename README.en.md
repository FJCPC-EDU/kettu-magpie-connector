<div align="center">

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg">
    <img src="./assets/lockup-light.svg" width="440" alt="Magpie · 喜鹊与狐狸">
  </picture>
</p>

<h3>Your LAN Magpie gateway, living in Kettu's side panel.</h3>

<p>
  A Kettu plugin: read-only <b>quotas</b>, <b>models</b>, <b>Library</b>, <b>memory</b> and <b>today's usage</b> from your <b>Magpie</b> gateway in the session side panel, plus seven tools for your agents — without leaving Kettu or handing your key to anyone.
</p>

<p>
  <a href="#install"><b>Install</b></a> &nbsp;·&nbsp;
  <a href="#features">Features</a> &nbsp;·&nbsp;
  <a href="#how-it-connects">How it connects</a> &nbsp;·&nbsp;
  <a href="#privacy--security">Privacy &amp; security</a> &nbsp;·&nbsp;
  <a href="#development--testing">Development</a> &nbsp;·&nbsp;
  <a href="./README.md">简体中文</a>
</p>

<p>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/release-0.17.18-fa5615?style=flat-square&labelColor=27272a" alt="release 0.17.18"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/FJCPC-EDU/kettu-magpie-connector?style=flat-square&labelColor=27272a&color=52525b" alt="License"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/plugin-Kettu%20Tier%202-52525b?style=flat-square&labelColor=27272a" alt="Kettu Tier 2 plugin"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/permissions-tools%20%C2%B7%20network.custom%20%C2%B7%20network%3Aopen.er--api.com-52525b?style=flat-square&labelColor=27272a" alt="permissions: tools, network.custom, network:open.er-api.com"></a>
  <a href="https://usemagpie.ai"><img src="https://img.shields.io/badge/gateway-Magpie-fa5615?style=flat-square&labelColor=27272a" alt="Magpie gateway"></a>
</p>

</div>

<p align="center">
  <img src="./assets/preview-quotas.svg" width="100%" alt="The quota panel of Magpie · 喜鹊与狐狸: per-provider credits, balances, multi-window percentages and reset countdowns">
</p>

<a id="install"></a>

## Install

1. Search for **Magpie** in Kettu's Marketplace and install it; or choose to install from a folder under **Marketplace → Installed** and point it at `plugins/magpie-gateway` in this repository.
2. Open the plugin's settings, fill in the **gateway origin** and **gateway API key**, and save.
3. Open any session and open the **Magpie · 喜鹊与狐狸** panel from the **Plugins** group in the session side bar.

| Setting | What it means |
| --- | --- |
| **Magpie gateway origin** | The gateway's full URL, for example `http://192.168.1.10:3425` (scheme and port included, no trailing path). The plugin only talks to this one origin and rejects redirects. |
| **Magpie gateway API key** | A gateway key created in Magpie, stored in Kettu's system keychain. |

Key permissions: reading the **Library** (Skills and instruction sets) needs the key's write-library permission; reading **memory** needs memory-on-any-computer. Quotas, models, usage and MCP call counts work with a regular gateway key.

Model selection and injection are handled by Kettu's built-in Magpie provider preset (Settings → Model APIs → Magpie); the plugin never writes Kettu's model configuration.

<a id="features"></a>

## Features

| Module | What you see |
| --- | --- |
| **Quotas** | Per-provider totals or balances with remaining/used percent and reset countdowns; multi-window subscriptions such as ChatGPT keep separate 5h and 7d windows. Only the gateway's kept reading is read; providers are never asked to refresh. |
| **Models** | The gateway's current model catalogue with provider, context window, max output and capability tags (reasoning, tools, image, audio, video, PDF). |
| **Library** | Skills, instruction sets and MCP servers from Magpie's Library; read a Skill's `SKILL.md`, see an MCP server's tools and today's call count. |
| **Memory** | The gateway's active memories with text, kind, scope, updated time and reason; 10 per page. |
| **Usage** | Today's calls, cost, credits and tokens, listed per model; click the summary row on the usage page to switch costs between USD and CNY at the exchange rate. |

<p align="center">
  <img src="./assets/preview-models.svg" width="100%" alt="Models module: model names, providers, context windows, max output and capability tags">
</p>

<p align="center">
  <img src="./assets/preview-library.svg" width="100%" alt="Library module: Skills, instruction sets and MCP servers with today's call counts">
</p>

<p align="center">
  <img src="./assets/preview-memory.svg" width="100%" alt="Memory module: recently updated active memories with paging">
</p>

<p align="center">
  <img src="./assets/preview-usage.svg" width="100%" alt="Usage module: today's calls, cost, credits and tokens, per model">
</p>

The plugin page's **Status** shows the panel directly (quotas module by default): the top bar shows only a one-line today's overview (models, account quotas, today's calls, tokens and cost), followed by the quota panel rows, with the module buttons at the bottom; there is no separate open button or extra overview row. The panel has no timed auto-refresh: Kettu's plugin view API has no auto-refresh hook, so the gateway is re-read when you press the refresh button at the top right, switch modules, or change the plugin settings.

<a id="how-it-connects"></a>

## How it connects

<p align="center">
  <img src="./assets/architecture.svg" width="100%" alt="Data flow: Kettu side panel → Tier 2 plugin → Magpie gateway, with read-only requests only">
</p>

The plugin only sends these requests to the gateway origin you entered:

- Read-only `GET`: `/v1/models`, `/v1/magpie/quotas?kept=1`, `/v1/magpie/usage?period=today`, `/v1/magpie/admin/library/skills`, `/v1/magpie/admin/library/instructions`, `/v1/magpie/usage/requests`
- Read-only MCP JSON-RPC: `POST /mcp/magpie/hub` (`tools/list`, `tools/call get_skill`), `POST /mcp/magpie/memory` (`tools/call memory_search`)
- The only write: `POST /v1/chat/completions`, sent only when you call the `invoke_model` tool

<a id="privacy--security"></a>

## Privacy & security

- The plugin declares the `tools`, `network.custom` and `network:open.er-api.com` permissions: gateway requests only go to the exact gateway origin you enter (redirects are rejected and text bodies are capped at 256 KiB); only when CNY display is chosen does it fetch the USD→CNY rate from `open.er-api.com` (no key is sent), falling back to 7.2 if the lookup fails.
- The gateway key is sent only in the `Authorization` header of requests to that gateway and never appears in views, logs or tool results; `list_quotas` carries no account names.
- Every panel view is read-only; the only tool that writes and spends quota is `invoke_model`. The plugin never writes memory or changes gateway settings.
- The plugin runs in Kettu's QuickJS sandbox: no file access, no shell, no Node modules.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_models` | List the gateway's current model catalogue |
| `list_quotas` | List provider quotas read-only, without account names |
| `get_usage` | Today's calls, cost, credits and token statistics |
| `list_resources` | List Library Skills, instruction sets and MCP servers read-only |
| `read_skill` | Read a Skill's `SKILL.md` |
| `query_memory` | Search Magpie shared memory |
| `invoke_model` | Run one model call through the gateway (the only tool that spends quota) |

In Kettu the tools are exposed through its own MCP service as `magpie_gateway__<tool>`, ready for agents to call.

## Views

| View | Kind | Where | Content |
| --- | --- | --- | --- |
| `dashboard` | list | Session side panel | Quotas, usage, models, Library and memory modules |
| `status` | list | Plugin page | Top bar with today's overview, showing the quota panel directly (modules switchable) |
| `quota` | list | Secondary | Per-account totals / balances and windows under a provider |
| `skill` | detail | Secondary | A Skill's `SKILL.md`, read-only |
| `resource-detail` | detail | Secondary | An MCP server's description, today's calls and tool list |
| `memory-detail` | detail | Secondary | One memory's full text and metadata |

## Known limitations

- Kettu Tier 2 list rows allow at most 4 native badges of 40 characters each, no custom images and no native progress bar; the plugin only uses Kettu's text and native rounded badges.
- Memory reads at most 50 entries (the gateway's `memory_search` cap), shown 10 per page.
- MCP details show only the tool list and today's call count, not Magpie's MCP address, transport or sign-in state.
- Panel refresh is controlled by Kettu: the plugin view API has no timed auto-refresh; data is re-read on the refresh button, on switching modules, or after plugin settings change.
- Kettu Tier 2 plugins cannot register MCP servers at runtime. To use Magpie's MCP tools directly in Kettu, add a Streamable HTTP server manually in Kettu's MCP library: URL `http://<gateway-origin>/mcp/magpie/hub`, header `Authorization: Bearer <gateway key>`.

<a id="development--testing"></a>

## Development & testing

```sh
npm test
npm run typecheck
npm run validate
```

- `npm test`: local mock contract and view tests (`plugins/magpie-gateway/test/`, 76 cases) with no network access.
- `npm run typecheck`: TypeScript checking of the plugin entry and sources through JSDoc.
- `npm run validate`: scans `plugins/magpie-gateway` and checks the manifest, permissions, file paths, sizes, suspected secrets and icon format.

`plugins/magpie-gateway/sh.kettu/main.js` is the entry Kettu's sandbox actually runs; `plugins/magpie-gateway/src/` is a Node development adapter and is not loaded by the sandbox. The real-gateway scripts under `scripts/` (`e2e-magpie-gateway.js`, `simulate-kettu-views.js`) are read-only and need a local `config/magpie-gateway.local.json` (gateway origin and key, ignored by `.gitignore` and never published). See [`docs/views-and-models.md`](./docs/views-and-models.md) for design notes.

## Icon & license

The icon combines the fox from Kettu's website (`https://www.kettu.sh/brand/fox.svg`) with the magpie from Magpie's website (`https://usemagpie.ai/img/magpie.svg`); the vector source is `plugins/magpie-gateway/assets/icon.svg`. Both marks belong to their respective projects; this plugin is not an official product of either.

[MIT License](./LICENSE) © 2026 FJCPC-EDU
