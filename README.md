<div align="center">

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg">
    <img src="./assets/lockup-light.svg" width="440" alt="Magpie">
  </picture>
</p>

<h3>把局域网里的 Magpie 网关，装进 Kettu 的会话侧栏。</h3>

<p>
  Kettu 插件：在会话右侧面板里查看 <b>Magpie</b> 网关的<b>额度</b>、<b>模型</b>、<b>Skill</b>、<b>MCP</b>、<b>记忆</b>和<b>今日用量</b>，可把网关模型自动注入为 Kettu 模型服务商、把 Library 的 Skill 与 MCP 映射为 `/命令`，并把 9 个工具交给智能体调用 —— 不离开 Kettu，也不把密钥交给别人。
</p>

<p>
  <a href="#安装"><b>安装</b></a> &nbsp;·&nbsp;
  <a href="#功能">功能</a> &nbsp;·&nbsp;
  <a href="#连接方式">连接方式</a> &nbsp;·&nbsp;
  <a href="#隐私与安全">隐私与安全</a> &nbsp;·&nbsp;
  <a href="#开发与测试">开发</a> &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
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
  <img src="./assets/screenshots/quotas.png" width="300" alt="Magpie 的额度面板：供应商图标、四档进度条颜色、剩余/已用与重置倒计时">
  &nbsp;
  <img src="./assets/screenshots/quotas-used.png" width="300" alt="额度面板的已用视图：剩余可用度越少，进度条越接近红色">
</p>

<p align="center">
  <sub>额度：供应商图标 + 绿 / 黄 / 橙 / 红四档进度条（已用越多越接近红色，剩余与已用同一套映射）；5h 与 7d 各一条并共用同一供应商颜色。</sub>
</p>

<a id="安装"></a>

## 安装

从本仓库安装或测试前，在仓库根目录用 Go 1.21+ 和 Node.js 执行 `npm run build:native -- --all`。Git 只保存源码，不保存 Windows x64 可执行文件。用 `npm run build:native -- --all --check` 可在临时目录重新构建并逐字节比对，缺失或不同会报错，绝不改写待检文件。

1. 在 Kettu 的「市场」里搜索 **Magpie** 并安装；或在「市场 → 已安装」里选择从文件夹安装，指向本仓库的 `plugins/magpie-gateway` 目录。
2. 打开该插件的设置，填写**网关地址**和**网关 API 密钥**，然后点击保存。
3. 打开任意会话，在会话侧栏的 **Plugins** 分组里打开 **Magpie** 面板；也可以点击左侧边栏的 **Magpie** 页，在主区域打开同一个面板。

| 设置 | 说明 |
| --- | --- |
| **Magpie 网关地址** | 网关的完整 URL，例如 `http://192.168.1.10:3425`（含协议和端口，结尾不带路径）。插件只会访问这一个地址，并拒绝重定向。 |
| **Magpie 网关 API 密钥** | 在 Magpie 里创建的网关密钥（Gateway key），保存在 Kettu 的系统钥匙串中。 |

密钥权限：读取 **Skill** 与 **MCP** 需要为网关密钥开启「可写资源库」权限；读取**记忆**需要开启「任何电脑可用记忆」权限。额度、模型与用量用普通网关密钥即可。

模型注入：在面板的「模型」模块里点「获取模型」读取网关目录，点「一键注入」把 Magpie 注册为 Kettu 的模型服务商（协议可选 anthropic / chat / responses / gemini，同一 id 重复注入会更新模型并保留你在 Kettu 里勾选的模型）；「自动注入」按分钟（1–1440）在后台定时重新注入。注入后到「设置 → 模型服务商」为智能体开启；Kettu 的模型页手动刷新时，Kettu 自己会从网关 `/v1/models` 合并新模型。需要 `providers.register`（高风险）与 `background` 权限。

<a id="功能"></a>

## 功能

**智能体查找模型**：`list_models` 支持组合关键词（如 `OpenAI 工具`）、`minContext` 最小上下文长度及 `limit` / `offset` 分页；返回 `total` 与 `nextOffset`，适合较大的模型目录。不传参数仍返回完整目录。[用法与边界](docs/model-discovery.md)。

**额度显示方式**：在自绘页面的“账号”栏目选择“Kettu用量与圆环 → 按供应商汇总 / 显示所有账号”，保存后控制 Kettu 原生用量页、套餐弹窗和左下角主圆环。自绘账号与额度页始终按供应商汇总，默认折叠，点击供应商展开账号。相同指标、单位、模型和窗口类型跨重置日期合计，显示最近有效未来重置时间。只有百分比的订阅保留账号窗口，不虚构积分或 Token 容量。

**Kettu 原生套餐限额**　配置网关后，在「用量 → 套餐限额」和左下角的套餐限额弹窗查看 Magpie。5 小时、7 天、总积分、基础积分、额外积分和各模型的 Token 限额按账户展示。钱包显示原币余额。插件只读网关保存的额度，缓存 60 秒。

在 Magpie 分组打开「计入主圆环」，也可以使用弹窗里的「主圆环」开关。没有原生订阅卡时，Kettu 0.2.4 会自动计入。当前模型所属的上游需要有可用限额。仅有余额或读取失败时，Kettu 可能隐藏圆环及弹窗入口，仍可在 Magpie「账号」查看详情。其他上游的同名模型不会代替当前模型。插件内固定供应商只影响输入框状态条和灵动岛。详见[显示条件和去重规则](docs/views-and-models.md#native-quotas)。

在额度、用量和模型面板中，用空格分隔多个查找词，结果需同时匹配所有词。例如在模型页输入 `OpenAI 工具`，按供应商和能力一起查找。三个栏目各自保留本次打开面板期间的查找词，只在本地匹配。

| 模块 | 能看到什么 |
| --- | --- |
| **额度** | 按供应商汇总总积分或余额（每个供应商显示品牌图标，没有内置图标的显示通用供应商图标），显示剩余 / 已用百分比和重置倒计时；进度条按剩余可用度分绿、黄、橙、红四档，已用越多越接近红色（剩余与已用使用同一套映射）。ChatGPT 等多窗口订阅保留 5h、7d 两个独立窗口。只读取网关保存的读数，不向供应商刷新。 |
| **模型** | 网关当前的模型目录；标签依次是供应商（带图标）、上下文、输出上限三个，下面的小字是分组/模型 id 和完整能力（推理最高档位、工具、图片、音频、视频、PDF 等）。 |
| **Skill** | 按来源（仓库）收纳 Magpie Library 里的 Skill：先列出每个来源及 Skill 数量（每页 10 个来源）；列表第一行是“查找 Skill”行，点它打开带文字输入框的表单，可按名称、介绍或来源查找全部或单个来源；点进来源后列出该来源的 Skill（每页 10 条），可阅读 `SKILL.md` 原文。 |
| **MCP** | 查看 MCP 服务、工具清单和今日调用次数。输入多个关键词时，所有词都要出现在同一个**工具名**中，忽略英文大小写。原生列表每页 10 个服务。 |
| **记忆** | 网关里的有效记忆，以“原因”作标题、详细正文作下方小字，标题后显示中文类型（如“事实”）、层（全局 / 项目 <具体名称> / Bot <具体名称>，项目与 Bot 均显示 Kettu 提供的具体名称，不知道名称时回退保留标签）与 Magpie 标签（隐藏保留标签），不显示 Magpie 的 scope；每页 10 条，可翻页；列表第一行的“查找记忆”行可按正文、原因、类型或标签查找。插件也可作为 Kettu 的记忆后端（见下文）。 |
| **用量** | 今天的调用次数、花费、积分与 Token 统计，按模型列出；汇总行和模型行都用标签显示（货币与金额、积分、调用次数与 Token、输入/输出/缓存及缓存命中率百分比），供应商标签带图标；点击用量页的汇总行可切换美元 / 人民币，按汇率换算花费。顶部汇总行固定，下面模型每页 10 条，可翻页。 |
| **界面** | 会话右侧面板与左侧边栏的 Magpie 页是插件自己的 HTML 面板（`custom` 视图）；插件页（设置 → 状态）是 Kettu 原生状态视图（`detail` 视图，类似 Kettu 网关）：显示连接状态、网关地址、额度 / 模型 / Skill / MCP / 记忆统计、模型注入与插件版本，卡片内不带按钮（操作按钮由 Kettu 显示在卡片下方），未配置或连接失败时给出修复提示。HTML 面板顶部标签切换额度、账号、用量、模型、Skill、MCP、记忆七个模块；额度只用条形图显示百分比（没有表格视图和展开/折叠按钮），可切换剩余 / 已用、查找、只看需关注与自动刷新；供应商卡片默认收起账号明细，下方仍显示该供应商的汇总条形；展开后账号的横条列在各自账号名下；条形图不显示“充足 / 偏高 / 紧张”等状态文字，只保留读取失败异常。 |
| **/命令** | 把 Magpie Library 的 Skill 映射为同名 `/命令`（如 `/ponytail`），MCP 服务映射为 `/mcp-<服务名>`；命令只提示智能体调用 `magpie_gateway__read_skill`、`magpie_gateway__list_mcp_tools`、`magpie_gateway__call_mcp` 等工具经网关读取或调用，不在本机安装 Skill 或 MCP，插件停用后命令随之移除。 |

面板顶部用七个标签切换模块（额度、账号、用量、模型、Skill、MCP、记忆），当前模块高亮；每个模块各有自己的查找框，Skill、MCP 与记忆的关键词由插件按名称、工具名、正文、原因、类型或标签查找。不声明支持自定义页面的端显示原生列表 `dashboard-list`：七个模块用底部按钮切换，除额度外每页 10 条，查找行固定在列表第一行。

### 插件自己的 HTML 面板与输入框状态条

会话右侧面板的 `dashboard` 与左侧边栏的 Magpie 页是同一个 `custom` HTML 面板（源文件在 `sh.kettu/ui/`），入口是会话右侧面板的插件分组，以及左侧边栏的 **Magpie** 页（`sidebar.page` 槽位，id `magpie`，与总览、产物、定时任务、市场、用量并列；可在 Kettu 外观设置里隐藏）。插件详情页（设置 → 状态）的 `status` 是 Kettu 原生详情视图，见下文「原生状态页」。页面在 Kettu 的封闭 frame 里运行，没有网络，也没有 Kettu 调用，只通过 `kettu.postMessage` / `kettu.onMessage` 与插件脚本交换数据，网关密钥不出脚本。额度页供应商卡片默认只显示标题和汇总条形图（账号明细收起，点击标题展开或收起；筛选时自动展开匹配的账号）；页面右上角只有刷新按钮，没有展开/折叠按钮；额度页只保留条形图，没有表格视图切换。额度页里可以选择把**某一个供应商**固定到输入框下方：选项有“自动（最需关注）”“不显示状态条”和各供应商，选择保存在插件自己的 storage 里，并在面板内预览状态条。输入框下方使用一个 Kettu 原生 `statusbar.item` 槽位（`quota-status`，图标由槽位清单提供，为 Magpie 的单色喜鹊标志 `sh.kettu/icon.svg`）：只占一条迷你进度条，ChatGPT 这类双窗口供应商把两个窗口合并在数值行（如 `ChatGPT` + `5h 剩余 31% · 7d 剩余 85%`，英文用更紧凑的 `5h 31% · 7d 85%`，已用时为 `已用` / `used`；单窗口不带窗口名，总积分行如 `总积分 剩余 70.81%` / `Credits left 70.81%`，中英文均不超过 24 字符）；行内文字只显示供应商短名（Kettu 的 130px 宽度内约 9 个汉字或 18 个英文字符，超出以 `…` 截断）；进度条与颜色取已用占比最高的那个窗口（同一供应商只有一个颜色）；鼠标移到额度条上时，只有窗口带重置时间才显示悬停提示（`刷新 HH:MM · 5h 距 3h 20m · 7d 距 4d 4h`，英文 `Refreshed HH:MM · 5h in 3h 20m · 7d in 4d 4h`；只有部分窗口有重置时间就只写有的，到点显示 `已到点` / `due`），没有重置时间（如总积分、钱包、错误或空数据）时不设置提示内容，由 Kettu 显示默认提示；钱包余额有数值、无进度条。面板需要 Kettu 0.1.98 及以上，不声明支持自定义页面的端显示原生列表 `dashboard-list`。面板不绘制整页背景，也不自带浅色 / 深色配色：表面、边框、文字、强调色与四档状态色都读取 Kettu 注入页面 root 的主题变量并随主题切换，`html`、`body` 撑满窗口，窗口拉高后整屏背景与 Kettu 主题一致，内容列仍最大 1120px 居中。

### 通过网关使用 Magpie 技能

只要消息里包含 `Magpie`（不区分大小写），插件就会通过 Kettu 的 `session.beforeSend` 钩子查找技能：可以写 `用 Magpie 的技能 ponytail 来实现…`、`用 Magpie 的 ponytail`（“技能”可省略）、`使用 Magpie 技能 magpie-sessions`；消息中单独出现的、与当前 Magpie Library 技能名相同的英文单词也会被当作技能名。命中的技能通过网关 MCP 路由的 `get_skill` 读取 `SKILL.md`，并附加到这条消息里，当前智能体直接按技能内容执行；技能文件夹不会被下载或保存到本机。多个技能可用“和 / 与 / 、 / 逗号”并列（最多 5 个）；只有 Magpie、没有技能名时不附加内容。

<p align="center">
  <img src="./assets/screenshots/usage.png" width="300" alt="用量模块：今日调用、金额、积分与 Token 汇总，按模型列出并带供应商图标">
  &nbsp;
  <img src="./assets/screenshots/models.png" width="300" alt="模型模块：模型名、供应商图标与名称、上下文长度、最大输出和能力标签">
</p>

<p align="center">
  <img src="./assets/screenshots/library.png" width="300" alt="Skill 模块：按来源收纳的 Skill 列表">
  &nbsp;
  <img src="./assets/screenshots/mcp.png" width="300" alt="MCP 模块：MCP 服务、工具数与今日调用次数">
</p>

<p align="center">
  <img src="./assets/screenshots/memory.png" width="300" alt="记忆模块：最近更新的有效记忆">
  &nbsp;
  <img src="./assets/screenshots/dark.png" width="300" alt="深色主题下的额度面板">
</p>

### 原生状态页（设置 → 状态）

插件详情页的「状态」是 Kettu 原生 `detail` 视图（不再是 HTML 面板）：标题 `Magpie`，图标 `info`；副标题与徽章显示已连接 / 未配置 / 连接失败（成功 / 警告 / 危险色）以及模型注入状态（已注入 N 个模型 / 注入失败）。卡片字段依次是运行状态、网关地址（等宽）、额度读数（N 个供应商 · N 个账号）、模型数、Skill（来源与数量）、MCP 服务数、记忆（最近读取条数）、模型注入（已注入 N 个模型 · 协议 xxx，可带自动注入间隔）与插件版本；未配置或连接失败时追加「修复提示」字段，说明要填写的设置或检查项。状态卡片内不带任何按钮；Kettu 在卡片下方显示插件顶层动作「打开 Magpie 面板」（跳转左侧栏 `dashboard`）与「刷新 Magpie 状态」（清除缓存后重读）。视图数据只使用带缓存的只读读取（`/v1/models`、额度、资源库与记忆），每次读取最长 5 秒、总预算 8 秒，超时回退到上一次统计，绝不强刷网关；`refreshSeconds` 为 60。左侧栏与会话侧栏仍使用下面的 HTML 面板。

<a id="连接方式"></a>

## 连接方式

<p align="center">
  <img src="./assets/architecture.svg" width="100%" alt="数据流：Kettu 会话侧栏 → Tier 2 沙箱脚本 + Tier 3 原生伴随程序（按需启动）→ Magpie 网关，只发出只读请求">
</p>

插件只向你在设置里填写的网关地址发出这些请求：

- 只读 `GET`：`/v1/models`、`/v1/magpie/quotas?kept=1`、`/v1/magpie/usage?period=today`、`/v1/magpie/admin/library/skills`、`/v1/magpie/admin/library/instructions`、`/v1/magpie/usage/requests`
- 只读 MCP JSON-RPC：`POST /mcp/magpie/hub`（`tools/list`、`tools/call get_skill`；触发技能时也会自动调用 `get_skill`）、`POST /mcp/magpie/memory`（`tools/call memory_search`、`memory_context`；Kettu 记忆后端读取时也会调用）
- 记忆写入：`POST /mcp/magpie/memory` 的 `memory_save`、`memory_forget`，只在你把 Magpie 记忆选为 Kettu 记忆后端并执行 Kettu 的记忆操作时发送；请求带 `X-Magpie-Mcp-Client: Kettu`，Magpie 里来源显示「来自 kettu」
- `POST /v1/chat/completions`：只在主动调用 `invoke_model` 工具时发送，会消耗额度

<a id="隐私与安全"></a>

## 隐私与安全

- 插件声明 `tools`、`network.custom`、`network:open.er-api.com`、`prompt.attach`、`sessions.summary`、`sessions.content`、`providers.read`、`providers.register`、`background` 与 `extensions.register` 权限：网关请求只会访问你在设置里填写的那个网关地址（不跟随重定向，正文响应限制为 256 KiB）；只有在面板选择人民币显示时，才会向 `open.er-api.com` 请求美元兑人民币汇率（不携带任何密钥），失败时使用 7.2 的默认汇率。`prompt.attach`、`sessions.summary` 与 `sessions.content` 只用于 `session.beforeSend` 钩子：查找消息里的 Magpie 与技能名并把匹配技能的 `SKILL.md` 附加到消息；在项目会话的首条消息（以及之后与记忆相关、间隔较久的消息）附加一条简短的 Magpie 项目标签提示，告诉智能体该项目记忆应带的标签。消息原文不会保存或发往别处，只有匹配到的技能名发给已配置的网关。`providers.read` / `providers.register` 只用于把网关模型注册为 Kettu 本地模型服务商（密钥仍来自插件设置）；`background` 用于按分钟自动注入；`extensions.register` 只用于向 Kettu 注册 `/命令`，不安装本地 MCP 服务器或 Skill。
- 网关密钥只放在发往该网关的 `Authorization` 请求头里，不会出现在界面、日志或工具返回值中；`list_quotas` 工具不包含账号名称。
- 面板视图只发只读请求；`invoke_model` 与 `call_mcp` 可能消耗额度或调用外部服务。插件不改网关设置。当你把 Magpie 记忆选为 Kettu 记忆后端后，Kettu 自己的记忆工具（`remember`、`update_memory`、`forget_memory` 等）会通过插件读写 Magpie 共享记忆。
- 插件在 Kettu 的 QuickJS 沙箱中运行（Tier 2），并附带一个 Tier 3 小型原生伴随程序（Go 编写，源码在 `native/magpie-companion/`，以 MIT 发布；程序在 `sh.kettu/bin/`，按需 `native.start` 启动）。原生程序不持有账号密钥，不调用 shell，不安装或启动其它程序。状态视图可显示局域网地址和不带密钥的网关探测结果。没有定时器，关闭插件/Kettu 时随脚本一起退出。缺少原生程序或启动失败时自动退回纯沙箱逻辑，现有功能不变。

## 工具

| 工具 | 作用 |
| --- | --- |
| `list_models` | 列出网关当前的模型目录 |
| `list_quotas` | 只读列出供应商额度（不含账号名称） |
| `get_usage` | 今日调用次数、花费、积分与 Token 统计 |
| `list_resources` | 只读列出资源库的 Skill、指令集与 MCP 服务 |
| `read_skill` | 读取一个 Skill 的 `SKILL.md` 原文 |
| `query_memory` | 搜索 Magpie 共享记忆 |
| `invoke_model` | 通过网关调用一次模型（会消耗额度） |
| `call_mcp` | 经网关 MCP Hub 调用某个 MCP 服务器的一个工具（会调用外部服务） |
| `list_mcp_tools` | 按服务列工具，支持多关键词和分页，详见[用法](./plugins/magpie-gateway/README.md#mcp-search) |

工具在 Kettu 中通过自带的 MCP 服务暴露为 `magpie_gateway__<工具名>`，智能体可以直接调用。

## 视图

| 视图 | 类型 | 位置 | 内容 |
| --- | --- | --- | --- |
| `dashboard` | custom | 会话右侧面板 / 左侧边栏 Magpie 页 | 插件自己的 HTML 面板（`pane: true`，`sidebar.page` 槽位引用，`sh.kettu/ui/panel.html`）：顶部切换七个模块，额度只用条形图显示百分比（供应商卡片默认收起账号明细、下方显示汇总），含固定供应商选择器与输入框状态条预览、模型注入控件 |
| `status` | detail | 插件页（设置 → 状态） | Kettu 原生状态视图（`page: true`，图标 `info`）：连接状态、网关地址、额度 / 模型 / Skill / MCP / 记忆统计、模型注入与插件版本；卡片内无按钮，顶层动作显示在卡片下方 |
| `quota` | list | 二级 | 供应商下每个账号的总积分 / 余额与窗口 |
| `skill-search` | form | 二级 | 输入关键词查找 Skill（文本输入框 + 查找提交），可查找全部来源或单个来源 |
| `mcp-search` | form | 二级 | 输入 MCP 工具名查找包含该工具的 MCP 服务（文本输入框 + 查找提交） |
| `memory-search` | form | 二级 | 输入关键词查找记忆（文本输入框 + 查找提交） |
| `skill-group` | list | 二级 | 某个来源下的 Skill 列表，每页 10 条，可翻页 |
| `skill` | detail | 二级 | `SKILL.md` 原文，只读显示 |
| `resource-detail` | detail | 二级 | MCP 的介绍、今日调用次数和工具清单 |
| `memory-detail` | detail | 二级 | 单条记忆的完整正文和元数据 |
| `dashboard-list` | list | 回退 / 二级 | HTML 面板不能绘制时的原生列表：七个模块用底部按钮切换，点供应商进入 `quota` 看账号总积分 |

## 已知限制

- 原生程序仅支持 Windows x64。文件夹安装使用本地构建的 `path`；市场包引用同仓库 GitHub Release 的原生程序，由 GitHub Actions 出具构建证明，固定下载地址、SHA-256 和字节数。其他平台自动回退到沙箱逻辑。见[发布与核验流程](docs/release.md)。
- Kettu Tier 2 列表每行最多 4 个原生标签、每个标签最多 40 个字符，不能显示自定义图片，也没有原生进度条字段；原生回退列表只使用 Kettu 支持的文字和原生圆角标签（HTML 面板是插件自己的页面，不受此限制）。
- HTML 面板是 Kettu 0.1.98 起的 `custom` 视图，入口是会话右侧面板的插件分组和左侧边栏的 Magpie 页（`sidebar.page` 槽位，点击在主区域显示同一个面板，可在 Kettu 外观设置里隐藏）；插件详情页的「状态」是 Kettu 原生 `detail` 视图；Kettu 没有让插件强制自动展开右侧面板的字段。输入框下方状态条是原生 `statusbar.item`（只有一个槽位 `quota-status`，条目不带 `icon` 覆盖，使用槽位清单里的 Magpie 单色喜鹊标志 `sh.kettu/icon.svg`）：ChatGPT 的 5h 与 7d 合并成一行，进度条与颜色取已用最多的窗口；刷新间隔最短 15 秒，切换固定供应商或显示方式时插件立即推送一次更新；状态条选择“不显示”时隐藏；未配置网关时自动隐藏。
- 原生回退列表 `dashboard-list` 里，除额度外模型、用量、Skill、MCP 与记忆每页显示 10 条；HTML 面板不分页，一次列出网关返回的全部行。
- 记忆最多读取 50 条（网关 `memory_search` 的上限），每页显示 10 条；Kettu 记忆后端同样受此限制，列表看不到第 50 条以后。记忆响应上限为 256 KiB。Kettu 记忆后端在记忆很长时会把 `memory_search` 的条数减半重试（50→25→…→1），单页条数可能变少，单条超过 256 KiB 时无法读取。
- 项目记忆标签：通过 Kettu 记忆后端写入项目层时，插件自动加 `kettu` 与 `kettu-project-<projectKey>` 标签；全局层只加 `kettu`。智能体若直接使用 Kettu 外的 Magpie `memory_save` 工具写作，不会经过插件，因而默认没有项目标签；插件会在项目会话的首条消息附加一条提示（之后仅在记忆相关消息且间隔 30 分钟以上再次提示），告诉智能体该会话的项目标签，要求它在调用 Magpie `memory_save` 时传入同一标签。已有的历史全局记忆不会自动改写；面板显示项目标签时，`kettu-project-p-<哈希>` 这类可移植键在不知道项目名时直接显示键名而不是只显示 `p`。
- Kettu 记忆后端没有按 id 读取单条的 Magpie 接口：`read_memory` 先在当前层前 50 条里重新查找（外部编辑、归档、删除立即生效），找不到再用缓存条目的首行做一次带标签的查询；写前会检查同一文本是否已在另一层（跨层重名返回 `duplicate`，因为 Magpie 在所有地方内按文本合并）；清空 Kettu 的 description 不会清除 Magpie 已有的 why；Kettu 写入的记忆 kind 为「事实」；无关键词时列表按更新时间从新到旧（不强制置顶在前），带关键词时按 Magpie 相关度顺序；归档后再次删除返回 `deleted: false`；直接来自 Magpie 的正文若最后一行以字面 ` (why: …)` 结尾，因 Magpie 行格式不转义而无法与 why 区分（Kettu 自己写入的条目不受影响）。
- MCP 详情只显示工具清单与今日调用次数，不显示 Magpie 管理端的 MCP 地址、传输方式或登录状态。
- 技能触发钩子 `session.beforeSend` 有 500 毫秒时限，插件对 `get_skill` 使用 300 毫秒超时；网关不可用或技能不存在时附件会说明加载失败，消息照常发送。Kettu 每条消息最多附加 5 项、每项 16000 字符、合计 32000 字符（含项目标签提示），插件最多识别 5 个并列技能。
- “查找”是各列表第一行的固定行（不在底部动作里）；底部依次是七个模块按钮、查找生效时的“清除查找”和多页时的“上一页 / 下一页”（Skill 来源列表把“返回 Skill”放在最前，再“清除查找”和翻页）。
- 手机端按 Kettu 手机端源码适配，没有在真机上目测；HTML 面板能否在手机端绘制取决于该端是否声明支持自定义页面，未确认前不作承诺，不支持的端显示原生回退列表 `dashboard-list`。
- 面板刷新由 Kettu 控制：点击右上角刷新会重新读取；HTML 面板的“自动刷新”开关打开后每分钟由页面自己请求一次新读数。
- Kettu 没有向插件通知「模型页手动刷新」的事件：Kettu 自己的模型页刷新会直接从网关 `/v1/models` 合并新模型；面板刷新只读，插件仅通过「一键注入」或后台按分钟自动注入更新服务商配置（上下文窗口、输出上限等元数据）。自动注入需要插件保持加载（清单声明 `background.start`）。Kettu 的系统级灵动岛与托盘面板仅 macOS 提供，本插件不显示面板内灵动岛；macOS 上通过 `island.item` 槽位（id `quota-island`，图标为 Magpie 的单色喜鹊标志 `sh.kettu/icon.svg`）在 Kettu 灵动岛显示同一条额度，Windows 不显示该槽位；输入框下方使用原生 `statusbar.item` 状态条显示固定供应商的额度。
- 命令映射会在首次加载、面板打开与 Skill/MCP 刷新时同步 Library 的技能和 MCP 服务；同名 Skill 取第一个，名称不合法的自动跳过并生成 `mcp-<服务名>`。命令只引导智能体调用插件的网关工具，不下载或安装本机 Skill/MCP 服务器；若要直接把 Magpie MCP 挂进 Kettu，请在 Kettu 的 MCP 库手动添加 Streamable HTTP 服务器：URL 填 `http://<网关地址>/mcp/magpie/hub`，请求头填 `Authorization: Bearer <网关密钥>`。

<a id="kettu-memory"></a>

## Kettu 记忆后端

插件声明了 Kettu 的 `memoryBackend`（id `magpie`），可以在「设置 → 记忆」里把 global / project / bot 任一层的记忆提供方选为 **Magpie 记忆**。选好后，Kettu 自带的记忆工具、会话启动记忆和 Kettu 记忆页都读写 Magpie 共享记忆，Kettu 的智能体和 Magpie 的智能体共用同一份记忆。

Magpie 的 scope 不使用（Docker 部署下只有「所有地方」）；通过 Kettu 记忆后端新建的记忆都带普通来源标签 `kettu`，项目 / Bot 层再用保留标签区分：

| Kettu 层 | Magpie 里的记忆 |
| --- | --- |
| global | 带普通标签 `kettu`，不带 `kettu-project-*` / `kettu-bot-*` 保留标签（其它普通用户标签也算全局） |
| project（项目 k） | 带普通标签 `kettu` 和保留标签 `kettu-project-<k>`；`<k>` 由 Kettu 的 projectKey 规范化（小写、非法字符转 `-`，最长 40 字，超长截断加短哈希）。一条记忆可以带多个项目标签，出现在多个项目里 |
| bot（Bot id） | 带普通标签 `kettu` 和保留标签 `kettu-bot-<id>` |

字段映射：Magpie 记忆的 `text` 是 Kettu 条目的正文；`title` 取正文第一行（最多 80 字）；`description` 取 `why`（为空时显示「类型 · #标签」）；`createdAt` / `updatedAt` 取记忆的更新时间。通过 Kettu 新增记忆时，正文写入 Magpie 的 `text`、`description` 写入 `why`、`kind` 固定为 `fact`、`scope` 为所有地方，并自动添加 `kettu` 来源标签；项目 / Bot 层另外附加对应保留标签。直接使用 Magpie Memory 工具创建的记录不经过此插件，因此不自动添加 `kettu` 或项目标签；插件在项目会话首条消息（以及之后间隔较久的记忆相关消息）会提示智能体在调用 Magpie `memory_save` 时传入该项目的 `kettu-project-<key>` 标签。更新只改正文与原因，并在旧记忆缺少 `kettu` 时补上来源标签（保留其它已有标签和类型）；删除调用 `memory_forget`（归档）。面板里的记忆视图仍只读。

几个细节：所有层都存 Magpie 的「所有地方」，而 Magpie 会按文本（忽略大小写、空白和末尾句号）在同一 scope 内合并，所以插件在新增前先搜索（搜索无结果时再列出当前层和全部记忆核对，纯标点/表情文本也能发现重复）：同一文本已在另一层时返回 `duplicate`，不会把标签加到旧记忆上；同层重复由 Magpie 合并。`read_memory`、更新和删除每次都会先在当前层重新查找（找不到时再用缓存条目的首行做带标签的查询），在 Magpie 里被编辑、归档或删除后会立即体现，归档的记忆不能再编辑或再次删除；会话启动记忆按更新时间从新到旧取最多 20 条并受字节预算限制，`total` 告诉 Kettu 还有多少条；无关键词时列表也按更新时间从新到旧，带关键词搜索时保持 Magpie 的相关度顺序。

<a id="开发与测试"></a>

## 开发与测试

```sh
npm ci
npm run build:native -- --all
npm test
npm run typecheck
npm run validate
```

- `npm test`：本地 mock 的契约、视图、面板、注入与 Tier 3 原生测试（`plugins/magpie-gateway/test/`），不访问真实网关；`test/native.test.js` 在 Windows 上会用随包 exe 做协议/导出实测。
- `npm run typecheck`：用 JSDoc 对插件入口和源码做 TypeScript 检查。
- `npm run validate`：扫描 `plugins/magpie-gateway` 目录，检查 manifest、权限、native 程序、文件路径、大小、疑似密钥和图标格式。
- `npm run build:native`（或 `node scripts/build-native.mjs --all`）：用 Go 重新构建 `native/magpie-companion` 并写入 `plugins/magpie-gateway/sh.kettu/bin/`；Go 单测：`cd native/magpie-companion && go test ./...`。
- 原生程序协议：脚本与程序各写一行 JSON。程序启动后写 `{"type":"hello","program":"magpie-companion","version":"0.22.2",...}`；脚本发送 `{"id":"n1","type":"lan"|"probe"|"gatewayProbe"|"proxy"|"portIsFree"|"writeFile"|"readFile"|"copy",...}`，程序回 `{"type":"reply","id":"n1","ok":true,"data":{...}}` 或 `{"type":"reply","id":"n1","ok":false,"error":{"code":"...","message":"..."}}`；未知类型不回包，非 JSON 行只写 stderr（进插件日志）。脚本只把 `lan`、`proxy`、`gatewayProbe`、`probe`、`portIsFree`、`writeFile`、`readFile`、`copy` 列入允许清单，`native.send` 带 4 秒超时，`native.exited` 后按 1 秒、2 秒有限退避最多重启 2 次（`down`/`stopped` 不重启，下次用户操作时重试）。

`plugins/magpie-gateway/sh.kettu/main.js` 是 Kettu 沙箱实际运行的入口；`plugins/magpie-gateway/src/` 是 Node 开发适配器，不会作为沙箱入口加载。`scripts/` 下的真实网关脚本（`e2e-magpie-gateway.js`、`simulate-kettu-views.js`）只读访问网关，需要本地 `config/magpie-gateway.local.json`（含网关地址与密钥，已被 `.gitignore` 排除，不随仓库发布）。更多设计说明见 [`docs/views-and-models.md`](./docs/views-and-models.md)。

## 图标与许可

图标为 Magpie 官方喜鹊标志（`https://usemagpie.ai/img/magpie.svg`），放在橙色渐变圆角主题底色上（仿照 WorkBuddy 的 Kettu 主题色风格：`#ff8a3d` → `#e2440a`）；矢量源文件为 `plugins/magpie-gateway/assets/icon.svg`，`assets/icon.png` 是 512×512 的渲染结果，侧边栏、输入框状态条与灵动岛槽位使用单色版 `sh.kettu/icon.svg`。喜鹊标志归 Magpie 项目所有，本插件不是 Magpie 的官方产品。

许可：本插件以 [MIT License](./LICENSE) 发布，随插件包分发的许可见 [`plugins/magpie-gateway/LICENSE`](./plugins/magpie-gateway/LICENSE)。参考与致谢见 [`plugins/magpie-gateway/THIRD_PARTY_NOTICES.md`](./plugins/magpie-gateway/THIRD_PARTY_NOTICES.md)：[yetone/magpie](https://github.com/yetone/magpie)（MIT，Copyright (c) 2026 yetone；Magpie 插件 API、网关协议与标志素材参考，名称与喜鹊标志为 Magpie 官方标志，MIT 不授予商标权）与 [prgrmrwy/dsh-magpie-connector](https://github.com/prgrmrwy/dsh-magpie-connector)（MIT，Copyright (c) 2026 prgrmrwy；仅作连接器与界面参考），二者均未复制或移植源码；Kettu 插件 API 按公开文档使用（`@kettuai/plugin-api` 为 MIT，Kettu 宿主为 AGPL-3.0，本插件不包含宿主源码）。

[MIT License](./LICENSE) © 2026 FJCPC-EDU
