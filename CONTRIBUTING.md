# 参与贡献指南

感谢你对 **ResourcePackManage** 的关注！欢迎通过 Issue 反馈问题、提出功能建议，或直接提交 Pull Request。

## 开发环境准备

1. 安装 **Node.js 20+**（推荐 22 LTS）与 npm。
2. Fork 本仓库并克隆到本地。
3. 安装桌面端依赖并启动：
   ```bash
   npm --prefix desktop install
   npm --prefix desktop start
   ```

## 代码与目录约定

- 当前主开发目录为 `desktop/`（Electron + TypeScript）；根目录的 `src/` 与 `src-tauri/` 独立维护。
- 界面文案请同步维护 `desktop/locales/zh-CN.json` 与 `desktop/locales/en-US.json`，避免遗漏键名。
- 涉及发版或用户可见的新增/变更时，请在根目录 `CHANGELOG.md` 对应版本小节补充记录（`CHANGELOG.md` 为应用「关于」页与打包检查的唯一日志来源）。
- 请勿提交本机绝对路径、个人配置、临时构建产物或 `.agents/` / `run/` 目录内容。

## 提交前验证

在发起 Pull Request 前，请确保以下命令通过：

```bash
npm --prefix desktop run build
npm --prefix desktop test
```

## 提交信息建议

推荐使用语义化提交前缀，例如：

- `feat(ui): ...` 新功能
- `fix(models): ...` 问题修复
- `docs: ...` 文档更新
- `test: ...` 测试补充
- `chore: ...` 构建或杂项调整
