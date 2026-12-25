---
name: resourcepack-workbench
description: 维护 ResourcePackManage 的 Electron 工作台、资源包兼容性或版本发布流程时使用。
---

# 工作台与发版

## 工作台开发

以下针对 `desktop/` 下的 Electron 工作台。根目录 Tauri 应用的[技术方案](../../technology-and-release.md)单独维护。

- 只在确需且获准时后台试用受影响的交互，已有有效结论就停止。
- 资源包规范参考中文 Minecraft Wiki《资源包》，版本差异同时对照 Minecraft 官方更新说明。原版文本格式化参考中文 Minecraft Wiki《格式化代码》。
- 构建和测试按需选择。根目录命令分别为 npm --prefix desktop run build 和 npm --prefix desktop test。发布见下节。

## 升版、打包与同步

1. 每次升版及执行 `portable`、`installer` 或 `sync:run` 前，在根目录 `CHANGELOG.md` 顶部补齐当前版本相对上一版的变更。以 `## [版本号] - YYYY-MM-DD` 标记版本，按小节列出更新。
2. `CHANGELOG.md` 是唯一更新日志。「关于」和打包门禁均读取该文件，应用代码不得硬编码第二份日志。
3. 按任务选择 `npm --prefix desktop run portable`、`npm --prefix desktop run installer` 或 `npm --prefix desktop run sync:run`。
4. 发版完成后汇报本版本相对上一版的更新摘要。
