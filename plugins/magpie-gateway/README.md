Magpie · 喜鹊与狐狸把局域网里的 Magpie 网关接入 Kettu：在会话右侧的插件面板中，以只读方式查看额度、模型、Skill、MCP、记忆和今日用量，并把 7 个工具交给智能体调用。

可以看到什么：
- 额度：按供应商汇总总积分或余额，显示剩余/已用百分比和重置倒计时；ChatGPT 这类多窗口订阅保留 5h 和 7d 两个独立窗口。只读取网关保存的读数，不向供应商刷新。
- 模型：网关当前的模型目录；标签依次是供应商、上下文、输出上限三个，下面的小字是分组/模型 id 和完整能力（推理最高档位、工具、图片、音频、视频、PDF 等）。
- Skill：按来源（仓库）收纳 Magpie Library 里的 Skill；先列出各来源及 Skill 数量（每页 10 个）；列表第一行是“查找 Skill”行，点它打开带文字输入框的表单，可按名称、介绍或来源查找全部或单个来源；点进来源后列出该来源的 Skill（每页 10 条），可阅读 SKILL.md 原文。
- MCP：MCP Hub 里的 MCP 服务，可以查看工具清单和今日调用次数；每页 10 条，可翻页；列表第一行的“查找 MCP”行按 MCP 工具名查找（不按服务名）。
- 记忆：网关里的有效记忆，以“原因”作标题、详细正文作下方小字，标题后显示中文类型（如“事实”）、层（全局 / 项目 / Bot）与 Magpie 标签（隐藏保留标签）；Kettu 来源显示为不带 # 的橙色 `kettu` 标签，项目层显示具体项目 key 的红色标签；不显示 Magpie 的 scope；每页 10 条，可翻页；列表第一行的“查找记忆”行可按正文、原因、类型或标签查找。
- 用量：今天的调用次数、花费、积分与 Token 统计，按模型列出；汇总行和模型行全部用标签显示（货币与金额、积分、调用次数与 Token、输入/输出/缓存及缓存命中率百分比），没有副标题小字；点击用量页的汇总行可以切换美元 / 人民币，按汇率换算花费。

每个模块列表的底部动作依次是六个模块按钮（额度、用量、模型、Skill、MCP、记忆，当前模块带勾选，点一下直接切换模块）、查找生效时的“清除查找”和多页时的“上一页 / 下一页”（Skill 来源列表把“返回 Skill”放在最前，再“清除查找”和翻页）。除额度页外，模型、用量、Skill、MCP 与记忆每页 10 条；Skill、Skill 来源、MCP 与记忆的“查找”行固定在列表第一行，不占每页 10 条的名额；用量页第一行固定是“今日用量”汇总行，下面模型每页 10 条。Skill 与 MCP 是两个独立模块，不再有资源库按钮或合并列表；Skill 模块先按来源收纳，再点进来源查看其中的 Skill。

通过网关使用 Magpie 技能：
只要消息里包含 Magpie（不区分大小写），插件就会通过 Kettu 的 session.beforeSend 钩子查找技能：可写“用 Magpie 的技能 ponytail 来实现”“用 Magpie 的 ponytail”（“技能”可省略）“使用 Magpie 技能 magpie-sessions”；消息中单独出现、与当前 Magpie Library 技能名相同的英文单词也算技能名。命中的技能通过网关 MCP 路由的 get_skill 读取 SKILL.md，并附加到这条消息上；不下载或保存技能文件夹到本机。最多附加 5 个；只有 Magpie、没有技能名时不附加内容。

安装与配置：
在 Kettu 的市场里搜索 Magpie 安装，或在「市场 → 已安装」里从文件夹安装本仓库的 plugins/magpie-gateway 目录。安装后在插件设置里填写 Magpie 网关地址（例如 http://192.168.1.10:3425）和 Magpie 网关 API 密钥（在 Magpie 中创建的网关密钥，保存在 Kettu 的系统钥匙串中）。读取 Skill 与 MCP 需要密钥具备「可写资源库」权限，读取记忆需要「任何电脑可用记忆」权限；额度、模型、用量与 MCP 调用次数用普通网关密钥即可。插件页的「状态」顶栏显示今日概览（模型数、账号额度、今日调用与今日花费），下面直接显示额度面板（默认额度模块，底部同样是六个模块按钮，直接切换模块）。

智能体工具：
list_models、list_quotas、get_usage、list_resources、read_skill、query_memory 与 invoke_model，在 Kettu 中通过自带的 MCP 服务暴露为 magpie_gateway__<工具名>。只有 invoke_model 会向网关发送一次对话请求并消耗额度。

Kettu 记忆：
在 Kettu 的「设置 → 记忆」里可以选择「Magpie 记忆」作为 global / project / bot 层的后端。Magpie 的 scope 不使用（Docker 部署下只有「所有地方」）：通过 Kettu 记忆后端新建的记忆都会自动带普通来源标签 `kettu`；全局层不带项目/Bot 保留标签，项目层另外带 `kettu-project-<key>`，Bot 层另外带 `kettu-bot-<id>`，一条记忆可以带多个项目标签。直接使用 Magpie Memory 工具创建的记忆不经过此插件，因此不自动加 `kettu`。Kettu 写入的记忆在 Magpie 里 kind 为事实、来源为 kettu；删除在 Magpie 里是归档（memory_forget）。同一文本不能同时放在两层：Magpie 在所有地方内按文本合并，跨层重名时新增返回 duplicate；读取、更新、删除会先在当前层重新查找，在 Magpie 里改过或归档后立即生效；会话启动记忆最多 20 条并把截断前的总数告诉 Kettu。

隐私与安全：
- 插件声明 tools、network.custom、network:open.er-api.com、prompt.attach 和 sessions.content 权限：网关请求只会访问你填写的那个网关地址，不跟随重定向；只有在面板选择人民币显示时，才会向 open.er-api.com 请求美元兑人民币汇率（不带任何密钥），失败时使用 7.2 的默认汇率。prompt.attach 与 sessions.content 只用于 session.beforeSend 钩子查找消息里的 Magpie 与技能名并附加技能内容，消息原文不会保存或外发。
- 网关密钥只放在发往该网关的 Authorization 请求头里，不会出现在界面、日志或工具返回值中；list_quotas 不包含账号名称。
- 面板视图只发出只读请求；只有主动调用 invoke_model 工具时，才会向网关发送一次对话请求并消耗额度。选择 Magpie 记忆后，Kettu 自己的记忆操作（remember / update_memory / forget_memory）会写入 Magpie 共享记忆。
- 插件在 Kettu 的 QuickJS 沙箱中运行，不直接读取文件、不调用 shell、不使用 Node 模块。
- 插件不修改 Kettu 的模型配置；模型注入由 Kettu 自带的 Magpie 供应商预设完成。

已知限制：
- Kettu Tier 2 列表每行最多 4 个原生标签、每个最多 40 个字符，不能显示自定义图片，也没有原生进度条字段。
- 除额度页外，模型、用量、Skill、MCP 与记忆每页显示 10 条，底部动作依次是六个模块按钮、查找生效时的“清除查找”和多页时的“上一页 / 下一页”（Skill 来源列表先“返回 Skill”，再“清除查找”和翻页）；切换模块或刷新回到第一页。
- 手机端按 Kettu 手机端源码适配，没有在真机上目测：iOS 面板只画前两个列表动作，Android 插件页不画列表动作、也不跟随行的 open，所以 iOS 面板底部只能看到前两个动作（额度 / 用量两个模块按钮），Android 插件页不画列表动作、也无法在卡片里切换模块；Android 面板在列表超过 8 行时会自动显示筛选框。从查找行、详情页和表单返回时都会回到原来所在的视图并保留查找关键词（从来源打开的 Skill 会回到该来源）。
- 记忆最多读取 50 条（网关 memory_search 的上限），每页显示 10 条。
- Kettu 记忆后端受 Magpie memory_search 50 条上限影响，列表看不到第 50 条以后；响应超过 256 KiB 时会自动减少条数重试，单条超过 256 KiB 无法读取；没有按 id 读取，当前层找不到时用缓存条目的首行做带标签查询；清空描述不会清掉 Magpie 已有 why；Kettu 写入的记忆 kind 为事实，项目与 Bot 层靠保留标签区分；同一文本不能跨层存在（返回 duplicate）；归档后再次删除返回 deleted: false；无关键词列表和会话记忆按更新时间从新到旧，带关键词搜索保持 Magpie 相关度顺序。
- MCP 详情只显示工具清单与今日调用次数，不显示 Magpie 管理端的 MCP 地址、传输方式或登录状态。
- 面板刷新由 Kettu 控制，当前插件视图接口没有定时自动刷新；点击右上角刷新、切换模块或在插件设置变更后会重新读取。
- Kettu Tier 2 插件不能在运行时注册 MCP 服务器；要在 Kettu 里直接使用 Magpie 的 MCP 工具，请在 Kettu MCP 库手动添加 http://<网关地址>/mcp/magpie/hub，请求头 Authorization: Bearer <网关密钥>。
