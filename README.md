<div align="center">

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg">
    <img src="./assets/lockup-light.svg" width="440" alt="Magpie · 喜鹊与狐狸">
  </picture>
</p>

<h3>把局域网里的 Magpie 网关，装进 Kettu 的会话侧栏。</h3>

<p>
  Kettu 插件：在会话右侧面板里只读查看 <b>Magpie</b> 网关的<b>额度</b>、<b>模型</b>、<b>资源库</b>、<b>记忆</b>和<b>今日用量</b>，并把 7 个工具交给智能体调用 —— 不离开 Kettu，也不把密钥交给别人。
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
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/release-0.17.18-fa5615?style=flat-square&labelColor=27272a" alt="release 0.17.18"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/FJCPC-EDU/kettu-magpie-connector?style=flat-square&labelColor=27272a&color=52525b" alt="License"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/plugin-Kettu%20Tier%202-52525b?style=flat-square&labelColor=27272a" alt="Kettu Tier 2 plugin"></a>
  <a href="./plugins/magpie-gateway/plugin.json"><img src="https://img.shields.io/badge/permissions-tools%20%C2%B7%20network.custom%20%C2%B7%20network%3Aopen.er--api.com-52525b?style=flat-square&labelColor=27272a" alt="permissions: tools, network.custom, network:open.er-api.com"></a>
  <a href="https://usemagpie.ai"><img src="https://img.shields.io/badge/gateway-Magpie-fa5615?style=flat-square&labelColor=27272a" alt="Magpie gateway"></a>
</p>

</div>

<p align="center">
  <img src="./assets/preview-quotas.svg" width="100%" alt="Magpie · 喜鹊与狐狸 的额度面板：按供应商汇总的总积分、余额、多窗口百分比与重置倒计时">
</p>

<a id="安装"></a>

## 安装

1. 在 Kettu 的「市场」里搜索 **Magpie** 并安装；或在「市场 → 已安装」里选择从文件夹安装，指向本仓库的 `plugins/magpie-gateway` 目录。
2. 打开该插件的设置，填写**网关地址**和**网关 API 密钥**，然后点击保存。
3. 打开任意会话，在会话侧栏的 **Plugins** 分组里打开 **Magpie · 喜鹊与狐狸** 面板。

| 设置 | 说明 |
| --- | --- |
| **Magpie 网关地址** | 网关的完整 URL，例如 `http://192.168.1.10:3425`（含协议和端口，结尾不带路径）。插件只会访问这一个地址，并拒绝重定向。 |
| **Magpie 网关 API 密钥** | 在 Magpie 里创建的网关密钥（Gateway key），保存在 Kettu 的系统钥匙串中。 |

密钥权限：读取**资源库**（Skill 与指令集）需要为网关密钥开启「可写资源库」权限；读取**记忆**需要开启「任何电脑可用记忆」权限。额度、模型、用量与 MCP 调用次数用普通网关密钥即可。

模型的选择与注入由 Kettu 自带的 Magpie 供应商预设完成（设置 → 模型 API → Magpie）；插件不写入 Kettu 的模型配置。

<a id="功能"></a>

## 功能

| 模块 | 能看到什么 |
| --- | --- |
| **额度** | 按供应商汇总总积分或余额，显示剩余 / 已用百分比和重置倒计时；ChatGPT 等多窗口订阅保留 5h、7d 两个独立窗口。只读取网关保存的读数，不向供应商刷新。 |
| **模型** | 网关当前的模型目录，标注供应商、上下文长度、最大输出，以及推理、工具、图片、音频、视频、PDF 等能力标签。 |
| **资源库** | Magpie Library 里的 Skill、指令集和 MCP 服务；可阅读 Skill 的 `SKILL.md` 原文、查看 MCP 服务的工具清单和今日调用次数。 |
| **记忆** | 网关里的有效记忆，可查看正文、类型、范围、更新时间和原因；每页 10 条。 |
| **用量** | 今天的调用次数、花费、积分与 Token 统计，按模型列出；点击用量页的汇总行可切换美元 / 人民币，按汇率换算花费。 |

<p align="center">
  <img src="./assets/preview-models.svg" width="100%" alt="模型模块：模型名、供应商、上下文长度、最大输出和能力标签">
</p>

<p align="center">
  <img src="./assets/preview-library.svg" width="100%" alt="资源库模块：Skill、指令集与 MCP 服务，以及 MCP 今日调用次数">
</p>

<p align="center">
  <img src="./assets/preview-memory.svg" width="100%" alt="记忆模块：最近更新的有效记忆，分页浏览">
</p>

<p align="center">
  <img src="./assets/preview-usage.svg" width="100%" alt="用量模块：今日调用、金额、积分与 Token 汇总，按模型列出">
</p>

插件详情页的「状态」直接显示面板（默认额度模块）：顶部一栏只显示今日概览（模型数、账号额度、今日调用次数、Token 与花费），下面就是额度面板内容，底部可以切换模块；不再有单独的打开按钮或额外插入的概览行。面板没有定时自动刷新：Kettu 当前版本没有给插件视图提供自动刷新接口，点击右上角刷新、切换模块，或在插件设置变更后会重新读取网关。

<a id="连接方式"></a>

## 连接方式

<p align="center">
  <img src="./assets/architecture.svg" width="100%" alt="数据流：Kettu 会话侧栏 → Tier 2 插件 → Magpie 网关，只发出只读请求">
</p>

插件只向你在设置里填写的网关地址发出这些请求：

- 只读 `GET`：`/v1/models`、`/v1/magpie/quotas?kept=1`、`/v1/magpie/usage?period=today`、`/v1/magpie/admin/library/skills`、`/v1/magpie/admin/library/instructions`、`/v1/magpie/usage/requests`
- 只读 MCP JSON-RPC：`POST /mcp/magpie/hub`（`tools/list`、`tools/call get_skill`）、`POST /mcp/magpie/memory`（`tools/call memory_search`）
- 唯一写入：`POST /v1/chat/completions`，只在主动调用 `invoke_model` 工具时发送

<a id="隐私与安全"></a>

## 隐私与安全

- 插件声明 `tools`、`network.custom` 与 `network:open.er-api.com` 三个权限：网关请求只会访问你在设置里填写的那个网关地址（不跟随重定向，正文响应限制为 256 KiB）；只有在面板选择人民币显示时，才会向 `open.er-api.com` 请求美元兑人民币汇率（不携带任何密钥），失败时使用 7.2 的默认汇率。
- 网关密钥只放在发往该网关的 `Authorization` 请求头里，不会出现在界面、日志或工具返回值中；`list_quotas` 工具不包含账号名称。
- 面板所有视图只发只读请求；唯一会写入并消耗额度的是 `invoke_model` 工具。插件不写记忆、不改网关设置。
- 插件在 Kettu 的 QuickJS 沙箱中运行，不直接读取文件、不调用 shell、不使用 Node 模块。

## 工具

| 工具 | 作用 |
| --- | --- |
| `list_models` | 列出网关当前的模型目录 |
| `list_quotas` | 只读列出供应商额度（不含账号名称） |
| `get_usage` | 今日调用次数、花费、积分与 Token 统计 |
| `list_resources` | 只读列出资源库的 Skill、指令集与 MCP 服务 |
| `read_skill` | 读取一个 Skill 的 `SKILL.md` 原文 |
| `query_memory` | 搜索 Magpie 共享记忆 |
| `invoke_model` | 通过网关调用一次模型（唯一会消耗额度的工具） |

工具在 Kettu 中通过自带的 MCP 服务暴露为 `magpie_gateway__<工具名>`，智能体可以直接调用。

## 视图

| 视图 | 类型 | 位置 | 内容 |
| --- | --- | --- | --- |
| `dashboard` | list | 会话右侧面板 | 额度、用量、模型、资源库、记忆五个模块切换 |
| `status` | list | 插件页 | 顶栏显示今日概览，直接显示额度面板（可切换模块） |
| `quota` | list | 二级 | 供应商下每个账号的总积分 / 余额与窗口 |
| `skill` | detail | 二级 | `SKILL.md` 原文，只读显示 |
| `resource-detail` | detail | 二级 | MCP 的介绍、今日调用次数和工具清单 |
| `memory-detail` | detail | 二级 | 单条记忆的完整正文和元数据 |

## 已知限制

- Kettu Tier 2 列表每行最多 4 个原生标签、每个标签最多 40 个字符，不能显示自定义图片，也没有原生进度条字段；插件只使用 Kettu 支持的文字和原生圆角标签。
- 记忆最多读取 50 条（网关 `memory_search` 的上限），每页显示 10 条。
- MCP 详情只显示工具清单与今日调用次数，不显示 Magpie 管理端的 MCP 地址、传输方式或登录状态。
- 面板刷新由 Kettu 控制：当前插件视图接口没有定时自动刷新，点击右上角刷新、切换模块或插件设置变更后会重新读取。
- Kettu Tier 2 插件不能在运行时注册 MCP 服务器。要在 Kettu 里直接使用 Magpie 的 MCP 工具，请在 Kettu 的 MCP 库手动添加一个 Streamable HTTP 服务器：URL 填 `http://<网关地址>/mcp/magpie/hub`，请求头填 `Authorization: Bearer <网关密钥>`。

<a id="开发与测试"></a>

## 开发与测试

```sh
npm test
npm run typecheck
npm run validate
```

- `npm test`：本地 mock 的契约与视图测试（`plugins/magpie-gateway/test/`，76 项），不访问网络。
- `npm run typecheck`：用 JSDoc 对插件入口和源码做 TypeScript 检查。
- `npm run validate`：扫描 `plugins/magpie-gateway` 目录，检查 manifest、权限、文件路径、大小、疑似密钥和图标格式。

`plugins/magpie-gateway/sh.kettu/main.js` 是 Kettu 沙箱实际运行的入口；`plugins/magpie-gateway/src/` 是 Node 开发适配器，不会作为沙箱入口加载。`scripts/` 下的真实网关脚本（`e2e-magpie-gateway.js`、`simulate-kettu-views.js`）只读访问网关，需要本地 `config/magpie-gateway.local.json`（含网关地址与密钥，已被 `.gitignore` 排除，不随仓库发布）。更多设计说明见 [`docs/views-and-models.md`](./docs/views-and-models.md)。

## 图标与许可

图标由 Kettu 官网的狐狸（`https://www.kettu.sh/brand/fox.svg`）与 Magpie 官网的喜鹊（`https://usemagpie.ai/img/magpie.svg`）组合而成，矢量源文件为 `plugins/magpie-gateway/assets/icon.svg`。两个标志归各自项目所有，本插件不是任何一方的官方产品。

[MIT License](./LICENSE) © 2026 FJCPC-EDU
