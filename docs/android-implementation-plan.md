# JMComic Desk 安卓端实施方案

> 分支：`feat/android`（所有安卓相关开发只在此分支进行，`main` 保持桌面端现状）
> 状态：方案已定稿；`curl_cffi` 改用 PyPI 官方 cp313 Android wheel（无需自建），仅 `pikepdf` 待用户构建 Android wheel 后进入 P1 验证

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
| `pikepdf` | **自建 Android wheel**（用户提供） | 放入 `android/wheels/`，由 Chaquopy `pip { install("…whl") }` 安装 |

**cffi 版本问题（已实测）**：PyPI 上 `cffi 2.1.1` 没有 Android wheel（只有 iOS/macOS/Linux/Windows），但 Chaquopy 索引提供 `cffi 1.17.1` 的 cp313 arm64 wheel。curl_cffi 0.17.1 元数据声明 `cffi>=2.1.1`，但桌面 Python 3.13 实测 `curl_cffi 0.17.1 + cffi 1.17.1` 可正常 import 并以 `impersonate="chrome"` 完成 HTTPS 请求（200），说明该约束是构建期要求、运行时 ABI 兼容。Chaquopy 安装时对 `curl_cffi`、`jmcomic` 使用 `--no-deps`，显式安装 `cffi`、`certifi`、`pillow` 等依赖，避免 pip 因版本约束拒绝解析。

**原则：不设兜底，保持与上游引擎一致**。不使用 curl_cffi shim，也不把 pikepdf 换成 pypdf。若真机上 `curl_cffi` 无法加载/使用（或 `pikepdf` 最终无可用 wheel），暂停并汇报，不擅自降级实现。

### 2.4 自建 wheel 交付约定（仅 `pikepdf`）

- `curl_cffi` 已确认可直接用 PyPI 官方 `cp313-cp313-android_24_arm64_v8a` wheel，无需自建。
- 目标解释器：**CPython 3.13**（与 Chaquopy `version = "3.13"` 一致；如需换 3.12 请提前说明）。
- ABI：**arm64-v8a**（必需）；`x86_64` 可选（仅模拟器用）。
- 文件名平台标签：Chaquopy 格式 `android_24_arm64_v8a`，例如
  `pikepdf-10.18.5-cp313-cp313-android_24_arm64_v8a.whl`（以实际构建结果为准）。
- 放置路径：`android/wheels/`（二进制 whl 不提交进 git，仅保留说明与 `.gitkeep`）。
- 要求：`.so` 使用 Android NDK 编译（`arm64-v8a`），依赖库随 wheel 打包（`*.libs/` 或 `*.data/` 形式，Chaquopy 会将其放入 APK `lib/`）；`pikepdf` 需带 libqpdf；建议 `LOAD` 段按 16KB 对齐（`align 0x4000`）以兼容 Android 15+ 16KB 页设备。
- 拿到后我会先用 `unzip -l` + ELF 检查，再接入 Chaquopy 实测。
- `jmcomic` 若存在按 `__file__` 读取的数据文件，按需在 Chaquopy 配置 `extractPackages("jmcomic")`。

### 2.5 存储与路径

| 项 | Android 方案 |
|---|---|
| 配置/任务/缓存 | `app_config_dir` / `app_data_dir` / `app_cache_dir`（Tauri 在 Android 上映射到应用私有目录，沿用 `resolve_paths`） |
| 默认下载目录 | 应用专属外部目录 `Context.getExternalFilesDir(DIRECTORY_DOWNLOADS)/JMComic Desk`（Kotlin 插件提供，免权限，文件管理器/USB 可见于 `Android/data/com.jmcomic.desktop/files/`） |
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
| **P1 引擎桥接验证（关键）** | 接入 Chaquopy、安装依赖与自建 whl、`jm_bridge.py` 增加 TCP 模式、Kotlin `EngineBridge`、Rust 最小连接测试 | 真机上 `engine.health` 返回 ready；`album.preview` 真实请求成功（验证 curl_cffi 可用） |
| **P2 Rust 传输层** | `engine.rs` 抽象 `Sidecar`/`Loopback` 传输；`start/restart/shutdown`、事件转发、超时与断线重连 | 桌面端 `cargo check`、现有功能回归通过；Android 端 `app_bootstrap` 正常 |
| **P3 引擎与导出适配** | 路径（下载目录/缓存）、`pikepdf` 书签、`jmcomic` 数据文件提取；Python 侧尽量零改动 | Android 上完成：预览 → 下载 1 话 → 导出 PDF/EPUB/ZIP → 书架扫描 → 阅读 ZIP/EPUB 内页；桌面端 engine 单测全绿 |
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
- `src/styles/app.css`、`src/App.tsx`、`src/components/*`：响应式与触控
- `.github/workflows/release.yml`、`README.md`、`CHANGELOG.md`

## 5. 风险与回退

1. **curl_cffi 在真机上加载/使用失败**（最高风险）：已确认 PyPI 有官方 cp313 Android wheel 且 wheel 自包含、16KB 对齐；桌面实测 cffi 1.17.1 可驱动 curl_cffi 0.17.1。仍待真机验证 `_wrapper.abi3.so`（链接 `libpython3.13.so` + Chaquopy cffi 1.17.1）。若失败：先评估为 Chaquopy 构建 `cffi 2.1.1` Android wheel；仍不行则**按约定暂停并汇报**，不做 shim 降级。
2. Chaquopy 与 Tauri 模板 AGP 版本不兼容：调整 Chaquopy 版本或模板 AGP 版本。
3. APK 体积（Python + 依赖预计 +40–60MB）：仅保留 `arm64-v8a`。
4. Android 15+ 16KB 页设备：自建 wheel 按 16KB 对齐编译，真机验证。
5. 启动耗时/内存：启用 `pyc` 预编译，必要时拆分首屏与引擎预热。
6. 国产 ROM 后台限制：前台服务 + 引导用户关闭电池优化/加白名单。
7. 桌面端回归风险：所有改动走条件编译/断点，每个阶段跑 `npm run typecheck`、`npm run build`、`cargo check`、engine unittest。

## 6. 当前状态与下一步

- [x] 新建分支 `feat/android`，本方案提交在该分支；`main` 未改动
- [ ] 等待用户提供 `pikepdf` 的 Android wheel（放 `android/wheels/`，命名见 2.4；`curl_cffi` 用 PyPI 官方 cp313 wheel）
- [ ] 开始 P0：环境检查与 `tauri android init`
- [ ] P1：Chaquopy 接入 + 回环桥接 + 真机 `engine.health` / `album.preview` 验证
