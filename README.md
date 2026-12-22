# JMComic Desk · 漫画下载台

一个用 **Rust + Tauri 2** 构建的 Windows 桌面与 Android 漫画下载工具，内置由 [JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python)（`jmcomic`）驱动的 Python 引擎，用来解析作品、选择章节并把漫画整理为本地文件夹，可选导出 PDF（带章节书签目录）/ EPUB / ZIP。

> 仅用于下载你拥有合法授权的内容。首次启动会显示成年人及合法使用声明。

## 功能

- **解析作品**：支持作品编号（`350234`、`JM350234`）与 `/album/` 作品链接，展示封面、作者、标签、简介、章节数与页数。
- **标题搜索**：直接输入标题关键词即可调用 `jmcomic` 搜索接口，在综合 / 作品 / 作者 / 标签四种范围间切换、分页浏览结果，选中目标后再进入详情解析。
- **章节选择**：全选 / 清空 / 多选章节后下载；已下载过的章节会在列表里标记「已有」。
- **重复下载检测**：再次下载同一部漫画时，本地已存在的图片会被自动跳过（`jmcomic` 图片缓存），任务完成提示与进度里会显示跳过的张数。
- **合并导出**：不同时间下载同一部漫画的不同章节时，PDF / EPUB / ZIP 导出会扫描专辑目录，把本次下载与磁盘上已有的章节按话序合并为一份文件；删除原图时也会覆盖全部参与合并的章节。
- **下载与归档**：原图 / JPG / PNG 格式；可选附加导出 PDF、EPUB 与 ZIP；可选是否保留转换前的原图。
- **PDF 排版**：`标准分页`（每图一页，按像素尺寸统一换算页面，避免页大小忽大忽小）或 `无缝长页`（按章节把多页纵向拼接为长页，消除阅读器页间黑缝，长页过高时自动分张）；PDF 默认以单列连续、适合宽度方式打开。
- **PDF 目录书签**：导出的 PDF 会为每一话写入一条书签（Outlines），在阅读器侧边栏可直接跳转到对应章节起始页；无缝长页模式下书签指向该话的第一张长页。
- **EPUB 导出**：生成 EPUB 3 固定版式（pre-paginated）电子书，一页一屏、每话一个目录条目，带 `nav.xhtml` 与 `toc.ncx` 双目录，适合 Apple Books、Calibre、静读天下、Thorium 等阅读器；JPEG / PNG / GIF 原样嵌入，WebP 等格式自动转 JPEG。
- **书架与阅读**：自动扫描保存目录中的已下载漫画（原图章节与 PDF / EPUB / ZIP 导出文件），支持关键词筛选、阅读进度条、已读标记与顶部「继续阅读」入口；仅剩 ZIP / EPUB 时按章节解压到缓存后阅读，仅剩 PDF 时调用系统阅读器打开。
- **阅读器**（参考 Mihon / Tachiyomi、Manatan、Kira 等漫画阅读器的核心特性）：
  - 三种阅读模式：`长条滚动`（条漫式无缝纵向滚动，可调画面宽度与页面间距）、`单页`、`双页`（首页单独显示、宽幅跨页自动独占、支持从左到右 / 从右到左翻页方向）。
  - 导航与翻页：底部进度条拖动跳页、页面总览缩略图抽屉、章节目录抽屉（含已读 / 阅读中标记）、`←/→` / `PageUp/PageDown` / 空格 / `Home` / `End` 翻页、`[` / `]` 切换章节、滚轮翻页、点击左右区域翻页、按住横向拖拽翻页、翻到末尾或滚动到底自动进入下一话。
  - 画面与护眼：适应屏幕 / 适应宽度 / 原始大小、50%–300% 缩放（Ctrl + 滚轮、`+` / `-` / `0`、设置面板滑块）、四档阅读背景（墨黑 / 纯黑 / 纸白 / 护眼）、亮度调节。
  - 沉浸与稳定性：工具栏空闲自动隐藏（移动鼠标或点击画面中部呼出，`H` 手动切换）、全屏（`F`）、相邻页预加载、图片加载失败可点击重试（asset 协议失败自动回退 IPC）。
  - 进度与设置：按作品记住章节 / 页码与已读章节，自动汇总为书架上的阅读百分比与「已读 / 在读」状态；阅读器设置跨作品保存。
- **删除管理**：可分别勾选删除「原图文件夹」或「导出文件（PDF / EPUB / ZIP）」，只删其中一项时另一项保留；删除范围会校验为下载根目录下的匹配文件，并同步清理任务记录中的导出路径。
- **下载台布局**：解析结果紧随输入框显示，「最近任务 / 当前任务」独立成块放在页面下方，互不干扰。
- **任务队列**：单任务顺序执行，实时进度、速度、预计剩余时间、当前章节与图片；支持取消、重试、打开输出目录、移除记录。
- **设置**：默认下载目录、命名规则（作品标题 / 编号）、客户端实现（`api` / `html`）、图片与章节并发数、代理（系统 / 关闭 / 自定义）、主题（跟随系统 / 浅色 / 深色）。
- **运行日志**：实时引擎日志（最多 500 行）、自动滚动、复制、清空。
- **界面**：Paper & Vermilion（纸页与朱砂）设计系统，明暗双主题、键盘可操作、模态框焦点约束、`prefers-reduced-motion` 支持。
- **应用内更新**：设置页「应用更新」面板从 GitHub Releases 检查新版本；桌面安装版点击后下载、校验签名并启动安装程序，便携版提示前往发布页手动下载，安卓版应用内下载 APK 并调起系统安装器。详见[更新应用与保留数据](#更新应用与保留数据)。
- **Android 应用**：同一套界面与引擎的 arm64 安卓版本（Android 7.0+），适配触控手势与安全区、后台下载通知、导出到系统下载目录与分享。详见 [Android 应用（APK）](#android-应用apk)。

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

- **Python sidecar** 仅通过 stdin/stdout 传输 JSON Lines 协议（`engine.health`、`album.preview`、`album.search`、`library.archive_pages`、`download.start`、`download.cancel`、`engine.shutdown`），stdout 在启动后重定向到 stderr，第三方库输出不会污染协议。
- **进度上报**：自定义 `JmAsyncDownloader` 钩子聚合章节与图片进度，节流约 120ms 上报 `task.progress` / `task.completed` / `task.failed` / `task.cancelled`，其中 `skippedImages` 记录因本地已存在而跳过的图片数。
- **导出合并**：`export_utils.collect_merged_groups` 合并本次下载记录与专辑目录中已有的章节文件夹，`jm_pdf` / `jm_epub` / 自定义 `jm_zip` 插件共用同一套分组与删除目标。
- **本地书架**：Rust 侧 `library.rs` 直接扫描下载根目录（按 `[JM{id}]` 目录与导出文件识别），不依赖数据库；图片通过 Tauri asset 协议加载，失败时回退为 IPC 读取 base64。
- **任务队列**：Rust 侧持久化任务与设置，同一时间只运行一个活动任务，重启后未完成任务标记为 `interrupted`。
- **浏览器开发模式**：`npm run dev` 在非 Tauri 环境下使用内置 mock API（localStorage 保存设置），无需启动引擎即可预览全部界面。
- **引擎演示模式**：`jm_bridge.py --mock` 或设置环境变量 `JM_ENGINE_MOCK=1` 时使用 mock 后端，不访问网络。

## 目录结构

```
├─ .github/workflows/      GitHub Actions：CI（ci.yml）与发布（release.yml）
├─ CHANGELOG.md            版本变更记录
├─ scripts/                版本同步 / 一键发布 / 便携包组装脚本
├─ src/                    React 前端（组件、lib、样式 Token）
├─ src-tauri/              Tauri 应用（Rust）
│  ├─ src/                 commands / state / engine / library / models
│  ├─ icons/               应用图标（由 app-icon.svg 生成）
│  ├─ gen/android/         Android 原生工程（Tauri 2 Android + Chaquopy + Kotlin 插件）
│  └─ tauri.conf.json      窗口、打包与资源（engine/）
├─ engine/                 Python 引擎
│  ├─ jm_bridge.py         JSONL sidecar 入口
│  ├─ jm_engine/           protocol / config / backend / mock_backend
│  │                       pdf_export / epub_export / zip_export
│  │                       export_utils / library_reader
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

2. 打包并自检 Python 引擎（输出 `engine/dist/jm-engine/jm-engine.exe`，约 63 MiB）：

   ```bash
   npm run build:engine
   ```

   脚本会调用 PyInstaller `onedir`，收集 `jmcomic`、`curl_cffi`（含 `curl_cffi.libs`）、`pypdf` 等依赖，并以 `--mock` 启动冻结后的引擎验证 JSONL 握手。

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

`release/JMComic Desk_0.2.0_x64-portable.zip` 解压到任意可写目录后，直接双击 `jmcomic-desk.exe` 即可使用，无需安装：

```
JMComic Desk_0.2.0_x64-portable/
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

## Android 应用（APK）

Android 端与桌面端共用同一套 React 界面与 Python 引擎，通过 Chaquopy 在应用内嵌 CPython 3.13 运行 `jmcomic`，无需单独安装 Python。

- **下载**：从 [GitHub Releases](https://github.com/freewwh/jmd/releases) 下载 `jmd-v<version>-arm64.apk`（约 45 MB，arm64-v8a，支持 Android 7.0 / API 24 及以上；当前仅提供 arm64 版本）。
- **安装**：首次安装需按系统提示允许「安装未知应用」；应用使用固定的 release 签名，后续版本可直接覆盖安装。
- **数据位置**：设置、任务、日志等保存在应用内部数据目录；默认下载目录为应用专属外部目录 `Android/data/com.jmcomic.desktop/files/Download/JMComic Desk`。卸载应用会一并删除该目录，重要文件请使用书架中的「导出到系统下载目录」或「分享」保存到公共目录。应用不申请存储权限，也不会访问其他目录。
- **系统集成**：下载在带进度通知的前台服务中运行（Android 13+ 需允许通知）；阅读器支持常亮、沉浸式与返回键逐层关闭面板；导出文件可导出到公共「下载」目录（`Download/JMComic Desk/`）或通过系统分享发送给其他应用。
- **更新**：在「设置 → 应用更新」中检查并下载新版本，校验 SHA-256 后调起系统安装器，详见下一节。
- **本地构建**：需要 JDK 17、Android SDK Platform 37 / Build-Tools 37.0.0 / NDK 29.0.14206865，并配置 `JAVA_HOME`、`ANDROID_HOME`、`NDK_HOME`：

  ```bash
  # 签名配置：在 src-tauri/gen/android/keystore.properties 写入 storeFile / keyAlias / password
  npx tauri android build --apk --target aarch64
  # 输出：src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
  ```

  未提供 `keystore.properties` 时 release 构建不签名；CI 通过 Secrets 注入签名（见「发布工作流所需的 Secrets」）。首次修改原生工程前如缺少 Gradle 工程，可运行 `npx tauri android init` 重新生成。

## 更新应用与保留数据

下载的新版安装包 / 便携包只会替换程序本体，**不会删除已下载的漫画、任务记录或设置**。

### 应用内更新

设置页的「应用更新」面板提供应用内检查与安装，检查走 GitHub Releases 的静态清单（`https://github.com/freewwh/jmd/releases/latest/download/latest.json` / `android-latest.json`），不调用 GitHub API，也不需要登录或 Token：

- **检查节奏**：启动后约 3.5 秒静默检查一次，之后每 12 小时检查一次；也可以在面板中点击「检查更新」。发现新版本时只在侧栏「设置」显示提示点，**不会自动下载或安装**；自动检查失败不会打扰（不弹错误提示）。
- **桌面安装版**：点击「立即更新」后才会下载安装包、校验 Tauri updater 签名并启动安装程序（被动模式，自动完成覆盖安装并重启应用）。有正在下载 / 导出或排队中的任务时会拦截更新，避免中断任务。
- **桌面便携版**（exe 同目录存在 `portable.flag`）：可以检查更新，但不会自动覆盖程序文件；面板会提示前往发布页手动下载新版 zip，再按下方「便携版」步骤覆盖。
- **安卓版**：点击「下载并安装更新」后应用内下载清单指向的 APK 并校验 SHA-256，完成后调起系统安装器；首次使用需要按引导允许「安装未知应用」。下载过程显示进度并支持取消，取消后已下载并校验过的 APK 会在下次重试时直接复用。
- **跳过与开关**：可跳过某个版本（有更新时仍可「恢复提醒」），也可在面板底部关闭自动检查。更新偏好与最近一次检查缓存保存在数据目录的 `update.json`。
- 更新完成后的首次启动会提示「已更新到 vX」。所有更新均保留原有设置、任务记录、书架与已下载文件。

以下为手动更新步骤（便携版收到提示后按此操作，或任何版本需要手动升级时使用）。

### 便携版：原地覆盖程序文件（推荐）

便携版的数据都在程序目录里，且 `data/settings.json`、`data/tasks.json` 记录的是**绝对路径**（例如 `...\JMComic Desk_0.2.0_x64-portable\downloads`）。因此请保持程序目录路径不变，只替换程序文件：

1. 完全退出应用，确认任务队列没有正在下载 / 导出的任务（任务管理器中不再有 `jmcomic-desk.exe`）。
2. 备份旧目录中的 `data/` 文件夹（只有 `settings.json` 与 `tasks.json`，几 KB）。
3. 解压新版 `JMComic Desk_<version>_x64-portable.zip` 到临时目录，然后：
   - 用新的 `jmcomic-desk.exe` 覆盖旧目录中的同名文件；
   - 删除旧目录里的 `engine/` 整个文件夹，再把新的 `engine/` 复制进去。
4. **不要动** `data/`、`downloads/`、`cache/`、`logs/`、`webview/` 与 `portable.flag`。
5. 启动新版确认：设置仍在、任务记录仍在、`downloads/` 中的文件完好。

> 注意：不要直接把新版 zip 解压到旧目录所在的上级目录并选择「合并文件夹」；也不要把旧目录改名后再把新版解压到新路径——绝对路径变化后，设置里的默认保存目录与历史任务的输出目录会指向旧位置。旧版 `settings.json` / `tasks.json` 缺少的新字段（如 `pdfLayout`、`exportEpub`）在加载时会自动使用默认值，无需手工修改。

### 安装版：直接覆盖安装

1. 退出正在运行的应用。
2. 运行新版 `JMComic Desk_<version>_x64-setup.exe` 覆盖安装即可，**不要先卸载**。
3. 设置与任务记录位于 `%APPDATA%\com.jmcomic.desktop`，默认下载目录位于「下载」目录下的 `JMComic Desk`（或你在设置中自定义的目录），安装包不会触碰这些位置。
4. 如不放心，可在安装前把 `%APPDATA%\com.jmcomic.desktop` 整个复制一份作为备份。

## 代码签名与安全软件误报

当前发布的二进制**尚未做 Authenticode 代码签名**，因此 Windows 可能显示「未知发布者」或 SmartScreen 提示，个别杀毒软件也可能对 PyInstaller 打包的引擎产生误报。程序文件已写入的版本资源如下：

| 文件 | CompanyName | 产品 / 描述 | 版权 |
| --- | --- | --- | --- |
| `jmcomic-desk.exe`（应用） | `jmd` | JMComic Desk | Copyright © 2026 jmd |
| `jm-engine.exe`（引擎） | `jmd` | JMComic Desk Engine | Copyright (C) 2026 jmd |
| 安装包 `*-setup.exe` | 显示在安装 / 卸载信息中 | JMComic Desk | Copyright © 2026 jmd |

这些信息来自 `src-tauri/tauri.conf.json` 的 `bundle.publisher` / `copyright` / `shortDescription` / `longDescription` / `licenseFile` 以及 `engine/jm_engine.spec` 中的 `VSVersionInfo`，版本号统一取自 `package.json`。

进一步降低误报与警告的建议（按效果排序）：

1. **代码签名（最有效）**：购买 OV / EV 代码签名证书或使用云签名服务（如 Azure Trusted Signing、SignPath Foundation 对开源项目免费），并在 `tauri.conf.json` 的 `bundle.windows` 中配置 `certificateThumbprint` / `digestAlgorithm` / `timestampUrl`（或 `signCommand`）。同时用 `signtool` 给 `engine/jm-engine.exe` 签名后再打包，签名后 SmartScreen 信誉会随下载量逐步建立。
2. **保持 onedir 而非 onefile**：项目引擎已是 `onedir` 目录形态，避免了解压到临时目录自释放的行为（这是 PyInstaller 单文件被误杀的主要原因），请勿改为 `--onefile`；`UPX` 也保持关闭。
3. **发布校验值**：Release 工作流会自动生成 `SHA256SUMS.txt` 并随安装包、便携包一起发布；用户可用 `certutil -hashfile <文件> SHA256` 或 `Get-FileHash` 对照校验，确认文件未被篡改。
4. **提交误报样本**：如遇 Defender 拦截，可在 [Microsoft Security Intelligence](https://www.microsoft.com/en-us/wdsi/filesubmission) 提交文件申诉；其他厂商也提供类似的误报反馈入口。
5. **多引擎自检**：发布前用 VirusTotal 扫描安装包与便携包，记录误报厂商并针对性申诉。

## 持续集成与发布（GitHub Actions）

仓库内置两条工作流，使用 GitHub 自动提供的 `GITHUB_TOKEN`；发布工作流额外需要仓库 Secrets（见下方）：

| 工作流 | 触发条件 | 做什么 |
| --- | --- | --- |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | push 到 `main`、Pull Request、手动 | 前端：版本同步校验 → `npm run typecheck` → `npm run build`；引擎：Python 3.13 跑 `unittest`；Rust：`cargo check --locked` |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | 推送 `v*.*.*` 标签（手动触发只出构建产物，不发版） | 校验标签与 `package.json` 版本一致 → **Windows**：打包并自检引擎 → `tauri build` 生成 NSIS 安装包与 updater 签名（`*-setup.exe.sig`）→ 组装便携 zip → 生成 `latest.json`；**Android arm64**：配置签名 → `tauri android build --apk` → 校验 APK 签名 → 生成 `android-latest.json`；**发布**：汇总全部产物并写 `SHA256SUMS.txt` → 先建 draft 上传再正式发布（`--latest`） |

### 发布工作流所需的 Secrets

在仓库 Settings → Secrets and variables → Actions 中配置：

| Secret | 说明 |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Tauri updater 的 minisign 私钥（`tauri signer generate` 生成；桌面构建用于产出 `*-setup.exe.sig`） |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 上述私钥的密码 |
| `ANDROID_KEYSTORE_BASE64` | 安卓 release keystore（`.jks`）的 base64 内容（`base64 -w0 jmcomic-desk-release.jks`） |
| `ANDROID_KEYSTORE_PASSWORD` | keystore 密码 |
| `ANDROID_KEY_ALIAS` | 可选，默认 `jmcomic-desk` |
| `ANDROID_KEY_PASSWORD` | 可选，默认与 `ANDROID_KEYSTORE_PASSWORD` 相同 |

桌面端 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey` 必须与私钥成对；更换密钥后已安装的旧版本将无法验证新版本的更新包。发布时先创建 draft Release 上传全部产物再正式发布，`releases/latest/download/latest.json` 与 `android-latest.json` 只在全部资产就绪后才可见，避免客户端拿到不完整的更新清单。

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

版本变更记录见 [`CHANGELOG.md`](CHANGELOG.md)。发布前先在 `CHANGELOG.md` 顶部补充本次版本的变更摘要。

脚本会依次：`npm version` 更新 `package.json` / `package-lock.json` → 同步其余清单 → 提交 `chore(release): vX.Y.Z` → 创建附注标签 `vX.Y.Z` → 推送提交与标签。标签推送后 `Release` 工作流自动构建并发布，发布页会出现 Windows 安装包 / 便携包、安卓 arm64 APK、更新清单（`latest.json`、`android-latest.json`）与 `SHA256SUMS.txt`。

- `node scripts/release.mjs patch --dry-run`：只预览目标版本，不写文件。
- `node scripts/release.mjs patch --no-push`：只在本地提交并打标签，稍后手动 `git push origin main --follow-tags`。
- `npm run version:sync` / `npm run version:check`：手动同步或校验各清单版本是否一致（CI 中也会校验）。
- 若 Release 步骤报权限错误，到仓库 Settings → Actions → General → Workflow permissions 勾选 **Read and write permissions**。

## 数据与配置位置

| 内容 | 安装版位置 | 便携版位置（exe 同目录存在 `portable.flag`） |
| --- | --- | --- |
| 设置、任务记录、更新偏好 | `%APPDATA%\com.jmcomic.desktop`（`settings.json` / `tasks.json` / `update.json`） | `data/` |
| 封面缓存、日志 | 系统应用缓存 / 日志目录 | `cache/`、`logs/` |
| 归档阅读缓存 | 系统应用缓存目录下的 `reader/`（ZIP / EPUB 解压出的图片，按文件大小与修改时间复用） | `cache/reader/` |
| 默认下载目录 | 用户「下载」目录下的 `JMComic Desk`（可在设置中修改） | `downloads/` |
| WebView2 数据 | 系统默认位置 | `webview/` |

> 便携版的 `settings.json` 与 `tasks.json` 保存的是绝对路径；移动或重命名便携版文件夹后，请到「设置」里重新选择保存目录，历史任务记录的输出路径也会指向旧位置。

## 说明与限制

- Windows 桌面端与 Android 端共用同一套前端与 Python 引擎；Android 端目前只提供 arm64 APK（未提供 x86_64 或 32 位版本），Windows 端的打包脚本与虚拟环境路径当前针对 Windows。
- 解析与下载依赖 `jmcomic` 及其客户端实现，网络异常、域名切换、图片解密由该库处理；失败信息会经 `friendly_error` 转为中文提示。
- 章节内部分图片失败时任务状态为「部分完成」，已成功的内容保留在本地。
- 取消下载会停止后续请求，已写入磁盘的图片会保留。
- 书架扫描的是「默认下载目录」与历史任务使用过的保存目录，手动移动到其他位置的漫画不会出现在书架中。
- 阅读器直接读取章节文件夹中的图片；若只保留了 PDF，则通过系统默认阅读器打开，不在应用内渲染 PDF。
- 「打开文件夹 / 打开 PDF」在 Windows 上直接调用系统 Shell（`ShellExecuteExW`，目录以 `open` 交给已运行的资源管理器，单文件导出用 `SHOpenFolderAndSelectItems` 定位选中），不经过 PowerShell / `explorer.exe` 子进程；路径会先规范化为反斜杠原生路径，目录已不存在时回退打开最近的上级目录。
- 阅读器设置与阅读进度保存在 WebView 的 localStorage 中（便携版位于 `webview/` 目录，安装版位于 WebView2 用户数据目录），清除 WebView 数据会同时清空阅读进度。
- 删除操作不经过回收站，确认后无法恢复，请谨慎勾选删除范围。
- 本项目不内置任何漫画内容或站点凭据；请遵守所在地法律与内容平台条款，仅下载合法授权内容。

## 许可

本项目以 [MIT License](LICENSE) 开源。打包与分发时涉及的第三方组件声明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
