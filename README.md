# JMComic Desk · 漫画下载台

一个用 **Rust + Tauri 2** 构建的 Windows 桌面工具，内置由 [JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python)（`jmcomic`）驱动的 Python 引擎，用来解析作品、选择章节并把漫画整理为本地文件夹，可选导出 PDF / ZIP。

> 仅用于下载你拥有合法授权的内容。首次启动会显示成年人及合法使用声明。

## 功能

- **解析作品**：支持作品编号（`350234`、`JM350234`）与 `/album/` 作品链接，展示封面、作者、标签、简介、章节数与页数。
- **章节选择**：全选 / 清空 / 多选章节后下载。
- **下载与归档**：原图 / JPG / PNG 格式；可选附加导出 PDF（`img2pdf`）与 ZIP；可选是否保留转换前的原图。
- **任务队列**：单任务顺序执行，实时进度、速度、预计剩余时间、当前章节与图片；支持取消、重试、打开输出目录、移除记录。
- **设置**：默认下载目录、命名规则（作品标题 / 编号）、客户端实现（`api` / `html`）、图片与章节并发数、代理（系统 / 关闭 / 自定义）、主题（跟随系统 / 浅色 / 深色）。
- **运行日志**：实时引擎日志（最多 500 行）、自动滚动、复制、清空。
- **界面**：Paper & Vermilion（纸页与朱砂）设计系统，明暗双主题、键盘可操作、模态框焦点约束、`prefers-reduced-motion` 支持。

## 与上游项目的关系

- 本项目是独立的桌面应用，**仓库中不包含、也未修改** [JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python) 的源代码；上传到 GitHub 时只需提交桌面应用本身的代码。
- 下载能力来自 PyPI 依赖 `jmcomic==2.7.16`（MIT License），在构建阶段由 PyInstaller 打包进 `engine/` 资源目录；对它的扩展仅通过继承 `JmAsyncDownloader` 等公开接口实现（见 `engine/jm_engine/backend.py`）。
- 发布二进制时请保留上游版权与许可声明，详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

## 架构

```
┌──────────────────────────────┐        invoke / event        ┌─────────────────────────────┐
│  React 19 + TypeScript (Vite) │ ◄──────────────────────────► │  Tauri 2 (Rust)              │
│  src/                         │                              │  src-tauri/src/              │
└──────────────────────────────┘                              │  · commands.rs  Tauri 命令   │
                                                              │  · state.rs     队列与持久化 │
                                                              │  · engine.rs    进程管理     │
                                                              └──────────────┬──────────────┘
                                                                             │ JSON Lines over stdio
                                                              ┌──────────────▼──────────────┐
                                                              │  Python sidecar (jmcomic)    │
                                                              │  engine/jm_bridge.py         │
                                                              │  engine/jm_engine/*          │
                                                              └─────────────────────────────┘
```

- **Python sidecar** 仅通过 stdin/stdout 传输 JSON Lines 协议（`engine.health`、`album.preview`、`download.start`、`download.cancel`、`engine.shutdown`），stdout 在启动后重定向到 stderr，第三方库输出不会污染协议。
- **进度上报**：自定义 `JmAsyncDownloader` 钩子聚合章节与图片进度，节流约 120ms 上报 `task.progress` / `task.completed` / `task.failed` / `task.cancelled`。
- **任务队列**：Rust 侧持久化任务与设置，同一时间只运行一个活动任务，重启后未完成任务标记为 `interrupted`。
- **浏览器开发模式**：`npm run dev` 在非 Tauri 环境下使用内置 mock API（localStorage 保存设置），无需启动引擎即可预览全部界面。
- **引擎演示模式**：`jm_bridge.py --mock` 或设置环境变量 `JM_ENGINE_MOCK=1` 时使用 mock 后端，不访问网络。

## 目录结构

```
├─ .github/workflows/      GitHub Actions：CI（ci.yml）与发布（release.yml）
├─ scripts/                版本同步 / 一键发布 / 便携包组装脚本
├─ src/                    React 前端（组件、lib、样式 Token）
├─ src-tauri/              Tauri 应用（Rust）
│  ├─ src/                 commands / state / engine / models
│  ├─ icons/               应用图标（由 app-icon.svg 生成）
│  └─ tauri.conf.json      窗口、打包与资源（engine/）
├─ engine/                 Python 引擎
│  ├─ jm_bridge.py         JSONL sidecar 入口
│  ├─ jm_engine/           protocol / config / backend / mock_backend
│  ├─ tests/               unittest
│  ├─ build_engine.py      PyInstaller 打包 + 自检脚本
│  ├─ jm_engine.spec       PyInstaller 配置（onedir）
│  ├─ requirements.txt     运行时依赖（jmcomic==2.7.16, img2pdf==0.6.3）
│  └─ requirements-build.txt
└─ public/                 前端静态资源（favicon）
```

## 开发

前置：Node.js 20+、Rust 稳定版（MSVC 工具链）、Python 3.10+（当前验证版本 3.13）、[uv](https://docs.astral.sh/uv/)（可选，用于创建虚拟环境）。

```bash
# 1. 前端依赖
npm install

# 2. Python 引擎虚拟环境
python -m venv engine/.venv
uv pip install --python engine/.venv/Scripts/python.exe -r engine/requirements.txt
# 或：engine/.venv/Scripts/python.exe -m pip install -r engine/requirements.txt

# 3. 仅预览界面（浏览器 mock）
npm run dev

# 4. 运行桌面应用（自动使用 engine/.venv 中的 Python 启动引擎）
npm run tauri dev
```

### 测试与检查

```bash
npm run typecheck                 # TypeScript 类型检查
npm run build                     # 前端生产构建
engine/.venv/Scripts/python.exe -m unittest discover -s engine/tests -v
cd src-tauri && cargo check       # Rust 编译检查
```

## 打包 Windows 安装包

1. 安装打包期依赖：

   ```bash
   uv pip install --python engine/.venv/Scripts/python.exe -r engine/requirements-build.txt
   ```

2. 打包并自检 Python 引擎（输出 `engine/dist/jm-engine/jm-engine.exe`，约 62 MiB）：

   ```bash
   npm run build:engine
   ```

   脚本会调用 PyInstaller `onedir`，收集 `jmcomic`、`curl_cffi`（含 `curl_cffi.libs`）、`pikepdf`（含 `pikepdf.libs`），并以 `--mock` 启动冻结后的引擎验证 JSONL 握手。

3. 生成 NSIS 安装包：

   ```bash
   npm run tauri build
   # 或一步完成：npm run bundle
   ```

   安装包输出在 `src-tauri/target/release/bundle/nsis/`。发布模式下 Rust 会从 Tauri 资源目录 `engine/jm-engine.exe` 启动引擎（`tauri.conf.json` 中 `bundle.resources` 已将 `../engine/dist/jm-engine/` 映射为 `engine/`）。本地构建的安装包与便携包放在 `release/`（已加入 `.gitignore`，通过 GitHub Releases 附件发布，不提交进仓库）。

4. 组装便携版压缩包（需要已生成 exe 与引擎）：

   ```bash
   npm run package:portable
   # 输出：release/JMComic Desk_<version>_x64-portable.zip
   ```

## 便携版（免安装，直接运行 exe）

`release/JMComic Desk_0.1.0_x64-portable.zip` 解压到任意可写目录后，直接双击 `jmcomic-desk.exe` 即可使用，无需安装：

```
JMComic Desk_0.1.0_x64-portable/
├─ jmcomic-desk.exe      应用本体（内嵌前端资源）
├─ portable.flag         存在即启用便携模式（空标记文件）
├─ 使用说明.txt
├─ engine/               必须保留：Python 引擎 jm-engine.exe 与 _internal/
├─ data/                 首次启动后生成：settings.json、tasks.json
├─ cache/                首次启动后生成：封面等缓存
├─ logs/                 首次启动后生成：日志目录
├─ downloads/            首次启动后生成：默认下载目录
└─ webview/              首次启动后生成：WebView2 运行时数据
```

- **必须保留 `engine/` 文件夹**：发布版会从 exe 所在目录的 `engine/jm-engine.exe` 启动下载引擎。
- **便携模式**：exe 同目录存在 `portable.flag` 时，设置、任务、缓存、默认下载目录全部位于程序目录内，不写入 AppData /「下载」目录；删除 `portable.flag` 即恢复为系统用户目录存储。
- **WebView2 依赖**：便携版不附带 WebView2 安装器，需要系统已安装 WebView2 Runtime（Windows 11 及新版 Windows 10 通常已自带；若窗口空白请先安装微软官方 WebView2 Runtime）。
- 也可以直接取 `src-tauri/target/release/jmcomic-desk.exe` 与 `engine/` 目录自行组装便携版（是否带 `portable.flag` 决定数据存放位置）。

## 持续集成与发布（GitHub Actions）

仓库内置两条工作流，无需配置任何 Secret，使用 GitHub 自动提供的 `GITHUB_TOKEN`：

| 工作流 | 触发条件 | 做什么 |
| --- | --- | --- |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | push 到 `main`、Pull Request、手动 | 前端：版本同步校验 → `npm run typecheck` → `npm run build`；引擎：Python 3.13 跑 `unittest`；Rust：`cargo check --locked` |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | 推送 `v*.*.*` 标签（手动触发只出构建产物，不发版） | 校验标签与 `package.json` 版本一致 → 打包并自检引擎 → `tauri build` 生成 NSIS 安装包 → 组装便携 zip → 上传构建产物 → 创建 GitHub Release 并附上安装包、便携包，自动生成 Release Notes |

### 发布新版本

版本号以 `package.json` 为唯一来源，通过脚本同步到其余清单，不要手改多处：

| 文件 | 用途 |
| --- | --- |
| `package.json` | 版本号唯一来源 |
| `src-tauri/tauri.conf.json` | Tauri 应用版本、安装包文件名 |
| `src-tauri/Cargo.toml` / `Cargo.lock` | Rust crate 版本 |
| `engine/pyproject.toml` | Python 引擎包版本 |
| `engine/jm_engine/backend.py` | 引擎健康检查上报的 `ENGINE_VERSION` |

在 `main` 分支、工作区干净的前提下，一条命令完成发版：

```bash
npm run release:patch   # 0.1.0 -> 0.1.1（问题修复）
npm run release:minor   # 0.1.0 -> 0.2.0（向后兼容的新功能）
npm run release:major   # 0.1.0 -> 1.0.0（不兼容变更）
# 或指定版本号：node scripts/release.mjs 0.2.0
```

脚本会依次：`npm version` 更新 `package.json` / `package-lock.json` → 同步其余清单 → 提交 `chore(release): vX.Y.Z` → 创建附注标签 `vX.Y.Z` → 推送提交与标签。标签推送后 `Release` 工作流自动构建并发布，发布页即出现安装包与便携包。

- `node scripts/release.mjs patch --dry-run`：只预览目标版本，不写文件。
- `node scripts/release.mjs patch --no-push`：只在本地提交并打标签，稍后手动 `git push origin main --follow-tags`。
- `npm run version:sync` / `npm run version:check`：手动同步或校验各清单版本是否一致（CI 中也会校验）。
- 若 Release 步骤报权限错误，到仓库 Settings → Actions → General → Workflow permissions 勾选 **Read and write permissions**。

## 数据与配置位置

| 内容 | 位置 |
| --- | --- |
| 设置、任务记录 | 系统应用配置目录（`com.jmcomic.desktop`，由 Tauri `app_config_dir` 决定） |
| 封面缓存等 | 系统应用缓存目录（`app_cache_dir`） |
| 默认下载目录 | 用户「下载」目录下的 `JMComic Desk`（可在设置中修改） |

## 说明与限制

- 首版以 **Windows** 为主；引擎入口与脚本按跨平台编写，但打包脚本与虚拟环境路径当前针对 Windows。
- 解析与下载依赖 `jmcomic` 及其客户端实现，网络异常、域名切换、图片解密由该库处理；失败信息会经 `friendly_error` 转为中文提示。
- 章节内部分图片失败时任务状态为「部分完成」，已成功的内容保留在本地。
- 取消下载会停止后续请求，已写入磁盘的图片会保留。
- 本项目不内置任何漫画内容或站点凭据；请遵守所在地法律与内容平台条款，仅下载合法授权内容。

## 许可

本项目以 [MIT License](LICENSE) 开源。打包与分发时涉及的第三方组件声明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
