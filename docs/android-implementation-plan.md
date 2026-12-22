# JMComic Desk 安卓端实施方案

> 分支：`feat/android`（所有安卓相关开发只在此分支进行，`main` 保持桌面端现状）
> 状态：方案已定稿；运行时不再需要任何自建 wheel（`curl_cffi` 用 PyPI 官方 cp313 Android wheel，`pikepdf` 由纯 Python 的 `pypdf` 替代写书签），可直接进入 P0/P1

## 1. 目标与非目标

**目标**：在保留现有 Windows 桌面端代码与行为不变的前提下，新增 Android APK，功能覆盖：解析/搜索作品、选择章节下载、PDF/EPUB/ZIP 导出、本地书架、内置阅读器、后台下载、系统分享。

**技术路线**（已排除 Buildozer + Kivy / python-for-android 独立工程）：

```
Android APK（单个应用进程）
├─ React 19 前端（Android System WebView，与桌面端同一份代码，做响应式/触控适配）
├─ Tauri 2 Rust 核心（commands / state / library，沿用现有逻辑）
│    └─ engine.rs：桌面用 sidecar 子进程，Android 用回环 TCP 连接进程内 Python
├─ Kotlin 插件（Tauri Android 插件 / gen/android 内源码）
│    ├─ EngineBridge：启动/停止 Python 回环服务，返回端口与 token
│    ├─ DownloadService：前台服务（dataSync）+ 通知 + WakeLock
│    ├─ FileShare：FileProvider / ACTION_VIEW / ACTION_SEND / MediaStore 导出
│    └─ 返回键、沉浸式全屏、屏幕常亮
└─ Chaquopy 17.x 嵌入的 CPython 3.13（同进程，JNI）
     └─ engine/jm_bridge.py + jm_engine/* + jmcomic 2.7.16（源码基本原样复用）
```

**非目标**：不重写 Rust 引擎；不改桌面端 sidecar 启动方式；不引入 Kivy/Flutter/Compose 第二套 UI；首版不做 iOS。

## 2. 关键设计

### 2.1 Python 运行方式

- Chaquopy 以 JNI 方式在应用进程内启动 CPython 3.13，Python 与 Kotlin、Rust（`libjmcomic_desk_lib.so`）处于同一进程，不存在 Android 10+ 禁止执行数据目录可执行文件的限制。
- Python 解释器与 `jmcomic` 首次导入预计 1–3 秒，启动时异步预热（`app_bootstrap` 本来就异步等待引擎健康检查），必要时用启动页过渡。
- Chaquopy 要求：minSdk ≥ 24，ABI 只保留 `arm64-v8a`（模拟器可加 `x86_64`），构建机需安装同小版本 Python（3.13）用于 `pip`/`pyc` 步骤。
- Chaquopy 17.x 支持 AGP 7.3–9.5，若与 Tauri 模板 AGP 版本不匹配，优先调整 Chaquopy 版本；仍不匹配再调模板 AGP。

### 2.2 引擎桥接：回环 TCP + 现有 JSONL 协议

不在 Rust 里通过 JNI 逐条调用 Python，而是**保留现有 JSON Lines 协议**，只把传输从 stdio 换成回环 socket：

1. Rust 调用 Kotlin 插件 `startEngine` → Kotlin 调 `Python.getInstance().getModule("jm_bridge").callAttr("start_server", token)`。
2. Python 在 `127.0.0.1:0`（随机端口）起 `asyncio.start_server`，返回端口；`jm_bridge.py` 的请求分发与事件推送逻辑复用现有实现，首行校验 token。
3. Rust `engine.rs` 用 `tokio::net::TcpStream` 连接，读写两端拆分为 `OwnedReadHalf/WriteHalf`，复用 `request()`、`handle_protocol_line()`、`read_stdout()` 的解析逻辑；事件仍通过 `app.emit` 转发给前端。
4. `shutdown`/`restart`：Rust 通知 Kotlin 停服务并关闭 Python 端 server；进程退出即释放。

`engine.rs` 引入传输抽象（`EngineTransport`：`Sidecar` / `Loopback`），桌面端默认走 `Sidecar`，`#[cfg(target_os = "android")]` 走 `Loopback`。

### 2.3 依赖策略（Chaquopy pip）

| 包 | 来源 | 说明 |
|---|---|---|
| `pillow==11.0.0`、`pycryptodome==3.21.0`、`pyyaml==6.0.3`、`lxml==5.3.0`、`cffi==1.17.1`、`psutil` | Chaquopy 官方索引 | 已有 cp313 `android_24_arm64_v8a` wheel（`cffi` 索引最高为 1.17.1） |
| `curl_cffi==0.17.1` | PyPI 官方 Android wheel | `curl_cffi-0.17.1-cp313-cp313-android_24_arm64_v8a.whl`（8.2MB，自包含：`_wrapper.abi3.so` 静态链入 curl-impersonate，仅额外携带 `libc++_shared`，LOAD 段均 0x4000 对齐，兼容 16KB 页）。依赖 `cffi>=2.1.1`、`certifi>=2026.10.19`，见下方说明 |
| `certifi` | PyPI | 纯 Python |
| `img2pdf==0.6.3` | PyPI | 纯 Python，依赖 Pillow |
| `jmcomic==2.7.16` | PyPI（`--no-deps` 安装） | 纯 Python；用 `--no-deps` 绕开其对 `curl-cffi` 的强制依赖声明 |
| `pypdf==7.4.2` | PyPI | 纯 Python（BSD，无必选依赖），替代 `pikepdf` 写 PDF 章节书签；桌面端与安卓端统一使用 |

**pikepdf 替代方案（已实测）**：`pikepdf` 在本项目只用于 `pdf_export.add_pdf_outline()` 写章节书签（jmcomic 仅在启用 PDF 加密时惰性 import 它，本项目 `encrypt` 恒为 None，不会触发）。改用纯 Python 的 `pypdf`：
- `PdfWriter(PdfReader(BytesIO(pdf_bytes)), incremental=True)` + `add_outline_item(title=..., page_number=...)` + `write(BytesIO())`，**增量模式只在文件尾追加书签对象和新的 xref，不改写原有页面流**。
- 实测（桌面 Python 3.13，pypdf 7.4.2）：10 页 0.09MB PDF 0.02s；30 页 46.4MB PDF 0.10s（pikepdf 0.17s），输出体积与原文件基本一致，页数与书签经 pypdf 与 pikepdf 双向校验一致。
- 差异：pypdf 生成的书签项用 `/A` GoTo 动作（`/A << /S /GoTo /D [page /Fit] >>`）而非 pikepdf 的 `/Dest` 数组，二者都是 PDF 规范写法，主流阅读器（pdf.js / PDFium / Adobe / Apple PDFKit）均支持；`engine/tests/test_engine.py` 的 `_outline` 辅助函数需同时识别两种结构。
- 运行时不再需要 `pikepdf`；桌面测试仍可保留它作为独立校验工具（不进入安卓包）。`engine/requirements.txt`、`engine/pyproject.toml` 增加 `pypdf==7.4.2`，`engine/jm_engine.spec` 不再收集 `pikepdf`（体积也随之减小）。

**原则：curl_cffi 不设兜底，保持与上游引擎一致**。不使用 curl_cffi shim；若真机上 `curl_cffi` 无法加载/使用，暂停并汇报，不擅自降级实现。（pikepdf → pypdf 是对本项目自研书签代码的等价替换，不属于对上游引擎的降级。）

**cffi 版本问题（已实测）**：PyPI 上 `cffi 2.1.1` 没有 Android wheel（只有 iOS/macOS/Linux/Windows），但 Chaquopy 索引提供 `cffi 1.17.1` 的 cp313 arm64 wheel。curl_cffi 0.17.1 元数据声明 `cffi>=2.1.1`，但桌面 Python 3.13 实测 `curl_cffi 0.17.1 + cffi 1.17.1` 可正常 import 并以 `impersonate="chrome"` 完成 HTTPS 请求（200），说明该约束是构建期要求、运行时 ABI 兼容。Chaquopy 安装时对 `curl_cffi`、`jmcomic` 使用 `--no-deps`，显式安装 `cffi`、`certifi`、`pillow` 等依赖，避免 pip 因版本约束拒绝解析。

**原则：不设兜底，保持与上游引擎一致**。不使用 curl_cffi shim；若真机上 `curl_cffi` 无法加载/使用，暂停并汇报，不擅自降级实现。

### 2.4 自建 wheel 交付约定（当前无）

- 运行时不再需要任何自建 Android wheel：`curl_cffi` 用 PyPI 官方 `cp313-cp313-android_24_arm64_v8a` wheel；`pikepdf` 已由纯 Python 的 `pypdf` 替代。
- `android/wheels/` 目录与约定保留备用（例如将来某个依赖确需自建时）：CPython 3.13、ABI `arm64-v8a`、标签 `android_24_arm64_v8a`、`.so` 用 NDK 编译且依赖库随 wheel 打包、建议 `LOAD` 段 16KB 对齐。
- `jmcomic` 若存在按 `__file__` 读取的数据文件，按需在 Chaquopy 配置 `extractPackages("jmcomic")`。

### 2.5 存储与路径

| 项 | Android 方案 |
|---|---|
| 配置/任务/缓存 | `app_config_dir` / `app_data_dir` / `app_cache_dir`（Tauri 在 Android 上映射到应用私有目录，沿用 `resolve_paths`） |
| 默认下载目录 | 应用专属外部目录 `Context.getExternalFilesDir(DIRECTORY_DOWNLOADS)/JMComic Desk`（Tauri `download_dir()` 经 Kotlin `PathPlugin` 映射，`state.rs` 拼接 `JMComic Desk`；免权限，文件管理器/USB 可见于 `Android/data/com.jmcomic.desktop/files/`） |
| 公共目录导出（可选，P4） | MediaStore 写入公共 `Download/JMComic Desk`，设置里提供“导出到系统下载目录” |
| 目录选择器 | Android 上隐藏桌面端“默认下载目录”自由选择；若需要则走 SAF `ACTION_OPEN_DOCUMENT_TREE`（持久化授权） |
| 书架扫描 | `library.rs` 逻辑不变，根目录换成上面的 Android 下载目录 |

### 2.6 Kotlin 原生能力

- **后台下载**：`DownloadService`（`foregroundServiceType="dataSync"`），Rust 在任务入队/结束时通过 `run_mobile_plugin` 通知启停；Python 通过 Chaquopy 调 Java 层更新通知进度；`PARTIAL_WAKE_LOCK` 防止 CPU 休眠。Manifest 声明 `INTERNET`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_DATA_SYNC`、`POST_NOTIFICATIONS`、`WAKE_LOCK`、`ACCESS_NETWORK_STATE`；Android 13+ 首次启动请求通知权限，Android 14+ 声明服务类型。
- **打开/分享**：`FileProvider`（`res/xml/file_paths.xml` 覆盖应用外部目录）+ `ACTION_VIEW`（PDF 等）/ `ACTION_SEND`；替换桌面端“打开文件夹”（安卓无此概念，改为“打开/分享”）。
- **界面细节**：返回键拦截并派发给前端（关闭阅读器/弹层）、沉浸式全屏与状态栏、阅读器屏幕常亮、下载完成通知。

## 3. 分阶段计划与验收

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **P0 工具链** | JDK 17+、Android SDK（platform-tools / build-tools / platform 34+）、`ANDROID_HOME`；`npm run tauri android init` 生成 `src-tauri/gen/android` 并提交到本分支 | `tauri android build --debug --apk` 产出可安装 APK，真机/模拟器打开显示 mock 模式 UI |
| **P1 引擎桥接验证（关键）** | 接入 Chaquopy、安装依赖（含 PyPI `curl_cffi` cp313 wheel + Chaquopy `cffi 1.17.1`）、`jm_bridge.py` 增加 TCP 模式、Kotlin `EngineBridge`、Rust 最小连接测试 | 真机上 `engine.health` 返回 ready；`album.preview` 真实请求成功（验证 curl_cffi 可用） |
| **P2 Rust 传输层** | `engine.rs` 抽象 `Sidecar`/`Loopback` 传输；`start/restart/shutdown`、事件转发、超时与断线重连 | 桌面端 `cargo check`、现有功能回归通过；Android 端 `app_bootstrap` 正常 |
| **P3 引擎与导出适配** | 路径（下载目录/缓存）、`add_pdf_outline` 改用 `pypdf` 增量写入（桌面/安卓共用）、`jmcomic` 数据文件提取 | Android 上完成：预览 → 下载 1 话 → 导出 PDF/EPUB/ZIP → 书架扫描 → 阅读 ZIP/EPUB 内页；桌面端 engine 单测全绿（含书签断言） |
| **P4 Kotlin 原生插件** | 前台服务/通知/权限/WakeLock、FileProvider 分享与打开、MediaStore 导出、返回键/沉浸式/常亮 | 切后台/熄屏下载持续进行并有进度通知；导出文件可分享到系统应用；返回键行为正确 |
| **P5 Rust 平台适配** | `state.rs` 安卓默认目录、`commands.rs` `open_folder/open_file` 走插件、`tauri.conf.json` 移动端配置（避免打包 63MB 引擎资源）、capabilities、应用图标 | Android 上无桌面专属报错；Windows 安装包/便携包构建不受影响 |
| **P6 前端响应式与触控** | 断点（约 860px）下侧边栏改底部 Tab/抽屉、`100dvh` + safe-area、逐页适配（下载台/书架/队列/设置/日志）、去掉 hover-only 交互、`Reader.tsx` 点击区/滑动/双指缩放/常亮/沉浸式 | 手机竖屏全部页面可操作无横向溢出；阅读器触控流畅；桌面宽屏样式与交互不变 |
| **P7 构建/签名/CI** | `tauri android build --apk`（arm64）、keystore 签名、`release.yml` 增加 Android job、README/CHANGELOG 更新、版本同步脚本核对 | 产出可安装 release APK；桌面端构建与发布流程保持原样 |

## 4. 预计改动文件

**新增**
- `src-tauri/gen/android/`（Tauri 生成 + Chaquopy/Gradle/Kotlin 定制，提交）
- `src-tauri/gen/android/app/src/main/java/com/jmcomic/desktop/…`（`EngineBridge`、`DownloadService`、`FileShare` 等）
- `src-tauri/src/mobile.rs`（Rust 侧 Android 插件注册与调用封装，`cfg(target_os = "android")`）
- `src/lib/platform.ts`、`src/components/MobileNav.tsx`（或等价物）
- `android/wheels/`（自建 whl 放置目录，二进制忽略）
- `docs/android-implementation-plan.md`（本文档）

**修改（均以 `cfg` / 断点隔离，不改变桌面行为）**
- `src-tauri/src/engine.rs`：传输抽象；`resolve_launch` 增加 Android 分支
- `src-tauri/src/lib.rs`：注册移动端插件
- `src-tauri/src/state.rs`、`src-tauri/src/commands.rs`：路径、打开/分享
- `src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`src-tauri/Cargo.toml`
- `engine/jm_bridge.py`：新增 TCP 监听入口（stdin/stdout 模式保留）
- `engine/jm_engine/pdf_export.py`：`add_pdf_outline` 改用 `pypdf` 增量写入；`engine/requirements.txt`、`engine/pyproject.toml`、`engine/jm_engine.spec`、`engine/tests/test_engine.py` 相应调整
- `src/styles/app.css`、`src/App.tsx`、`src/components/*`：响应式与触控
- `.github/workflows/release.yml`、`README.md`、`CHANGELOG.md`

## 5. 风险与回退

1. **curl_cffi 在真机上加载/使用失败**（最高风险）：已确认 PyPI 有官方 cp313 Android wheel 且 wheel 自包含、16KB 对齐；桌面实测 cffi 1.17.1 可驱动 curl_cffi 0.17.1。仍待真机验证 `_wrapper.abi3.so`（链接 `libpython3.13.so` + Chaquopy cffi 1.17.1）。若失败：先评估为 Chaquopy 构建 `cffi 2.1.1` Android wheel；仍不行则**按约定暂停并汇报**，不做 shim 降级。
2. Chaquopy 与 Tauri 模板 AGP 版本不兼容：调整 Chaquopy 版本或模板 AGP 版本。
3. APK 体积（Python + 依赖预计 +40–60MB）：仅保留 `arm64-v8a`。
4. Android 15+ 16KB 页设备：`curl_cffi` 官方 wheel 已确认 0x4000 对齐；其余来自 Chaquopy 索引的 wheel 需真机验证。
5. 启动耗时/内存：启用 `pyc` 预编译，必要时拆分首屏与引擎预热。
6. 国产 ROM 后台限制：前台服务 + 引导用户关闭电池优化/加白名单。
7. 桌面端回归风险：所有改动走条件编译/断点，每个阶段跑 `npm run typecheck`、`npm run build`、`cargo check`、engine unittest。
8. pypdf 书签兼容性：书签项为 `/A` GoTo 动作，已用 pypdf 与 pikepdf 双向校验；上线前在常见阅读器（系统/浏览器 PDF 查看器）抽查一次目录跳转。

## 6. 当前状态与下一步

- [x] 新建分支 `feat/android`，本方案提交在该分支；`main` 未改动
- [x] 依赖已全部就绪：`curl_cffi` 用 PyPI 官方 cp313 Android wheel；`pikepdf` 改用纯 Python `pypdf`（实测通过）；无需自建 wheel
- [x] 开始 P0：环境检查与 `tauri android init`（`src-tauri/gen/android` 已提交；debug APK 在带 ARM 转译的 API 36 x86_64 模拟器上安装运行，显示 mock 模式 UI）
- [x] P1：Chaquopy 接入 + 回环桥接 + `engine.health` / `album.preview` 验证（arm64 debug APK 在带 ARM 转译的 API 36 x86_64 模拟器上运行：日志 `[engine] ready: JMComic Engine 0.1.1 / jmcomic 2.7.16`，UI 显示“引擎就绪”，`album.preview 350234` 经 `curl_cffi 0.17.1` 真实请求成功返回《董卓 上+下》）
  - 实现要点：`jm_bridge.py` 拆出 `EngineSession` + `LoopbackServer`（`127.0.0.1` 随机端口，首行 token 校验，stdio 模式保留）；Rust 新增 `EngineLaunch::Loopback` / `EngineProcessKind::Loopback` 与 `mobile.rs`（调用 Kotlin `EngineBridgePlugin`）；Gradle 仅保留 64 位 ABI（`arm64-v8a`、`x86_64`，改 `RustPlugin.kt`），`syncEnginePython` 将 `engine/jm_bridge.py` 与 `jm_engine/**/*.py` 同步到 `buildDir/python-src`；`pip --no-deps` 安装需显式补 `chaquopy-libffi/libxml2/libxslt/freetype/libjpeg/libyaml` 运行时库。
  - 注意：P1 验证在模拟器（非物理真机）上完成，真机复验可安装 `arm64` debug APK；本机构建时 WorkBuddy 沙箱注入的 `PYTHONPATH` 会干扰 Gradle/Chaquopy 的 Python，需 `env -u PYTHONPATH` 构建；`src-tauri/gen/android/app/build` 本机为指向 D 盘的 junction（已被 gitignore，不入库）。
  - 顺带修复：`backend.py::_load_cover` 原以 `.bin` 后缀调用 `download_album_cover`，jmcomic 因未知扩展名拒绝写图导致封面为空；现改为先下载到 `.jpg` 临时文件再转存 `cover_{id}.bin`（桌面/安卓共用）。
- [x] P2：Rust 传输层收尾与验证
  - 回环生命周期加固：`jm_bridge.py` 的 `start_server` 仅在 token/模式一致时复用，否则替换旧服务并断开旧连接；`stop_server(token)` 带 token 校验，旧客户端无法停掉新桥；`LoopbackServer.stop()` 主动关闭已连接客户端。
  - Rust：`EngineProcessKind::Loopback` 记录 token；`stop_process` / `handle_process_exit` 带 token 停止内嵌桥（断线退出时先 await 停桥再通知上层，避免与重连竞态）；连接/握手 5s 超时、连接失败清理新桥；回环启动健康检查超时 45s（覆盖 Android 冷启动导入 jmcomic）。
  - 验证：`cargo check`（桌面 + `aarch64-linux-android`）、`npm run typecheck`、engine 单测 34 项全绿（新增 `LoopbackBridgeTests`：错误 token 拒绝、同 token 重连、不同 token 替换并断开旧连接、过期 token 无法停新桥）；桌面 stdio sidecar mock 回归通过；模拟器 arm64 APK 冷启动 `app_bootstrap` 就绪、设置→运行日志→重启引擎（旧端口关闭、新端口监听、约 0.5s 就绪）、重启后 `album.preview 350234` 真实请求与封面正常。
- [x] P3：Android 引擎与导出适配 + 全链路验证
  - WebP 解码桥接（`engine/jm_engine/android_webp.py`）：Chaquopy 的 Pillow 11.0.0 wheel 不含 WebP 支持（`PIL/_imaging.so` 未链 `_webp`，索引也无 `libwebp`），而 jmcomic 页面图基本为 `.webp`，导致下载全部 `cannot identify image file`。现于 `jm_bridge.start_server()` 调用 `install()`：仅 Chaquopy 且 Pillow 无 WebP 时，按 RIFF/WEBP 魔数拦截 `PIL.Image.open`（用 Android `BitmapFactory.decodeByteArray` 解码后转 PNG 交回原 open），并 patch `Image.save`（目标 WEBP 时用 `Bitmap.copyPixelsFromBuffer` + `compress(WEBP_LOSSY)` 编码）；桌面为 no-op，`JM_DISABLE_ANDROID_WEBP=1` 可禁用。
  - PDF 书签：`pdf_export.add_pdf_outline` 改用 `pypdf==7.4.2` 增量写入（运行时不再依赖 `pikepdf`；`pikepdf` 仅保留桌面测试校验），`requirements.txt`/`pyproject.toml` 加 `pypdf`，`jm_engine.spec` 去掉 `pikepdf`、`excludes` 加 `pikepdf/android/java`；单测 36 项全绿（含 `test_pdf_outline_is_appended_incrementally`：原 PDF 前缀保留、增量 < 4KB、pypdf 读回书签）。
  - 设备验证（模拟器 arm64 debug APK `D:/Android/downloads/jmd-p3c-arm64.apk`，主机真实网络）：
    - 冷启动日志 `Android WebP codec bridge enabled for Pillow` → `[engine] ready`；解析 `350234` 得到《董卓 上+下》2 话 / 50 页；
    - 下载 1 话（25 张 `.webp`）成功；再次提交 2 话 + PDF 导出时，已有 25 张自动跳过、仅下载第 2 话 25 张，导出 `[JM350234]董卓 上+下.pdf`（34.9MB）；拉回主机用 pypdf 校验：50 页，书签 `第1话 董卓 上+下 → p0`、`第2话 董卓 下 → p25`；
    - 书架扫描：1 作品 / 2 章节 / 50 页 / 50.6MB，卡片显示 原图/EPUB/PDF/ZIP 徽标，封面正常，阅读进度（第1话第1页 2%）持久化；
    - 删除“仅原图”后书架变为“仅导出”并保留 EPUB/PDF/ZIP；此时点击阅读分别走 `library_archive_chapters` → `extract_archive_pages`，ZIP 与 EPUB 均能解压到应用 cache `reader/<hash>` 并在阅读器显示（顶栏来源分别为 `ZIP 解压阅读` / `EPUB 解压阅读`，1/25 页，图片经 asset 协议加载）。
  - 已知问题（留待后续阶段）：① 安卓上“打开 PDF/打开文件夹”经 `tauri_plugin_opener` 打开应用私有文件失败，UI 有错误提示，需 P4/P5 的 FileProvider + `ACTION_VIEW`；② 阅读器顶栏位于透明状态栏下方，物理触摸点被系统状态栏区域拦截（CDP/桌面正常），需 P6 做 safe-area/沉浸式适配；③ 退出应用时 `stopEngine` 偶发 `Null pointer in call_method obj argument`（Chaquopy 关闭期 `getModule` 返回空），仅日志报错不影响退出，P4 改 Kotlin 插件时加空值保护。
  - 注：P3 未改动 `state.rs` 的默认下载目录（当前验证用的下载目录由前端设置选择应用专属外部目录 `Android/data/com.jmcomic.desktop/files/Download/JMComic Desk`），默认目录适配按计划在 P5 处理。
- [x] P4：Kotlin 原生插件与前端接入
  - 实现：新增 `DownloadService`（`dataSync` 前台服务，渠道 `downloads`，`NotificationCompat` 进度通知，`PARTIAL_WAKE_LOCK` 6h 上限、服务销毁释放，点击通知回到 `MainActivity`）与 `PlatformPlugin`（`syncDownload` / `openFile` / `shareFile` / `exportToDownloads` / `setKeepScreenOn` / `setImmersive`）；`MainActivity` 增加返回键回调（经 WebView 调 `window.__jmHandleBack()`，未处理则 `moveTaskToBack(true)`）与 Android 13+ `POST_NOTIFICATIONS` 运行时申请；`file_paths.xml` 收紧为 `external-files-path`/`files-path`/`cache-path`；Manifest 声明 FGS/通知/唤醒锁/网络权限与 `DownloadService`（`foregroundServiceType="dataSync"`）；`EngineBridgePlugin.stopEngine` 加 `getModule` 空值保护。
  - Rust：`mobile.rs` 新增 `platform-bridge` 插件与调用封装；`state.rs::emit_task` 按当前任务快照同步通知（仅进度变化 600ms 节流，阶段切换/停止立即发送；下载阶段显示 `已下载 x/y 张 · z%` 确定进度，导出/解析为不确定进度；队列中或活动任务存在时保持服务，否则停止并移除通知）；`commands.rs` 新增 `share_file` / `export_to_downloads` / `set_keep_screen_on` / `set_immersive`，`open_file` 在 Android 走 FileProvider `ACTION_VIEW`（桌面逻辑不变）。
  - 前端：新增 `src/lib/platform.ts`（`isAndroid` + 返回键处理器栈，LIFO）；App 返回键逻辑（公告不可关闭则吞掉、非下载台页面回到下载台、否则交由原生退到后台）；`LibraryPage` 删除弹层返回关闭、Android 卡片“打开文件夹”替换为“分享导出文件”（优先 PDF → EPUB → ZIP，`ACTION_SEND` + `FileProvider`）；`Reader` 打开时保持屏幕常亮、全屏按钮在 Android 走原生沉浸模式、返回键依次关闭抽屉/退出沉浸/关闭阅读器。
  - 设备验证（模拟器 arm64 debug APK `D:/Android/downloads/jmd-p4-arm64.apk`，`cargo check` 桌面 + `aarch64-linux-android`、`npm run typecheck` 通过）：
    - 首次启动弹出通知权限系统对话框，允许后 `POST_NOTIFICATIONS: granted=true`；
    - 下载任务开始后立即 Home + 熄屏：`DownloadService` `isForeground=true types=0x1`，WakeLock `JMComicDesk:Download` 持有，约 1 分钟完成 25 张图片并释放 WakeLock、停止服务、移除通知；
    - 通知进度实测：`正在启动下载引擎…`（不确定进度）→ `已下载 0/25 张 · 0%` → `1/25 4%` → `8/25 32%` → … → `21/25 84%` → 完成后通知消失；导出阶段显示 `正在导出 PDF…`；
    - 分享：书架卡片点击分享图标弹出系统分享面板（`ChooserActivityLauncher`，显示 `Sharing 1 file [JM350234]董卓 上+下.pdf`）；打开 PDF：`open_file` 经 FileProvider 调起系统 `PdfViewerActivity` 正常渲染；
    - MediaStore 导出：`export_to_downloads` 在公共 `Download/JMComic Desk/[JM350234]董卓 上+下.pdf` 写出同大小文件并返回相对路径；
    - 返回键：阅读器 → 关闭回书架；书架 → 切到下载台；下载台 → `moveTaskToBack` 回桌面且进程存活；删除弹层 → 关闭弹层；
    - 常亮/沉浸式：阅读器打开时窗口 flags 出现 `KEEP_SCREEN_ON`，退出后消失；按 `F` 切沉浸后 `statusBars/navigationBars visible=false`，再按恢复 `visible=true`。
  - 说明：① “打开文件夹”在 Android 上无对应概念，`open_folder` 暂未改造（P5 处理）；MediaStore 导出目前只有 Rust 命令与原生实现，设置页/卡片入口留待 P6；② 当前仍为模拟器验证，真机需复验厂商后台限制；③ 状态栏下阅读器顶栏触摸问题仍在（P6 safe-area 适配）。
- [x] P5：Rust 平台适配、移动端配置与应用图标
  - 路径：`state.rs::resolve_paths` 按平台拆分——Android 跳过 `portable.flag` 探测，`config/data/cache/log` 使用应用私有目录，`download_root` 取 Tauri `download_dir()`（Kotlin `PathPlugin.getDownloadDir` → `getExternalFilesDir(DIRECTORY_DOWNLOADS)`），默认保存目录为 `download_root/JMComic Desk`；新增 `AppPaths::validate_download_dir`（Android 限制在应用外部文件目录/应用数据目录内，先做词法 `.`/`..` 归一化；桌面为 no-op），`update_settings` / `create_task` 校验并返回中文提示，`load_settings` 对空值或非法目录自动回退默认值。
  - 打开：`commands.rs::open_folder` 改为 `async`，Android 分支走 `mobile::open_file`（FileProvider + `ACTION_VIEW`）：单文件直接打开；目录优先打开根部的 PDF > EPUB > ZIP，否则递归查找首张图片（jpg/jpeg/png/webp/gif/bmp/avif）；空目录返回 `NO_OPENABLE_FILE` 友好提示；桌面 Windows/macOS/Linux 逻辑保持不变（`cfg` 隔离）。
  - 移动端配置：新增 `src-tauri/tauri.android.conf.json`（平台配置经 JSON Merge Patch 合并），覆盖 `bundle.resources: []`，Android 构建不再把桌面 `engine/`（63MB `jm-engine.exe` + `.pyd/.dll`）复制进 assets；`src-tauri/gen/android/app/src/main/assets/` 仅剩 Chaquopy 运行时与生成的 `tauri.conf.json`。桌面 `tauri.conf.json` 与打包配置未改动。
  - capabilities：`capabilities/default.json` 的 `core:default` / `opener:default` / `dialog:default` 在 `android-schema.json` 中均存在，Android 构建无权限告警，无需新增 capability。
  - 图标：用 `npx tauri icon src-tauri/icons/icon.png` 生成 Android 自适应图标（`mipmap-anydpi-v26/ic_launcher.xml`、各密度 `ic_launcher/ic_launcher_round/ic_launcher_foreground.png`、`values/ic_launcher_background.xml`），删除模板 `drawable/ic_launcher_background.xml` 与 `drawable-v24/ic_launcher_foreground.xml`；启动器图标与桌面/应用内图标一致。
  - 前端：`api.ts::pickFolder` 在 Android 抛友好提示；设置页/下载台在 Android 隐藏“选择”按钮并提示“保存在应用专属目录，可修改其下的子目录名”；队列/下载台任务卡按钮在 Android 显示“打开文件”。
  - 验证（模拟器 arm64 debug APK `D:/Android/downloads/jmd-p5-arm64.apk`；`npm run typecheck`、`npm run build`、桌面 `cargo check` 通过）：
    - APK 内 `assets/engine` 条目为 0（P4 为 63MB），生成的 `assets/tauri.conf.json` 中 `bundle.resources=[]`；
    - 冷启动 `app_bootstrap` 就绪，默认保存目录为 `/storage/emulated/0/Android/data/com.jmcomic.desktop/files/Download/JMComic Desk`；设置页无“选择”按钮、显示专属目录提示；
    - 目录校验：`/storage/emulated/0/Download/JMComic Desk`、`.../JMComic Desk/../../../..`、`.../JMComic Desk/../../../shared` 均返回 `INVALID_SETTINGS` 中文提示，合法子目录可保存；将设备 `settings.json` 改成桌面风格路径后重启自动回退默认目录；
    - `open_folder`：作品目录 → 相册（Google Photos）显示首张 `.webp`；含导出文件的 `JMComic Desk` 目录 → 系统 PDF 查看器打开 PDF；单文件路径 → PDF 查看器；空目录 → `NO_OPENABLE_FILE`“文件夹里还没有可打开的文件（PDF、EPUB、ZIP 或图片）。”；
    - 启动器应用列表显示新的棕红色书本图标；书架扫描 1 作品、3 个历史任务正常。
  - 说明：APK 仍约 337MB 是 debug 构建（Rust debug `.so` 约 136MB 未剥离、Chaquopy 依赖等），release 精简与签名在 P7 处理；当前仍为模拟器验证，真机待复验。
- [x] P6：前端响应式与触控（safe-area、移动断点、阅读器手势与缩放、MediaStore 导出入口）
  - 安全区：Android WebView 对 `env(safe-area-inset-*)` 支持不可靠，改由原生推送。`MainActivity.kt` 在 `window.decorView` 上设 `ViewCompat.setOnApplyWindowInsetsListener`，取 `WindowInsetsCompat.Type.systemBars() or displayCutout()`，按 `density` 换算 dp 为 `"top,right,bottom,left"` 字符串，经 `webView.evaluateJavascript` 调 `window.__jmApplyInsets(...)`；React 未就绪时 `mainHandler.postDelayed(..., 250)` 重试至多 60 次。前端 `src/lib/platform.ts` 新增 `applySafeInsets(top,right,bottom,left)`，写入 `document.documentElement.style` 的 `--jm-safe-top/right/bottom/left`（px）；`app.css` 的 `:root` 定义 `--safe-top/right/bottom/left: var(--jm-safe-*, env(safe-area-inset-*, 0px))`，桌面/浏览器自动回退 `env`。`index.html` viewport 增加 `viewport-fit=cover`。
  - 移动断点（`@media (max-width: 860px)`）：`.sidebar` 改为固定底部 Tab 栏（`position: fixed; left/right/bottom: 0; z-index: 40`，`color-mix` 半透明表面 + `backdrop-filter: blur(14px)`，padding 含 safe-area），隐藏 `.brand`/`.sidebar-footer`，`.nav` 水平等宽 5 项（图标 + `short` 短标签：下载/书架/队列/设置/日志，`nav-count` 绝对定位到图标右上）；`.app-shell` 单列 `minmax(0,1fr)` + `100dvh`（附 `100vh` 回退）；`.app-main` 预留 `--mobile-tabbar-height: 56px` + `--safe-bottom`；`.app-content` padding 含 safe 变量；`.app-shell::before` 在顶部铺 `height: var(--safe-top)` 背景遮罩，避免滚动内容与透明状态栏图标重叠。
  - 触控目标与去 hover-only：860px 下 `.btn-sm` 36px、`.btn-md` 42px、`.icon-btn-md` 42px、`.icon-btn-sm` 38px、`.input-clear` 30px、`.segmented-item` 36/34px、`.switch` 46x28；`button { touch-action: manipulation; -webkit-tap-highlight-color: transparent }`；移动端隐藏桌面滚动条；`@media (hover: none)` 还原 nav/按钮/封面/搜索项/章节项/选择芯片的 hover 样式。
  - 逐页适配：卡片 padding 14–16px，标题行/工具行可换行；`.library-grid` `minmax(150px, 1fr)`（≤560px 两列）；`.library-actions` 换行、按钮等高；`.chapter-grid` `minmax(160px, 1fr)`（≤560px 单列 `max-height: 260px`）；`.check-chip` `flex: 1 1 150px`（≤560px 100%）；`.about-grid` 两列；`.save-bar` sticky `bottom: 8px`、按钮全宽等分；`.log-view` 200px–58dvh；`.modal-scrim` padding 含 safe-area、`.modal-panel` `max-height: calc(100dvh - 24px - safe)`；`.toast-stack` 位于 Tab 栏上方；`.task-actions` 恢复横向排列。横屏紧凑规则（`min-width: 861px and max-width: 1000px and max-height: 520px`）：侧栏收紧 padding（左右 10px + safe-left）与间距、`.brand-mark` 30px、`.brand-name` 12px、隐藏 `.brand-sub`/`.sidebar-note`、侧栏可滚动并隐藏滚动条（`scrollbar-width: none` + `::-webkit-scrollbar`），保证 5 个导航项、应用名与引擎卡完整。
  - 阅读器移动端（860px）：`.reader-bar`/`.reader-footer` padding 含 safe-area；隐藏顶栏上/下一话与全屏按钮（`reader-fullscreen-btn`），章节按钮占满、页数文字显示；`.reader-strip` 与 `contain` 模式上下预留 chrome 高度 + safe-area；`.reader-settings` 改为底部 sheet（`top: auto; left/right/bottom: 0; width: 100%; max-height: min(82dvh, 100dvh - safe)`，上圆角）；`.reader-drawer` 宽 `min(360px, 88vw)`；键盘提示/触控提示双文案（`reader-end-hint-touch`/`reader-settings-foot-touch`）；`.reader-stage { touch-action: none }`、`.reader-scroll { touch-action: pan-y }`。
  - 手势与缩放：`Reader.tsx` 新增 `pointersRef`/`pinchRef`/`panRef`/`scrollTapRef`——单指拖动平移（放大后可滚动舞台）、位移 > 64px 且横向主导且 < 1200ms 翻页、第二指进入双指缩放、滚动模式轻点（< 10px、< 400ms）切换工具栏。修复 CSS `zoom` 不放大百分比尺寸 flex 子元素的问题：用 `ResizeObserver` 记录舞台尺寸，按 `pageFit` 给 spread 赋像素 `width/height`（`contain` 为舞台宽高，`width` 为舞台宽），再加 `zoom` 与 `.reader-spread { flex-shrink: 0 }`，实测 3x 时图片 1200x1667、舞台可滚动平移，捏回 1x 恢复。
  - MediaStore 导出入口：`LibraryPage` 新增 `exportingId` 与 `handleExport(album)`，Android 卡片动作区增加“导出到系统下载目录”（`api.exportToDownloads`，成功 toast 显示 `Download/JMComic Desk/...` 相对路径）与“分享导出文件”按钮；无导出文件时提示“没有可导出的导出文件”。
  - 验证（模拟器 API 36 x86_64 ARM 转译，arm64 debug APK `D:/Android/downloads/jmd-p6-arm64.apk`；`npm run typecheck`、`npm run build` 通过）：
    - 竖屏 412x915：`--jm-safe-top=48.76px`（状态栏）、`--jm-safe-bottom=24.00px`（手势条）、左右 0；底部 Tab 栏顶 832.7px、高 82.4px（含 safe-bottom）、5 项等宽 78.4px；下载/书架/队列/设置/日志五页 `mainOverflowX=0`、无越界元素；顶部内容从状态栏下开始、状态栏遮罩高 48.76px 背景 `rgb(245,241,232)`；
    - 阅读器：物理 `adb shell input tap` 点击状态栏下方齿轮（y=201px）可打开设置底部 sheet（top 164.7 → bottom 915）——**状态栏下阅读器顶栏触摸被拦截问题已修复**；返回键依次关 sheet → 退出阅读器；滚动模式上下滑动 scrollTop 392；单页模式快滑翻页 2/25→1/25、点右侧 2/25、点左侧 1/25、点中部切换 chrome；双指捏合 3x（img 1200x1667、stage scroll 1236x2745）并可拖动平移（scrollLeft/Top 200→230），捏回 1x 恢复；章节抽屉宽 360px（head 高 119.8 含 safe-top）、页面总览 25 个缩略图正常；
    - 书架：点击“导出到系统下载目录”出现成功 toast（完整显示在 Tab 栏上方），文件写入 `Download/JMComic Desk/`（同名去重 `(1)`）；
    - 下载台：解析 350234 后预览页封面 160px、章节/选项单列、底部操作栏 126px 全宽按钮，无横向溢出；设置页 save-bar 紧贴 Tab 栏上方 5px；日志页 log-view 高 200px；
    - 横屏 915x412：`--jm-safe-left=48.76px`、`--jm-safe-top=24px`，侧栏宽 204px、内容左 padding 72.76px、5 个导航项与引擎卡可见、`mainOverflowX=0`；侧栏 `brand` 不再截断；
    - 桌面回归：1280x800（`vite preview` + headless Chrome）侧栏 228px、桌面布局与样式无变化。
  - 说明：① APK 仍为 debug 构建（约 322MB），release 精简/签名留待 P7；② 状态栏遮罩在浅色主题取 `--color-bg`，深色主题随变量自动适配；③ 真机仍待复验（厂商 WebView 版本差异、手势与系统导航手势冲突）；④ 模拟器验证时注意 `src-tauri/gen/android/app/build` 为指向 `D:\Android\android-app-build` 的 junction，构建产物在 D 盘，磁盘紧张时需先清理回收站/旧 APK。
- [x] P7：构建/签名/CI 与发布
  - 已完成（等待用户真机测试确认）：本地 release keystore `D:/Android/keystore/jmcomic-desk-release.jks`（别名 `jmcomic-desk`，RSA 4096 / 10000 天；密码保存在仓库外 `D:/Android/keystore/.release_pw`，构建用 `src-tauri/gen/android/keystore.properties` 被 `gen/android/.gitignore` 忽略）；`app/build.gradle.kts` 增加条件签名配置（`keystore.properties` 存在时读取并绑定 release signingConfig，不存在时保持未签名以便 CI 注入）；`env -u PYTHONPATH CI=true npx tauri android build --apk --target aarch64` 产出 release APK `release/jmd-v0.1.1-arm64-release.apk`（45.0MB，arm64-v8a，versionName 0.1.1 / versionCode 1001，V2 签名，非 debuggable）。
  - Release 冒烟（模拟器 API 36 x86_64 ARM 转译，卸载 debug 包后全新安装）：冷启动 + 通知权限 + 公告 → 首页“引擎就绪”（safe-area 生效）；解析 350234 成功、封面 WebP 加载；下载 50/50 完成（59s，通知进度正常、完成后移除）；书架 1 作品 / 50 页 / 7.4MB，阅读器打开、底部设置 sheet 正常；勾选 PDF 重新下载（跳过已有 50 张）生成 `[JM350234]董卓 上+下.pdf`；书架“导出到系统下载目录”成功写出公共 `Download/JMComic Desk/[...](2).pdf` 并弹 toast；logcat 无 FATAL/Traceback。体积构成：`lib/arm64-v8a` 17.2MB（Rust release `.so` 5.4MB、libpython 5.2MB 等）、`assets/chaquopy/requirements-common.imy` 16.0MB、stdlib 等约 6MB、`classes.dex` 1.5MB。
  - 用户测试反馈优化（第一轮，已合入，待真机复测）：
    1. 下载台预览页移动端紧凑布局：`@media (max-width: 860px)` 下 `.preview-grid` 改为 `108px minmax(0,1fr)`，`.preview-main { display: contents }` 让 `.preview-head` 与封面并列第一行、`.chapter-section` 跨两列第二行；标题 20px、描述 3 行截断、统计字号/间距收紧；章节列表双列（≤560px 仍保持双列，`max-height: 260px` 滚动）；“下载设置”改为可折叠（`DownloadPage.tsx` `optionsOpen`，桌面默认展开、Android 默认折叠，折叠时显示摘要如“原图 · 不附加导出”，点击标题行/箭头展开）。
    2. 任务“打开文件”改为“打开阅读”：Android 无文件夹概念，原 `open_folder` 会把目录内首张图片交给系统相册；现 `App.tsx::handleOpenTask` 设置 `pendingReadAlbumId` 并切到书架，`LibraryPage` 等加载完成后按 `albumId` 找到作品直接调用 `handleRead`（找不到/不可读时 toast 提示）；`DownloadPage` 最近任务与 `QueuePage` 任务卡在 Android 显示“打开阅读”（BookOpen），桌面仍为“打开文件夹”。
    3. 封面过长修复：`aspect-ratio` 盒子内百分比高度图片会按自身比例撑高容器；`.cover-frame` / `.search-cover` / `.library-cover` / `.continue-cover` / `.reader-page-thumb` 容器 `position: relative`，子图/占位 `position: absolute; inset: 0; width/height: 100%; object-fit: cover`；`.continue-cover` 固定 `width: 62px; aspect-ratio: 3/4`（移动端 56px），移动端 `.continue-card` 改 grid（封面+文字，按钮整行全宽）。
    4. 阅读器：切章后 `useEffect([chapterIndex, settings.mode])` 重置 `scrollTop=0` 与 `pageIndex=0`（`scrollResetPendingRef` 防止旧滚动位置把滑块拉回末尾），底部滑块/页码随新章节回到开头；抽屉/设置打开时渲染 `.reader-scrim`（z-index 18，低于抽屉 20 与设置 24），点击遮罩关闭。
    5. 滚动模式缩放（桌面/安卓共用）：`.reader-scroll` 改 `overflow-x: auto; touch-action: pan-x pan-y`，页面列 `.reader-pages` 按容器宽与 `scrollWidth`（舒适 820 / 宽幅 1180 / 原始不限）设显式像素宽再套 `zoom`，放大后可横向滚动；`wheel` 监听在滚动/分页模式均挂载，`Ctrl + 滚轮` 两种模式都缩放（键盘 `+ - 0` 同步放开）；滚动模式用非被动 `touchstart/touchmove` 处理双指捏合（阻止 WebView 整页缩放），单指轻点仍切换工具栏；设置面板“画面缩放”滑杆在滚动模式也显示，Android 提示“双指捏合缩放画面，放大后可拖动查看”，桌面提示“Ctrl + 滚轮缩放，按 0 恢复 100%”。
  - 本轮验证（release APK `release/jmd-v0.1.1-arm64-release.apk` 覆盖更新，模拟器 API 36 x86_64 ARM 转译；`npm run typecheck`、`npm run build` 通过）：最近任务“打开阅读”直接进入阅读器（第2话 9/25）；底部下一话切到第2话后滑块回左、页码 1/25；章节目录/设置点击遮罩可关闭；设置滑杆调至 240% 画面放大且可横向平移；书架“继续阅读”卡片与封面比例正常；解析 350234 后预览页封面 108px 与信息并排、章节双列、下载设置默认折叠并可点击展开；`git diff --check` 通过。
  - 优雅更新（桌面端与安卓端，代码已合入、待真机复测；尚未发布正式 Release）：
    - 方案：更新渠道为 GitHub Releases 直连（静态清单 `releases/latest/download/latest.json`、`android-latest.json`，不走 API、无需 Token）；桌面节奏为「提示后点击才下载安装」；便携版只提示手动下载；安卓走侧载 APK（应用内下载 + 校验 + 系统安装器）。启动 3.5 秒后静默检查（公告接受后）、每 12 小时检查一次，也可在设置页手动检查；自动检查失败不打扰；有活动或排队任务时拦截更新；更新完成重启后提示「已更新到 vX」。
    - Rust（`src-tauri/src/update.rs` 新增，命令 `update_get_state/check/install/cancel/set_prefs`）：`UpdatePrefs { auto_check, skipped_version, last_check_at, last_seen_version, cached }` 持久化到 `data_dir/update.json`；`check(force)` 桌面走 `tauri-plugin-updater`（`updater_builder().timeout(..).build()?.check()`，安装时 `update.download()` 内部验签 + `update.install()`，Windows 以 `passive` 模式启动 NSIS 后退出进程），安卓自研：`reqwest`（rustls-tls + stream）流式下载 APK 到 `cache_dir/updates/jmd-{version}.apk.part` → `sha2` 校验 → 原子重命名；`version_code_from_semver = major*1_000_000 + minor*1_000 + patch`（0.1.1 → 1001，与 Tauri 生成值一致，附单元测试）；进度事件 `update://progress {stage, version, downloaded, total, percent}`（`downloading/verifying/installing/cancelled`）；`CANCEL_DOWNLOAD` / `INSTALLING` 原子标志 + `InstallingGuard`，取消后重试或再次调起安装器复用已校验 APK；清单 URL 校验必须为 `https://`、sha256 为 64 位 hex；便携版通过 exe 同目录 `portable.flag` 判定，安装返回 `PORTABLE_MANUAL`；桌面安装前 `engine.shutdown()` 停 sidecar，失败 best-effort 重启引擎；`state.rs` 增加 `update_prefs: Mutex<UpdatePrefs>`。
    - 依赖与配置：`tauri.conf.json` 开启 `bundle.createUpdaterArtifacts: true`，`plugins.updater = { pubkey, endpoints: [latest.json], windows.installMode: "passive" }`；`Cargo.toml` 非 Android 依赖 `tauri-plugin-updater = "2"`，Android 依赖 `sha2`/`futures-util`/`reqwest`（`rustls-tls`+`stream`+`json`），通用 `tokio` 加 `fs` feature；updater minisign 私钥存于仓库外 `D:/Android/keystore/jmcomic-desk-updater.key`（密码 `D:/Android/keystore/.updater_pw`），公钥已写入 `tauri.conf.json`。
    - 安卓原生：`PlatformPlugin.kt` 新增 `installUpdateApk`——Android O+ 未授权 `canRequestPackageInstalls()` 时跳转 `ACTION_MANAGE_UNKNOWN_APP_SOURCES` 并提示允许后重试；否则经 `FileProvider`（`file_paths.xml` 的 `cache-path` 已覆盖 `cache/updates`）以 `ACTION_VIEW` + `application/vnd.android.package-archive` 启动系统安装器（`EXTRA_NOT_UNKNOWN_SOURCE`）；`AndroidManifest.xml` 增加 `REQUEST_INSTALL_PACKAGES`；`mobile.rs` 增加 `install_update_apk` 桥接。
    - 前端：`types.ts` 增加 `UpdateInfo/UpdateState/UpdateProgress` 等类型；`api.ts` 增加 5 个命令封装、`subscribeUpdateProgress`、`openExternalUrl`（`@tauri-apps/plugin-opener` 的 `openUrl`）及浏览器 mock（模拟 0.2.0 下载/取消/安装完成）；`useUpdater.ts` 管理状态机（静默/手动检查、安装前置校验、跳过版本、自动检查开关、进度订阅、toast 提示）；`Sidebar.tsx` 设置项红点；`SettingsPage.tsx` 新增「应用更新」卡片（当前/最新版本、更新说明、大小、进度条与取消、安装器调起结果、跳过/恢复提醒、自动检查开关、平台差异文案）；`app.css` 增加对应样式与 860px 适配。
    - 发布流水线：`scripts/release-manifests.mjs` 根据 NSIS 安装包 `.sig` 与 APK 生成 `latest.json`（`platforms.windows-x86_64`）和 `android-latest.json`（`version/versionCode/notes/pubDate/apkUrl/sha256/size`）；`release.yml` 重写为 `windows-x64`（校验 updater 签名 Secrets、构建产出 `.sig`、生成清单）+ `android-arm64`（ubuntu-latest：JDK 17、SDK 37/NDK 29、从 Secrets 还原 keystore、`tauri android build --apk --target aarch64`、`apksigner verify`、生成清单）+ `publish`（汇总产物、`SHA256SUMS.txt`、先 draft 上传再 `--draft=false --latest`）。
    - 验证：`npm run typecheck`、`npm run build`、桌面 `cargo check`（0 警告）、Android `cargo check --target aarch64-linux-android`、`cargo test --lib update::`、`release-manifests.mjs` 正常/缺 sig 路径、`release.yml` YAML 解析均通过；无头浏览器（1280x900 与 390x844）验证设置页更新卡片（有新版本 / 进度 / 完成态）与移动端底部 Tab 红点；新 release APK（45.0MB、v2 签名、versionCode 1001、含 `REQUEST_INSTALL_PACKAGES`）已覆盖 `release/jmd-v0.1.1-arm64-release.apk` 与 `D:/Android/downloads/`。
    - 模拟器（API 36 x86_64 ARM 转译）：正式 APK 设置页显示当前版本 v0.1.1、检查失败时卡片内与 toast 友好提示、打开发布页可启动浏览器；临时改为本地清单（`http://10.0.2.2:8080`）的测试 APK 验证了自动检查 → 底部「设置」红点 → 设置页显示 v0.1.1 → v0.1.2 与更新说明/大小 → 点击「下载并安装更新」显示进度（13%→50%→100%，字节数与取消按钮）→ 未授权未知来源时跳转系统设置页 → 授权后重试复用已校验 APK 并调起系统安装器（「JMComic Desk — Do you want to update this app?」）→ 点击 Update 完成安装（「App installed.」）。取消下载路径在浏览器 mock 中验证，模拟器因回环下载过快未单独覆盖；测试 APK 已卸载并恢复安装正式 release APK。
  - 发布收尾（v0.2.0）：`feat/android` 快进合并到 `main` 并删除本地分支；修复 `src-tauri/gen/android/gradlew` 在仓库中的可执行权限（`100644 → 100755`，并在 `release.yml` 构建前 `chmod +x`），避免 Linux runner 无法执行 Gradle wrapper；用户已配置仓库 Secrets；README 增补「Android 应用（APK）」与更新说明，CHANGELOG 写入 `[0.2.0]` 版本段落，`docs/android-implementation-plan.md` 标记 P7 完成；`node scripts/release.mjs minor` 升级至 `v0.2.0`（`versionCode` 2000），推送 `main` 与标签触发 `Release` 工作流发布 Windows 安装包 / 便携包、Android arm64 APK、`latest.json` / `android-latest.json` 与 `SHA256SUMS.txt`。
  - 发布后验证与 v0.2.1 修复：v0.2.0 发布（`v0.2.0` tag 指向 `c8f47bf`）后，在模拟器用已安装的 v0.1.1 正式包对真实 GitHub 清单检查更新成功——显示 v0.1.1 → v0.2.0、「有新版本」、发布时间、约 44.7 MB 与更新说明，底部「设置」出现红点；点击「下载并安装更新」后真实从 GitHub Release 下载（模拟器网络约 6 KB/s），但发现两个问题并修复为 **v0.2.1**：① 安卓下载循环只在收到下一个 chunk 时检查取消标志，连接停滞时「取消下载」无法立即生效，且无空闲超时；现改为 `tokio::select!` 每 200ms 检查取消 + 30 秒无数据超时（`update.rs`）；② 桌面端取消按钮此前只设置标志、`tauri-plugin-updater` 下载不会被中止，现通过 `select!` 丢弃下载 future 中止请求并返回 `UPDATE_CANCELLED`。v0.2.1 由 `node scripts/release.mjs patch` 发布，`latest.json` / `android-latest.json` 随新版本更新。
  - 发布后：在真机安装 v0.2.1 APK 复测；验证已安装的 v0.2.1 能检测到下一个版本的应用内更新。
