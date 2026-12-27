# ResourcePackManage（Minecraft 资源包工作台）

简体中文 | [English](README_EN.md)

面向 **Minecraft Java 版 / 基岩版 / 网易版** 创作者的桌面端资源包工作台，集 **资源库浏览、2D 像素绘制、3D 模型预览与直绘、跨版本转换、翻译键编辑与项目备忘录** 于一体。

> **当前主开发目标**位于 `desktop/`（Electron + TypeScript 桌面工作台，当前版本 `0.6.0`）；仓库根目录保留早期 Tauri 原型（`src/`、`src-tauri/`），独立维护。

## 核心特性

- **2D / 3D 一体化创作台**：3D 视口与原生 2D 像素画布同级多标签分屏共存，支持 Aseprite 风格画布交互与紧凑图层时间轴、复合图层、参考图层与多图并行绘制。
- **多格式模型支持**：支持 Java 模型（`.json`）、基岩版几何模型（`.geo.json`）、GeckoLib、OptiFine CEM（`.jem`/`.jpm`）、Blockbench（`.bbmodel`）与独立模型工程（`model.project.json`）。
- **实体与皮肤模板库**：内置 Java / 基岩双版本实体与皮肤模板画廊，支持切换原装纹理变体、自由旋转预览与一键起稿。
- **资源库与关系网络**支持无项目多标签浏览、子目录平铺和按来源版本搜索中英文名称与翻译键。图标、列表和图片视图可配合 3D 检查器与资源引用关系图使用。
- **多渠道版本与资源源**：支持 Java / 基岩 / 网易多渠道配置（官方源、BMCLAPI、自定义镜像、失败回退与延迟测速）以及本地缓存秒出。
- **[资源包版本转换](desktop/README.md#版本转换)** 支持 Java 版本间转换、Java 与基岩双向转换及网易基岩底包与增量复核，可保存草案、查看候选项并导出逐项报告。
- **双语与主题**：内置简体中文 / English 界面与深色 / 浅色主题，支持窄窗自适应布局。

## 快速开始

### 环境要求

- [Node.js](https://nodejs.org/) 20+（推荐 22 LTS）
- npm 10+
- Windows 10/11（当前首发与打包脚本主要面向 Windows x64，Electron 开发模式可跨平台运行）

### 安装与启动（Electron 工作台）

```bash
# 1. 安装依赖
npm --prefix desktop install

# 2. 构建并启动工作台
npm --prefix desktop start
```

### 常用命令

| 命令 | 说明 |
|---|---|
| `npm --prefix desktop run build` | 编译 TypeScript 并构建前端静态资源 |
| `npm --prefix desktop start` | 构建并启动 Electron 桌面端 |
| `npm --prefix desktop test` | 运行全量单元测试 |
| `npm --prefix desktop run test:e2e:standalone` | 运行独立工作区端到端测试 |
| `npm --prefix desktop run portable` | 构建 Windows 便携版分发目录 |
| `npm --prefix desktop run installer` | 构建 Windows 安装包 |
| `npm --prefix desktop run clean` | 清理构建产物 |

## 仓库结构

```text
ResourcePackManage/
├── desktop/                # 主开发目标：Electron 桌面工作台
│   ├── main.cjs            # Electron 主进程与 IPC 入口
│   ├── preload.cjs         # 预加载桥接层
│   ├── models/             # 模型解析、格式转换与实体预设库
│   ├── ui/                 # TypeScript 前端界面、2D/3D 创作台与样式
│   ├── locales/            # zh-CN / en-US 多语言文案
│   ├── themes/             # 深色 / 浅色主题定义
│   ├── schemas/            # 数据结构定义
│   ├── scripts/            # 构建、打包与清理脚本
│   └── tests/              # 单元测试与 Electron E2E 测试
├── docs/                   # 产品路线、技术方案与开发日志
├── src/ & src-tauri/       # 早期 Tauri 原型（独立维护）
├── CHANGELOG.md            # 版本对比日志（单一真源）
├── CONTRIBUTING.md         # 贡献指南
├── THIRD_PARTY_NOTICES.md  # 第三方组件与素材声明
└── LICENSE                 # MIT 开源许可证
```

## 参与贡献

欢迎提交 Issue 反馈问题、提出建议或发起 Pull Request。日常开发按改动范围验证。发起 PR 或发布工作台前，请按[贡献指南](CONTRIBUTING.md)完成本地构建和全量单元测试。

## 致谢与免责声明

- 实体与皮肤模板及预览视角致谢 [CubeBricks](https://github.com/Lazy-Pillow-Minecraft/CubeBricks)（Lazy-Pillow-Minecraft），详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- **NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.**
- 本项目为非官方社区工具，与 Mojang Studios 或 Microsoft 无关；Minecraft 相关名称、原版模型与纹理等游戏资产归其各自权利人所有。

## 开源协议

本项目源代码基于 [MIT License](LICENSE) 开源；仓库中引用的第三方组件与素材遵循各自声明，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
