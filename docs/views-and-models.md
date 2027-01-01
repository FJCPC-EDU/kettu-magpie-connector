# 视图与模型注入（0.20.0）

插件显示名称为“Magpie”（`extensions["sh.kettu"].title`，`en` 与 `zh-CN` 相同），侧栏面板视图 `dashboard` 的标题同名。Kettu 的 manifest 没有图标字段，图标是插件目录里的 `assets/icon.png`（方形、256–1024 像素、不超过 512 KB 的 PNG/WebP/JPG，SVG 不被接受）；本插件的图标是 Magpie 官方喜鹊标志（`https://usemagpie.ai/img/magpie.svg`）放在橙色渐变圆角主题底色上（`#ff8a3d` → `#e2440a`，参考 WorkBuddy 的 Kettu 主题色风格），矢量源文件是 `assets/icon.svg`，`assets/icon.png` 是 512×512 渲染结果；侧边栏、输入框状态条与灵动岛槽位使用单色版 `sh.kettu/icon.svg`（viewBox `0 0 44 44`，保留官方 path 的 `evenodd`）。

依据：Kettu 官方《写一个插件》、本机 Kettu 的 `plugin-view` / `plugin-pane` 渲染实现，以及对 Magpie 网关的只读校验。以下边界针对本次检查的版本，不代表未来版本永远不能扩展。

## 1. 一个侧边栏面板

`dashboard` 是唯一声明 `pane: true` 的视图；0.20.0 起它是 `kind: "custom"` 的 HTML 面板（`sh.kettu/ui/panel.html`），顶部标签切换额度、账号、用量、模型、Skill、MCP、记忆七个模块，原生列表 `dashboard-list` 作为回退仍以底部按钮切换这七个模块（原“资源库”模块已拆成 Skill 与 MCP，不再有资源库按钮或合并列表；指令集仍由 `list_resources` 工具返回，但不在面板单独显示）。

Kettu 没有供此 Tier 2 插件使用的左上角、左下角或全局常驻卡片插槽，也没有自动为所有会话展开右侧面板的公开接口。0.1.98 起会话右侧面板与插件页可承载插件的 `custom` 视图，左侧边栏可用 `sidebar.page` 槽位固定插件页（见第 11 节），输入框下方可使用 `statusbar.item` 槽位。

## 2. 右上角与图标的真实限制

### 已用/剩余

`plugin-view` 的顶栏由宿主固定绘制：作用域文字、原生刷新、`tools`。`plugin-pane` 传入的 `tools` 是打开插件设置的按钮。插件的数据契约没有能向该位置增加按钮的字段，不能把 `actions` 冒充顶栏动作。

额度列表顶部有一个固定的“额度显示方式”行，只显示当前选中的一个原生标签“已用”或“剩余”，不显示冒号、“当前”、说明小字或图标；点击后隐藏当前标签并替换为另一个标签。插件不再提供 `quotaDisplayMode` 设置项（0.17.9 删除），只在面板内切换；模式默认“剩余”，随当前插件运行时保存，重新载入插件或重新打开后回到“剩余”。**这不是宿主顶栏左上角按钮；插件仍不能向固定顶栏追加控件。**

额度状态现在使用 Kettu 原生彩色圆角 `badges`：异常账号为红色，已用率达到警戒区间为橙色，正常额度为绿色；钱包类供应商也使用带货币符号的余额标签，不再把余额放在账号下方。Kettu 原生渲染器会把 `badges` 放在标题旁的固定后置位置，协议没有 `leadingBadges` 或 badge 顺序字段，也不提供可自定义的右上角网格单元；因此供应商标签不能移动到模型名称前面，也不能通过插件伪造 CSS/DOM 注入。

原生刷新重新请求 `GET /v1/magpie/quotas?kept=1`，它只读网关保存的读数，不向供应商刷新账号。

### 网关配置图标

通过网页管理会话只读核实了这些 Magpie 能力（0.15.0 起插件不再使用管理密钥、`/api/hello` 登录或该会话 Cookie）：

- 管理认证通过 `/api/hello?k=…` 换会话 Cookie，随后请求 `/api/providers`。
- `providers` 条目包含 `id`、`name`、`icon`、可选 `iconFrom`。例如内置图标名 `workbuddy-color`、`codex-color`，或 `file:<文件名>`。
- Magpie 自己的前端对 `file:` 使用同源 `/api/icons/<文件名>` 图片资源；不需要猜测供应商到 Logo 的映射。
- **拿到图标与在 Kettu 列表绘制图片是两件事**。本机 Kettu 的列表 `icon` 只能是固定通用图标名，渲染器没有图片 URL/data URI 字段。0.13.0 删除了此前不正确的通用图标映射，不用人物、数据库等图标冒充供应商 Logo，也不发送不会被绘制的图片字段。
- 原生列表无法利用这些图标，因此运行时没有增加无用的管理目录/图片下载。元数据与图片接口只是本次核实的可用上游能力，不等于已经集成到列表。

0.15.0 起插件删除了管理密钥配置，全部请求只带网关密钥（`Authorization: Bearer`），不再调用 `/api/*` 网页管理接口，也不保存会话 Cookie。网关密钥的 Library API（`/v1/magpie/admin/library/skills`、`/instructions`）只返回 Skill 与指令集，不返回 MCP 服务器配置，因此 MCP 详情只显示工具清单、工具数与今日调用，不再显示传输方式、地址、命令或登录状态；MCP 服务列表来自网关 MCP Hub 的工具清单，未接入 Hub 的服务（如 `magpie-sessions`）不会出现。密钥只能放在请求头里，不得放入面向用户的图片 URL，也不得把图标地址发往网关源之外。不能通过修改 Kettu 安装包、注入脚本/CSS绕过这些显示边界。当前 Kettu 也没有公开的长按拖动排序、供应商排序持久化 API 或固定页脚 action 的字段，因此不伪造这些交互，也不执行猜测性的写操作。

## 3. 额度汇总规则

- 原生列表 `dashboard-list` 的额度页顶部先显示一个固定的模式切换行；其后每个供应商只有一行：供应商名（多个账号时附“· N 个账号”，单账号只显示名称），下方一个总额度和原生状态标签；不再展开多个账号、窗口或福利明细。
- 每个积分账号优先选择非 `aside` 的 `Total credits` / `总积分`，同名等价总项也接受 `Total points`、`总额度`、`总点数`。
- WorkBuddy、CodeArts、OfficeAce 没有总积分读数时标为未知，绝不回退到 token 估算或签到、赠送、福利子项。
- 汇总相同单位的各账号总额与已用量，再相除得到供应商占用比例；不是取最差账号，也不是简单平均百分比。签到、新用户福利和额外积分等组成部分不会再次相加，避免重复计数。
- 绝对已用量使用 API 的 `amount`；未提供时才从 `used`/`remaining` 与 `limit` 推导。不解析 `display` 的左右数字猜使用方向；例如 OfficeAce 的 `display` 可能是剩余/总额。
- 出错/缺失账号排除于已知汇总，明确显示计入数与“其余额度未知”；错误不视为零。`readError` 的旧读数保留，徽标注明“含缓存读数”。异常账号数与额度状态使用原生圆角彩色标签：danger 红色、warning 橙色、success 绿色。
- 没有总量的时间窗口订阅（例如 ChatGPT）保留独立窗口，窗口标签只显示窗口名和百分比（`5h 31%`、`7d 85%`），不重复“已用/剩余”字样（顶部模式行已标明），以免较长标签把供应商名挤出 Kettu 标题行或在窄屏上被裁掉；网关提供 `resetsAt` 时，每个窗口在下方单独一行显示“重置 MM-DD HH:MM（用户电脑的本地时间，不用 UTC）· 距 …”（超过一天显示“X天Y小时”，一小时以上显示“X小时Y分”，不足一小时只显示“Y分”，已过重置时间显示“已到点”），没有 `resetsAt` 时这一行显示“<窗口> 剩余/已用 X%”；单账号供应商的标题只显示名称。进入账号详情时同一账号也显示这些窗口（标签带“剩余/已用”字样），不把周窗口与五小时窗口相加。不同单位或不兼容窗口不能相加。
- 钱包余额只在可解析、同币种时求和；不同币种不换算。没有总上限时不伪造百分比进度控件；只有余额的供应商使用带货币符号的原生圆角余额标签，不再把余额放在账号标题下面。
- 已移除固定宽度的 `━`/`─` 文本横条。Kettu Tier 2 没有公开的原生 `progress`、`meter` 或 `fullWidth` 字段，插件也不能读取侧栏像素宽度；继续保留这种横条会在窗口缩放时造成视觉误导，因此现在只显示文字总额与彩色原生标签。
- 账号详情是原生列表而不是 `detail` 字段表：账号名是行标题，百分比标签在标题旁，具体数值在账号名下方，所以 CodeArts 之类的长账号名不会与剩余积分、总积分重叠。Kettu 原生 `badges` 的位置固定在标题旁，不能通过受支持的 Tier 2 字段把标签移动到单元格右上角。

## 4. 账号详情与隐私

点供应商后每个账号一行：账号名是标题，标题旁的原生标签显示已用或剩余百分比（跟随当前额度显示方式），账号名下方显示 `剩余 X / 总积分 Y`；钱包账号显示余额标签和余额，读取失败的账号显示“额度未知”。ChatGPT 这类多窗口订阅在标题旁列出 `5h 剩余 31%`、`7d 剩余 85%` 两个标签，下方每个窗口一行，列出重置时间和倒计时（没有 `resetsAt` 时列出数值）。不再展示明细表、子积分、读数时间或原始供应商错误。网关没给名字时才使用“未命名账号 N”；已被网关打码的名字不尝试还原。密钥形式的 `user` 不显示，改为“密钥账号”。记忆列表行把 `why`（原因）作为标题、详细记忆正文作为下方小字；标题后的原生标签依次是中文类型（`fact`→事实、`preference`→偏好、`rule`→规则、`reference`→参考、`profile`→用户画像、`procedure`→流程、`episode`→决定，未知类型显示“记忆”）、层（不带保留标签为“全局”，带 `kettu-project-*` 为“项目 <具体名称>”，带 `kettu-bot-*` 为“Bot <具体名称>”，两者都有为“项目 <项目名> + Bot <Bot名>”）以及 Magpie 里的用户标签（`#标签`，隐藏 `kettu-project-*`/`kettu-bot-*` 保留标签；每行最多 4 个原生标签，超过 2 个用户标签时合并成一个标签）；不显示 Magpie 的 scope（everywhere 等）。记忆行右侧显示更新时间的本地时间；标签和右侧时间在窄屏上放不下时，先把时间改放在副标题最后一行，标签仍放不下时把标签文字写进副标题第一行。通过 `open` 动作进入 `memory-detail`，显示所选单条记忆的完整正文与类型、层、标签、更新时间、原因等字段。

姓名只保存在用于 UI 的运行时内存中，不写本地 storage 或日志。首页、状态摘要与 `list_quotas` 工具结果仍不包含账号显示名。详情每次最多 200 个账号，超出时在 scope 中明确提示截断。

记忆标签显示补充：面板和详情里的普通标签不加 `#`，来源 `kettu` 独立使用橙色 `warning` 标签，不与其它标签合并；项目层使用红色 `danger`，文字为“项目 <具体名称>”（多个项目用顿号连接）；Bot 层使用绿色 `success`，文字为“Bot <具体名称>”（多个 Bot 用顿号连接）。名称优先用当前插件运行期间 Kettu 记忆请求提供的 `projectName` / `botName`（`memoryLayerOf` 收到 `{ layer: "bot", botId, botName }` 时按保留标签记下名称）；尚未获知名称时从保留标签去掉前缀作回退（Bot 的 id 以 `bot-` 开头时再去掉该前缀；其它长或含特殊字符的键去掉末尾哈希），截断后的旧标签无法完整还原原始名称。仅改变显示，不修改存储标签或层归属；窄屏仍按 `phoneRow` 把放不下的标签移到副标题。

## 5. Kettu 数据契约

| 项 | 上限 / 能力 |
|---|---|
| 列表 | 200 行；id 128 字符、标题 200、副标题 300、end 40 |
| 每行徽标 / 动作 | 各 4 个 |
| 页脚动作 | 12 个；最多一个 primary |
| 详情 fields | 50 个；label 80、value 500 字符 |
| 详情 body | 20,000 字符纯 Markdown，不渲染 HTML |
| actions 文本 | 500 字符 |
| scope | 4 段，每段 80 字符 |
| icon | 固定原生名称；没有供应商图片 URL 或原生 progress 字段 |
| open | 只指向本插件声明的视图，最多 8 个字符串参数 |

`validateView` / `validateActionResult` 是宿主检查的本地镜像，配有反向用例，不能通过修改本地校验器声称新增宿主能力。

## 6. 用量与模型

模型列表每行最多三个原生标签，依次为供应商（`owned_by`，最多 14 个字符）、`上下文 <context_window>`、`输出 <max_output_tokens>`（都写成 `1M`、`128K`）；副标题小字是模型 id（分组/模型），第二行是完整能力（推理连同最高档位 `推理 <level>`、`工具`、`modalities` 中的非文本输入/输出 → 图片/音频/视频/PDF，最大输入 `max_input_tokens` 与上下文不同时也写在这一行）。参数列表（`supported_parameters`）不再显示。标签不换行（按本机 Kettu 0.1.88 的行样式实测：标签行只有一行，放不下时向右溢出），每行又最多 4 个，所以模型信息只把三项做成标签；按 274pt 估算放不下三个标签时，输出标签的文字按 `phoneRow` 规则移进副标题，内容不丢。`/v1/magpie/usage` 的默认 30 天响应超出 Kettu `network.fetch` 的 256 KiB 上限，插件只取 `period=today`。用量按供应商/模型合并，丢弃账号与调用方标识；列表第一行先放一行“今日用量”汇总，四个原生圆角标签分别显示货币与金额（如 `美元 $48.36` / `人民币 ¥348.22`）、积分、调用次数与 Token 总数（`909 次 · Token 285M`）和流量（`输入 9M · 输出 2M · 缓存 272M · 97%`，缓存百分比是缓存读取占提示词 token（未缓存输入 + 缓存读取 + 缓存写入）的比例），点击该行切换货币；花费显示货币只有用量页汇总行的切换（默认美元，点击整行切换，随当前运行时保存）；插件页状态不单独显示货币切换行（在插件页切到用量模块时同样用汇总行切换）；选人民币时按 USD→CNY 汇率换算花费，汇率来自 open.er-api.com（需要 network:open.er-api.com 权限，12 小时缓存，失败时用 7.2 的默认汇率）。下面的具体模型行没有副标题，全部用标签显示：花费或积分（`积分 7` 或 `金额 $1.90`）、`供应商 · N 次`、`输入 … · 输出 …`（有流量时）和 `缓存 … · 百分比`（有缓存时），不再使用错误标签或右侧纯数字金额列。Kettu 当前把 badge 固定放在模型标题旁，不能通过插件字段把它们移到模型名字下方。

Skill 模块的清单来自 `GET /v1/magpie/admin/library/skills`（适配器同时读取 `.../instructions`，但面板的 Skill/MCP 模块不显示指令集，只有 `list_resources` 工具仍返回全部资源）；Skill 按网关返回的 `repo` 分组（没有 `repo` 时取 `source` URL 的 host/owner/repo，本地路径归为“其他来源”），Skill 模块每页 10 个来源、显示“N 个 Skill”，点开来源进入 `skill-group` 二级列表（`params.source` 为来源键），按名称列出该来源的全部 Skill（行内不再重复显示“Skill”标签），每页 10 条，底部依次是“返回 Skill”（回到面板）、查找生效时的“清除查找”和多页时的“上一页 / 下一页”（`skill-group-prev` / `skill-group-next`）。Skill 模块、Skill 来源列表（`skill-group`）、MCP 模块和记忆模块的列表第一行都是固定的“查找”行（行 id `skill-find` / `mcp-find` / `memory-find`，图标 `search`，唯一动作打开对应表单视图）：未查找时标题为“查找 Skill / 查找 MCP / 查找记忆”，已查找时为“查找 …：<关键词>”，点击这一行即可带着当前关键词进入 `skill-search` / `mcp-search` / `memory-search` 表单（一个 `query` 文本输入框，maxLength 100，提交动作 `skill-filter-apply` / `mcp-filter-apply` / `memory-filter-apply`）。查找行不占每页 10 条的名额，翻页时始终留在列表第一行。Kettu 在 `view.action` 里把表单值放在 `values`、把当前视图参数放在 `params` 交给插件，提交后按关键词（Skill 匹配名称、介绍或来源，MCP 只匹配工具名，记忆匹配正文、原因、类型与标签，均不区分大小写）返回带 `skillQuery` / `mcpQuery` / `memoryQuery` 参数的 `dashboard`（面板）或 `status`（插件页）或 `skill-group`（单个来源）；查找生效时关键词显示在查找行标题上（范围栏只保留“第 x/y 页”和“起-止 / 总数”两段），没有匹配时查找行下面只显示一行“没有匹配的 …”。底部动作里依次是七个模块按钮、查找生效时的“清除查找”和多页时的“上一页 / 下一页”，没有查找按钮（查找是列表第一行的行）；清除后不跳转视图，同一视图参数下显示完整列表。Kettu 列表面板没有内置的内联输入框，所以输入文字只能通过 `form` 视图；列表行（来源行和 Skill 行）只有一个动作，不渲染右侧“更多”菜单，点击行本身仍是查看/读取；`skill` 详情页仍读取单个 Skill 的 `SKILL.md`；MCP 只按 **MCP 工具名**查找：查询会匹配 `tools/list` 里该服务提供的工具名（不匹配服务名、介绍、传输方式或命令），返回包含匹配工具的 MCP 服务行，副标题首行显示“匹配工具：…”（清除动作 `mcp-filter-clear`），记忆按正文、原因、原始类型、中文类型、层与用户标签查找（清除动作 `memory-filter-clear`）。MCP 模块的 MCP 服务行来自网关 MCP Hub 的只读 JSON-RPC `tools/list`（`POST /mcp/magpie/hub`），行副标题显示“工具：N 个”，有传输方式或今日调用数时显示对应标签（不再重复显示“MCP”类型标签）。统计来自网关自己的请求日志 `GET /v1/magpie/usage/requests?period=today&limit=1&q=<服务>__`（只读，网关密钥），只查询当前页的 MCP 服务，并核对返回的第一条记录确实属于该服务，否则不显示标签；日志读不到时同样不显示。Hub 的 `tools/list` 读取失败时 Skill 模块仍显示 Skill，MCP 模块和详情页显示错误。只有成功读完且服务数为零时才显示“没有 MCP”。MCP 详情页的“工具”字段和正文列出该服务提供的工具名称与说明：每个工具是一个列表项，工具名代码标签后换行，说明显示在下一行（Kettu Markdown 默认把单个换行渲染为硬换行），说明里的 Markdown 符号会转义为纯文本；Skill 详情通过 Hub 的只读工具 `get_skill` 读取 `SKILL.md` 并去掉 Hub 的前置说明；记忆来自 `/mcp/magpie/memory` 的只读工具 `memory_search`（只返回有效记忆，最多 50 条，按更新时间排序后分页，每页 10 条；解析时保留 Magpie 行里的 `#tag` 标签供面板和 `query_memory` 使用）。这些工具调用都是只读的 JSON-RPC `tools/call`，不写任何数据。

模型接入由 Kettu 自带的 Magpie 供应商预设完成，插件不写 Kettu 模型配置：

| 操作 | Kettu 位置 |
|---|---|
| 选择模型 | 会话输入框模型菜单 |
| 同步目录 | 设置 → 模型 API → Magpie → 同步模型清单 |
| 启用/停用模型 | 同一供应商页的模型列表 |
| 绑定智能体 | 供应商页“用在”一栏 |

## 7. Kettu 记忆后端（memoryBackend）

`plugin.json` 声明 `extensions["sh.kettu"].memoryBackend`：`id: "magpie"`，`layers: ["global", "project", "bot"]`，`capabilities` 为 `semanticSearch: false`、`write/update/delete/sessionContext: true`。用户在 Kettu「设置 → 记忆」里把对应层选成 Magpie 记忆后，Kettu 的 `list_memories` / `read_memory` / `remember` / `update_memory` / `forget_memory` 工具、会话启动记忆（`getSessionContext`，1.5 秒超时）和 Kettu 记忆页都通过 7 个 `memory.*` 事件读写 Magpie 共享记忆。不需要新权限，仍用网关密钥的「任何电脑可用记忆」。

Magpie 的 scope 不使用（Docker 部署下只有“所有地方”），层完全靠保留标签区分（前缀 `kettu-` 保留）：

| Kettu 层 | Magpie 记忆 |
|---|---|
| global | 没有 `kettu-project-*` / `kettu-bot-*` 保留标签；通过 Kettu 记忆后端新建时自动带普通标签 `kettu` |
| project（key k） | 自动带普通标签 `kettu` 和保留标签 `kettu-project-<k>`；`<k>` 由 Kettu `projectKey` 规范化：小写、`[^a-z0-9._-]` 换成 `-`、合并连字符；≤40 字直接用，超长截断为 `<前缀><前段>-<8 位哈希>`。一条记忆可带多个项目标签，出现在多个项目里 |
| bot（id） | 自动带普通标签 `kettu` 和保留标签 `kettu-bot-<id>`（同样的规范化） |

`memory_search` 的 `tags` 是“全部包含”语义；project / bot 层查询只用相应的保留标签。Kettu 记忆请求在 `POST /mcp/magpie/memory` 上带 `X-Magpie-Mcp-Client: Kettu`（不改 MCP 会话），所以 Magpie 侧来源显示“来自 kettu”，写入的 scope 固定 `global`、`kind` 固定 `fact`。这里的 `#kettu` 是 Kettu 记忆后端写入时添加的来源标签；直接从 Magpie Memory 工具创建的记忆不会被此插件自动打标签。

字段映射（读 Magpie → Kettu 条目）：`id` 原样；`title` = `text` 第一行截 80 字；`description` = `why`（截 200，空时用「kind 中文名 · #普通标签」）；`body` = 完整 `text`；`createdAt` / `updatedAt` 用行里的更新时间。写 Kettu → Magpie：`text = body || title`（>2000 字返回 `invalid_params`），`why = description`（非空才传），`kind = fact`，`scope = global`，所有新建项附加普通来源标签 `kettu`，project / bot 层再附加保留标签；更新带 `id`，只更新 `text` 与 `why`，若已有记忆缺少 `kettu` 则连同全部已知标签一起补上（保留已有 kind/tags/scope）；删除调 `memory_forget`（归档）。`memory_search` / `memory_save` 的文本行由本地解析器解析：多行正文按两空格缩进，标签按 Magpie 的 ` #` 分隔（保留存储标签自带的 `#`），`pinned`、时间戳、`(why: …)` 只在最后一行找第一个标记（`why` 自身不含换行，含 ` (why: ` 也能完整读出）；写入确认时 `text` 用刚发送的值、非空 `why` 用发送值，避免正文里字面 ` (why: …)` 被误拆。

`memory_create` 写前用 `memory_search` 查同一规范化文本（大小写、空白、末尾句号忽略，同 Magpie 的合并规则；关键词搜索无命中时再列出当前层与全部记忆核对，纯标点/表情文本也算）：若同文本已在**另一层**，返回 `duplicate` 而不写入——因为所有层都存 `scope: global`，Magpie 会按文本合并并把标签并到已有记忆上，静默移动层的归属；同层重复仍交给 Magpie 合并并返回该条。写入后若 Magpie 合并到了别的层（例如写前查询失败），也返回 `duplicate`/`invalid_response` 而不会返回 `ok`。

事件与错误：`memory.getStatus` 调 `memory_context` 返回 healthy/summary；`memory.getSessionContext` 以 `memory_search` limit 50（超时 1.2 秒）取当前层，按 `updatedAt` 从新到旧排序后最多放 20 条进上下文并受 `maxBytes` 限制，`total` 是截断前的条数（Kettu 据此显示“还有 N 条”），失败/超时返回空列表不阻塞会话；`memory.list` 走 `memory_search`（limit≤50，按 offset/limit 切片，`mode` 省略即按词搜索；无 `query` 时按 `updatedAt` 降序即最新在前，有 `query` 时保持 Magpie 的相关度顺序）；`memory.get`、`update`、`delete` 每次都先在当前层前 50 条里按 id 重新找一遍（外部编辑、归档、删除立即生效；禁写已归档或已删除的 id），找不到但有缓存时再用缓存条目的首行文本做一次带层标签的查询定位第 50 条以后的 id，仍找不到则 `get` 返回 null、`update` 返回 `not_found`、`delete` 返回 `{ ok: true, deleted: false }` 且不调用 `memory_forget`。写操作失败映射为 Kettu 错误码（未配置→`needs_setup`、401→`auth_failed`、429→`rate_limited`、超时→`timeout`、解析失败→`invalid_response`，其余 `failed`）。

记忆响应限制为 256 KiB，50 条满长（2000 字）记忆可能超限。`memory_search` 遇到 `Response exceeds text limit` 会把请求的 `limit` 减半重试（50→25→12→6→3→1），因此超大记忆很多时单页条数会减少（列表页可能少于请求的 50 条），单条本身超过 256 KiB 时仍无法读取。

限制：`memory_search` 上限 50 且无 offset，global 层还要在 50 条里过滤保留标签，因此看不到第 50 条以后；没有按 id 读接口（`read_memory` 仅在当前层找不到缓存 id 时用缓存首行做补充查询定位）；同一文本不能同时存在于两层（Magpie 同一 scope 内按文本合并，跨层创建返回 `duplicate`）；空 `description` 无法清掉已有 `why`；Kettu 写入的记忆在 Magpie 里都是「事实」；删除是归档不是物理删除（归档后再次删除返回 `deleted: false`）；直接从 Magpie 读到的正文若最后一行本身以字面 ` (why: …)` 结尾，因 Magpie 行格式不转义而无法与真正的 why 区分（Kettu 自己写入的条目不受影响）。测试见 `plugins/magpie-gateway/test/memory.test.js`（13 项）与 `scripts/simulate-kettu-views.js` 的只读 memory 检查。

## 8. 通过网关使用 Magpie 技能（session.beforeSend）

`plugin.json` 声明 `events: ["session.beforeSend"]`，并申请 `prompt.attach` 与 `sessions.content` 权限。Kettu 在用户消息发送前调用 `session.beforeSend`（总时限 500 毫秒）；只有同时持有 `prompt.attach` 与 `sessions.content` 时，payload 才带 `text`，返回的 `attach` 才会挂到用户消息上。触发词现在只有一个：消息里出现 `Magpie/magpie`（不区分大小写，任意位置）。没有 Magpie 时直接返回 `{ attach: [] }`，不发任何请求。

只要包含 Magpie，插件就查找当前 Magpie Library 里的技能名：
- 显式句式 `用/使用/调用/走/借助/通过` + `Magpie/magpie` + 可选 `的` + 可选 `技能` + 技能名（也支持技能名后跟 `技能`，名字可用引号或书名号包住）；多个技能用 `和/与/及/、/,/，//` 并列，最多 5 个，每个名字最多 100 个 `[A-Za-z0-9._-]` 字符。“技能”二字可省略，例如 `用 Magpie 的 ponytail` 也算。
- 消息中单独出现的 ASCII 单词（`[A-Za-z0-9._-]`）如果与当前 Library 的某个技能名相同（不区分大小写），也视为技能名；这样可以匹配 `mAgPiE ponytail`、`magpie ponytail` 这类写法。
技能名列表来自 `GET /v1/magpie/admin/library/skills`（只用网关密钥；200 毫秒超时，内存缓存 5 分钟；读取失败时退回显式句式）。只有显式句式或单词匹配到的**真实 Library 技能**才会附加；只有 Magpie、没有技能名时返回空 `attach`（不发 `get_skill`）。最多 5 个技能；所有名字按技能列表中的大小写规范化。

命中后对每个技能调用 `POST /mcp/magpie/hub` 的只读 `tools/call get_skill { name }`（走 Magpie 网关的 MCP 路由，不需要把技能文件夹下载到本机；超时 300 毫秒，真实网关实测约 4–8 毫秒）。`stripSkillPreamble` 去掉 Hub 的前置说明后，把 `SKILL.md` 包成 `{ title: "Magpie 技能 <name>", text: "用户要求使用 Magpie 技能 <name>（通过 Magpie 网关的 MCP 路由加载，未下载到本机）…\n\n<SKILL.md>" }` 返回 `{ attach: [...] }`；Kettu 会把附件显示为 `[Added by the plugin "…": Magpie 技能 <name>]` 附在该条用户消息上，由当前智能体照做。加载失败时返回带错误码说明的附件；每条技能正文最多 16000 字符（Kettu 单项上限），整条消息最多 5 项、合计 32000 字符。插件不保存消息原文，也不把消息文本发往别处，只把技能名发给已配置的网关。

## 9. 验证边界

本地 mock 覆盖加权总额、未知/失败账号、密钥样式名称、OfficeAce 数值方向、单位不可合并、零/满值、无总积分时不回退 token、只读性、所有视图契约和技能触发（技能名解析、get_skill 请求与附件）。`scripts/simulate-kettu-views.js` 走实际 `kettu.on` 监听器，只使用网关密钥，只允许 GET、模型调用（必须另外显式加 `--invoke`）和只读 MCP 调用：Hub 的 `tools/list`、Hub 的 `get_skill`（面板读取与技能触发）、记忆的 `memory_search` 与 `memory_context`；不调用任何 `/api/*` 网页管理接口。

测试与真实网关数据检查不等于已经重新载入并在 Kettu 原生面板目测。没有宿主 UI 验证结果时，不宣称图片、顶栏按钮或像素级 progress/meter 已经实现。手机端的面板同样没有在真机上目测：下面第 10 节的行布局来自 Kettu 手机端源码，不是实测截图。

## 10. 手机端渲染边界（按 Kettu 手机端源码）

这些边界来自 iOS `PluginPanelView.swift` 与 Android `PluginPanelScreen.kt` / `PluginHomeScreen.kt`，不是插件能改的字段，插件的布局按它们设计：

- iOS 列表面板只画前两个列表动作（`actions.prefix(2)`），画在列表滚动内容的底部，只显示文字——所以底部的七个模块按钮在 iOS 上只能看到“额度 / 用量”两个，翻页和“清除查找”也看不到；Android 面板把全部列表动作画在顶部可横向滚动的一行里（模块按钮、清除查找和翻页都能点）；Android 插件页的列表卡片不画列表动作，因此插件页卡片里无法切换模块。
- iOS 每行的标签排在一行不能滚动的固定宽度布局里，超过行宽会把行的右侧挤出屏幕；副标题最多两行；范围栏只有一行。
- Android 面板在列表超过 8 行时自动加一个筛选框；每页 10 条的列表在 Android 上都会触发它。
- Android 插件页会给每个未标为侧栏的二级视图各画一张卡片（不带参数打开），行只显示标题、副标题、右侧文字和第一个动作的按钮，并且不跟随行或动作的 `open`。所以不带参数打开的二级列表和详情在插件页上只显示一句“打开方式”；插件收到 `open`、`back`、`*-find-open` 或不带表单值的 `*-filter-apply` 时只返回一条说明，不声称已打开。
- 行宽按 360pt 宽的屏幕估算（比现款 iPhone 最窄的 375pt 再留一点余量；行宽 328pt，减去 22pt 图标、两个 12pt 间距和 8pt 间隔后剩 274pt；带打开箭头的行再减 26pt，右侧文字另占 12pt 加自身宽度）。放不下时先把右侧文字移进副标题最后一行，再把放不下的标签文字写进副标题第一行；内容不丢，只是不再是标签。用量行是例外：它把详细信息固定显示为最多 4 个标签，不做这层裁剪；模型行最多 3 个标签，走这层裁剪。

参考：[Kettu 插件开发](https://www.kettu.sh/zh-CN/docs/plugins/writing/)、[Magpie 插件 API](https://usemagpie.ai/docs/plugins)、[DSH 参考连接器](https://github.com/prgrmrwy/dsh-magpie-connector)。

## 11. 插件自己的 HTML 面板与输入框状态条（Kettu 0.1.98 起）

清单声明 `views` 里的 `dashboard`（`kind: "custom"`、`pane: true`、`entry: "./sh.kettu/ui/panel.html"`、`fallback: "dashboard-list"`）、原生插件页 `status`（0.21.9 起 `kind: "detail"`、`page: true`、`icon: "info"`，不再是 `custom` 视图；此前与 `dashboard` 相同），回退列表 `dashboard-list`（`kind: "list"`），顶部 `actions`（`open-magpie-panel`、`refresh-magpie-status`），以及 `slots: [{ slot: "sidebar.page", id: "magpie", title: "Magpie", icon: "./sh.kettu/icon.svg", view: "dashboard" }, { slot: "statusbar.item", id: "quota-status", icon: "./sh.kettu/icon.svg" }, { slot: "island.item", id: "quota-island", icon: "./sh.kettu/icon.svg", view: "dashboard" }]`。`sidebar.page` 把 Magpie 页固定在左侧边栏，与总览、产物、定时任务、市场、用量并列（用户可在 Kettu 外观设置里隐藏），图标由 `sh.kettu/icon.svg` 提供（Magpie 官方喜鹊标志的单色剪影，viewBox `0 0 44 44`，保留 `evenodd`，符合 Kettu 槽位 SVG ≤32 KB、单色纯形状要求）；点击它会在主区域打开同一个 `dashboard` HTML 面板。`sidebar.page` 引用的视图不能标 `page: true`，`pane: true` 的 `dashboard` 可以。会话右侧面板与左侧边栏的 `dashboard` 是同一个 HTML 面板，入口是会话右侧面板的插件分组与左侧边栏的 Magpie 页；插件详情页的「状态」（`status`）是独立的 Kettu 原生状态视图，0.21.9 起不再渲染 HTML 面板（`ui.message` 只接受 `dashboard`）。Kettu 没有让插件强制展开右侧面板的字段；固定入口由 `sidebar.page` 提供。`statusbar.item` 条目故意不写 `view`：Kettu 会把与 `sidebar.page` 指向同一视图的条目视为“可选入口”（`offered`），默认关闭，因此去掉 `view` 让状态条默认显示；点击状态条由脚本的 `slot.run` 监听器返回 `{ open: { view: "dashboard" } }` 打开面板。`island.item` 槽位仅在 macOS 的 Kettu 灵动岛 / 托盘面板中显示，Windows 不显示，点击直接打开 `dashboard`。

页面文件都在 `sh.kettu/ui/`：`panel.html`（结构与样式）、`panel-model.js`（文案、数字格式、阈值、筛选与用量行计算，不碰 DOM，Node 下可测）和 `panel.js`（绘制）。Kettu 把同目录的本地脚本与样式内联进一个页面，放在封闭 frame 里：`connect-src 'none'`，只允许内联脚本与样式，图片只接受 `data:` / `blob:`；页面只能用 `window.kettu`（`view`、`params`、`locale`、`theme`、`postMessage`、`onMessage`、`onTheme`、`onLocale`）。页面发 `{ type: "ready" }`、`{ type: "route", route, query }`（切换模块或打开详情）、`{ type: "refresh" }` 或 `{ type: "state", state }`（含 `module`、`mode`、`currency`、`auto`、`onlyWarn`、`opened`、`pinned`、`query`；`opened` 是展开账号明细的供应商 id 列表，默认空、卡片账号明细默认收起）；脚本的 `ui.message` 监听器按路由读网关，用 `ui.postMessage(message, { frame })` 只回给那一页，并把开关写入插件 storage 的 `panel` 键。每次打开/刷新面板或切换固定供应商、显示方式时，脚本用 `ui.setItem("quota-status", 条目或 null, { refreshSeconds: 15 })` 推送更新；`slot.item` 监听器以 15 秒（Kettu 轮询最短间隔）返回该条目，供会话输入框下方拉取并刷新计数；`island.item` 的 `quota-island` 返回同一条目。不配置网关地址或密钥时状态条隐藏，不在每个会话里提示错误。

发往页面的消息（`type: "panel"`）带 `module`、`ok`、`at`、`state`、`status`（当前固定供应商的唯一状态条目）和该模块的数据。额度：`groups`，每个供应商含 `id`、`name`、`plan`、`kind`、`accounts`、`errors`、`cached`、`balance`、`known`、`account`（自绘页为空，账号名在明细内）、`truncated`（超出预算的账号数）、`bars`（汇总横条）和 `items`（所有账号各自的横条）；每条横条含 `name`、`used`、`remaining`，总积分另有 `total`、`limit`、`amount`，窗口另有 `resetsAt`；自绘额度与账号页可展开全部账号。用量：`summary`（调用、错误、花费、积分、输入/输出/缓存/推理 Token 与缓存命中率）、`rate` 与按调用次数排序的 `models`。模型：`models`（`id`、`name`、`provider`、`context`、`output`、`maxInput`、`capabilities`）。Skill：`sources`（按来源分组）、某来源下的 `skills`，或一条 `content`（`SKILL.md` 原文，`cut` 表示被截断）。MCP：`servers`（工具数、今日调用、匹配到的工具名）或单个服务的 `server` / `tools` / `calls`。记忆：`entries`（标题、正文、原因、类型、层、Kettu 来源、标签、更新时间）或单条 `entry`。全部只读，不向供应商刷新，不含密钥；账号名沿用面板的脱敏规则。`pinned` 取值 `auto`（自动选已用比例最高的供应商）、`none`（隐藏状态条）或 `provider:<id>`（固定某个供应商）；固定的供应商业已不存在时回退为 `auto`；读取失败时保留用户的选择。

页面包含页眉（更新时间、刷新按钮；没有展开/折叠按钮）、顶部模块标签、一行工具（按模块：剩余 / 已用、美元 / 人民币、关键词筛选、只看需关注、自动刷新；额度页没有表格/条形图切换按钮）、额度模块的固定供应商选择器与状态条预览、概览数字、内容区（供应商卡片、行列表或详情）。额度只用条形图：供应商卡片标题下默认显示该供应商的汇总横条，多账号时账号明细默认收起（`data-open="false"`），点击标题展开/收起（筛选或“只看需关注”生效时自动展开匹配的账号）；横条按已用比例分四档着色（<50% 绿 `ok`、≥50% 黄 `warn`、≥70% 橙 `high`、≥90% 红 `bad`；已用越多越接近红色，剩余与已用同一映射），但条形旁不再显示“充足 / 偏高 / 紧张 / 未知”状态文字，只保留“读取失败 / 账号异常”等异常标签；配色明 `#2a9d5c / #d4a106 / #e26a12 / #dc3f3a`、暗 `#3fbf86 / #d9b463 / #f5904c / #e5605a`，已用校验脚本在 Kettu 的明暗表面（`#ffffff`、`#212124`）上检查：暗色全部通过；浅色下色觉障碍与常规区分度通过，琥珀色对比度 2.24 低于 3:1，由进度条与百分比数字补足。表格视图、整个面板的折叠状态与折叠按钮已删除。内容全部用 `textContent` 写入，页面不持有网关密钥。

输入框下方使用 Kettu 原生 `statusbar.item` 行，只声明一个槽位 `quota-status`，条目不带 `icon` 字段，由槽位清单里的 Magpie 单色喜鹊标志 `sh.kettu/icon.svg` 提供图标。只有一个额度窗口（如总积分）时显示单窗口数值；两个及以上窗口时按供应商原顺序取已用比例最高的两个（多于两个时），把两个窗口合并在同一个 `value` 里：中文优先 `5h 剩余 31% · 7d 剩余 85%`（已用模式为 `5h 已用 69% · 7d 已用 15%`），放不下 24 字符时改用 `5h 31% · 7d 85%` 这类紧凑形式并截短过长窗口名，英文固定用紧凑形式；单窗口不带窗口名（`剩余 30%` / `left 30%`），总积分行如 `总积分 剩余 70.81%` / `Credits left 70.81%`；`text` 仍为供应商短名。条目只有一个 `progress`，取已用占比最高窗口在当前显示方式下的比例；`tone` / `tier` 按该最已用窗口取 `success` / `warning` / `danger`（面板预览另有四档 `tier`）。`detail` 只在被显示窗口带 `resetsAt` 时设置：单窗口写 `刷新 HH:MM · 距 3h 20m`（英文 `Refreshed HH:MM · in 3h 20m`），双窗口写 `刷新 HH:MM · 5h 距 3h 20m · 7d 距 4d 4h`，只有部分窗口有重置时间就只写有的，到点写 `已到点` / `due`，总长 ≤200 字符；全部没有重置时间（总积分、钱包、额度未知、读取失败、空数据）时不设置 `detail`，由 Kettu 显示默认悬停提示（text + 插件名，插件无法关闭）。Kettu 悬停提示第二行的插件名由 Kettu 自己绘制。钱包显示余额、没有进度条；读取失败与空数据显示错误/空态、没有进度条；`island.item` 的 `quota-island` 与状态条返回同一条目。完整条形图面板在会话右侧面板或左侧边栏的 Magpie 页（`dashboard`）中。

回退：不声明支持自定义页面的端读 `dashboard-list`——原生的六模块列表（额度模块带显示方式切换行，底部七个模块按钮，除额度外每页 10 条），点供应商进入 `quota`。`check_plugin` 这类不绘制自定义页面的读取同样得到回退列表（`standsIn: true`）。

验证：`npm test` 含 `test/panel.test.js`（16 项：额度模块的数据形状与状态预览、其余五个模块的列表与详情、固定供应商/自动/隐藏/模式切换、单条合并双窗口状态条目、条目长度与阈值、悬停提示规则、账号预算、失败读数、原生回退列表、页面模型的文案/筛选/用量占比、页面文件约束、Kettu 绑定里的 `ui.message`、`slot.item`、`ui.setItem` 与 storage、`session.beforeSend` 的项目记忆标签提示）；页面此前在 Kettu 浏览器里用插件真实脚本和模拟宿主预览过明暗主题、七个模块、详情页往返、筛选与固定供应商。**尚未在 Kettu 窗口里目测 0.20.0 的面板改动（账号默认收起、无表格/折叠按钮、无状态文字、双进度状态条）**；此前已确认宿主接受 0.20.0 清单（`dashboard` 与 `status` 两个 `custom` 视图、`quota-status` 状态条槽位与 `magpie` 侧栏页槽位注册、无警告）。


## 12. 模型注入与 /命令映射（Kettu 0.1.98 / 0.1.101 核实）

- **模型注入**：清单新增 `providers.read`、`providers.register`、`background`，`background` 声明 `{ "start": true }`。模型模块调用 `providers.register`，参数 `{ id: "magpie", name: "Magpie", protocol, baseUrl, auth: "bearer", keySetting: "credential", models }`；`baseUrl` 对 anthropic / chat / responses 为网关源 + `/v1`，对 gemini 为 `/v1beta`。模型来自网关 `GET /v1/models`：取 id（≤256、非空白）、显示名（≤128）、上下文窗口（`context_window` / `context_length` / `max_input_tokens`）、`max_output_tokens`、`reasoning`，过滤非对话模型（嵌入、图片、语音等）和非法 id，最多 500 个。实测 Kettu 的 `providers.register` 以 `pluginProviderId(pluginId, id)` 创建服务商（kind `plugin`），同一 id 重复注册会更新 `name`、`endpoints`、`authKind`、`models` 并保留用户勾选的 `enabled`；`keySetting` 必须指向插件的 secret 设置（`credential`），密钥由 Kettu 从该设置同步，插件不接触密钥明文。Kettu 0.1.98/0.1.101 不向插件发送「模型页刷新」事件：Kettu 自己的刷新会从网关 `/v1/models` 合并模型；插件提供「一键注入」、按分钟（1–1440）后台 `background.schedule` 定时重新注册。面板刷新只读，不会注册服务商。注入状态存于插件 storage 的 `inject` 键（协议、自动分钟数、最近一次注入/读取结果，错误只保留 200 字以内的脱敏文本）。
- **/命令映射**：清单新增 `extensions.register`。`buildCommandPlan` 把网关 Library 的每个 Skill 映射为同名命令（如 `/ponytail`），把每个 MCP Hub 服务映射为 `/mcp-<服务名>`；命令正文只提示智能体调用插件的 `magpie_gateway__read_skill`、`magpie_gateway__list_mcp_tools`、`magpie_gateway__call_mcp`（以及既有工具），经网关读取 SKILL.md 或调用 MCP 工具，不在本地安装任何 Skill 或 MCP。命令文本使用 Kettu 允许的普通 `description: "..."` front matter，不含 `allowed-tools`、`permissionMode`、`hooks` 或 `` !`...` ``；名称符合 Kettu 的 `PLUGIN_ITEM_NAME`，非法名跳过，同名 Skill 取第一个。同步时用 `extensions.list({kind:"command"})` 比对已添加项，只增改变化的命令并删除已不在 Library 的命令；插件停用后 Kettu 自动移除插件添加的命令。脚本同时在 Kettu 绑定块导出清单里的 9 个工具函数（此前只导出了测试/开发 API，Kettu 运行时调用工具会报未导出）。新增的 `call_mcp` / `list_mcp_tools` 经网关 `/mcp/magpie/hub` 的 `tools/list` 与 `tools/call` 路由，校验服务与工具在 Hub 清单中存在。
- **验证**：`test/inject.test.js` 覆盖清单权限 / 工具 / 槽位、各协议服务商地址与模型过滤、一键注入、间隔与状态形状、命令计划与安全文本、MCP 转发工具，以及 Kettu 绑定层的注入 / 自动调度 / 唤醒 / 命令同步 / 状态条槽位与工具导出。
- **移除灵动岛（0.20.3）**：Kettu 的系统灵动岛槽位 `island.item` 仅在 macOS 提供，插件无法把它变成全局悬浮或全局显示的入口；面板内的悬停灵动岛也只是面板页面里的元素，离开面板就看不到。因此 0.20.3 删除了面板内的 `#island` 及其样式 / 脚本（`renderIsland`、`requestIsland`、`islandData` / `islandBusy` / `islandAsked` / `islandTimer`）、`island.item` 槽位（`quota-island`）、`islandMessage` 与 `ui.message` 的 `island` 分支，以及 `slot.item` 对 `quota-island` 的回答；输入框下方的 `statusbar.item` 双进度条保留。

## 13. 0.20.0：侧栏面板精简、状态条与项目记忆标签提示

- **供应商卡片默认收起账号明细**：`panelState` / `resolvePanelState` 用 `opened` 替代 `folded`，默认空数组；`panel.js` 的 `quotaCard` 对多账号供应商渲染按钮标题与折叠箭头，标题下始终显示汇总 `bars`，账号 `items` 放在 `.sub` 中，由 `data-open` 控制默认隐藏；`filterActive`（有筛选词或勾选“只看需关注”）时自动展开匹配账号。旧的 `folded` / `collapsed` / `view` 存储字段被忽略。
- **删除表格视图、状态文字与整体折叠**：移除 `panel-model.js` 的 `tableRows` 与表格/状态文案、`panel.js` 的 `quotaTable`、`stateMark`、`STATE_ICONS`、视图切换控件与折叠按钮逻辑、`panel.html` 的表格与折叠样式及右上角折叠按钮；条形旁不再显示 `充足 / 偏高 / 紧张 / 未知`，保留“读取失败 / 账号异常 / 含缓存读数”等异常芯片与“只看需关注”筛选。
- **输入框下方双进度条**：`quotaStatusItems(groups, options)` 返回 `[主条目, 第二条目]`；主条目供面板预览与灵动岛，两条都进入 `panelMessage` / `quotasStatus` 的状态字段。每个条目只含一个 `progress`、`text`（多窗口为 `供应商 · 窗口`；0.21.12 起只显示供应商短名、窗口移入 `value`，见第 23 节）、`value`（`已用：xx%` / `剩余：xx%`，英文 `Used:` / `Remaining:`；0.21.12 起为 `5h 剩余 31%` 等窗口 + 百分比，见第 23 节）、`tone`（同一供应商两条共用，按最已用的窗口取 `success` / `warning` / `danger`，避免 5h 与 7d 颜色不一致）、OpenAI / Codex / ChatGPT 供应商带 `mark: "codex"` 与共同 `detail`（`mark` 字段已于 0.21.6 移除，见第 14 节）。`quotasStatus` 返回 `status` 与 `second`，`panelMessage` 带 `status` / `statusSecond`；Kettu 绑定用 `pushStatusSlots` 同时推送 `quota-status` 与 `quota-status-2` 两个 `statusbar.item` 槽位，`slot.item` 按 `request.id` 返回主条目或第二条目；单窗口、钱包、错误与隐藏时第二条目为 null。
- **项目记忆标签提示**：清单新增 `sessions.summary` 权限（普通风险），`session.beforeSend` 监听器保留技能附加并在项目会话中附加一条 `Magpie 项目标签 · <projectName>` 提示：内容给出 `kettu-project-<规范化 projectKey>` 标签，说明 Kettu `remember` 会自动加标签、若用 Magpie `memory_save` 则需传 `tags: ["<tag>"]`。项目会话首条消息必定附加，之后仅在消息包含记忆关键词且距上次附加 ≥30 分钟时再次附加；已提示会话记在插件 storage 的 `memory-tag` 键（最多 200 个会话，按时间裁剪），内存 Map 兜底。`session` 信息缺失或无 `projectKey` 时不附加。`memoryProjectFallback` 对 `kettu-project-p-<hash>` 等可移植键不再截成 `p`，而是显示键名。Kettu 记忆后端对项目层的 `kettu-project-<key>` 自动写入逻辑保持不变；直接写 Magpie Memory 工具的历史记忆不会被改写。

## 14. 0.21.x：槽位图标、双进度条与恢复 macOS 灵动岛

- **双进度条与统一颜色（0.21.1）**：保留两个 `statusbar.item` 槽位 `quota-status` 与 `quota-status-2`，ChatGPT 的 5h 与 7d 各有一条进度条和各自的百分比（前缀“已用：/剩余：”）；同一供应商的两条使用同一个 `tone`（按最已用窗口取色），修复 5h 与 7d 文字颜色不一致。
- **槽位图标（0.21.6 更新）**：`sh.kettu/icon.svg` 是 Magpie 官方喜鹊标志的单色 SVG（viewBox `0 0 44 44`，≤32 KB），作为 `sidebar.page`、`statusbar.item` 与 `island.item` 的统一槽位图标；0.21.1–0.21.5 曾使用 Codex 提供商标识文件，0.21.6 起已移除。状态条条目不再携带 `mark` 字段（此前对 codex / openai / ChatGPT 返回 `mark: "codex"`），只保留 `icon: "chart"` 等 Kettu 原生图标；面板预览在条目带 `provider` 时绘制同一枚 Magpie 喜鹊标志（不再绘制 Codex 标识）。
- **恢复 macOS 灵动岛**：0.20.3 删除面板内灵动岛后，按用户要求在清单恢复 `island.item` 槽位（id `quota-island`，`view: "dashboard"`，图标 `sh.kettu/icon.svg`）并在脚本 `slot.item` 中回答；该槽位由 Kettu 仅在 macOS 的官方 Dynamic Island / 托盘面板中显示，Windows 不显示；面板内不再有灵动岛元素。


## 15. 0.21.2：供应商图标、四档进度色与介绍页

- **供应商图标**：面板在额度卡片标题、模型供应商标签、用量供应商标签与输入框状态条预览中绘制供应商图标。内置 18 个常用供应商的品牌路径（OpenAI / Codex、Anthropic / Claude、Gemini、DeepSeek、Kimi、Qwen、Mistral、Grok、混元、智谱、MiMo、通义、千帆、OpenRouter、Groq、GitHub、Magpie），取自 Kettu 自带的品牌图标路径，全部以内联 SVG 写入 `panel.js`，不请求网络；没有内置图标的供应商显示通用供应商图标，不再只显示文字标签。
- **四档进度条颜色**：`panel-model.js` 的 `THRESHOLDS = { mid: 50, high: 70, tight: 90 }`，`toneOf(used)` 返回 `ok`（绿）/`warn`（黄）/`high`（橙）/`bad`（红）；`panel.html` 增加 `--high` 变量与 `data-tone="high"` 样式，明暗两套配色。无论显示“剩余”还是“已用”，颜色都由已用比例决定，已用越多越接近红色；`main.js` 的 `quotaStatusTier` 按同一阈值给出 `tier` 字段，供面板状态条预览使用；Kettu 原生状态条仍使用三色 `quotaStatusTone`（`success` / `warning` / `danger`），因为原生 tone 没有橙色档。
- **主题色分离**：标签下划线与勾选框改用 `--focus`，不再占用状态绿 `--ok`，避免把状态色当主题色使用。
- **插件介绍页**：`plugin.json` 的 `locales.*.about` 精简为只保留标题 `Magpie`（0.21.2 时由旧显示名改短，0.21.6 起改写为完整 Markdown 介绍，见第 18 节）；新增 `plugins/magpie-gateway/.kettu/screenshots/*.png`（8 张：额度剩余、额度已用、用量、模型、Skill、MCP、记忆、深色）与 `.kettu/listing.json`（语言、名称、简介、分类、标签、图标、截图、中英示例、主页、MIT 许可）；根目录 `README.md` / `README.en.md` 改为展示截图与四档颜色说明。截图由 `scripts/preview-panel.mjs` 与 `scripts/screenshots-panel.mjs` 用无头 Edge 渲染插件自己的面板生成。

## 16. 0.21.3：记忆 Bot 标签显示具体 Bot 名称

- **具体 Bot 名称**：记忆的层标签不再只写通用的“Bot”。`memoryBotNames` 与 `memoryProjectNames` 一样在当前插件运行期间记录 Kettu 记忆请求（`memory.list` / `get` / `create` / `update` / `delete` / `getSessionContext`）提供的 `scope.botName`，按保留标签 `kettu-bot-<id>` 建索引。`memoryLayerLabel(tags, projectNames, botNames)` 输出“Bot <名称>”；同时带项目标签时输出“项目 <项目名> + Bot <Bot名>”，多个 Bot 用顿号连接。名称未知时回退为从 `kettu-bot-<id>` 去掉前缀后的键；若 id 以 `bot-` 开头再去掉该前缀（如 `kettu-bot-bot-a1b2c3d4` 显示为“Bot a1b2c3d4”）。
- **覆盖范围**：原生回退列表的标签、原生记忆详情“层”字段、HTML 面板的记忆卡片与详情、查找匹配（可按具体 Bot 名称搜索）都使用同一个 `memoryLayerLabel`。Bot 层标签沿用绿色 `success`，项目层仍为红色 `danger`。仅改变显示，不修改保留标签或层归属。

## 17. 0.21.4：输入框额度条悬停提示只显示刷新时间与重置倒计时

- **悬停提示精简**：输入框下方 `statusbar.item` 的 `detail` 不再重复行上已有的百分比、供应商名、余额或另一个窗口，只写该窗口的刷新时间和重置倒计时：中文 `刷新 HH:MM · 距 3h 20m`，英文 `Refreshed HH:MM · in 3h 20m`；超过一天写 `距 4d 4h`，到点写 `已到点` / `due`，没有重置时间（如总积分、钱包）时只有刷新时间。账号异常数、缓存读数提示仍附在后面。`resetDistanceCompact` 与 `clockHM` 负责紧凑格式，`readAt` 取最近一次成功读取额度的本地时间。（0.21.12 起 `text` 截短为供应商短名，`detail` 重新带上完整供应商名与窗口名，见第 23 节。）
- **刷新时间与倒计时**：`quotaStatusItems(groups, options)` 读取 `options.readAt`；`readQuotas` 成功读取时记录 `quotaReadAt`，由 `panelMessage` 与 `quotasStatus` 传入。每行的倒计时取该行自己窗口的 `resetsAt`（例如 5h 行显示距 5h 重置，7d 行显示距 7d 重置）。
- **限制**：Kettu 插件插槽没有输入框上方的位置（官方文档说明 “There is no place above the composer”），`statusbar.item` 固定在输入框下方一行；悬停提示第二行的插件名由 Kettu 自行追加，插件无法去掉。此处只改提示内容，行上的进度条、百分比和颜色不变。

## 18. 0.21.6：统一 Magpie 官方喜鹊图标与显示名

- **图标统一**：`plugins/magpie-gateway/assets/icon.svg` 与 `assets/icon.png`（512×512，PNG ≤512 KB）改为 Magpie 官方喜鹊标志（`https://usemagpie.ai/img/magpie.svg`，viewBox `0 0 44 44`，`evenodd`）放在橙色渐变圆角主题底色上（`#ff8a3d` → `#e2440a`，沿用 WorkBuddy 的 Kettu 主题色风格），不再包含狐狸头。`sh.kettu/icon.svg` 改为同一官方喜鹊标志的单色剪影（`currentColor`，单 path，≤32 KB），同时用于 `sidebar.page`、`statusbar.item`（两个额度条）与 `island.item` 槽位；旧的 Codex 提供商标识文件已删除。`assets/lockup-light.svg`、`assets/lockup-dark.svg` 内嵌 96×96 新图标并只显示文字 `Magpie`；`assets/architecture.svg` 顶部小方块换成橙渐变白喜鹊缩略版并显示 `Magpie`。
- **去掉旧显示名**：`plugin.json` 的 `extensions["sh.kettu"].title`、`locales.*.title` / `about`、`dashboard` 视图标题、`description`、`.kettu/listing.json` 的 `name` / `locales.*.name`、README、插件 README 与相关注释中的旧双名显示名统一改为“Magpie”；顶层 `name`（`magpie-gateway`）与目录/包名保持不变。
- **状态条标识**：`quotaStatusItems` 不再为 codex / openai / ChatGPT 返回 `mark: "codex"`，条目统一带 `icon: "chart"`；面板预览在条目带 `provider` 时绘制单色 Magpie 喜鹊标志（不再使用 Codex 标识）。版本升至 0.21.6。
- **关于页与来源元数据**：`locales.zh-CN.about` 与 `locales.en.about` 改为完整 Markdown 介绍（`##` 小节标题、加粗引导句、`###` 小节、列表、表格与行内 `code`，不含 HTML/图片；字符数分别约 3,279 与 3,892，低于 Kettu 的 4,000 字符上限，只含 `\n` 与 `\t` 换行/缩进，`inject.test.js` 校验 `about.length <= 4000`）。`plugin.json` 与 `.kettu/listing.json` 的 `homepage` 改为组织地址 `https://github.com/FJCPC-EDU`，`repository` 保持 `https://github.com/FJCPC-EDU/kettu-magpie-connector`（Kettu 由此自动派生「反馈问题」为 `<repository>/issues/new`，「主页」与 `repository` 不同才显示）；`author.url` 保持组织地址，未新增 feedback 字段。本次改动并入尚未发布的 0.21.6，不再升版本。

## 19. 0.21.7：统一现代仪表盘视觉与增量渲染

- **设计系统**：`sh.kettu/ui/panel.html` 的样式重写为分层表面令牌：深色 `--canvas #0e0f12`、`--surface #15171a`、`--raised #1b1e22`、`--hover #22262b`、`--line #252a30`，浅色 `--canvas #f2f4f7`、`--surface #ffffff`、`--raised #f7f8fa`、`--hover #edf0f4`、`--line #e3e7ed`；圆角 14 / 10 / 7px，卡片内边距 14–16px、卡片间距 12–14px；主强调色深色 `#4c8dff`、浅色 `#3b82f6`（选中态、主按钮、分享条、图表高亮），数据分类色板 6 色（蓝 / 紫 / 青绿 / 橙 / 粉 / 黄）只用于图表、图例与能力/来源标签；额度四档语义色 `--ok / --warn / --high / --bad` 的明暗取值保持不变，仍与输入框状态条一致。Magpie 橙底喜鹊品牌标识保留在顶栏 26px 圆角方块中。KPI 数字 27px（宽屏 30px）`font-variant-numeric: tabular-nums`，小标签 11.5px。只保留 `transform`（刷新旋转、可达性箭头）与 `opacity`（忙碌态）过渡，不使用 `filter`、`backdrop-filter`、`canvas` 或外部图表库；静态 HTML 不含 `style` 属性与内联事件。
- **各模块重绘**：顶栏为品牌 + 更新时间 + 刷新，模块切换改为分段控件；工具行为分段控件、带图标的查找框与胶囊复选开关。额度页顶部 4–5 张 KPI 卡（供应商 / 账号 / 额度窗口 / 需关注（带占比条）/ 读取失败），供应商卡片显示品牌方块、胶囊标签；单窗口为醒目进度条（大号百分比 + 轨道 + 重置倒计时），多窗口订阅（如 5h / 7d）并排为两张窗口卡，余额供应商显示大号余额块，多账号明细按原规则默认收起。用量页 KPI 卡为调用 / 花费 / 积分 / Token 加迷你柱状图（按模型分布，峰值蓝色高亮）、缓存命中率加进度条；按模型卡片用纯 SVG 环形图 + 图例（前 5 个模型 + 其他 N 个模型，新增文案键 `others`）和横向分类色条行，保留美元 / 人民币切换、模型供应商图标、调用占比、Token 占比、输入/输出/缓存与命中率全部字段。模型页保留模型注入卡（协议、获取模型、一键注入、自动注入、状态与说明），模型数 ≤80 时使用能力胶囊卡片，>80 时改用紧凑目录行（同一组胶囊：供应商、上下文 / 输出上限 / 最大输入、能力分类色），避免 500 条目录撑大节点与布局。Skill（来源 → Skill → SKILL.md 原文）、MCP（服务 → 说明 / 字段 / 工具清单）、记忆（列表 → 正文 / 字段）统一为图标方块 + 标题 / 胶囊 / 摘要的行卡片与详情卡片；空态、未匹配、加载与错误态统一为带图标、说明与主按钮的状态卡。窄宽（320–420px 会话侧栏）与宽屏（插件页 / 左侧栏）均自适应：窄宽 2 列 KPI、单列卡片，宽屏 1120px 最大宽度居中、KPI 一行排开、额度卡片 2 列、模型卡片多列。
- **增量渲染与性能约束**：`panel.js` 改为轻量 vnode 增量补丁（`v` / `createNode` / `patchNode` / `patchChildren`，按 key 复用节点，属性 / 样式 / 文本只在变化时写入，子节点等长同序走快速路径）；`main`、`tiles`、`crumbs`、`preview` 从不整块清空，无 innerHTML / 外链 / 逐行事件闭包。行与卡片点击、注入按钮、协议选择、自动注入输入通过 `#main` 委托和 `actions` 表分发。查找框与工具行按模块只建一次；输入时保持同一个 input 节点与焦点，本地模块（额度 / 用量 / 模型）只补丁列表，服务端模块（Skill / MCP / 记忆）保持 300ms 防抖，切换模块时清除旧定时器；`compositionstart / compositionend / isComposing` 保证中文输入法拼写期间不过滤、不丢焦点。状态条预览按 `status / statusSecond / locale` 签名跳过无变化重绘，`syncChrome` 只写有差异的属性和文本；倒计时 `tick` 只更新 `.meter__meta` 文本节点。`document.visibilityState === "hidden"` 时自动刷新、倒计时与状态更新都不执行，隐藏期间收到的面板与状态消息标记为延迟，页面重新可见时 `visibilitychange` 再补丁一次。`renderPreview` / `renderMain` 在数据未变时零 DOM 写入。长时间目录（>80 个模型）用 `.model-list` 紧凑行并加 `content-visibility: auto; contain-intrinsic-size: auto 64px` 跳过屏外布局绘制。`panel-model.js` 仅新增 `balanceLabel`（余额 / Balance）与 `others`（其他 {n} 个模型 / {n} more models）两个双语文案键，数据来源与 RPC 均未改动。
- **自检数据**（无头 Edge 440×900 预览，非 Kettu 窗口）：未变化刷新 8 次 0 次 DOM 变更、接收 0.6–1.8ms；模块切换点击 0.8–4.1ms、接收 1.1–5.3ms；本地查找逐键 0.1–1.5ms、焦点保持、拼写期间列表不动；隐藏期间收到切换模块消息 0 变更，恢复可见后一次补丁 49 次变更并显示目标模块；100 条记忆刷新 0 变更、接收 5.8–8.9ms；500 个模型的极端目录 6,601 个元素，首次接收约 29ms，过滤逐键 8–15ms、焦点保持（5 次输入合在一个同步任务里会形成约 59ms 的合成长任务，单次用户按键任务在 16ms 内）。
隐藏期间可结算在途数据，但不执行刷新、不触碰任何 DOM：查找防抖定时器暂停并在恢复可见后按最后一次输入补发一次；隐藏时到达的列表 / 明细 / 状态消息只更新内存与忙碌标记，恢复时再同步 `data-busy`、查找框与内容；旧查询或旧模块的回包按 `sentRoute` 过滤，不覆盖更新后的输入；主题、语言变化在隐藏或尚未首次可见时只记录待应用，恢复后统一补丁一次；初始隐藏不发 `ready`、不渲染，直到首次可见。
- **测试与版本**：`test/panel.test.js` 的 P-014 同步 `$()` 动态 id 列表（`stack` 由页面生成、不再静态查表，剩余 `auto / only-bad / search / search-clear`），新增 P-016 静态回归：分层令牌、蓝色强调、tabular 数字、纯 DOM/SVG 图表、无 blur/canvas/内联样式与内联事件、只允许 transform/opacity 过渡、增量补丁函数与容器不清空、事件委托、IME 组合事件、隐藏暂停与延迟渲染、长目录紧凑列表。`test/support/mini-dom.js` 提供无外部依赖的假 DOM / 假定时器 / 可见性切换，P-017–P-019 可执行回归覆盖：初始隐藏不渲染不发 `ready`；切后台时未触发的查找防抖、主题 / 语言 / 状态变化与在途刷新回复均 0 次 DOM 变更，恢复时同步并只补发最后一次查找；过期与重复回包被忽略，新输入不被覆盖。`test/inject.test.js` 版本断言、`plugin.json`、根目录 README 徽章升至 0.21.7；`npm test` 共 127 项通过，`npm run validate` 通过。`plugin/assets/*` 与 `.kettu/screenshots/*` 未改动。

## 20. 0.21.9：设置 → 状态 改为 Kettu 原生详情视图

- **清单与动作**：`plugin.json` 的 `status` 从 `custom`（`entry` / `fallback`）改为 `{ "id": "status", "kind": "detail", "page": true, "icon": "info", "title": {...}, "description": {...} }`（中英双语，描述改为原生状态页含义）；`dashboard` 自定义视图、`sidebar.page` / `statusbar.item` / `island.item` 槽位与 `dashboard-list` 等保持不动，左侧栏与会话侧栏仍使用 `sh.kettu/ui/panel.html`。顶部新增 `actions`：`open-magpie-panel`（打开 Magpie 面板）与 `refresh-magpie-status`（刷新 Magpie 状态），由脚本 `action.run` 处理，前者返回 `{ open: { view: "dashboard" } }`，后者清除状态缓存并返回 `{ notice }`。
- **脚本**：`allViews` 增加 `status` 并标记 `viewKinds.status = "detail"`；删除 `PANEL_PAGE_VIEW` / `PANEL_VIEWS`，`ui.message` 只接受 `dashboard`（HTML 面板）。`viewData("status", params, { locale, inject })` 返回原生 detail 数据：`title: "Magpie"`、`icon: "info"`、`refreshSeconds: 60`；副标题与徽章区分已连接（success）/ 未配置（warning）/ 连接失败（danger），并在有注入记录时附带已注入 N 个模型（success）或注入失败（danger）徽章；字段依次为运行状态、网关地址（`mono`）、额度读数（N 个供应商 · N 个账号）、模型数、Skill（N 个来源 · N 个 Skill）、MCP 服务数、记忆（最近读取条数）、模型注入（已注入 N 个模型 · 协议 xxx · 可选自动注入间隔 / 上次注入失败 / 未注入）与插件版本（`PLUGIN_VERSION = "0.21.9"`，`mono`）；未配置（网关地址无效或缺少 API 密钥）时不发任何网关请求，连接失败或部分读取失败时给出中文或英文的可操作提示（如密钥权限、修复提示字段）。数据只用带缓存的只读读取（`listModels`、`readQuotas`、`listResources`、`recentMemory`），每次读取超时 5 秒、总预算 8 秒，超时回退到上一次统计；10 秒内的重复读取复用快照。`listResources` / `mcpTools` / 记忆查询适配器支持可选的 `timeoutMs` 参数，现有调用不传时行为不变。动作 `open-panel`（`primary: true`，`open: { view: "dashboard" }`）与 `refresh`：`viewAction("status", "refresh")` 删除 `quotas` / `mcp-tools` 缓存与状态快照并返回 `{ notice: "状态已刷新" / "Status refreshed" }`，随后 Kettu 重读 `view.data`。`dashboard` 自定义视图、状态条、灵动岛与其它原生视图行为不变。
- **文档与版本**：`plugin.json` 的 `description` 与 `locales.*.about` 中的「插件页是 HTML 面板」措辞改为「设置 → 状态 是 Kettu 原生状态视图，HTML 面板用于会话右侧面板与左侧边栏」；`locales.*.about` 仍 ≤ 4000 字符（zh-CN 约 3,413、en 约 3,989），`description` ≤ 2000 字符。根目录 `README.md` / `README.en.md` 徽章与视图表、`plugins/magpie-gateway/README.md`、`sh.kettu/ui/panel.html` 注释同步更新；`setup` 文档第 11 节补充说明。
- **测试**：`test/views.test.js` 更新 V-001 并新增 V-033–V-036（原生 detail 形状合法、中英文与模型注入、未配置、连接失败与修复提示、`view.action` 的 open/refresh、缺少资源库/记忆权限时的提示）；`test/panel.test.js` 的 P-015 改为校验 `ui.message` 拒绝 `status` 且 `view.data("status")` 返回 detail；`test/inject.test.js` 版本断言升至 0.21.9，并覆盖绑定层的 `view.data("status")`、`action.run` 与 `ui.message`。`npm test`（5 个文件）、`npm run typecheck`、`npm run validate` 全过。

## 21. 0.21.10：状态视图卡片内不再带按钮

- **脚本**：`statusView()` 的所有分支（已连接、未配置、连接失败、部分读取失败）返回的 detail 数据不再含 `actions` 字段，Kettu 不会在状态卡片内绘制任何按钮；`refreshSeconds: 60` 的自动刷新与卡片右上角 Kettu 自带的刷新图标保持不变。`viewAction("status", ...)` 删除无人调用的 `open-panel` 分支（顶层动作 `open-magpie-panel` 直接返回 `{ open: { view: "dashboard" } }`），保留 `refresh` 分支供顶层动作 `refresh-magpie-status` 清除 `quotas` / `mcp-tools` 缓存与状态快照并返回 `{ notice }`。
- **清单**：顶层 `actions`（`open-magpie-panel`、`refresh-magpie-status`）保持原样，由 Kettu 画在卡片下方；`status` 视图的 `description` 与 `locales.*.about` 去掉「快捷操作 / quick actions」按钮措辞，改为描述连接状态、字段与插件版本（`locales.*.about` 仍 ≤ 4000 字符，`description` ≤ 2000 字符）。版本号升至 `0.21.10`。
- **测试**：`test/views.test.js` 的 V-033、V-034、V-036 与 `test/inject.test.js`、`test/panel.test.js` 改为断言 `status` 视图不含 `actions`、顶层 `actions` 仍在、`viewAction("status", "refresh")` 与 `action.run` 的 `refresh-magpie-status` 可用；版本断言升至 0.21.10。

## 22. 0.21.11：插件包内的许可与第三方参考声明

- **随包许可**：新增 `plugins/magpie-gateway/LICENSE`（与根 `LICENSE` 相同的 MIT 全文，Copyright (c) 2026 FJCPC-EDU），Marketplace 分发的插件包自包含许可；`plugin.json` 的 `license` 仍为 `MIT`。
- **第三方声明**：新增 `plugins/magpie-gateway/THIRD_PARTY_NOTICES.md`，如实区分随包素材与仅作参考的项目：随包素材只有 Magpie 喜鹊标志图形（`assets/icon.svg`、`assets/icon.png`、`sh.kettu/icon.svg` 及图内嵌缩略图，取自 `https://usemagpie.ai/img/magpie.svg`；Magpie 名称与标志为 Magpie 官方标志，MIT 不授予商标权，本插件为社区独立实现、不代表官方）；`yetone/magpie`（MIT，Copyright (c) 2026 yetone，插件 API、网关协议与标志素材参考）与 `prgrmrwy/dsh-magpie-connector`（MIT，Copyright (c) 2026 prgrmrwy，连接器与界面边界参考）均未复制或移植源码；Kettu 插件 API 按公开文档使用（`@kettuai/plugin-api` 为 MIT；Kettu 宿主为 AGPL-3.0，本插件只以插件形式调用公开 API，不包含宿主源码）；附共用 MIT 许可全文与 yetone、prgrmrwy 的版权行。根 `README.md` / `README.en.md` 的「图标与许可 / Icon & license」与 `plugins/magpie-gateway/README.md` 补充链接与致谢说明。
- **版本与测试**：版本号升至 `0.21.11`（`plugin.json`、`PLUGIN_VERSION`、README 徽章、版本断言同步）；`locales.*.about` 未改动且仍 ≤ 4000 字符；`npm run validate` 会把两个新文件计入扫描（文件数与体积仍远低于上限）。

## 23. 0.21.12：输入框额度条整条信息完整显示

- **问题**：Kettu 把 `statusbar.item` 的 `text` 放在 `.k-slot-line__text`（`max-width: calc(130px * var(--ui-scale))`，超出显示省略号），`value` 没有宽度上限（schema ≤ 24 字符）。原来双窗口把 `text` 设为 `供应商 · 窗口`（如 `商汤小浣熊家族 · 5h`），长供应商名会把窗口甚至名称一起截断；单窗口的 80 字符长名同样被截。
- **字段分工**：`statusLine()` 的 `text` 只放供应商短名：`statusNameText` 按字符宽度估算（宽字符 2、其余 1，上限 18，约 9 个汉字或 18 个英文字符），超出时保留最多 17 宽度并加 `…`（截断时中文最多 8 个汉字 + `…`）；`value` 放窗口标签 + 百分比，双窗口中文 `5h 剩余 24%` / `7d 剩余 86%`、英文 `5h left 24%` / `7d left 86%`（已用模式为 `已用` / `used`），单窗口非总积分不带窗口名（`剩余 24%` / `left 24%`），总积分行 `总积分 剩余 70.81%` / `Credits left 70.81%`；窗口名过长时先截短标签并加 `…`，中英文 `value` 均 ≤ 24 字符。`detail`（悬停提示）保留完整供应商名、窗口名、刷新时间、重置倒计时与异常/缓存提示，用 ` · ` 连接，≤ 200 字符；钱包、额度未知与读取失败/空数据分支的 `text` 同样使用短名或短文案（`Magpie 额度` / `Magpie quotas`）。`tone`、`tier`、`provider`、`icon`、`progress` 字段不变。
- **测试与版本**：`test/panel.test.js` 的 P-001、P-003、P-004、P-006、P-015 同步断言，新增 P-020 覆盖长中文 / 英文供应商名、双窗口、单窗口、过长窗口名、总积分、钱包、额度未知与错误分支（中英文 `text` / `value` / `detail` 长度与内容）；版本号升至 `0.21.12`（`plugin.json`、`PLUGIN_VERSION`、README 徽章、版本断言同步）；`locales.*.about` 更新状态条说明后仍 ≤ 4000 字符（zh-CN 3,440，en 3,995）。

## 24. 0.21.13：输入框额度条双窗口合并成一行、恢复槽位喜鹊图标、悬停提示按重置时间显示

- **双窗口合并成一行**：`quotaStatusItems(groups, options)` 改为返回单个条目（隐藏时返回 `null`），`plugin.json` 删除 `quota-status-2` 槽位，只保留 `quota-status`；`quotasStatus` 只返回 `status`（移除 `second`），`panelMessage` 移除 `statusSecond`，`pushStatusSlots` 只推送 `quota-status`，`slot.item` / `slot.run` 不再处理 `quota-status-2`；面板 `panel.js` 移除 `status2` 预览行与 `STATUS_ICONS`。双窗口 `value` 由 `mergedStatusValue` 合成：中文优先完整词（`5h 剩余 24% · 7d 剩余 86%`，已用模式 `5h 已用 69% · 7d 已用 15%`），英文因 25 字符超出上限改用紧凑形式 `5h 24% · 7d 86%`；仍超出 24 字符时缩短各窗口标签并加 `…`（如 `windo… 50% · window… 90%`），极端情况下只留百分比。超过两个窗口仍取已用最多的两个并按供应商原顺序排列。单窗口、总积分、钱包、错误与空数据分支行为不变（仍为单个条目）。
- **单条进度取值**：条目只有一个 `progress`（0–100），取已用占比最高窗口在当前显示方式下的比例（剩余模式为剩余比例，已用模式为已用比例）；`tone` / `tier` 也按同一最已用窗口计算，保证与进度一致。
- **图标恢复喜鹊标志**：移除条目上的 `icon: "chart"` / `icon: "alert"` 覆盖（含 `slot.item` 异常分支），让 Kettu 使用槽位清单里的 `./sh.kettu/icon.svg`（Magpie 单色喜鹊标志）；面板预览统一绘制同一枚喜鹊标志。
- **悬停提示规则**：`detail` 只在被显示窗口带 `resetsAt` 时设置：单窗口 `刷新 HH:MM · 距 3h 20m`（英文 `Refreshed HH:MM · in 3h 20m`），双窗口 `刷新 HH:MM · 5h 距 3h 20m · 7d 距 4d 4h`（英文 `Refreshed HH:MM · 5h in 3h 20m · 7d in 4d 4h`）；只有部分窗口有重置时间就只写有的，到点写 `已到点` / `due`，≤200 字符；不再包含供应商名、窗口名重复、百分比或账号异常/缓存提示。全部没有重置时间（总积分、钱包、额度未知、读取失败、空数据）时不设置 `detail`，插件不添加任何额外内容，Kettu 默认 tooltip 保留。`island.item` 仍返回同一条目。
- **测试与版本**：`test/panel.test.js` 的 P-001、P-003、P-004、P-006、P-015、P-020 同步为单条目、合并 `value`、无 `icon`、`detail` 规则与 `quota-status-2` 移除断言，新增 P-021 覆盖部分窗口有重置时间、全部无重置时间、单窗口到期与中英文 `detail`；`test/views.test.js` 断言清单只含 `quota-status` 且图标文件存在，`test/inject.test.js` 覆盖单槽位推送、移除的 `quota-status-2` 不再响应及灵动岛仍正常；版本号升至 `0.21.13`（`plugin.json`、`PLUGIN_VERSION`、README 徽章、版本断言同步）；`locales.*.about` 更新状态条说明后仍 ≤ 4000 字符（zh-CN 3,503，en 3,996），`description` 1,991 字符。

## 25. 0.21.14：自绘面板背景铺满窗口、跟随 Kettu 主题

- **问题**：Magpie 面板（`dashboard` 自定义视图）在 `panel.html` 的 `:root` 与 `:root[data-theme="dark"]` 中自造了一整套浅色 / 深色配色（`--canvas`、`--surface`、`--raised`、`--hover`、`--line`、`--ink`、`--accent`、`--cat-*` 等），`body` 用自造 `--canvas` 铺整页，而 `html, body` 只有 `min-height: 100%`、`.app` 之外没有铺满高度的背景层。面板内容只占内容高度一小块，窗口拉高后下方露出 Kettu 宿主底色（与面板自造色不同），形成两段颜色；浅色 / 深色还与宿主主题脱节。
- **修复（只改样式，不改功能、不加轮询）**：`panel.html` 删除整个自造主题色与 `:root[data-theme="dark"]` 块，`:root` 只保留指向 Kettu 主题变量的别名并附 Kettu 浅色回退值（纯浏览器可预览）：`--page: var(--bg-app)`、`--surface: var(--bg-surface)`、`--raised: var(--bg-subtle)`、`--hover: var(--bg-hover)`、`--line: var(--border-default)`、`--line-strong: var(--border-strong)`、`--ink/ink2/ink3/ink4: var(--text-primary/secondary/tertiary/placeholder)`、`--accent: var(--focus)`、`--accent-strong: var(--primary-foreground)`、`--accent-soft: var(--primary-from)`、`--accent-line: color-mix(in srgb, var(--accent) 42%, transparent)`；四档状态色映射到 Kettu 的 `--success / --warning / --attention / --danger` 及 `--success-tint / --warning-tint / --danger-tint`（`--high-soft` 由 `--high` 14% 混出）；数据分类色 `--cat-1..6` 读取 `--focus / --merged / --agent-teal / --attention / color-mix(--danger 55%, --merged) / --warning`；主按钮用 `--primary-from / --primary-hover-from / --primary-foreground`。`html, body { margin: 0; height: 100%; min-height: 100vh; }`，`html { background: var(--page); }`（即 `--bg-app`），`body { background: transparent; color: var(--ink); }`，`.top` 吸顶条用 `var(--page)`，`.app` 仍最大 1120px 居中；卡片、KPI 块、胶囊、提示框等语义表面继续用自己的 `--surface / --raised / --hover` 别名（现来自 Kettu token）。移除 `:root { color-scheme: light dark; }` 与 `--on-accent`，不写 `prefers-color-scheme` 覆盖；Kettu 切换主题时更新 root 变量，页面即时跟随。品牌橙渐变（`#ff8a3d → #e2440a`）与白色喜鹊标记保留。
- **脚本（`panel.js`）**：主题完全由 Kettu 更新 root 变量决定，删除 `setThemeMode / applyThemeMode / applyPendingTheme / pendingTheme`、`onTheme` 监听与 `matchMedia("(prefers-color-scheme: dark)")` 回退，不再向 `<html>` 写 `data-theme`；隐藏页面的延迟恢复只剩语言、查找与忙碌态。未新增定时器或 DOM 写入。
- **测试与版本**：`test/panel.test.js` 的 P-014 改为断言 `--ok/--warn/--high/--bad` 别名到 Kettu `--success/--warning/--attention/--danger`；P-016 改为断言全部 token 别名、不再出现旧调色板值（`#0e0f12` 等）与 `var(--canvas)`、无 `:root[data-theme` 块、无 `prefers-color-scheme` / `color-scheme:`（CSS）且 `panel.js` 无 `data-theme / matchMedia / onTheme / pendingTheme`、`html, body` 撑满、`html` 用 `--page`、`body` 透明、`.app` 1120px 居中、卡片 / 块 / 胶囊 / 顶栏语义背景仍正常；P-017、P-018 改为断言 `data-theme` 始终不被页面设置且隐藏期间主题信号零 DOM 写入。`scripts/preview-panel.mjs` 的 `THEMES` 改为 Kettu 0.1.109 默认浅色 / 深色 token 实测值，供本地预览与截图与宿主一致；`.kettu/screenshots` 与 `assets/screenshots` 8 张截图重新生成。版本号升至 `0.21.14`（`plugin.json`、`PLUGIN_VERSION`、README / README.en 徽章与说明、版本断言同步）；`locales.*.about` 未改，仍 ≤ 4000 字符（zh-CN 3,503，en 3,996），`description` 1,991 字符。
- **验收（无头 Edge 159，临时脚本在系统临时目录）**：1400×900、1600×1400、900×1400 视口下分别注入 Kettu 深色（`--bg-app #141416` 等）与浅色（`--bg-app #ffffff` 等）变量，核对 `getComputedStyle(document.documentElement).backgroundColor == --bg-app`、`body` 为透明、`.app` 居中不溢出，并截图比对顶部与底部背景像素一致（深色 `#141416`、浅色 `#ffffff`，无两段色）。
## 0.22.0：Tier 3 原生伴随程序与原生能力

- **清单**：`version` 0.22.0；`permissions` 末尾加入 `native`（高风险）；`native` 块 `{ source: "https://github.com/FJCPC-EDU/kettu-magpie-connector", start: "demand", headless: true, programs: [{ platform: "win32", arch: "x64", path: "./sh.kettu/bin/magpie-companion-win32-x64.exe" }] }`；`kettu: ">=0.1.98"`；settings 追加 `exportDir`（folder）与 `importFile`（file）。`about` 中英文均 ≤ 4000 字符。
- **原生程序**：`native/magpie-companion/`（Go 标准库，CGO_ENABLED=0，`-s -w`，约 3.5 MB；Go 单测 `main_test.go`）。协议：hello/reply、带 id、未知类型忽略、立即 flush、stderr 进日志、stdin 关闭即退出；能力：`lan`、`probe`、`gatewayProbe`、`proxy`、`portIsFree`、`writeFile`、`readFile`、`copy`（Windows 剪贴板）；文本写入 ≤200000 UTF-8 字节、读取 ≤200 KB，文件名仅纯文件名（防 `..`/分隔符），导出路径必须是绝对文件夹。
- **脚本接线**（`sh.kettu/main.js` 的 Kettu binding）：懒启动 `native.start`、请求 id 关联、4 秒超时、`native.message` 回复、`native.exited` 后 1s/2s 有限退避最多重启 2 次（`down`/`stopped` 不重启，下个用户操作重试）；`createPluginApi({ native })` 暴露 `nativeStatus`、`lanInfo`、`portCheck`、`proxyInfo`、`gatewayProbe` 健康探测、`exportPayload`/`saveExport`、`importText`、`copyText`；没有 native 时全部返回 `NATIVE_UNAVAILABLE` 或 null，面板与状态页与 0.21.x 完全一致。
- **补齐的妥协点**：① 局域网/主机名（此前手册让用户填 `192.168.1.10`）；② 本机代理检测（解释 Kettu 对私有地址直连而其它工具可能走代理）；③ 网关健康探测（区分网关未运行与 401 密钥被拒）；④ 端口探测/占用（选择网关端口）；⑤ 导出到用户选择的文件夹（此前只能看面板或手工复制，custom page 无下载）；⑥ 导入本地文本 Skill/记忆（此前无法读取本地文件）；⑦ 复制到系统剪贴板（此前 custom view 无剪贴板权限）；⑧ 状态页显示本机局域网地址与探测结果。
- **面板**：`panel.js` 在收到 `native` 字段（`available: true`）时于每个模块顶部渲染「本机」卡（本机地址 + 复制 IP/全部 IP/主机名、代理、网关探测、端口探测、导出 md/json、导入预览）；0.22.1 起首屏先发 `panel`，诊断成功后再向同一 frame 发 `nativeStatus`，因此现有测试与无原生环境不变。`panel-model.js` 新增对应中英文案（P-010 通过）。
- **验证**：`test/native.test.js`（N-001…N-011：清单、真实 exe 协议与退出、真实 temp 目录导出/读取与越界拒绝、降级、状态/局域网/代理/端口、状态页健康提示、各模块导出、导入、复制、脚本 client 的启动/关联/超时/重启/降级、mini-dom 面板卡）；`native/magpie-companion` 的 `go test ./...`；`npm test` 144 项全过；`npm run validate` 与 `npm run typecheck` 通过。
- **限制**：只随包 Windows x64 exe（10 MB 发布包上限）；`path` 仅本地/文件夹安装；Windows 实测，Linux 未随包且未实测；`copy` 仅 Windows；`network.fetch` 对私有地址的直连/代理规则未改动（未声明新网络权限）。

## 0.22.1：一致性与边界

- 记忆：同一插件运行时按规范化正文串行查重与保存。必要查询失败不写入；不同设备、进程之间没有共享锁，Magpie 搜索最多 50 项，不能替代服务端原子查重。大响应缩页，面板、查找及导出标记部分结果。
- MCP：只按第一个 `__` 后的工具名查找；显示和调用仍用完整名称。目录不完整时不覆盖已有命令，完整刷新共用一次结果，统计并发最多 4 个工作者。模型的读取和注册分别复用本次目录；注入记录的协议与当前选择分开，旧记录不推断协议。
- 用量：推理 Token 是输出明细，不再重复累计。面板只接收最新序号的响应。技能与项目提示共享 5 项、每项 16000 字符、总计 32000 字符；提示放不下则留待下一条消息。
- 原生程序：状态页的 8 秒预算包含可选诊断；HTTPS 探测只表示 TCP 可连接，未验证网关类型。自动探测回复不重置两次重启上限。导出准备最多 20 秒，写入确认最多 9 秒，面板等待 30 秒；未确认时先检查目录。文件独占创建，重名依次加 `-2`、`-3` 等。Git 不存放 EXE，安装或测试前运行 `npm run build:native -- --all`，校验加 `--check`。

## 0.22.5 MCP 清单读取

- 面板经资源库读取 MCP Hub。只有 `tools/list` 使用 Kettu `network.open`、`network.read` 和 `network.close`，接收 JSON 或 `text/event-stream`。按 UTF-8 字节累计，整份清单最多 4 MiB、32 页、4096 项。通过资源库读取清单时各页默认共用 10 秒，独立读取清单时默认共用 15 秒。Skill、指令集及 `tools/call` 保留 256 KiB 上限。
- 后续请求只携带本次清单的游标和会话标识。读取时按完整工具名去重，读完后缓存名称和精简说明。查找只在同一工具名的后缀内匹配全部关键词。清单读取不会调用工具，分页失败时不更新命令映射。
- 面板消息给宿主的状态和偏好预留 64 KiB。超出消息预算会提示清单超限。资源库其他响应超限、JSON 无法解析、结构错误、RPC 错误、超时和分页不完整均有单独提示。
- 本地可运行 `node --test plugins/magpie-gateway/test/mcp.test.js`。用合成响应驱动实际的 Kettu 绑定、资源库、面板消息和重试，覆盖分块、游标、授权隔离和句柄释放。

<a id="native-quotas"></a>

## 原生套餐限额

Kettu 0.2.4 会忽略 `pooled.count` 小于 2 的标记。同一来源只要有汇总卡或标记为活跃的卡，其他卡就不再进入圆环候选。0.22.11 在存在可关联的单账号汇总时，省略这一来源所有卡的 `pooled` 标记。各卡标题保留真实账号数和异常统计，窗口合计、余额及供应商身份保持不变。插件不推断哪个模型正处于活跃状态。

0.22.10 更新：显示方式只在自绘“账号”栏目提供“Kettu用量与圆环”开关，控制原生用量页、套餐弹窗和主圆环。自绘账号/额度页始终汇总，进入或刷新默认折叠，展开查看全部账号；切换原生模式不改变分组、总数和展开状态。0.22.9 的 storage.panel.grouping 优先迁移，旧设置仅作缺省迁移，保存后只有 grouping 生效。快速切换会在宿主 5 秒限流后补发失效通知，保证最后选择刷新。

汇总按完整供应商 ID、指标、单位、模型范围和窗口类型加总，重置日期不参与分组；选最近有效未来重置时间，过期/无效日期不代表下次重置。比例按总已用/总容量计算，总积分不再加组成分项。只有百分比的订阅明确逐账号保留 5h/7d 窗口，不虚构容量。汇总卡携带 pooled.count、独立身份和经过相同上游核验的 route；标准窗口后缀与 ` · <上游> models` 用于宿主选卡。账号模式仍要求唯一可识别账号，汇总模式选择可用供应商总量，失败账号计数保留且不伪造为零。

只读真实数据回放：`node scripts/verify-quota-live.mjs <本地配置.json> 4186`。它只 GET 网关保存的额度和模型、使用进程内偏好并提供本地页面桥接，绝不调用模型或改写 Kettu 存储。它是代码回放和浏览器界面实测入口，不能作为真实宿主 quota.read、原生弹窗或圆环的实测证明。

Kettu 在清单的 `extensions["sh.kettu"].quotaSource` 找到 Magpie，调用 `quota.read` 取得 v1 卡片。用量页、套餐限额弹窗和侧边栏圆环复用这组数据。输入框的 `quota-status` 和原有面板独立显示，固定供应商与剩余量开关只影响原有显示。

| 网关读数 | Kettu 字段 | 说明 |
| --- | --- | --- |
| 5 小时、7 天 | `five_hour`、`seven_day` | `usedPercent` 表示已用百分比。只有剩余百分比时用 100 减去剩余值。重置时间转成 Unix 毫秒。 |
| 总积分、基础积分、额外积分 | `resource_pack`、`base_resource_pack`、`extra_resource_pack` | 分项用 ` · ` 标明范围，设置 `extraUsage`，避免把分项和总额相加。只有独立 Credits 时作为主积分包。 |
| 模型 Token | 以 `_usage` 结尾的分组键和 `models` | 保留每个模型的标识和单位。Kettu 0.2.1 的弹窗需要支持的窗口类型和带范围的标签，裸模型名会被过滤。 |
| 账户或窗口余额 | `balances[]` | 保留具体币种或积分单位。显式共享的钱包显示一次，金额相同的独立账户仍然各自显示。 |

网关的 `amount` 是已用量，`limit` 为总量。计数完整时按原始数量求比例，保留超用数量。纯文本、估算值、无上限和重置后尚未重读的窗口跳过。空结果返回空卡片列表，读取失败返回脱敏错误，有旧读数且 `readError` 非空时标为过期。

同品牌和邮箱按 SDK 规则调用本机 `crypto.sha256` 生成匿名 ID。重复读数保留较新的可用窗口和对应钱包。Kettu 可通过 `accountIdentityHash` 将匹配的原生订阅与插件卡片合并，全部合并后可能隐藏 Magpie 分组。多上游服务商中限定了模型范围的关联卡只在插件内去重，省略这个跨来源字段。否则宿主可能用更新的原生窗口替换范围，同时保留服务商关联，让其他模型选中这张卡。Kettu 0.2.1 每个来源最多接收 64 张卡，每张卡最多 16 个窗口和 8 条余额。

在用量页开启「计入主圆环」或在弹窗开启「主圆环」。没有原生订阅卡时宿主自动计入。Kettu 0.2.4 的 `quota.read` 只提供刷新原因、强制标志和时间。宿主按当前主机、`route.providerId` 和模型选择适用的卡。如果当前模型所属上游没有可用窗口，圆环和套餐弹窗入口可能一起隐藏。仍可在 Magpie 账号页查看读取状态。Magpie 不声明 `active`，不修改模型路由。

- 插件通过 `providers.list` 只读核对服务商。本插件注入的服务商需要最近成功的注册结果、协议和网关端点一致。内置 Magpie 预设的 Anthropic 根地址和 Chat 的 `/v1` 也可识别。出现多个候选时不关联。
- 当端口不同时，仅接受同一内网 IPv4 地址的 HTTP 预设，服务商 ID 和预设 ID 均须为 `magpie`，端点须为默认 3425 端口的根地址和 `/v1`。目录中的所有模型须已启用，且至少有两个上游的启用模型完整通过核验。所有请求仍发往用户配置的网关。
- 两种模式都按上游核验启用模型。目录中遗漏的模型若有明确的 `上游/模型` 前缀，只取消所属上游的关联。若缺失项无法归属，则取消全部关联。即使仅剩一个已核验上游，只要还有其他启用的上游，仍保留模型范围并禁用该卡跨来源合并。
- 网关 `GET /v1/models` 的 `owned_by`、完整模型 ID 的上游前缀和额度条目的 `provider` 要一致。每个上游只关联一个具有有效窗口的账户。多账户时要求唯一的 `last` 标记，该标记可能来自其他客户端。空错误卡、过期卡和纯余额卡不参与匹配。
- 多上游时用 ` · <上游> models` 标明账户窗口的模型范围。Kettu 对 `models[]` 可能回退到同系列的模型，所以前缀会相互混淆、范围已限定或无法安全表达时，保留原卡并跳过关联。目录单独缓存 60 秒，匹配最多等待 2 秒。失败时仍返回额度卡。

宿主刷新间隔为 60 秒，读取与原面板共用 `GET /v1/magpie/quotas?kept=1`。手动刷新跳过缓存。单次网关请求最多等 5 秒，整个原生事件最多等 8 秒。更改连接设置、执行刷新状态动作或成功刷新账号页和额度页后通知宿主，`quota.invalidate` 每 5 秒至多一次。首次成功回调及卡片关联变化时记录卡片、窗口、钱包、带关联卡片和汇总卡片的数量。`provider matches` 表示带服务商关联的卡片数，宿主还要筛选来源及当前模型。

离线回归运行 `node --test plugins/magpie-gateway/test/quota.test.js`。协议见 [Kettu 的额度源指南](https://www.kettu.sh/docs/plugins/slots.md#quota-source) 和 [后端 API](https://www.kettu.sh/docs/api/backends.md)。
