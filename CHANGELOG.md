# Changelog

## 0.22.12 — 模型条件查找与目录优化（2027-01-02）

- 智能体的 `list_models` 支持多关键词、最小上下文长度和分页，可按模型 ID、名称、供应商及中英文能力词组合查找。筛选结果返回匹配总数和下一页位置；不传参数时保留原有完整目录格式。
- 统一识别网关的 `context_window` 与 `context_length`，面板和模型筛选均能显示或使用实际报告的上下文长度；无效的上下文及输出上限不作为有效容量。
- 原生账号卡片的品牌编号改为一次计数，减少重复遍历；保留账号顺序、匿名标识、额度归属与汇总行为。
- 补充模型筛选、分页、参数边界、调用者身份和完整目录授权回归。无新增权限或依赖。详见 [模型查找指南](docs/model-discovery.md)。

## 0.22.11 — 修复主圆环遗漏可用额度（2027-01-02）

- 汇总模式下，同一网关同时有单账号和多账号供应商时，Kettu 仍能选中匹配的单账号汇总。各供应商的合计和账号数保留。
- 两种模式均按上游核验模型。某个模型从目录消失时，只排除所属上游。账号模式仍要求能唯一确定账号。当前上游缺少可用窗口时，不借用同名模型的额度。
- 自绘账号页和额度页刷新成功后都会通知 Kettu 重读。服务商关联变化也会更新插件日志。显示方式和折叠行为保持不变。

## 0.22.10 — 汇总圆环与独立账号栏目（2027-01-01）

- 汇总卡通过已核验的服务商、上游模型范围和标准窗口参与 Kettu 用量页、套餐弹窗及主圆环；保留独立匿名身份，避免跨供应商匹配。
- 显示方式仅放在自绘“账号”栏目，标为“Kettu用量与圆环”；迁移旧选择，移除插件设置及额度页的重复入口。自绘账号与额度页始终按供应商汇总，进入或刷新默认折叠，展开可查看所有账号。
- 同指标、单位、模型及窗口类型的绝对容量跨重置日期合计，按总已用/总容量计算比例，只保留最近未来重置时间；过期及无效日期不作为下次重置。纯百分比订阅保留逐账号窗口，不虚构容量。

## 0.22.9 — 供应商额度汇总与账号切换（2027-01-01）

- 初次加入供应商汇总与账号切换；其入口、跨日期合计和主圆环行为已由 0.22.10 修正，当前行为以上一节为准。

## 0.22.8 — 修正主圆环的模型归属（2027-01-01）

- 核对本插件的注入记录或 Kettu 的 Magpie 预设，再用网关模型目录确认每条路由的上游。支持同一局域网主机上保留默认端口的 Magpie 预设，要求启用的完整模型目录与网关一致。
- 每个上游单独选取可用账户。同名模型不能借用其他上游的窗口。无法确定归属、目录读取超时或缺少有效窗口时，保留用量页和弹窗中的原有读数。无新增权限。

## 0.22.7 — 智能体按名称查找 MCP 工具（2027-01-01）

- list_mcp_tools 支持多关键词过滤与分页。智能体可按匹配总数和下一页位置分批读取，减少大清单占用的会话上下文。只传服务名时保持原有返回格式。
- 面板和智能体共用工具名匹配规则。仅为当前页截取工具说明，不增加权限或依赖。
- 从市场版 0.22.5 升级后，也可在 Kettu 用量页和套餐限额弹窗查看 Magpie 额度，详情见下方 0.22.6 说明。

## 0.22.6 — Kettu 原生套餐限额（2027-01-01）

- Magpie 通过 `quotaSource` 接入 Kettu 用量页、左下角套餐限额弹窗和可选主圆环。按账户提供订阅窗口、总积分与分项、模型 Token 限额和钱包余额。
- 原生额度与面板共用已授权的只读请求及 60 秒缓存。使用本机摘要合并同品牌同邮箱的读数，保留独立钱包。没有新增权限，模型注册、用户路由和原生伴随程序保持不变。

## 0.22.5 — MCP 工具清单读取修复（2026-12-31）

- 只读的 `tools/list` 支持分块读取 JSON 和事件流，按游标翻页并去重。大于 256 KiB 的清单可正常显示，其他接口保持原有限制。
- MCP 面板区分清单超限、JSON 解析失败、结构错误、网关报错、超时和分页未完成。失败时可以重试或等待自动刷新，未读完的清单不会写入缓存或覆盖命令映射。
- 支持用空格分隔多个关键词查找同一个工具名，忽略英文大小写。插件权限和原生伴随程序没有变化。

## 0.22.4 — 多关键词查找与栏目切换（2026-12-31）

- 额度、用量和模型支持用空格组合关键词。例如在模型页输入 `OpenAI 工具`，可同时按供应商和能力查找。英文不区分大小写，也支持连续空格和全角空格。
- 三个栏目分别记住当前面板内的查找词。切换回来可继续查看，清除时只影响当前栏目。查找词不发往网关，关闭面板后不持久保存。
- 额度按同一供应商、账号和窗口逐层匹配，避免把不同账号的关键词拼在一起。用量占比仍以全部用量为基准。
- 整合 0.22.3 的面板清理，移除六个栏目及网关错误页中的「本机」卡片，保留原生伴随程序和状态视图。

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
