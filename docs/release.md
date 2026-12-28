# 发布 Magpie

开发清单保留 `path`，用 `npm run build:native -- --all` 从源码构建。不要提交 EXE，也不要直接提交开发目录到市场。正式包必须由同仓库的公开 Release 生成。

1. 更新插件、脚本、Go 握手、测试中的版本和 CHANGELOG 首条。用 PR 合入 `main`；检查公开 diff、审核结论、讨论和 Windows `check`。运行 `node scripts/audit-public.mjs HEAD --built` 可复核 Git 树与本地构建。不要使用真实账号或网关。完整 `npm test` 在隔离 Windows 上运行，包括网络环境探测测试 N-002。
2. 合并后核对 `main` 的完整 SHA，确认版本未占用。执行 `gh workflow run release.yml --ref main -f commit=<合并提交>`。只有匹配的 main 手动运行才有发布作业；PR 仅验证。Windows 托管机重建、证明同一 EXE 并创建轻量标签 `v<版本>` 和正式 Release。不重写已有标签或资产。
3. 在该合并提交的干净工作树执行 `node scripts/marketplace.mjs`。需要支持 `gh attestation verify` 的 GitHub CLI。脚本确认标签，下载但不运行 EXE，验证仓库、工作流、main、源提交和托管运行器，核对正式资产的 URL、SHA-256 和字节数。仅从 Git 对象提取插件运行文件、许可、说明、图标、截图和 `.kettu/listing.json`，将开发 `path` 换成正式字段。只使用验证成功后输出的 `folder`，不要上传上层目录或 `download`。
4. 对 `folder` 运行 `marketplace_check`，核对已有条目、版本、权限和原生程序。仅在检查通过且有授权时，对同一路径 `marketplace_publish`，说明请求来源和原生程序变更。若 held，保留回执，查询 `marketplace_mine`；不要重复提交或宣称已上线。
