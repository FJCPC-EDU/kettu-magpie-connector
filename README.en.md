<div align="center">

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg">
    <img src="./assets/lockup-light.svg" width="440" alt="Magpie · 喜鹊与狐狸">
  </picture>
</p>

<h3>Your LAN Magpie gateway, living in Kettu's side panel.</h3>

<p>
  A Kettu plugin: read-only <b>quotas</b>, <b>models</b>, <b>Skill</b>, <b>MCP</b>, <b>memory</b> and <b>today's usage</b> from your <b>Magpie</b> gateway in the session side panel, plus seven tools for your agents — without leaving Kettu or handing your key to anyone.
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
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/release-0.19.4-fa5615?style=flat-square&labelColor=27272a" alt="release 0.19.4"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/FJCPC-EDU/kettu-magpie-connector?style=flat-square&labelColor=27272a&color=52525b" alt="License"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/plugin-Kettu%20Tier%202-52525b?style=flat-square&labelColor=27272a" alt="Kettu Tier 2 plugin"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/permissions-tools%20%C2%B7%20network.custom%20%C2%B7%20network%3Aopen.er--api.com%20%C2%B7%20prompt.attach%20%C2%B7%20sessions.content-52525b?style=flat-square&labelColor=27272a" alt="permissions: tools, network.custom, network:open.er-api.com, prompt.attach, sessions.content"></a>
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

Key permissions: reading **Skill** and **MCP** needs the key's write-library permission; reading **memory** needs memory-on-any-computer. Quotas, models and usage work with a regular gateway key.

Model selection and injection are handled by Kettu's built-in Magpie provider preset (Settings → Model APIs → Magpie); the plugin never writes Kettu's model configuration.

<a id="features"></a>

## Features

| Module | What you see |
| --- | --- |
| **Quotas** | Per-provider totals or balances with remaining/used percent and reset countdowns; multi-window subscriptions such as ChatGPT keep separate 5h and 7d windows. Only the gateway's kept reading is read; providers are never asked to refresh. |
| **Models** | The gateway's current model catalogue; the tags are provider, context and max output, and the small text below is the group/model id with the full capabilities (top reasoning level, tools, image, audio, video, PDF). |
| **Skill** | Skills from Magpie's Library grouped by source: sources come first with their Skill counts (10 sources per page); the first row is **Find Skill**, which opens a form with a text input to find all sources or one source by name, description or source; open a source to list its Skills (10 per page) and read `SKILL.md`. |
| **MCP** | MCP servers from the MCP Hub with their tools and today's call count; 10 per page with previous/next paging and a **Find MCP** row at the top that searches **tool names**, not server names. |
| **Memory** | The gateway's active memories with the short reason as the title, the detailed text as the small line below, and badges after the title for the Chinese kind (for example 事实), layer (global/project/Bot) and Magpie tags (reserved tags hidden), without Magpie's scope; Kettu source appears as an orange `kettu` badge without `#`, and project layers show the project key in red; 10 per page with previous/next paging and a **Find Memory** row at the top. The plugin also works as Kettu's memory backend (see below). |
| **Usage** | Today's calls, cost, credits and tokens, listed per model; the summary row and model rows show everything as tags (money, credits, calls and tokens, input/output/cache with the cache hit share), with no small text; click the summary row on the usage page to switch costs between USD and CNY at the exchange rate. The summary row stays on top and model rows page 10 at a time. |

Every module list ends with six module buttons (quotas, usage, models, Skill, MCP, memory; the current one checked) that switch modules directly, a Clear find button while a find is active, and Next/Previous last while there is more than one page. Every module except quotas pages 10 rows at a time; the Find row of Skill, a Skill source, MCP and memory is the first row and is not counted among the ten. Skill and MCP are separate modules now; there is no Library button or combined list, and Skill is grouped by source with a source's Skills on the next level.

### Using Magpie skills through the gateway

Any message containing `Magpie` (any case) makes the plugin look for skills through its `session.beforeSend` hook: write `用 Magpie 的技能 ponytail 来实现…`, `用 Magpie 的 ponytail` (技能 is optional), or `使用 Magpie 技能 magpie-sessions`; a standalone English word equal to a current Magpie Library skill name also counts. A matching skill is loaded with `get_skill` through the gateway MCP routing and its `SKILL.md` attached to the message; no skill folder is downloaded or saved locally. Join several names with 和 / 与 / 、 / commas (up to 5); a Magpie mention with no skill name attaches nothing.

<p align="center">
  <img src="./assets/preview-models.svg" width="100%" alt="Models module: model names, providers, context windows, max output and capability tags">
</p>

<p align="center">
  <img src="./assets/preview-library.svg" width="100%" alt="Skill and MCP modules: Skill list, MCP servers and today's call counts">
</p>

<p align="center">
  <img src="./assets/preview-memory.svg" width="100%" alt="Memory module: recently updated active memories with paging">
</p>

<p align="center">
  <img src="./assets/preview-usage.svg" width="100%" alt="Usage module: today's calls, cost, credits and tokens, per model">
</p>

The plugin page's **Status** shows the panel directly (quotas module by default): the top bar shows only a one-line today's overview (models, account quotas, today's calls, tokens and cost), followed by the quota panel rows, with the same six module buttons in the footer; there is no separate open button or extra overview row. The panel has no timed auto-refresh: Kettu's plugin view API has no auto-refresh hook, so the gateway is re-read when you press the refresh button at the top right, switch modules, or change the plugin settings.

<a id="how-it-connects"></a>

## How it connects

<p align="center">
  <img src="./assets/architecture.svg" width="100%" alt="Data flow: Kettu side panel → Tier 2 plugin → Magpie gateway, with read-only requests only">
</p>

The plugin only sends these requests to the gateway origin you entered:

- Read-only `GET`: `/v1/models`, `/v1/magpie/quotas?kept=1`, `/v1/magpie/usage?period=today`, `/v1/magpie/admin/library/skills`, `/v1/magpie/admin/library/instructions`, `/v1/magpie/usage/requests`
- Read-only MCP JSON-RPC: `POST /mcp/magpie/hub` (`tools/list`, `tools/call get_skill`; also called automatically when a skill is triggered), `POST /mcp/magpie/memory` (`tools/call memory_search`, `memory_context`; also used by the Kettu memory backend)
- Memory writes: `POST /mcp/magpie/memory` `memory_save` and `memory_forget`, sent only after you choose Magpie Memory as Kettu's memory backend and run a Kettu memory action; requests carry `X-Magpie-Mcp-Client: Kettu`, so Magpie shows the origin as "kettu"
- `POST /v1/chat/completions`: sent only when you call the `invoke_model` tool, and it spends quota

<a id="privacy--security"></a>

## Privacy & security

- The plugin declares `tools`, `network.custom`, `network:open.er-api.com`, `prompt.attach` and `sessions.content`: gateway requests only go to the exact gateway origin you enter (redirects are rejected and text bodies are capped at 256 KiB); only when CNY display is chosen does it fetch the USD→CNY rate from `open.er-api.com` (no key is sent), falling back to 7.2 if the lookup fails. `prompt.attach` and `sessions.content` are used only by the `session.beforeSend` hook to find Magpie mentions and skill names and attach matching `SKILL.md` files; message text is never stored or sent elsewhere, and only matched skill names go to the configured gateway.
- The gateway key is sent only in the `Authorization` header of requests to that gateway and never appears in views, logs or tool results; `list_quotas` carries no account names.
- Every panel view is read-only; `invoke_model` is the only tool that spends quota. The plugin never changes gateway settings. Once Magpie Memory is chosen as Kettu's memory backend, Kettu's own memory tools (`remember`, `update_memory`, `forget_memory`, ...) read and write Magpie shared memory through the plugin.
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
| `dashboard` | list | Session side panel | Quotas, usage, models, Skill, MCP and memory modules, 10 per page except quotas |
| `status` | list | Plugin page | Top bar with today's overview, showing the quota panel directly (modules switchable) |
| `quota` | list | Secondary | Per-account totals / balances and windows under a provider |
| `skill-search` | form | Secondary | Text input and submit to find Skills across all sources or one source |
| `mcp-search` | form | Secondary | Enter an MCP tool name to find servers containing that tool |
| `memory-search` | form | Secondary | Text input and submit to find memories |
| `skill-group` | list | Secondary | Skills of one source, 10 per page with previous/next paging |
| `skill` | detail | Secondary | A Skill's `SKILL.md`, read-only |
| `resource-detail` | detail | Secondary | An MCP server's description, today's calls and tool list |
| `memory-detail` | detail | Secondary | One memory's full text and metadata |

## Known limitations

- Kettu Tier 2 list rows allow at most 4 native badges of 40 characters each, no custom images and no native progress bar; the plugin only uses Kettu's text and native rounded badges.
- Every module except quotas shows 10 rows per page; every module's footer holds six module buttons, a Clear find button while a find is active, and Next/Previous last while there is more than one page (a Skill source list puts Back first, then Clear find and the pager); switching modules or refreshing returns to page 1.
- Memory reads at most 50 entries (the gateway's `memory_search` cap), shown 10 per page; the Kettu memory backend has the same cap, so entries past 50 are not listed. Plugin responses cap at 256 KiB; the Kettu memory backend halves the `memory_search` limit when memories are long (50→25→…→1), so a page may hold fewer entries, and a single memory over 256 KiB cannot be read.
- The Kettu memory backend has no Magpie API to read one memory by id: `read_memory` re-checks the layer's first 50 entries first (external edits, archives and removals show at once), then retries with the cached entry's first line and the layer tag; before creating, the plugin checks whether the same text already exists in another layer (cross-layer duplicates return `duplicate`, because Magpie merges by text within Everywhere); clearing Kettu's description does not clear an existing Magpie `why`; memories written by Kettu are kind `fact`; lists without a query are newest-updated-first (pinned memories are not forced ahead), keyword searches keep Magpie's relevance order; deleting an archived memory again returns `deleted: false`; a text read directly from Magpie whose last line ends in a literal ` (why: …)` cannot be told apart from why (Magpie's line format has no escaping; entries written by Kettu are unaffected).
- MCP details show only the tool list and today's call count, not Magpie's MCP address, transport or sign-in state.
- The `session.beforeSend` hook has a 500 ms Kettu deadline; the plugin gives `get_skill` 300 ms. When the gateway is unavailable or the skill is unknown, the attachment explains the failure and the message is sent anyway. Kettu attaches at most 5 items per message, 16 KB each and 32 KB total; the plugin recognises up to 5 names joined together.
- Find is a fixed first row (not a footer action); the footer holds six module buttons, a Clear find button while a find is active, and Next/Previous last while there is more than one page (a Skill source list puts Back first, then Clear find and the pager).
- Phones are handled from Kettu's mobile source and have not been checked on a device: the iOS panel draws only the first two list actions, so only the quotas and usage module buttons show there; the Android plugin page draws no list actions and does not follow a row's `open`, so its card cannot switch modules; a secondary view opened without its parameters shows one line saying where to open it; the Android panel adds its own filter box when a list has more than 8 rows. Returning from a find row, detail or form goes back to the view it came from and keeps the find keyword (a Skill opened from a source returns to that source).
- Panel refresh is controlled by Kettu: the plugin view API has no timed auto-refresh; data is re-read on the refresh button, on switching modules, or after plugin settings change.
- Kettu Tier 2 plugins cannot register MCP servers at runtime. To use Magpie's MCP tools directly in Kettu, add a Streamable HTTP server manually in Kettu's MCP library: URL `http://<gateway-origin>/mcp/magpie/hub`, header `Authorization: Bearer <gateway key>`.

<a id="kettu-memory-backend"></a>

## Kettu memory backend

The plugin declares a Kettu `memoryBackend` (id `magpie`); in **Settings → Memory** you can select **Magpie Memory** as the provider for the global, project and bot layers. Kettu's memory tools, session-start context and memory page then read and write Magpie shared memory, so Kettu's agents and Magpie's agents share one memory.

Magpie's scope is not used (only "Everywhere" exists on Docker). Memories newly created through Kettu's memory backend always carry the ordinary source tag `kettu`; project / Bot layers add a reserved tag as well:

| Kettu layer | Memory in Magpie |
| --- | --- |
| global | carries `kettu`, with no reserved `kettu-project-*` / `kettu-bot-*` tag (other ordinary user tags are fine) |
| project (key k) | carries `kettu` and `kettu-project-<k>`; `<k>` is Kettu's project key normalized (lower case, non `[a-z0-9._-]` to `-`, at most 40 chars, truncated with a short hash). One memory may carry several project tags and appear in several projects |
| bot (id) | carries `kettu` and `kettu-bot-<id>` |

Field mapping: Magpie `text` is the Kettu entry body; `title` is the first line of the text (up to 80 chars); `description` is `why` (falling back to "kind · #tags"); `createdAt` / `updatedAt` come from the memory's update time. Creating a memory from Kettu writes the body to `text`, `description` to `why`, `kind` is `fact`, scope is Everywhere, and automatically adds the `kettu` source tag plus the project / Bot reserved tag when applicable; updates change only text and why, add the `kettu` source tag if missing and keep other tags and kind; delete calls `memory_forget` (archive). Memories created directly with Magpie Memory tools do not pass through this plugin and are not automatically tagged. The panel's own memory view stays read-only.

Details: every layer saves in Magpie's Everywhere scope, and Magpie merges by text (case, spacing and trailing full stop ignored) within one scope, so creation searches first (and, when search finds nothing, lists the layer and all memories to compare, so punctuation- or emoji-only text is covered too): when the same text already lives in another layer the plugin returns `duplicate` instead of adding a tag to the old memory; duplicates in the same layer are merged by Magpie. `read_memory`, update and delete always look again in the current layer first (falling back to a tagged search of the cached entry's first line when the id sits past 50), so edits, archives and removals in Magpie show at once, and archived memories can no longer be edited or deleted again; session-start context takes at most 20 entries newest-updated-first within its byte budget, with `total` telling Kettu how many more exist; lists without a query are newest-updated-first too, while keyword searches keep Magpie's relevance order.

<a id="development--testing"></a>

## Development & testing

```sh
npm test
npm run typecheck
npm run validate
```

- `npm test`: local mock contract and view tests (`plugins/magpie-gateway/test/`, 99 cases) with no network access.
- `npm run typecheck`: TypeScript checking of the plugin entry and sources through JSDoc.
- `npm run validate`: scans `plugins/magpie-gateway` and checks the manifest, permissions, file paths, sizes, suspected secrets and icon format.

`plugins/magpie-gateway/sh.kettu/main.js` is the entry Kettu's sandbox actually runs; `plugins/magpie-gateway/src/` is a Node development adapter and is not loaded by the sandbox. The real-gateway scripts under `scripts/` (`e2e-magpie-gateway.js`, `simulate-kettu-views.js`) are read-only and need a local `config/magpie-gateway.local.json` (gateway origin and key, ignored by `.gitignore` and never published). See [`docs/views-and-models.md`](./docs/views-and-models.md) for design notes.

## Icon & license

The icon combines the fox from Kettu's website (`https://www.kettu.sh/brand/fox.svg`) with the magpie from Magpie's website (`https://usemagpie.ai/img/magpie.svg`); the vector source is `plugins/magpie-gateway/assets/icon.svg`. Both marks belong to their respective projects; this plugin is not an official product of either.

[MIT License](./LICENSE) © 2026 FJCPC-EDU
