Magpie · 喜鹊与狐狸把局域网里的 Magpie 网关接入 Kettu：在会话右侧的插件面板中，以只读方式查看额度、模型、资源库、记忆和今日用量，并把 7 个工具交给智能体调用。

可以看到什么：
- 额度：按供应商汇总总积分或余额，显示剩余/已用百分比和重置倒计时；ChatGPT 这类多窗口订阅保留 5h 和 7d 两个独立窗口。只读取网关保存的读数，不向供应商刷新。
- 模型：网关当前的模型目录，标注供应商、上下文长度、最大输出，以及推理、工具、图片、音频、视频、PDF 等能力标签。
- 资源库：Magpie Library 里的 Skill、指令集和 MCP 服务；可以阅读 Skill 的 SKILL.md 原文、查看 MCP 服务的工具清单和今日调用次数。
- 记忆：网关里的有效记忆，可查看正文、类型、范围、更新时间和原因；每页 10 条。
- 用量：今天的调用次数、花费、积分与 Token 统计，按模型列出。

安装与配置：
在 Kettu 的市场里搜索 Magpie 安装，或在「市场 → 已安装」里从文件夹安装本仓库的 plugins/magpie-gateway 目录。安装后在插件设置里填写 Magpie 网关地址（例如 http://192.168.1.10:3425）和 Magpie 网关 API 密钥（在 Magpie 中创建的网关密钥，保存在 Kettu 的系统钥匙串中）。读取资源库需要密钥具备「可写资源库」权限，读取记忆需要「任何电脑可用记忆」权限；额度、模型、用量与 MCP 调用次数用普通网关密钥即可。插件页的「状态」只显示一行今日概览（模型数、账号额度、今日调用与今日花费），并可打开额度面板。

智能体工具：
list_models、list_quotas、get_usage、list_resources、read_skill、query_memory 与 invoke_model，在 Kettu 中通过自带的 MCP 服务暴露为 magpie_gateway__<工具名>。只有 invoke_model 会向网关发送一次对话请求并消耗额度。

隐私与安全：
- 插件只声明 tools 和 network.custom 权限，只会访问你填写的那个网关地址，不跟随重定向。
- 网关密钥只放在发往该网关的 Authorization 请求头里，不会出现在界面、日志或工具返回值中；list_quotas 不包含账号名称。
- 面板视图只发出只读请求；只有主动调用 invoke_model 工具时，才会向网关发送一次对话请求并消耗额度。
- 插件在 Kettu 的 QuickJS 沙箱中运行，不直接读取文件、不调用 shell、不使用 Node 模块。
- 插件不修改 Kettu 的模型配置；模型注入由 Kettu 自带的 Magpie 供应商预设完成。

已知限制：
- Kettu Tier 2 列表每行最多 4 个原生标签、每个最多 40 个字符，不能显示自定义图片，也没有原生进度条字段。
- 记忆最多读取 50 条（网关 memory_search 的上限），每页显示 10 条。
- MCP 详情只显示工具清单与今日调用次数，不显示 Magpie 管理端的 MCP 地址、传输方式或登录状态。
- 面板刷新由 Kettu 控制，当前插件视图接口没有定时自动刷新；点击右上角刷新、切换模块或在插件设置变更后会重新读取。
- Kettu Tier 2 插件不能在运行时注册 MCP 服务器；要在 Kettu 里直接使用 Magpie 的 MCP 工具，请在 Kettu MCP 库手动添加 http://<网关地址>/mcp/magpie/hub，请求头 Authorization: Bearer <网关密钥>。
