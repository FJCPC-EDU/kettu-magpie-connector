<div align="center">

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg">
    <img src="./assets/lockup-light.svg" width="440" alt="Magpie">
  </picture>
</p>

<h3>Your LAN Magpie gateway, living in Kettu's side panel.</h3>

<p>
  A Kettu plugin: see <b>quotas</b>, <b>models</b>, <b>Skill</b>, <b>MCP</b>, <b>memory</b> and <b>today's usage</b> from your <b>Magpie</b> gateway in the session side panel, inject gateway models as a Kettu model provider, map Library Skills and MCP servers to `/commands`, and give your agents nine tools — without leaving Kettu or handing your key to anyone.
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
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/release-0.22.12-fa5615?style=flat-square&labelColor=27272a" alt="release 0.22.12"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/FJCPC-EDU/kettu-magpie-connector?style=flat-square&labelColor=27272a&color=52525b" alt="License"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/plugin-Kettu%20Tier%203%20native-52525b?style=flat-square&labelColor=27272a" alt="Kettu Tier 3 native plugin"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/permissions-tools%20%C2%B7%20network.custom%20%C2%B7%20network%3Aopen.er--api.com%20%C2%B7%20prompt.attach%20%C2%B7%20sessions.content%20%C2%B7%20providers.read%20%C2%B7%20providers.register%20%C2%B7%20background%20%C2%B7%20extensions.register-52525b?style=flat-square&labelColor=27272a" alt="permissions: tools, network.custom, network:open.er-api.com, prompt.attach, sessions.content, providers.read, providers.register, background, extensions.register"></a>
  <a href="https://usemagpie.ai"><img src="https://img.shields.io/badge/gateway-Magpie-fa5615?style=flat-square&labelColor=27272a" alt="Magpie gateway"></a>
</p>

</div>

<p align="center">
  <img src="./assets/screenshots/quotas.png" width="300" alt="The quota panel of Magpie: provider icons, four-tier bar colours, remaining/used and reset countdowns">
  &nbsp;
  <img src="./assets/screenshots/quotas-used.png" width="300" alt="Quota panel in used mode: the less remaining, the closer the bar colour is to red">
</p>

<p align="center">
  <sub>Quotas: provider icons plus a green / yellow / orange / red four-tier bar (more used is closer to red, in both remaining and used modes); 5h and 7d each get their own line and share one provider colour.</sub>
</p>

<a id="install"></a>

## Install

Before a folder install or tests, run `npm run build:native -- --all` from the repository root with Go 1.21+ and Node.js. Git contains source, not a Windows x64 executable. `npm run build:native -- --all --check` builds in a temporary directory and fails if the target is missing or differs, without replacing it.

1. Search for **Magpie** in Kettu's Marketplace and install it; or choose to install from a folder under **Marketplace → Installed** and point it at `plugins/magpie-gateway` in this repository.
2. Open the plugin's settings, fill in the **gateway origin** and **gateway API key**, and save.
3. Open any session and open the **Magpie** panel from the **Plugins** group in the session side bar; or click the **Magpie** page in the left sidebar to open the same panel in the main area.

| Setting | What it means |
| --- | --- |
| **Magpie gateway origin** | The gateway's full URL, for example `http://192.168.1.10:3425` (scheme and port included, no trailing path). The plugin only talks to this one origin and rejects redirects. |
| **Magpie gateway API key** | A gateway key created in Magpie, stored in Kettu's system keychain. |

Key permissions: reading **Skill** and **MCP** needs the key's write-library permission; reading **memory** needs memory-on-any-computer. Quotas, models and usage work with a regular gateway key.

Model injection: in the panel's Models module, Fetch models reads the gateway catalogue and Inject now registers Magpie as a Kettu model provider (protocol: anthropic, chat, responses or gemini; registering the same id again updates models and keeps your ticks in Kettu). Auto inject registers again in the background every N minutes (1–1440). Afterwards turn it on for each agent in Settings › Model providers. When you refresh Kettu's Models page, Kettu itself merges new models from the gateway's `/v1/models`. This needs `providers.register` (high risk) and `background`.

<a id="features"></a>

## Features

**Model discovery for agents**: `list_models` accepts space-separated search terms (for example, `OpenAI tools`), a `minContext` token minimum and `limit` / `offset` pagination. Searches return `total` and `nextOffset`; calling it without options keeps the complete legacy catalogue. See the [model discovery guide](docs/model-discovery.md).

**Quota display**: In the custom **Accounts** tab, choose **Kettu usage and ring → Group by provider / Show all accounts**. This saved choice controls Kettu Usage, the plan popover and sidebar ring. Both custom Quotas and Accounts always show provider totals with collapsible account details, collapsed on entry and refresh. Compatible absolute amounts combine across reset dates and show the earliest future reset. Percent-only subscriptions retain account windows without invented credit/token capacities.

**Native plan limits** appear under **Usage → Plan limits** and in the bottom-left plan popover once the gateway is configured. Each account can show 5-hour and 7-day windows, total, base and extra credits, per-model token limits and wallet balances. The plugin caches the gateway’s saved readings for 60 seconds.

Turn on **Include in ring** in the Magpie section. Kettu 0.2.4 includes external sources automatically when there are no native plan cards. The ring needs a usable limit from the current model’s upstream provider. If only a balance is available or the reading failed, Kettu may hide the ring and its popover. Check **Accounts** in Magpie for details. A same-named model from another provider cannot supply the missing limit. Pinning a provider affects the composer and Dynamic Island only.

In Quotas, Usage and Models, separate search terms with spaces to match all of them. For example, try `OpenAI tools` in Models to combine a provider and a capability. Each tab keeps its own search locally while the panel is open.

| Module | What you see |
| --- | --- |
| **Quotas** | Per-provider totals or balances with a brand icon for each provider (a generic provider icon when the panel has no brand mark), remaining/used percent and reset countdowns; bars use a four-tier ramp of green, yellow, orange and red by remaining usability — more used is closer to red, and remaining and used modes share the same mapping. Multi-window subscriptions such as ChatGPT keep separate 5h and 7d windows. Only the gateway's kept reading is read; providers are never asked to refresh. |
| **Models** | The gateway's current model catalogue; the tags are provider (with an icon), context and max output, and the small text below is the group/model id with the full capabilities (top reasoning level, tools, image, audio, video, PDF). |
| **Skill** | Skills from Magpie's Library grouped by source: sources come first with their Skill counts (10 sources per page); the first row is **Find Skill**, which opens a form with a text input to find all sources or one source by name, description or source; open a source to list its Skills (10 per page) and read `SKILL.md`. |
| **MCP** | View each server’s tools and today’s call count. Find matches all space-separated keywords in a single **tool name**, ignoring case. The native list shows ten servers per page. |
| **Memory** | The gateway's active memories with the short reason as the title, the detailed text as the small line below, and badges after the title for the Chinese kind (for example 事实), layer (global / project <name> / Bot <name>, with the concrete names Kettu reports for projects and Bots, falling back to the reserved tag when a name is not known yet) and Magpie tags (reserved tags hidden), without Magpie's scope; 10 per page with previous/next paging and a **Find Memory** row at the top. The plugin also works as Kettu's memory backend (see below). |
| **Usage** | Today's calls, cost, credits and tokens, listed per model; the summary row and model rows show everything as tags (money, credits, calls and tokens, input/output/cache with the cache hit share), with provider tags carrying an icon; click the summary row on the usage page to switch costs between USD and CNY at the exchange rate. The summary row stays on top and model rows page 10 at a time. |
| **Interface** | The session side panel and the Magpie page in the left sidebar are the plugin's own HTML panel (a `custom` view); the plugin page (Settings › Status) is a native Kettu detail view like Kettu Gateway: connection state, gateway address, quota / model / Skill / MCP / memory counts, model injection and plugin version; the card carries no buttons of its own (Kettu shows the plugin actions below it), with a fix hint when unconfigured or unreachable. The HTML panel's header switches the seven modules (quotas, accounts, usage, models, Skill, MCP, memory); quota percentages are bars only (no table view and no expand/collapse button), with remaining/used, filtering, needs-attention only and auto refresh; provider cards start with account details collapsed while the provider's total bars stay visible below its header, and expanding shows each account's bars under its own name; bars show no Plenty/High/Tight status words, leaving only read failures as exceptions. |

The header's seven tabs switch modules (quotas, accounts, usage, models, Skill, MCP, memory) with the current one highlighted; every module has its own filter box, and the Skill, MCP and memory keywords are matched by the plugin against names, tool names, text, reason, kind or tags. A client that does not declare support for custom pages shows the native list `dashboard-list`: seven module buttons in the footer, 10 rows per page except quotas, and the find row fixed as the first row.

### The plugin's own HTML panel and composer status line

The session side panel's `dashboard` and the Magpie page in the left sidebar are the same `custom` HTML panel (sources in `sh.kettu/ui/`), opened from the Plugins group of the session side panel and the **Magpie** page in the left sidebar (the `sidebar.page` slot, id `magpie`, alongside Overview, Artifacts, Routines, Marketplace and Usage; it can be hidden in Kettu's appearance settings). The plugin page's `status` (Settings › Status) is a native Kettu detail view; see “Native status page” below. It runs in Kettu's closed frame: no network and no Kettu calls, only `kettu.postMessage` / `kettu.onMessage` with the plugin's script, so the gateway key never leaves the script. In the quota module a provider card starts with only its title and total summary bars (account details stay collapsed until its title is clicked; filtering expands matching accounts); the page header has only Refresh, with no expand/collapse button; the quota page has only bars, with no table view toggle. You can pin **one provider** under the composer: options are Auto (needs attention most), Do not show, and each provider; the choice is kept in the plugin's own storage and previewed in the panel. The composer row uses one Kettu native `statusbar.item` slot (`quota-status`, with the icon coming from the slot's Magpie monochrome magpie mark `sh.kettu/icon.svg`): it is a single tiny progress bar, and a two-window provider such as ChatGPT merges both windows into the value (`ChatGPT` + `5h 剩余 31% · 7d 剩余 85%` in Chinese; the compact `5h 31% · 7d 85%` in English, `used` in used mode; a single window omits the window label, and a total-credits line reads `Credits left 70.81%` / `总积分 剩余 70.81%`; both languages stay within 24 characters); the line text shows only the short provider name (about 9 CJK or 18 Latin characters within Kettu's 130px slot, cut with `…`); the progress and tone follow the most used window; hovering shows a tooltip only when a window has a reset time (`刷新 HH:MM · 5h 距 3h 20m · 7d 距 4d 4h`; English `Refreshed HH:MM · 5h in 3h 20m · 7d in 4d 4h`; only windows with a reset time are listed, `已到点` / `due` once passed), and with no reset time (total credits, wallet, error or empty data) the plugin adds no tooltip content and Kettu's default tooltip stays; a wallet balance shows its figure with no progress bar. Drawing the panel needs Kettu 0.1.98 or later; a client without custom page support shows the native list `dashboard-list`. The page paints no background of its own and ships no light / dark palette: surfaces, borders, text, accent and the four state colours read the theme variables Kettu sets on the page root and follow the theme live; `html` and `body` fill the window, so a taller window keeps one background colour while the content column stays centred within 1120px.

### Using Magpie skills through the gateway

Any message containing `Magpie` (any case) makes the plugin look for skills through its `session.beforeSend` hook: write `用 Magpie 的技能 ponytail 来实现…`, `用 Magpie 的 ponytail` (技能 is optional), or `使用 Magpie 技能 magpie-sessions`; a standalone English word equal to a current Magpie Library skill name also counts. A matching skill is loaded with `get_skill` through the gateway MCP routing and its `SKILL.md` attached to the message; no skill folder is downloaded or saved locally. Join several names with 和 / 与 / 、 / commas (up to 5); a Magpie mention with no skill name attaches nothing.

<p align="center">
  <img src="./assets/screenshots/usage.png" width="300" alt="Usage module: today's calls, cost, credits and tokens, per model, with provider icons">
  &nbsp;
  <img src="./assets/screenshots/models.png" width="300" alt="Models module: model names, provider icon and name, context windows, max output and capability tags">
</p>

<p align="center">
  <img src="./assets/screenshots/library.png" width="300" alt="Skill module: Skills grouped by source">
  &nbsp;
  <img src="./assets/screenshots/mcp.png" width="300" alt="MCP module: MCP servers, tool counts and today's call counts">
</p>

<p align="center">
  <img src="./assets/screenshots/memory.png" width="300" alt="Memory module: recently updated active memories">
  &nbsp;
  <img src="./assets/screenshots/dark.png" width="300" alt="The quota panel in dark theme">
</p>

### Native status page (Settings › Status)

The plugin page's **Status** is a native Kettu `detail` view (no longer the HTML panel): title `Magpie`, icon `info`; its subtitle and badges show Connected / Not configured / Connection failed (success / warning / danger tones) and the model injection state (Injected N models / Injection failed). The card's fields are Status, Gateway address (mono), Quota readings (N providers · N accounts), Models, Skill (sources and count), MCP servers, Memories (latest count), Model injection (Injected N models · protocol, with the auto interval when set) and Plugin version; when unconfigured or unreachable a Hint field says which setting to fill or check. The status card carries no buttons; Kettu shows the plugin actions **Open Magpie Panel** (opens the sidebar `dashboard`) and **Refresh Magpie Status** (drops the caches and reads again) below the card. The view data uses only cached read-only reads (`/v1/models`, quotas, Library and memory); each read is capped at 5 seconds inside an 8-second budget and falls back to the last counts on timeout, never forcing a gateway refresh; `refreshSeconds` is 60. The sidebar and session side panel keep using the HTML panel described here.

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

| **Commands** | Library Skills map to same-named `/commands` (for example `/ponytail`) and MCP servers to `/mcp-<server>`. A command only tells the agent to call `magpie_gateway__read_skill`, `magpie_gateway__list_mcp_tools`, `magpie_gateway__call_mcp` and other plugin tools through the gateway; nothing is installed on this computer, and the commands leave with the plugin. |

- The plugin declares `tools`, `network.custom`, `network:open.er-api.com`, `prompt.attach`, `sessions.summary`, `sessions.content`, `providers.read`, `providers.register`, `background` and `extensions.register`: gateway requests only go to the exact gateway origin you enter (redirects are rejected and text bodies are capped at 256 KiB); only when CNY display is chosen does it fetch the USD→CNY rate from `open.er-api.com` without any key, falling back to 7.2. `prompt.attach`, `sessions.summary` and `sessions.content` are used only by the `session.beforeSend` hook: to find Magpie and skill names and attach the matching `SKILL.md`, and to add a short Magpie project-tag hint on a project session's first message (and again on memory-related messages after a while) telling the agent which tag its project memories should carry. Message text is never stored or sent elsewhere, and only matching skill names go to the configured gateway. `providers.read` and `providers.register` only register gateway models as a local Kettu model provider (the key still comes from the plugin's secret setting); `background` runs auto injection; `extensions.register` only registers `/commands` with Kettu and installs no local MCP server or Skill.
- The gateway key is sent only in the `Authorization` header of requests to that gateway and never appears in views, logs or tool results; `list_quotas` carries no account names.
- Every panel view is read-only; `invoke_model` and `call_mcp` may spend quota or call external services. The plugin never changes gateway settings. Once Magpie Memory is chosen as Kettu's memory backend, Kettu's own memory tools (`remember`, `update_memory`, `forget_memory`, ...) read and write Magpie shared memory through the plugin.
- The plugin runs in Kettu's QuickJS sandbox (Tier 2) and ships a small Tier 3 native companion (Go, source in `native/magpie-companion/`, MIT; binary in `sh.kettu/bin/`, started on demand with `native.start`). The companion holds no account key, runs no shell, installs nothing. The status view can show the LAN address and gateway health without sending an account key. No timers; it exits with the script. Without it (or on failure) the plugin falls back to the sandbox logic unchanged.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_models` | List the gateway's current model catalogue |
| `list_quotas` | List provider quotas read-only, without account names |
| `get_usage` | Today's calls, cost, credits and token statistics |
| `list_resources` | List Library Skills, instruction sets and MCP servers read-only |
| `read_skill` | Read a Skill's `SKILL.md` |
| `query_memory` | Search Magpie shared memory |
| `invoke_model` | Run one model call through the gateway (spends quota) |
| `call_mcp` | Call one tool of a gateway MCP server through the MCP hub (may call external services) |
| `list_mcp_tools` | List tools by server. Optional query matches all words in tool names. Pass limit (1–100) and reuse nextOffset as offset until null. |

In Kettu the tools are exposed through its own MCP service as `magpie_gateway__<tool>`, ready for agents to call.

## Views

| View | Kind | Where | Content |
| --- | --- | --- | --- |
| `dashboard` | custom | Session side panel / left sidebar Magpie page | The plugin's own HTML panel (`pane: true`, referenced by the `sidebar.page` slot, `sh.kettu/ui/panel.html`): one header switches the seven modules, quota percentages are bars only (provider cards start with account details collapsed and total bars visible), and it carries the pinned-provider selector and composer status preview |
| `status` | detail | Plugin page (Settings › Status) | Native Kettu status view (`page: true`, icon `info`): connection state, gateway address, quota / model / Skill / MCP / memory counts, model injection and plugin version; no buttons inside the card, the top-level actions sit below it |
| `quota` | list | Secondary | Per-account totals / balances and windows under a provider |
| `skill-search` | form | Secondary | Text input and submit to find Skills across all sources or one source |
| `mcp-search` | form | Secondary | Enter an MCP tool name to find servers containing that tool |
| `memory-search` | form | Secondary | Text input and submit to find memories |
| `skill-group` | list | Secondary | Skills of one source, 10 per page with previous/next paging |
| `skill` | detail | Secondary | A Skill's `SKILL.md`, read-only |
| `resource-detail` | detail | Secondary | An MCP server's description, today's calls and tool list |
| `memory-detail` | detail | Secondary | One memory's full text and metadata |
| `dashboard-list` | list | Fallback / secondary | The native list shown where the HTML panel cannot be drawn: seven modules switched from the footer; a provider opens `quota` for its account totals |

## Known limitations

- Windows x64 only. Folder installs use a local build; the Marketplace package references an attested GitHub Release asset by URL, SHA-256 and byte size. Other platforms use the sandbox. See the [release procedure](docs/release.md).
- Kettu Tier 2 list rows allow at most 4 native badges of 40 characters each, no custom images and no native progress bar; the native fallback list only uses Kettu's text and native rounded badges (the HTML panel is the plugin's own page and is not bound by this).
- The HTML panel is a `custom` view from Kettu 0.1.98, opened from the Plugins group of the session side panel and the Magpie page in the left sidebar (the `sidebar.page` slot fills the main area with the same panel and can be hidden in Kettu's appearance settings); the plugin page's Status is a native `detail` view; Kettu has no plugin field to auto-open the side panel. The composer row uses one native `statusbar.item` entry `quota-status` (no item `icon`, so the slot's Magpie monochrome magpie mark `sh.kettu/icon.svg` is used): ChatGPT's 5h and 7d merge into one line whose progress and tone follow the most used window; the entry is polled at the 15-second minimum, and changing the pin or mode pushes an update at once; Do not show hides it; an unconfigured gateway hides it automatically.
- In the native fallback list `dashboard-list` every module except quotas shows 10 rows per page; the HTML panel does not paginate and lists every row the gateway returns.
- Memory reads at most 50 entries (the gateway's `memory_search` cap), shown 10 per page; the Kettu memory backend has the same cap, so entries past 50 are not listed. Memory responses have a 256 KiB limit. The Kettu memory backend halves the `memory_search` limit when memories are long (50→25→…→1), so a page may hold fewer entries, and a single memory over 256 KiB cannot be read.
- Project memory tags: through Kettu's memory backend, project-layer writes automatically get `kettu` and `kettu-project-<projectKey>` tags, while global-layer writes get only `kettu`. Agents that write directly with Magpie's `memory_save` tool outside Kettu bypass the plugin and therefore carry no project tag by default; the plugin attaches a hint on a project session's first message (and again on memory-related messages after 30 minutes) naming that session's project tag and telling the agent to pass it when calling Magpie `memory_save`. Existing global memories are not rewritten automatically; when the panel shows a project tag without a known project name, portable keys such as `kettu-project-p-<hash>` show the key instead of only `p`.
- The Kettu memory backend has no Magpie API to read one memory by id: `read_memory` re-checks the layer's first 50 entries first (external edits, archives and removals show at once), then retries with the cached entry's first line and the layer tag; before creating, the plugin checks whether the same text already exists in another layer (cross-layer duplicates return `duplicate`, because Magpie merges by text within Everywhere); clearing Kettu's description does not clear an existing Magpie `why`; memories written by Kettu are kind `fact`; lists without a query are newest-updated-first (pinned memories are not forced ahead), keyword searches keep Magpie's relevance order; deleting an archived memory again returns `deleted: false`; a text read directly from Magpie whose last line ends in a literal ` (why: …)` cannot be told apart from why (Magpie's line format has no escaping; entries written by Kettu are unaffected).
- MCP details show only the tool list and today's call count, not Magpie's MCP address, transport or sign-in state.
- The `session.beforeSend` hook has a 500 ms Kettu deadline; the plugin gives `get_skill` 300 ms. When the gateway is unavailable or the skill is unknown, the attachment explains the failure and the message is sent anyway. Kettu attaches at most 5 items per message, 16000 characters each and 32000 total including the project reminder; the plugin recognises up to 5 names joined together.
- Find is a fixed first row (not a footer action); the footer holds seven module buttons, a Clear find button while a find is active, and Next/Previous last while there is more than one page (a Skill source list puts Back first, then Clear find and the pager).
- Phones are handled from Kettu's mobile source and have not been checked on a device; whether the HTML panel is drawn on a phone depends on that client declaring support for custom pages, which is not confirmed, and a client without it shows the native fallback list `dashboard-list`.
- Panel refresh is controlled by Kettu: the refresh button re-reads the gateway, and with Auto refresh on the HTML panel asks for a new reading once a minute.
- Kettu sends plugins no event for a manual refresh on its Models page: Kettu's own refresh merges new models from the gateway's `/v1/models`; the plugin updates the provider configuration (context window, max output and other metadata) only through Inject now or scheduled auto injection. Refreshing the panel is read-only. Auto injection needs the plugin kept loaded (the manifest declares `background.start`). The system-level Dynamic Island and tray panel exist only on macOS in Kettu; the plugin declares an `island.item` slot (id `quota-island`, icon: the Magpie monochrome magpie mark `sh.kettu/icon.svg`) that shows the same compact quota in Kettu's Dynamic Island on macOS and is not shown on Windows; the composer's native `statusbar.item` line shows it on every platform.
- The command mapping syncs Library skills and MCP servers on first load, panel open and Skill/MCP refreshes; duplicate skill names keep the first, invalid names are skipped, and MCP servers become `mcp-<server>`. Commands only guide agents to the plugin's gateway tools and install no local Skill or MCP server; to attach Magpie's MCP directly in Kettu, add a Streamable HTTP server manually in Kettu's MCP library: URL `http://<gateway-origin>/mcp/magpie/hub`, header `Authorization: Bearer <gateway key>`.

<a id="kettu-memory-backend"></a>

## Kettu memory backend

The plugin declares a Kettu `memoryBackend` (id `magpie`); in **Settings → Memory** you can select **Magpie Memory** as the provider for the global, project and bot layers. Kettu's memory tools, session-start context and memory page then read and write Magpie shared memory, so Kettu's agents and Magpie's agents share one memory.

Magpie's scope is not used (only "Everywhere" exists on Docker). Memories newly created through Kettu's memory backend always carry the ordinary source tag `kettu`; project / Bot layers add a reserved tag as well:

| Kettu layer | Memory in Magpie |
| --- | --- |
| global | carries `kettu`, with no reserved `kettu-project-*` / `kettu-bot-*` tag (other ordinary user tags are fine) |
| project (key k) | carries `kettu` and `kettu-project-<k>`; `<k>` is Kettu's project key normalized (lower case, non `[a-z0-9._-]` to `-`, at most 40 chars, truncated with a short hash). One memory may carry several project tags and appear in several projects |
| bot (id) | carries `kettu` and `kettu-bot-<id>` |

Field mapping: Magpie `text` is the Kettu entry body; `title` is the first line of the text (up to 80 chars); `description` is `why` (falling back to "kind · #tags"); `createdAt` / `updatedAt` come from the memory's update time. Creating a memory from Kettu writes the body to `text`, `description` to `why`, `kind` is `fact`, scope is Everywhere, and automatically adds the `kettu` source tag plus the project / Bot reserved tag when applicable; updates change only text and why, add the `kettu` source tag if missing and keep other tags and kind; delete calls `memory_forget` (archive). Memories created directly with Magpie Memory tools do not pass through this plugin and are not automatically tagged; on a project session's first message (and on memory-related messages after a while) the plugin hints the agent to pass that project's `kettu-project-<key>` tag when calling Magpie `memory_save`. The panel's own memory view stays read-only.

Details: every layer saves in Magpie's Everywhere scope, and Magpie merges by text (case, spacing and trailing full stop ignored) within one scope, so creation searches first (and, when search finds nothing, lists the layer and all memories to compare, so punctuation- or emoji-only text is covered too): when the same text already lives in another layer the plugin returns `duplicate` instead of adding a tag to the old memory; duplicates in the same layer are merged by Magpie. `read_memory`, update and delete always look again in the current layer first (falling back to a tagged search of the cached entry's first line when the id sits past 50), so edits, archives and removals in Magpie show at once, and archived memories can no longer be edited or deleted again; session-start context takes at most 20 entries newest-updated-first within its byte budget, with `total` telling Kettu how many more exist; lists without a query are newest-updated-first too, while keyword searches keep Magpie's relevance order.

<a id="development--testing"></a>

## Development & testing

```sh
npm ci
npm run build:native -- --all
npm test
npm run typecheck
npm run validate
```

- `npm test`: local mock contract, view, panel, injection and Tier 3 native tests (`plugins/magpie-gateway/test/`) with no live gateway; on Windows `test/native.test.js` runs the packaged exe for protocol/export checks.
- `npm run typecheck`: TypeScript checking of the plugin entry and sources through JSDoc.
- `npm run validate`: scans `plugins/magpie-gateway` and checks the manifest, permissions, native programs, file paths, sizes, suspected secrets and icon format.
- `npm run build:native` (`node scripts/build-native.mjs --all`): rebuilds `native/magpie-companion` into `plugins/magpie-gateway/sh.kettu/bin/`; Go unit tests: `cd native/magpie-companion && go test ./...`.
- Companion protocol: one JSON line each way. On start the program writes `{"type":"hello","program":"magpie-companion","version":"0.22.2",...}`; the script sends `{"id":"n1","type":"lan"|"probe"|"gatewayProbe"|"proxy"|"portIsFree"|"writeFile"|"readFile"|"copy",...}` and gets `{"type":"reply","id":"n1","ok":true,"data":{...}}` or `{"type":"reply","id":"n1","ok":false,"error":{"code":"...","message":"..."}}`. Unknown types get no reply; non-JSON lines go to stderr (plugin log). The script allow-lists request types, times out at 4 s, and after `native.exited` restarts at most twice with 1 s / 2 s backoff (`down`/`stopped` do not restart; the next user action retries).

`plugins/magpie-gateway/sh.kettu/main.js` is the entry Kettu's sandbox actually runs; `plugins/magpie-gateway/src/` is a Node development adapter and is not loaded by the sandbox. The real-gateway scripts under `scripts/` (`e2e-magpie-gateway.js`, `simulate-kettu-views.js`) are read-only and need a local `config/magpie-gateway.local.json` (gateway origin and key, ignored by `.gitignore` and never published). See [`docs/views-and-models.md`](./docs/views-and-models.md) for design notes.

## Icon & license

The icon is Magpie's official magpie mark (`https://usemagpie.ai/img/magpie.svg`) on an orange gradient rounded tile in the Kettu theme colours (following WorkBuddy's style: `#ff8a3d` → `#e2440a`); the vector source is `plugins/magpie-gateway/assets/icon.svg`, `assets/icon.png` is its 512×512 render, and the left sidebar, composer status line and macOS island slot use the monochrome `sh.kettu/icon.svg`. The magpie mark belongs to the Magpie project; this plugin is not an official Magpie product.

License: this plugin is released under the [MIT License](./LICENSE); the license bundled with the plugin package is [`plugins/magpie-gateway/LICENSE`](./plugins/magpie-gateway/LICENSE). References and acknowledgements are in [`plugins/magpie-gateway/THIRD_PARTY_NOTICES.md`](./plugins/magpie-gateway/THIRD_PARTY_NOTICES.md): [yetone/magpie](https://github.com/yetone/magpie) (MIT, Copyright (c) 2026 yetone; Magpie plugin API, gateway protocol and mark reference; the Magpie name and magpie mark are Magpie's official mark and the MIT license grants no trademark rights) and [prgrmrwy/dsh-magpie-connector](https://github.com/prgrmrwy/dsh-magpie-connector) (MIT, Copyright (c) 2026 prgrmrwy; connector and UI reference only), with no source code copied or ported from either; the Kettu plugin API is used through its public documentation (`@kettuai/plugin-api` is MIT; the Kettu host is AGPL-3.0 and this plugin bundles no host source).

[MIT License](./LICENSE) © 2026 FJCPC-EDU
