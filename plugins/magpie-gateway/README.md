从仓库源码安装前，请先在仓库根目录执行 `npm run build:native -- --all`（Node.js 和 Go 1.21+）；可执行文件不纳入 Git。

**0.22.12 模型查找**：智能体的 `list_models` 可按多个关键词、最小上下文长度及分页查找模型。例如 `{ "query": "OpenAI tools", "minContext": 128000, "limit": 10 }` 返回 `models`、`total` 与 `nextOffset`；用下一页位置继续查找，直到为 `null`。不传参数保持完整目录返回格式。仅筛选工具输出，不改变模型注入和调用授权，不增加权限或依赖。

**原生套餐限额**　沿用现有网关连接，在 Kettu「用量 → 套餐限额」和左下角弹窗按账户查看 5 小时、7 天、积分包、模型 Token 限额和钱包余额。读数缓存 60 秒，手动刷新只读取网关保存的数据。插件内相同品牌和邮箱通过本机摘要合并，原生卡片不显示账号名。为保留模型范围，多上游服务商的关联卡与同账户原生订阅可能分别展示。

要让 Magpie 参与侧边栏圆环，在用量页开启「计入主圆环」或在弹窗开启「主圆环」。Kettu 0.2.4 在没有原生订阅卡时自动计入。当前模型所属上游需要有可用窗口。缺少读数、读取失败或只有余额时，宿主可能隐藏圆环及弹窗入口，可在 Magpie「账号」查看该上游。账号模式下，同一上游有多个账号时要求唯一的最近服务标记，该标记可能来自其他客户端。

Magpie 把局域网里的 Magpie 网关接入 Kettu：在会话右侧面板中查看额度、模型、Skill、MCP、记忆和今日用量，可把网关模型注入为 Kettu 模型服务商、把 Library 的 Skill 与 MCP 映射为 `/命令`，并把 9 个工具交给智能体调用。

<p align="center">
  <img src="./.kettu/screenshots/quotas.png" width="260" alt="额度面板：供应商图标与四档进度条颜色">
  <img src="./.kettu/screenshots/models.png" width="260" alt="模型模块：带供应商图标的标签">
  <img src="./.kettu/screenshots/dark.png" width="260" alt="深色主题">
</p>

可以看到什么：
- 额度：按供应商汇总总积分或余额（供应商卡片标题前显示品牌图标，没有内置图标的供应商显示通用图标），显示剩余/已用百分比和重置倒计时；进度条按剩余可用度分绿、黄、橙、红四档，已用越多越接近红色，剩余和已用使用同一套映射；ChatGPT 这类多窗口订阅保留 5h 和 7d 两个独立窗口。只读取网关保存的读数，不向供应商刷新。
- 模型：网关当前的模型目录；标签依次是供应商（带图标）、上下文、输出上限三个，下面的小字是分组/模型 id 和完整能力（推理最高档位、工具、图片、音频、视频、PDF 等）。
- Skill：按来源（仓库）收纳 Magpie Library 里的 Skill；先列出各来源及 Skill 数量（每页 10 个）；列表第一行是“查找 Skill”行，点它打开带文字输入框的表单，可按名称、介绍或来源查找全部或单个来源；点进来源后列出该来源的 Skill（每页 10 条），可阅读 SKILL.md 原文。
- MCP 模块显示服务、工具清单和今日调用次数。查找时可用空格分隔多个关键词，例如 `read file` 匹配 `read_file`。所有词都要出现在同一个工具名中，忽略英文大小写。清单读取失败时可点击“重试”或等待自动刷新。
- 记忆：网关里的有效记忆，以“原因”作标题、详细正文作下方小字，标题后显示中文类型（如“事实”）、层（全局 / 项目 <具体名称> / Bot <具体名称>，项目与 Bot 均显示 Kettu 提供的具体名称，不知道名称时回退保留标签）与 Magpie 标签（隐藏保留标签），不显示 Magpie 的 scope；每页 10 条，可翻页；列表第一行的“查找记忆”行可按正文、原因、类型或标签查找。
- 用量：今天的调用次数、花费、积分与 Token 统计，按模型列出；汇总行和模型行全部用标签显示（货币与金额、积分、调用次数与 Token、输入/输出/缓存及缓存命中率百分比），没有副标题小字；点击用量页的汇总行可以切换美元 / 人民币，按汇率换算花费。
- 插件自己的 HTML 面板与输入框状态条：会话右侧面板与左侧边栏的 Magpie 页是 `custom` HTML 面板（源文件在 `sh.kettu/ui/`），入口是会话右侧面板的插件分组与左侧边栏的 **Magpie** 页（`sidebar.page` 槽位，id `magpie`，与总览、产物、定时任务、市场、用量并列，可在 Kettu 外观设置里隐藏）；设置 → 状态 的插件页是 Kettu 原生详情视图（`status`，`kind: "detail"`，类似 Kettu 网关）：显示连接状态、网关地址、额度 / 模型 / Skill / MCP / 记忆统计、模型注入与插件版本，卡片内不带按钮（操作按钮由 Kettu 显示在卡片下方），未配置或连接失败时给出修复提示。HTML 面板顶部标签切换额度、账号、用量、模型、Skill、MCP、记忆。0.21.7 起面板采用统一现代仪表盘视觉：1px 细边框圆角卡片、胶囊标签、大号 tabular 数字 KPI 与纯 DOM/SVG 迷你柱状图、环形图；0.21.14 起面板不再自带整套浅色 / 深色配色与整页背景，所有表面、边框、文字、强调色与状态色直接读取 Kettu 注入到页面 root 的主题变量（`--bg-app`、`--bg-surface`、`--bg-subtle`、`--bg-hover`、`--border-default`、`--border-strong`、`--text-primary`、`--text-secondary`、`--text-tertiary`、`--text-placeholder`、`--focus`、`--primary-from`、`--primary-hover-from`、`--primary-foreground`、`--success` / `--warning` / `--attention` / `--danger` 及其 `-tint`、`--merged`、`--agent-teal`），浅色 / 深色随 Kettu 主题实时切换；`html`、`body` 撑满整个窗口，`html` 铺 `--bg-app`、`body` 透明，窗口拉高后整屏颜色统一，内容列仍最大 1120px 居中，页面不监听 `prefers-color-scheme` 或自设 `data-theme`；额度页多窗口订阅（5h / 7d）并排展示，模型页能力胶囊标签统一，长目录（>80 个模型）自动切换紧凑行；页面按 key 增量补丁、不整页重建，输入不丢焦点并兼容中文输入法拼写，页面不可见时暂停刷新与倒计时，无外部依赖。额度只用条形图显示百分比（没有表格视图，也没有右上角展开/折叠按钮），可切换剩余 / 已用、查找、只看需关注、自动刷新；供应商卡片默认收起账号明细，标题下方仍显示该供应商的汇总条形，点击标题展开账号；条形图上不显示“充足 / 偏高 / 紧张”等状态文字，只保留读取失败异常。额度页可选择把某个供应商固定到输入框下方：只有一个状态条 `quota-status`，画一条迷你进度条，ChatGPT 这类双窗口供应商把两个窗口合并在数值行（如 `5h 剩余 31% · 7d 剩余 85%`，英文用更紧凑的 `5h 31% · 7d 85%`，已用为 `已用` / `used`；单窗口不带窗口名，总积分行如 `总积分 剩余 70.81%` / `Credits left 70.81%`，均不超过 24 字符），行内文字只显示供应商短名（按 130px 宽度截断，约 9 个汉字或 18 个英文字符）；进度条与颜色取已用占比最高的窗口；只有窗口带重置时间时才设置悬停提示（如 `刷新 22:42 · 5h 距 3h 20m · 7d 距 4d 4h`，只有部分窗口有重置时间就只写有的，没有重置时间时不添加提示内容）；条目不带 `icon` 覆盖，图标使用槽位清单里的 Magpie 单色喜鹊标志 `sh.kettu/icon.svg`；钱包余额无进度条；选项含自动、各供应商和不显示，选择保存在插件 storage。需要 Kettu 0.1.98 及以上；不声明支持自定义页面的端显示原生列表。
- 模型注入：在「模型」模块里点「获取模型」读取网关模型目录，点「一键注入」把 Magpie 注册为 Kettu 模型服务商（协议 anthropic / chat / responses / gemini，同一 id 重复注入会更新模型并保留你在 Kettu 里勾选的模型）；「自动注入」按 1–1440 分钟在后台定时重新注入。注入后到「设置 → 模型服务商」为智能体开启。Kettu 模型页手动刷新时，Kettu 自己从网关 `/v1/models` 合并新模型；面板刷新只读，插件仅通过一键注入或自动注入更新上下文窗口等元数据。
- /命令映射：Library 的 Skill 映射为同名 `/命令`（如 `/ponytail`），MCP 服务映射为 `/mcp-<服务名>`；命令只提示智能体调用 `magpie_gateway__read_skill`、`magpie_gateway__list_mcp_tools`、`magpie_gateway__call_mcp` 等工具经网关读取或调用，不在本机安装 Skill 或 MCP，插件停用后命令随之移除；在首次加载、面板打开及 Skill/MCP 刷新时同步。

面板顶部用七个标签切换模块（额度、账号、用量、模型、Skill、MCP、记忆），每个模块各有自己的查找框；不能用自定义页面的端显示原生列表，七个模块用底部按钮切换，除额度外每页 10 条，查找行固定在列表第一行。

通过网关使用 Magpie 技能：
只要消息里包含 Magpie（不区分大小写），插件就会通过 Kettu 的 session.beforeSend 钩子查找技能：可写“用 Magpie 的技能 ponytail 来实现”“用 Magpie 的 ponytail”（“技能”可省略）“使用 Magpie 技能 magpie-sessions”；消息中单独出现、与当前 Magpie Library 技能名相同的英文单词也算技能名。命中的技能通过网关 MCP 路由的 get_skill 读取 SKILL.md，并附加到这条消息上；不下载或保存技能文件夹到本机。最多附加 5 个；只有 Magpie、没有技能名时不附加内容。

安装与配置：
在 Kettu 的市场里搜索 Magpie 安装，或在「市场 → 已安装」里从文件夹安装本仓库的 plugins/magpie-gateway 目录。安装后在插件设置里填写 Magpie 网关地址（例如 http://192.168.1.10:3425）和 Magpie 网关 API 密钥（在 Magpie 中创建的网关密钥，保存在 Kettu 的系统钥匙串中）。读取 Skill 与 MCP 需要密钥具备「可写资源库」权限，读取记忆需要「任何电脑可用记忆」权限；额度、模型、用量与 MCP 调用次数用普通网关密钥即可。打开方式：会话右侧面板的插件分组，或左侧边栏的 Magpie 页（`sidebar.page` 槽位，在主区域显示同一个 HTML 面板）。插件详情页的「状态」是 Kettu 原生状态视图：连接状态、网关地址、额度 / 模型 / Skill / MCP / 记忆统计、模型注入与插件版本；卡片内不带按钮，操作按钮由 Kettu 显示在卡片下方。

智能体工具：
list_models、list_quotas、get_usage、list_resources、read_skill、query_memory、invoke_model、call_mcp 与 list_mcp_tools，在 Kettu 中通过自带的 MCP 服务暴露为 magpie_gateway__<工具名>。invoke_model 会向网关发送一次对话请求并消耗额度；call_mcp 会经网关 MCP Hub 调用外部服务。

Kettu 记忆：
在 Kettu 的「设置 → 记忆」里可以选择「Magpie 记忆」作为 global / project / bot 层的后端。Magpie 的 scope 不使用（Docker 部署下只有「所有地方」）：通过 Kettu 记忆后端新建的记忆都会自动带普通来源标签 `kettu`；全局层不带项目/Bot 保留标签，项目层另外带 `kettu-project-<key>`，Bot 层另外带 `kettu-bot-<id>`，一条记忆可以带多个项目标签。直接使用 Magpie Memory 工具创建的记忆不经过此插件，因此不自动加 `kettu` 或项目标签；为弥补这一点，插件在项目会话的首条消息（以及之后与记忆相关、间隔 30 分钟以上的消息）通过 `session.beforeSend` 附加一条项目标签提示，告诉智能体该项目记忆应带的标签，并提示调用 Magpie `memory_save` 时传入 `tags: ["kettu-project-<key>"]`。已有历史全局记忆不会自动改写。Kettu 写入的记忆在 Magpie 里 kind 为事实、来源为 kettu；删除在 Magpie 里是归档（memory_forget）。同一文本不能同时放在两层：Magpie 在所有地方内按文本合并，跨层重名时新增返回 duplicate；读取、更新、删除会先在当前层重新查找，在 Magpie 里改过或归档后立即生效；会话启动记忆最多 20 条并把截断前的总数告诉 Kettu。

隐私与安全：
- 插件声明 tools、network.custom、network:open.er-api.com、prompt.attach、sessions.summary、sessions.content、providers.read、providers.register、background 和 extensions.register 权限：网关请求只会访问你填写的那个网关地址，不跟随重定向；只有在面板选择人民币显示时，才会向 open.er-api.com 请求美元兑人民币汇率（不带任何密钥），失败时使用 7.2 的默认汇率。prompt.attach、sessions.summary 与 sessions.content 只用于 session.beforeSend 钩子：查找消息里的 Magpie 与技能名并附加技能内容，以及在项目会话附加项目记忆标签提示；消息原文不会保存或外发。providers.read / providers.register 只用于把网关模型注册为 Kettu 本地模型服务商（密钥仍来自插件设置）；background 用于定时自动注入；extensions.register 只向 Kettu 注册 /命令，不安装本地 MCP 或 Skill。
- 网关密钥只放在发往该网关的 Authorization 请求头里，不会出现在界面、日志或工具返回值中；list_quotas 不包含账号名称。
- 面板视图只发出只读请求；invoke_model 与 call_mcp 可能消耗额度或调用外部服务。选择 Magpie 记忆后，Kettu 自己的记忆操作（remember / update_memory / forget_memory）会写入 Magpie 共享记忆。
- 插件在 Kettu 的 QuickJS 沙箱中运行（Tier 2），并附带 Tier 3 小型原生伴随程序（Go，源码在仓库 `native/magpie-companion/`，MIT；本地构建位置为 `sh.kettu/bin/magpie-companion-win32-x64.exe`，按需 `native.start` 启动）。原生程序不持有账号密钥、不调用 shell、不安装其它程序、无定时器。状态视图可显示局域网地址和不带密钥的网关探测结果。缺失、启动失败或被停用时自动退回纯沙箱逻辑，原有功能不变。
- 原生程序协议：每行一个 JSON。程序启动后写 hello；脚本发送带 `id` 的请求（`lan`、`proxy`、`gatewayProbe`、`probe`、`portIsFree`、`writeFile`、`readFile`、`copy`），程序以同一 `id` 回复 `{type:"reply",id,ok,data|error}`；未知类型不回包，非 JSON 行只进 stderr（插件日志）。脚本对每个一般请求设 4 秒超时，导出准备 20 秒、写入确认 9 秒，`native.exited` 后按 1 秒、2 秒退避最多重启 2 次，`down`/`stopped` 不自动重启，下次用户操作时重试。
- 「模型注入」只在 Kettu 本地注册模型服务商（`providers.register`，id `magpie`，密钥设置 `credential`，默认 bearer），不修改网关；Kettu 没有向插件通知模型页手动刷新的事件，模型页刷新由 Kettu 自己从网关 `/v1/models` 合并模型。

已知限制：
- Kettu Tier 2 列表每行最多 4 个原生标签、每个最多 40 个字符，不能显示自定义图片，也没有原生进度条字段；这只约束原生回退列表，HTML 面板不受此限制。
- 原生回退列表里，除额度外模型、用量、Skill、MCP 与记忆每页显示 10 条，底部动作依次是七个模块按钮、查找生效时的“清除查找”和多页时的“上一页 / 下一页”；HTML 面板不分页。
- 手机端按 Kettu 手机端源码适配，没有在真机上目测；HTML 面板能否在手机端绘制取决于该端是否声明支持自定义页面，未确认前不作承诺。
- 记忆最多读取 50 条（网关 memory_search 的上限），每页显示 10 条。
- 项目记忆标签：经 Kettu 记忆后端写入项目层会自动带 `kettu-project-<key>`；直接用 Magpie `memory_save` 写记忆不经过插件，只能靠项目会话里的标签提示让智能体自己传入标签，历史全局记忆不会自动迁移；面板在不知道项目名时，`kettu-project-p-<哈希>` 这类可移植键直接显示键名。
- Kettu 记忆后端受 Magpie memory_search 50 条上限影响，列表看不到第 50 条以后；响应超过 256 KiB 时会自动减少条数重试，单条超过 256 KiB 无法读取；没有按 id 读取，当前层找不到时用缓存条目的首行做带标签查询；清空描述不会清掉 Magpie 已有 why；Kettu 写入的记忆 kind 为事实，项目与 Bot 层靠保留标签区分；同一文本不能跨层存在（返回 duplicate）；归档后再次删除返回 deleted: false；无关键词列表和会话记忆按更新时间从新到旧，带关键词搜索保持 Magpie 相关度顺序。
- MCP 详情只显示工具清单与今日调用次数，不显示 Magpie 管理端的 MCP 地址、传输方式或登录状态。
- 面板刷新：点击右上角刷新会重新读取；HTML 面板的“自动刷新”开关打开后每分钟由页面自己请求一次新读数。
- Kettu 的系统灵动岛与托盘面板仅 macOS 提供；本插件用 `island.item` 槽位（id `quota-island`，图标为 Magpie 的单色喜鹊标志 `sh.kettu/icon.svg`）在 macOS 的 Kettu 灵动岛显示同一条额度，Windows 不显示该槽位；面板内不再显示灵动岛。Kettu 没有向插件通知模型页手动刷新的事件：模型页刷新由 Kettu 自己从网关 `/v1/models` 合并新模型，面板刷新只读，插件仅通过一键注入或后台自动注入更新服务商配置元数据。
- 命令映射只引导智能体调用插件的网关工具，不安装本地 Skill/MCP 服务器；若要直接在 Kettu 使用 Magpie MCP，请在 Kettu MCP 库手动添加 http://<网关地址>/mcp/magpie/hub，请求头 Authorization: Bearer <网关密钥>。
- 仅 Windows x64 支持原生程序。文件夹安装从源码构建；市场版由 Kettu 下载同仓库 GitHub Release 中带 GitHub Actions 构建证明的程序，并按清单校验 SHA-256 和大小。其它系统或原生程序缺失时自动退回沙箱逻辑。

图标与许可：图标为 Magpie 官方喜鹊标志（`https://usemagpie.ai/img/magpie.svg`），放在橙色渐变圆角主题底色上（`#ff8a3d` → `#e2440a`，参考 WorkBuddy 的 Kettu 主题色风格）；矢量源文件为 `plugins/magpie-gateway/assets/icon.svg`，`assets/icon.png` 是 512×512 渲染结果，侧边栏、输入框状态条与灵动岛槽位使用单色版 `sh.kettu/icon.svg`。喜鹊标志归 Magpie 项目所有，本插件不是 Magpie 的官方产品。

许可：本插件以 [MIT License](./LICENSE) 发布。第三方参考与致谢见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)：[yetone/magpie](https://github.com/yetone/magpie)（MIT，Copyright (c) 2026 yetone；Magpie 插件 API、网关协议与标志素材参考，名称与喜鹊标志为 Magpie 官方标志，MIT 不授予商标权，本插件为社区独立实现、不代表官方）与 [prgrmrwy/dsh-magpie-connector](https://github.com/prgrmrwy/dsh-magpie-connector)（MIT，Copyright (c) 2026 prgrmrwy；仅作连接器与界面边界参考），两者均未复制或移植源码；Kettu 插件 API 按公开文档使用（`@kettuai/plugin-api` 为 MIT；Kettu 宿主为 AGPL-3.0，本插件只以插件形式调用公开 API，不包含宿主源码）。

## MCP Search

用 `list_mcp_tools` 查找工具，例如 `{"server":"github","query":"list issues","limit":10}`。关键词以空格分隔，忽略大小写和服务名前缀，必须同时出现在同一工具名里。查找词最多 100 个字符。

只传 server 仍返回完整列表。指定非空 query、limit 或 offset 后，先筛选再分页，每页默认 50 条，可指定 1–100 条。total 是匹配总数，下一页保留原参数，把 nextOffset 作为 offset 传入，直到 nextOffset 为 null。每次请求重新读取网关清单，清单变化时请从头查找。

## 额度显示方式

Magpie 自绘“账号”栏目提供“Kettu用量与圆环 → 按供应商汇总 / 显示所有账号”。这是唯一入口，只控制 Kettu 原生用量页、套餐弹窗及左下角圆环；选择持久保存在插件存储，刷新或重载后保留，兼容迁移 0.22.9 的选择。切换会通知已打开的网页并使原生额度缓存失效。

汇总按网关完整供应商 ID 分组，区分大小写，不用品牌别名混合上游。同指标、单位、模型范围、窗口类型的绝对读数相加，重置日期不同也合计，比例取总已用 / 总容量。重置时间只取最近有效未来时间，过期及无效日期忽略，界面显示本地时间和倒计时。5h / 7d、不同模型和单位仍分开。总积分不重复加组成部分；原生基础/额外分项保留 extraUsage，自绘总览省略这些分项。余额按币种汇总，共享钱包去重。纯百分比订阅逐账号显示窗口，不推算容量。零容量标为已达上限；无限额度不参与加总。

自绘“账号”和“额度”栏目始终按供应商汇总，不受原生显示方式影响；进入和刷新默认折叠，点击供应商展开或收起全部账号（包含单账号、失败账号）。切换原生模式不改变自绘分组、总数及展开状态。汇总保留账号、失败、陈旧和未纳入数；失败和陈旧读数不计入可用总量。宿主每卡最多 16 个窗口、8 种余额，自绘账号明细不受原先 600 账号截断限制。

原生汇总卡使用独立的 `magpie:provider-summary:v1` SHA-256 身份和 `magpie-summary` 品牌，省略跨来源账号合并哈希。Kettu 会从圆环候选中排除与多账号汇总并存的单账号卡。有可关联的单账号汇总时，插件省略整组的 `pooled` 标记，保留标题里的实际账号数及汇总读数。两种模式均按服务商端点和上游核验目录，遗漏模型会排除该上游。多上游使用标准窗口后缀及 ` · <上游> models` 范围，避免同名模型错配。所有关联仅用于展示。
