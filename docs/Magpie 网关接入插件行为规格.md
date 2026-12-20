# Magpie 网关接入插件：行为规格

**阶段：** Spec（仅定义行为；本阶段不修改项目文件）  
**目标：** 为后续 Tests / Implementation 提供一例对应一个测试的行为合同。  
**目标网关：** `http://192.168.1.10:3425`（精确 origin，HTTP、内网、自定义端口）  
**凭据原则：** 仅从项目目录内用户提供的本地凭据文件读取；凭据文件不进入插件源码、不进入测试夹具、不提交远程；日志、错误和返回值不得回显密钥。

## 1. 术语与边界

- **网关配置**：可配置的精确 origin，默认值为 `http://192.168.1.10:3425`；实现必须拒绝隐式改写到其他主机、协议或端口。
- **网关凭据**：项目目录内的本地凭据文件。文件路径由项目约定定义，不能硬编码密钥值；读取失败必须给出不含秘密的可操作错误。
- **模型接入**：通过网关的 OpenAI 兼容模型目录读取能力，并将模型标识原样暴露给 Kettu；已知文档接口为 `GET /v1/models`。
- **资源库接入**：读取/同步 Magpie library 中已被网关公开的指令、MCP 配置、Skill 与插件元数据；不能把本机未公开的文件系统内容当成 API 事实。
- **Skill 接入**：Skill 是包含 `SKILL.md` 的目录；插件只消费网关实际返回的 Skill 元数据/内容或受支持的打包入口，不自行扫描网关主机文件。
- **记忆接入**：仅在网关/文档实际提供并被凭据授权的记忆接口存在时启用；若发现阶段确认没有公开的记忆 CRUD/检索接口，插件必须报告“不可用/未发现接口”，不得伪造端点或把会话上下文冒充持久记忆。
- **Kettu 运行时**：Tier 2 单文件沙箱脚本 + 声明式 manifest。网络使用 `network.custom`，仅允许用户填写的精确 origin；密钥使用 `settings` 的 `secret` 或本地凭据适配层，不写入源码。

## 2. 对外能力合同

1. 插件安装/校验时检查 `plugin.json`、Kettu 扩展声明、脚本入口、权限和目标 origin；不执行网络请求。
2. 插件首次调用时从本地凭据适配层取得凭据，调用网关健康/能力探测；凭据内容只存在于请求构造和必要的内存生命周期中。
3. 模型、资源库、Skill、记忆能力分别返回结构化结果，并区分“空结果”“未授权”“接口不存在”“网络失败”和“响应格式错误”。
4. 对未知字段保持向前兼容：读取已知字段，忽略未知字段；不得因服务端增加字段而失败。
5. 用户关闭插件后不再发起请求；已有本地配置保留。卸载清除插件自己的 storage，但不得删除用户凭据文件或 Magpie 资源。
6. 插件不做外部发布、部署、删除远程资源、修改其他 Agent 配置或导入第三方资源。

## 3. 可直接转成测试的实例

每个实例应成为一个独立测试；带“集成”标签的测试使用本地 mock 网关，不访问真实局域网，除非另有明确的手动验证。

### A. 包结构、校验与凭据

**S-001 [单元] 最小有效包通过检查**  
Given 一个包包含有效 `plugin.json`、`sh.kettu/main.js`，扩展声明 `format: 1`、`api: 1`、脚本入口存在，文件路径无越界/符号链接，权限仅声明所需网络与设置能力；when 运行项目要求的本地 validate/marketplace 检查；then 检查通过，且不发起网关请求。

**S-002 [单元] 缺入口被拒绝**  
Given manifest 声明 `sh.kettu/main.js` 但文件不存在；when validate；then 失败并指出缺失入口，不执行脚本、不联网。

**S-003 [单元] 非法路径被拒绝**  
Given 包含 `../outside.js`、符号链接或非法文件名；when validate；then 失败并指出路径问题，不能读取包外文件。

**S-004 [单元] 过宽网络权限被拒绝或标记**  
Given manifest 使用任意公网域名权限，或 `network.custom` 未绑定到精确的用户配置 origin；when validate；then 失败（或按项目校验器约定产生阻断告警），不得允许访问任意主机。

**S-005 [单元] 源码不含秘密**  
Given源码、manifest、README、测试和 fixture 中出现疑似 API key/token 字面量；when secret scan/validate；then 失败并定位文件，测试使用环境注入的假凭据占位符或 mock secret，不打印其值。

**S-006 [单元] 合法本地凭据文件被读取**  
Given凭据文件存在、权限/格式符合约定，包含网关认证信息；when插件首次执行受保护请求；then请求使用该凭据，功能成功，日志只记录“凭据已加载”或摘要状态，不记录 token。

**S-007 [边界] 凭据文件不存在**  
Given配置路径不存在；when执行任一需要认证的能力；then返回 `CREDENTIALS_MISSING` 类错误，说明配置路径和安全配置方式，不请求网关，不泄露文件内容。

**S-008 [边界] 凭据文件为空或 JSON/字段无效**  
Given文件为空、不是合法 JSON、根值不是对象、缺少认证字段或字段类型错误；when加载；then返回 `CREDENTIALS_INVALID`，不发送部分凭据请求，不把解析堆栈/内容回显。

**S-009 [安全] 凭据文件位于包外且不可被沙箱直接读取**  
Given Kettu Tier 2 运行时禁止文件系统访问，但项目约定凭据文件位于项目目录；when插件运行；then插件通过宿主声明的安全凭据适配层/设置注入获得引用或值；若适配层未提供则返回明确的 `CREDENTIALS_BRIDGE_UNAVAILABLE`，绝不尝试 `fs`、Shell 或路径穿越。

**S-010 [安全] 凭据不进入持久状态**  
Given成功加载一份凭据；when检查插件 storage、诊断日志、错误对象和缓存；then不含原始凭据或可逆编码副本，仅可有非敏感的配置版本/加载时间。

### B. 网关地址、请求与错误分类

**S-011 [单元] 默认 origin 精确生效**  
Given未配置 origin；when构造请求；then目标为 `http://192.168.1.10:3425`，API 路径按接口合同拼接，不能自动改成 `127.0.0.1`、`3425`、HTTPS 或其他端口。

**S-012 [单元] 自定义 origin 仅允许明确配置值**  
Given用户设置另一个明确的 HTTP/HTTPS/WS/WSS origin；when连接；then仅访问该精确 origin；任何重定向到未授权 origin 都被拒绝或报告，不跟随到第三方主机。

**S-013 [边界] origin 含路径、查询、片段或空值**  
Given origin 为空、包含 query/fragment、路径不是允许的 base origin、或包含控制字符；when校验；then返回 `CONFIG_INVALID`，不发请求。若 Magpie 文档要求 `/v1` 由调用方拼接，则 base origin 不重复拼 `/v1`。

**S-014 [集成] 正常认证请求**  
Given mock 网关在目标 origin 响应成功，凭据有效；when发送模型/资源请求；then认证头使用凭据文件声明的格式，响应按 JSON 解析，成功结果不包含认证头。

**S-015 [集成] 连接超时/拒绝/DNS 或网关离线**  
Given网关不可达、连接被拒绝、超时或 DNS 失败；when请求；then返回 `GATEWAY_UNAVAILABLE`，包含目标 origin、能力名称和重试建议，不泄露凭据；不无限重试。

**S-016 [集成] HTTP 401/403**  
Given网关返回 401 或 403；when请求；then返回 `AUTH_UNAUTHORIZED`，提示检查本地凭据和权限；不把 token 放进错误文本，不把该错误误报为“空数据”。

**S-017 [集成] HTTP 404/405：接口不存在**  
Given网关对某能力端点返回 404 或 405；when请求；then该能力标记为 `UNSUPPORTED`/`ENDPOINT_NOT_FOUND`，其他已成功能力仍可用；插件不自动尝试未文档化的写入端点。

**S-018 [集成] HTTP 429/5xx**  
Given网关返回 429 或 500–599；when请求；then返回 `GATEWAY_RATE_LIMITED` 或 `GATEWAY_SERVER_ERROR`，保留非敏感状态码/Retry-After（若有），按固定上限重试或交给调用方；不得造成请求风暴。

**S-019 [集成] 响应过大、非法 JSON 或未知 schema**  
Given响应超过 Kettu 网络文本限制、body 截断、非法 JSON、数组/对象类型不符或缺少必需字段；when解析；then返回 `RESPONSE_INVALID`，丢弃该结果，不执行未知字段中的指令/代码；错误中只含端点与字段路径摘要。

**S-020 [单元] 未知响应字段向前兼容**  
Given有效响应增加未识别字段；when解析；then已知字段仍成功返回，未知字段被忽略，不做深度对象相等校验。

### C. 模型能力

**S-021 [集成] 读取模型列表**  
Given `GET /v1/models` 返回合法模型目录；when调用“列出模型”；then返回模型 `id`、显示名/能力等已知字段，保留 Magpie 的 `provider/model` 标识，不凭显示名改写 id。

**S-022 [边界] 模型列表为空**  
Given `GET /v1/models` 成功但数据为空；when列出模型；then返回成功的空列表和可解释状态，不当作网络错误。

**S-023 [边界] 模型 id 含斜杠、Unicode 或未知能力值**  
Given模型 id 为 `provider/model`、含 Unicode，或服务端增加新能力枚举；when解析；then id 原样保留，未知枚举映射为 `unknown`，不拼接第二次 provider 前缀。

**S-024 [集成] 选择模型发起请求**  
Given用户选择 S-021 返回的模型 id；when调用模型代理能力；then请求的 model 字段与该 id 完全一致，网关响应被转换为 Kettu 约定的成功/流式结果；不能接受未从目录返回且未明确允许手填的模型。

**S-025 [集成] 指定账号 pin（若后续 API 研究确认支持）**  
Given账号目录返回非秘密 `pin` 且用户明确选择账号；when请求；then按文档使用 `X-Magpie-Account` 并进行 URL 编码；pin 不作为网关密钥持久化，不在日志中出现。若本插件版本未实现该可选能力，必须报告未启用，而不是静默忽略用户选择。

### D. 资源库与 Skill

**S-026 [集成] 读取已公开资源库清单**  
Given mock 网关返回文档确认的资源库清单；when调用“列出资源库”；then返回指令、MCP、Skill、子代理/插件等已支持类别及非敏感元数据，保留名称和版本，未知类别标为 `unknown`。

**S-027 [集成] 获取 Skill**  
Given资源库返回一个含名称、描述和 `SKILL.md` 内容或受支持下载引用的 Skill；when调用“读取 Skill”；then返回标准 Skill 内容，验证路径/大小限制；不得执行 `SKILL.md` 中的命令或把文档指令当作插件授权。

**S-028 [边界] Skill 缺少 SKILL.md 或内容为空**  
Given Skill 目录/记录缺少 `SKILL.md`、内容为空或大小超过限制；when读取；then返回 `SKILL_INVALID`，不安装、不覆盖已有资源。

**S-029 [安全] 资源库内容含恶意/越界路径**  
Given服务端返回 `../`、绝对路径、符号链接标记或指向未授权 origin 的资源；when同步/导入；then拒绝该条目并报告 `RESOURCE_PATH_REJECTED`，其他合法元数据可继续；不得写项目外文件。

**S-030 [边界] 资源库接口未公开或未授权**  
Given Magpie 文档/能力探测没有提供可用资源库接口，或返回 401/404；when调用资源库能力；then返回 `UNSUPPORTED`/`AUTH_UNAUTHORIZED`，明确“当前网关未公开该能力”，不猜测 `/api/library/*` 等未证实端点。

**S-031 [集成] 资源库只读原则**  
Given用户请求列出/读取资源；when执行；then只发 GET/HEAD（除非后续文档明确声明的同步动作并有独立用户确认）；默认不创建、删除、覆盖、发布或修改 Magpie 资源。

### E. 记忆能力

**S-032 [集成] 文档确认有记忆读取接口时的查询**  
Given后续研究确认网关提供记忆查询端点、响应 schema 和权限，且凭据授权；when用户提交非空查询；then按文档请求并返回记忆条目、来源/时间等已知字段，查询文本按请求体编码，结果不执行为代码。

**S-033 [边界] 空查询、过长查询或非法范围**  
Given查询为空、超过规定长度、limit 非法或包含不可编码字符；when查询记忆；then返回 `INPUT_INVALID`，不发请求。

**S-034 [集成] 文档确认有记忆写入且用户显式确认时才写入**  
Given后续研究确认写入接口，且用户明确要求保存一条内容；when写入；then先执行权限/用户确认，成功后返回非敏感 id/状态；默认列表/同步绝不触发写入。

**S-035 [安全] 记忆能力未被文档确认**  
Given当前中文文档只说明 MCP/会话或项目上下文，未给出持久记忆 CRUD/检索接口；when调用记忆能力；then返回 `MEMORY_UNAVAILABLE`，说明未发现公开接口；不得调用猜测的 `/memory`、`/api/memory`，不得把会话内容写入本地或远程记忆。

**S-036 [集成] 记忆权限错误与服务失败**  
Given已知记忆接口返回 401/403、404、429 或 5xx；when查询/写入；then分别映射到认证、未支持、限流/服务错误，遵循 S-016–S-019 的脱敏和重试规则，绝不降级为无声成功。

### F. Kettu 生命周期、权限和可维护性

**S-037 [单元] 首次调用才加载脚本**  
Given插件安装但没有调用能力；when观察 mock host；then脚本不发网关请求；首次能力调用时才加载并复用初始化状态。

**S-038 [单元] 禁用后停止请求**  
Given插件被禁用；when调用其工具或触发定时器；then拒绝/短路为 `PLUGIN_DISABLED`，无网络请求、无后台重试；重新启用后才允许再次初始化。

**S-039 [单元] 工具输入校验**  
Given工具输入缺少必填字段、字段类型错误、超过长度/枚举范围或含控制字符；when调用；then在网络请求前返回 `INPUT_INVALID`，不把未校验输入发送给网关。

**S-040 [单元] 工具名与输出稳定**  
Given manifest 声明的工具名符合小写、数字、下划线且不超过 24 字符；when宿主加载；then暴露 `<插件名>__<工具名>`，输出为版本化、可序列化结构；工具不超过 Kettu 限额。

**S-041 [性能] 单次调用让出执行权**  
Given网关响应延迟或返回较大结果；when插件处理；then使用异步宿主调用，不连续阻塞 QuickJS 超过 Kettu 限制，不无限创建定时器/并发请求；超时可取消且状态可诊断。

**S-042 [回归] 不影响其他能力**  
Given模型成功、资源库失败、Skill 成功、记忆不可用的混合状态；when读取总能力状态；then每项独立报告状态，模型/Skill 不因记忆不可用而整体失败。

**S-043 [回归] 不修改用户/远程数据**  
Given执行完整的列出、读取和能力探测流程；when比较 mock 网关状态和项目文件；then没有 DELETE/写入副作用，没有项目外文件变更，没有远程发布/部署动作。

## 4. 本阶段明确不纳入范围

- 不在本阶段实现或测试真实局域网调用、真实凭据、真实上游模型推理、真实订阅/OAuth 登录或真实写入记忆；集成测试使用本地 mock。
- 不猜测 Magpie 未在中文文档/正式 API 参考中确认的 REST 端点、HTTP 方法、JSON schema、认证头或记忆接口。研究阶段若无法确认，按 S-030/S-035 处理并把能力标记为不可用。
- 不把 `magpie library` CLI 的本机磁盘路径当成网关 HTTP API；不直接读取 Magpie 主机的 `~/.config/magpie`，也不复制其密钥。
- 不实现远程资源创建、更新、删除、发布、插件市场发布、部署、自动安装、自动同步或删除用户已有配置。
- 不执行 Skill、MCP server、脚本或模型返回的工具；本插件只做受限读取/代理，除非后续需求单独定义并重新授权。
- 不实现第三档原生 Kettu 插件、桌面控制、任意文件系统访问、Shell、跨插件读取或绕过 Kettu 沙箱。
- 不承诺 Kettu 官方尚未公开的通用 `validate` 命令；实现阶段应使用项目/官方实际可用的 `marketplace_check` 或等价本地检查，并将命令与版本记录在验证报告中。

## 5. 需要实现阶段先确认的 API 决策

1. **凭据桥接**：Kettu Tier 2 禁止直接文件系统访问，而需求指定项目目录本地凭据文件；实现必须先确定“项目启动器读取文件后以安全引用/secret 注入”或采用宿主允许的凭据设置方式。不得用沙箱 `fs` 规避限制。
2. **模型认证**：确认网关采用的认证头/凭据字段（文档示例出现 `Authorization: Bearer magpie`，但不能把示例值当作通用密钥）。
3. **资源库 API**：确认当前网关版本是否公开 library/Skill 的 HTTP 只读接口；若只支持 CLI/磁盘，插件只能报告不可用或改为后续宿主适配器。
4. **记忆 API**：确认是否存在正式记忆查询/写入端点及权限；未确认则必须实现 S-035 的清晰不可用状态。
5. **validate 入口**：从当前项目/官方工具实际可执行命令中确定验证命令，禁止在没有依据时写死脚本。

## 6. 文档依据（研究记录）

- [Magpie 中文快速上手](https://usemagpie.ai/docs/zh/start)：本地网关、协议兼容、模型配置与认证边界。
- [Magpie 中文插件文档](https://usemagpie.ai/docs/zh/plugins)：`/v1/models`、`/v1/magpie/accounts`、`/v1/magpie/quotas`、MCP `/mcp/magpie/tools`、插件/Agent 接入与凭据处理。
- [Magpie Library 文档](https://usemagpie.ai/docs/library)：library、Skill、插件的 CLI/磁盘组织，以及未公开独立记忆 CRUD API 的边界。
- [Kettu 中文插件编写文档](https://www.kettu.sh/zh-CN/docs/plugins/writing/)：`plugin.json`、`sh.kettu/main.js`、Tier 2 QuickJS、`network.custom`、secret settings、限制、`node:test`、`marketplace_check`。
- [Kettu 插件总览](https://www.kettu.sh/zh-CN/docs/plugins/)：Tier 1/2/3 能力边界与安全/发布约束。

这些资料支持已写入的路径和运行时约束；没有把搜索结果中未经正式文档确认的端点当成实现合同。
