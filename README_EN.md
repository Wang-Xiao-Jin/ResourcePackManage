# ResourcePackManage (Minecraft Resource Pack Workbench)

[简体中文](README.md) | English

A desktop workbench for **Minecraft Java / Bedrock / NetEase** resource pack creators, combining a **resource browser, 2D pixel editor, 3D model preview & direct painting, cross-version conversion, localization key editor, and project notes**.

> **Primary active codebase**: `desktop/` (Electron + TypeScript desktop app, currently `0.6.0`). The root directory retains an earlier Tauri prototype (`src/`, `src-tauri/`) maintained separately.

## Highlights

- **Unified 2D / 3D Creator Workspace**: Dockable 3D viewports alongside native 2D pixel canvases with Aseprite-inspired controls, compact layer timeline, composite layers, reference layers, and multi-texture parallel painting.
- **Multi-Format Model Support**: Supports Java models (`.json`), Bedrock geometry (`.geo.json`), GeckoLib, OptiFine CEM (`.jem`/`.jpm`), Blockbench (`.bbmodel`), and standalone model projects (`model.project.json`).
- **Entity & Skin Template Gallery**: Built-in Java and Bedrock entity/skin presets with texture variant switching, interactive rotation preview, and one-click project creation.
- **Resource browser and relation graph** let you browse multiple sources without a project, flatten subfolders and search each version by name or translation key. Icon, list and image views work alongside a 3D inspector and a navigable reference graph.
- **Multi-Channel Resource Sources**: Supports Java / Bedrock / NetEase channels with mirror configuration, fallback, latency checks, and local version caching.
- **[Resource pack conversion](desktop/README.md#版本转换)** supports Java version changes, conversion between Java and Bedrock in either direction, and review of NetEase base packs and patches. Save drafts, inspect candidates and export an itemized report.
- **Bilingual & Themed UI**: Built-in `zh-CN` and `en-US` locales with Dark / Light themes and responsive narrow-window layouts.

## Quick Start

### Prerequisites

- [Node.js](https://nodejs.org/) 20+ (22 LTS recommended)
- npm 10+
- Windows 10/11 (primary packaging target is Windows x64; Electron dev mode runs cross-platform)

### Install & Run

```bash
# 1. Install dependencies
npm --prefix desktop install

# 2. Build and launch the Electron workbench
npm --prefix desktop start
```

### Common Scripts

| Command | Description |
|---|---|
| `npm --prefix desktop run build` | Compile TypeScript and bundle UI assets |
| `npm --prefix desktop start` | Build and launch Electron app |
| `npm --prefix desktop test` | Run the unit test suite |
| `npm --prefix desktop run test:e2e:standalone` | Run standalone workspace E2E tests |
| `npm --prefix desktop run portable` | Build Windows portable distribution |
| `npm --prefix desktop run installer` | Build Windows installer |
| `npm --prefix desktop run clean` | Clean build outputs |

## Repository Layout

```text
ResourcePackManage/
├── desktop/                # Main app: Electron desktop workbench
│   ├── main.cjs            # Electron main process & IPC handlers
│   ├── preload.cjs         # Preload bridge
│   ├── models/             # Model parsers, converters, and entity presets
│   ├── ui/                 # TypeScript frontend, 2D/3D editor, and styles
│   ├── locales/            # zh-CN / en-US translations
│   ├── themes/             # Dark / Light theme definitions
│   ├── schemas/            # JSON schemas
│   ├── scripts/            # Build, packaging, and cleanup scripts
│   └── tests/              # Unit tests and Electron E2E tests
├── docs/                   # Product roadmap, technical design, and dev logs
├── src/ & src-tauri/       # Earlier Tauri prototype (maintained separately)
├── CHANGELOG.md            # Release changelog (single source of truth)
├── CONTRIBUTING.md         # Contribution guide
├── THIRD_PARTY_NOTICES.md  # Third-party libraries and asset notices
└── LICENSE                 # MIT License
```

## Contributing

Bug reports, feature suggestions, and pull requests are welcome. During development, focus on the affected behavior. Before opening a pull request or releasing the workbench, run the local build and full unit test suite in the [contribution guide](CONTRIBUTING.md).

## Acknowledgements & Disclaimer

- Entity/skin templates and default preview angles come from [CubeBricks](https://github.com/Lazy-Pillow-Minecraft/CubeBricks) by Lazy-Pillow-Minecraft. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details.
- **NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.**
- Minecraft and its original game assets belong to their respective rights holders.

## License

Source code in this repository is licensed under the [MIT License](LICENSE). Third-party components and bundled templates/assets remain subject to their respective notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
