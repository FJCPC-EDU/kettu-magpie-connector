# Third-Party Notices / 第三方参考与致谢

本插件（`plugins/magpie-gateway/`）由 FJCPC-EDU 独立实现，以 MIT License 发布（见本目录 `LICENSE`）。本文件记录开发中参考或使用的第三方项目与素材：只有「随包素材」中列出的第三方素材随插件分发；其余项目仅作协议、文档或设计参考，本插件未复制或移植其源码。

## 随包包含的第三方素材

- **Magpie 喜鹊标志**：`assets/icon.svg`、`assets/icon.png`、`sh.kettu/icon.svg` 中的喜鹊图形，以及 `assets/` 内嵌该图形的锁版与架构图缩略图。图形取自 Magpie 官方标志 `https://usemagpie.ai/img/magpie.svg`。
  - 项目：`yetone/magpie`，MIT License，Copyright (c) 2026 yetone。
  - **名称与标志**：Magpie 的名称与喜鹊标志属于 Magpie 项目（官方商标/标志）；MIT 许可只授予版权许可，不授予商标权。本插件是社区独立实现，不代表 Magpie 官方，也不受其认可或背书。

## 参考与致谢（未复制源码）

- **`yetone/magpie`** — MIT License，Copyright (c) 2026 yetone（https://github.com/yetone/magpie）。参考其 Magpie 插件 API、网关 HTTP/MCP 协议与公开文档（https://usemagpie.ai/docs/plugins）；未复制或移植其仓库源码。
- **`prgrmrwy/dsh-magpie-connector`** — MIT License，Copyright (c) 2026 prgrmrwy（https://github.com/prgrmrwy/dsh-magpie-connector）。仅作连接器与界面边界的设计参考（见 `docs/views-and-models.md`）；未复制或移植其源码。
- **Kettu 插件 API** — 插件按公开的 Kettu 插件开发文档（https://www.kettu.sh/zh-CN/docs/plugins/writing/）编写；`@kettuai/plugin-api` 以 MIT License 发布（版权归 KettuAI 及其贡献者，以该包 LICENSE 为准），本插件不随包分发该包。Kettu 宿主程序以 AGPL-3.0 发布，本插件在 Kettu 的插件沙箱中仅通过公开插件 API 运行，不包含、不链接、不再分发 Kettu 宿主的源码或二进制。
- **WorkBuddy** — 仅参考其 Kettu 主题配色风格（`#ff8a3d` → `#e2440a`）；未使用其代码或素材。

## 插件自带原生程序

- **magpie-companion**（`sh.kettu/bin/magpie-companion-win32-x64.exe`，源码在仓库 `native/magpie-companion/`）：本插件自身以 MIT License（Copyright (c) 2026 FJCPC-EDU）发布的 Go 程序，仅使用 Go 标准库（Go 运行时随二进制包含，Go 以 BSD-3-Clause 发布，见 https://go.dev/LICENSE ）。程序不包含任何第三方代码或素材。

## MIT License（上述 MIT 许可项目共用全文）

Copyright (c) 2026 yetone
Copyright (c) 2026 prgrmrwy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
