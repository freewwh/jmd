use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

use crate::models::{ApiError, EngineHealth, EngineStatus};
use crate::state::AppState;

const MAX_LOG_LINES: usize = 500;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone)]
#[allow(dead_code)]
enum EngineLaunch {
    DevPython {
        program: PathBuf,
        script: PathBuf,
        cwd: PathBuf,
        mock: bool,
    },
    Packaged {
        program: PathBuf,
        cwd: PathBuf,
        mock: bool,
    },
    /// Android: the engine runs in-process through Chaquopy and is reached
    /// over a loopback TCP socket.
    Loopback {
        mock: bool,
    },
}

impl EngineLaunch {
    fn describe(&self) -> String {
        match self {
            EngineLaunch::DevPython {
                program,
                script,
                cwd,
                mock,
            } => format!(
                "{} {} (cwd={}, mock={})",
                program.display(),
                script.display(),
                cwd.display(),
                mock
            ),
            EngineLaunch::Packaged {
                program,
                cwd,
                mock,
            } => format!("{} (cwd={}, mock={})", program.display(), cwd.display(), mock),
            EngineLaunch::Loopback { mock } => format!("embedded loopback bridge (mock={mock})"),
        }
    }

    fn mock(&self) -> bool {
        match self {
            EngineLaunch::DevPython { mock, .. }
            | EngineLaunch::Packaged { mock, .. }
            | EngineLaunch::Loopback { mock } => *mock,
        }
    }

    fn is_loopback(&self) -> bool {
        matches!(self, EngineLaunch::Loopback { .. })
    }
}

enum EngineProcessKind {
    Child { child: Child, stdin: ChildStdin },
    #[cfg(target_os = "android")]
    Loopback {
        writer: tokio::net::tcp::OwnedWriteHalf,
        token: String,
    },
}

struct EngineProcess {
    kind: EngineProcessKind,
    generation: u64,
}

impl EngineProcess {
    fn loopback_token(&self) -> Option<String> {
        match &self.kind {
            EngineProcessKind::Child { .. } => None,
            #[cfg(target_os = "android")]
            EngineProcessKind::Loopback { token, .. } => Some(token.clone()),
        }
    }

    fn is_alive(&mut self) -> bool {
        match &mut self.kind {
            EngineProcessKind::Child { child, .. } => matches!(child.try_wait(), Ok(None)),
            #[cfg(target_os = "android")]
            EngineProcessKind::Loopback { .. } => true,
        }
    }

    async fn write_line(&mut self, line: &[u8]) -> std::io::Result<()> {
        match &mut self.kind {
            EngineProcessKind::Child { stdin, .. } => {
                stdin.write_all(line).await?;
                stdin.flush().await
            }
            #[cfg(target_os = "android")]
            EngineProcessKind::Loopback { writer, .. } => {
                writer.write_all(line).await?;
                writer.flush().await
            }
        }
    }

    fn kill(&mut self) {
        match &mut self.kind {
            EngineProcessKind::Child { child, .. } => {
                let _ = child.start_kill();
            }
            #[cfg(target_os = "android")]
            EngineProcessKind::Loopback { .. } => {}
        }
    }

    fn reap_status(&mut self) -> Option<String> {
        match &mut self.kind {
            EngineProcessKind::Child { child, .. } => {
                child.try_wait().ok().flatten().map(|value| value.to_string())
            }
            #[cfg(target_os = "android")]
            EngineProcessKind::Loopback { .. } => None,
        }
    }
}

pub struct RpcReply {
    pub ok: bool,
    pub result: Option<Value>,
    pub error: Option<ApiError>,
}

pub struct EngineManager {
    app: AppHandle,
    launch: EngineLaunch,
    process: AsyncMutex<Option<EngineProcess>>,
    pending: Mutex<HashMap<String, oneshot::Sender<RpcReply>>>,
    next_id: AtomicU64,
    generation: AtomicU64,
    logs: Mutex<VecDeque<String>>,
    health: Mutex<Option<EngineHealth>>,
    start_lock: AsyncMutex<()>,
}

impl EngineManager {
    pub fn new(app: AppHandle) -> Self {
        let mock = std::env::var("JM_ENGINE_MOCK").ok().as_deref() == Some("1")
            || std::env::args().any(|arg| arg == "--engine-mock");
        let launch = resolve_launch(&app, mock);
        Self {
            app,
            launch,
            process: AsyncMutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            generation: AtomicU64::new(0),
            logs: Mutex::new(VecDeque::new()),
            health: Mutex::new(None),
            start_lock: AsyncMutex::new(()),
        }
    }

    pub fn logs(&self) -> Vec<String> {
        self.logs
            .lock()
            .map(|guard| guard.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn clear_logs(&self) {
        if let Ok(mut guard) = self.logs.lock() {
            guard.clear();
        }
    }

    pub fn push_log(&self, line: impl Into<String>) {
        let line = line.into();
        if line.trim().is_empty() {
            return;
        }
        eprintln!("{line}");
        if let Ok(mut guard) = self.logs.lock() {
            if guard.len() >= MAX_LOG_LINES {
                guard.pop_front();
            }
            guard.push_back(line.clone());
        }
        let _ = self.app.emit("engine://log", line);
    }

    fn emit_status(&self, status: &EngineStatus) {
        let _ = self.app.emit("engine://status", status.clone());
    }

    /// Starts the engine if needed and returns its health.
    ///
    /// The future is boxed and type-erased on purpose: `start_inner` spawns the
    /// stdout reader, which can re-enter `state::pump_queue`, which awaits
    /// `start` again. An `async fn` here would create an opaque-type/Send cycle.
    pub fn start(
        self: &Arc<Self>,
        state: Weak<AppState>,
    ) -> Pin<Box<dyn Future<Output = Result<EngineHealth, ApiError>> + Send + '_>> {
        let manager = Arc::clone(self);
        Box::pin(async move { manager.start_inner(state).await })
    }

    async fn start_inner(
        self: Arc<Self>,
        state: Weak<AppState>,
    ) -> Result<EngineHealth, ApiError> {
        let _guard = self.start_lock.lock().await;

        if let Some(health) = self.alive_health().await {
            return Ok(health);
        }

        // Clean up a dead process if one is still registered.
        {
            let mut process = self.process.lock().await;
            let alive = process.as_mut().map(|item| item.is_alive());
            if alive == Some(false) {
                *process = None;
            }
        }

        self.push_log(format!("[engine] starting {}", self.launch.describe()));
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;

        match &self.launch {
            EngineLaunch::DevPython { .. } | EngineLaunch::Packaged { .. } => {
                let (process, stdout, stderr) = self.spawn_sidecar(generation)?;
                {
                    let mut slot = self.process.lock().await;
                    *slot = Some(process);
                }
                let stdout_manager = Arc::clone(&self);
                let stdout_state = state.clone();
                tauri::async_runtime::spawn(async move {
                    stdout_manager
                        .read_protocol(stdout, generation, stdout_state)
                        .await;
                });
                let stderr_manager = Arc::clone(&self);
                tauri::async_runtime::spawn(async move {
                    stderr_manager.read_stderr(stderr).await;
                });
            }
            EngineLaunch::Loopback { .. } => {
                #[cfg(target_os = "android")]
                {
                    let (process, reader) = self.connect_loopback(generation).await?;
                    {
                        let mut slot = self.process.lock().await;
                        *slot = Some(process);
                    }
                    let reader_manager = Arc::clone(&self);
                    let reader_state = state.clone();
                    tauri::async_runtime::spawn(async move {
                        reader_manager
                            .read_protocol(reader, generation, reader_state)
                            .await;
                    });
                }
                #[cfg(not(target_os = "android"))]
                {
                    let error = ApiError::new(
                        "ENGINE_UNAVAILABLE",
                        "当前平台不支持内嵌回环引擎。",
                    );
                    self.push_log(format!("[engine] {}", error));
                    return Err(error);
                }
            }
        }

        let health_timeout = if self.launch.is_loopback() {
            // Cold start on Android also imports jmcomic on the Python side.
            Duration::from_secs(45)
        } else {
            Duration::from_secs(25)
        };
        let health_result = self
            .request("engine.health", json!({}), health_timeout)
            .await;
        match health_result {
            Ok(value) => {
                let health: EngineHealth = serde_json::from_value(value).map_err(|err| {
                    ApiError::internal("下载引擎返回了无法识别的健康检查结果。")
                        .with_detail(err.to_string())
                })?;
                if let Ok(mut guard) = self.health.lock() {
                    *guard = Some(health.clone());
                }
                let status = EngineStatus {
                    ready: true,
                    health: Some(health.clone()),
                    error: None,
                };
                self.emit_status(&status);
                self.push_log(format!(
                    "[engine] ready: {} {} / jmcomic {}",
                    health.name, health.version, health.jmcomic_version
                ));
                Ok(health)
            }
            Err(error) => {
                self.push_log(format!("[engine] health check failed: {error}"));
                self.stop_process().await;
                Err(error)
            }
        }
    }

    fn spawn_sidecar(
        &self,
        generation: u64,
    ) -> Result<(EngineProcess, ChildStdout, ChildStderr), ApiError> {
        let mut command = match &self.launch {
            EngineLaunch::DevPython {
                program,
                script,
                cwd,
                mock,
            } => {
                let mut cmd = Command::new(program);
                cmd.arg(script);
                if *mock {
                    cmd.arg("--mock");
                }
                cmd.current_dir(cwd);
                cmd
            }
            EngineLaunch::Packaged {
                program,
                cwd,
                mock,
            } => {
                if !program.exists() {
                    let error = ApiError::new(
                        "ENGINE_MISSING",
                        "未找到随应用打包的下载引擎，请重新安装应用。",
                    )
                    .with_detail(format!("missing binary: {}", program.display()));
                    self.push_log(format!("[engine] {}", error));
                    return Err(error);
                }
                let mut cmd = Command::new(program);
                if *mock {
                    cmd.arg("--mock");
                }
                cmd.current_dir(cwd);
                cmd
            }
            EngineLaunch::Loopback { .. } => {
                return Err(ApiError::internal("桌面引擎启动参数不可用。"));
            }
        };

        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1");
        if self.launch.mock() {
            command.env("JM_ENGINE_MOCK", "1");
        }
        #[cfg(windows)]
        {
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn().map_err(|err| {
            let api_error = ApiError::new(
                "ENGINE_START_FAILED",
                "无法启动下载引擎，请检查引擎环境是否已安装。",
            )
            .with_detail(format!("{}: {err}", self.launch.describe()));
            self.push_log(format!("[engine] {}", api_error));
            api_error
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| ApiError::internal("下载引擎标准输入不可用。"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| ApiError::internal("下载引擎标准输出不可用。"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| ApiError::internal("下载引擎错误输出不可用。"))?;

        Ok((
            EngineProcess {
                kind: EngineProcessKind::Child { child, stdin },
                generation,
            },
            stdout,
            stderr,
        ))
    }

    #[cfg(target_os = "android")]
    async fn connect_loopback(
        &self,
        generation: u64,
    ) -> Result<(EngineProcess, tokio::net::tcp::OwnedReadHalf), ApiError> {
        use tokio::net::TcpStream;

        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let port = crate::mobile::start_engine(&self.app, token.clone(), self.launch.mock())
            .await
            .map_err(|detail| {
                let error = ApiError::new(
                    "ENGINE_START_FAILED",
                    "无法启动内嵌下载引擎，请检查应用是否完整安装。",
                )
                .with_detail(detail);
                self.push_log(format!("[engine] {}", error));
                error
            })?;
        self.push_log(format!(
            "[engine] embedded bridge listening on 127.0.0.1:{port}"
        ));

        let connect_timeout = Duration::from_secs(5);
        let handshake = format!("{token}\n");
        let connected = tokio::time::timeout(connect_timeout, async {
            let stream = TcpStream::connect(("127.0.0.1", port)).await?;
            let (read_half, mut write_half) = stream.into_split();
            write_half.write_all(handshake.as_bytes()).await?;
            write_half.flush().await?;
            Ok::<_, std::io::Error>((read_half, write_half))
        })
        .await;

        match connected {
            Ok(Ok((read_half, write_half))) => Ok((
                EngineProcess {
                    kind: EngineProcessKind::Loopback {
                        writer: write_half,
                        token,
                    },
                    generation,
                },
                read_half,
            )),
            Ok(Err(err)) => {
                // Never leave a freshly started bridge behind when the socket
                // handshake fails; the next attempt would have a new token.
                let _ = crate::mobile::stop_engine(&self.app, Some(token)).await;
                let error = ApiError::new("ENGINE_START_FAILED", "无法连接内嵌下载引擎。")
                    .with_detail(format!("127.0.0.1:{port}: {err}"));
                self.push_log(format!("[engine] {}", error));
                Err(error)
            }
            Err(_) => {
                let _ = crate::mobile::stop_engine(&self.app, Some(token)).await;
                let error = ApiError::new("ENGINE_START_FAILED", "连接内嵌下载引擎超时。")
                    .with_detail(format!("127.0.0.1:{port}"));
                self.push_log(format!("[engine] {}", error));
                Err(error)
            }
        }
    }

    async fn alive_health(&self) -> Option<EngineHealth> {
        let health = self.health.lock().ok().and_then(|guard| guard.clone())?;
        let mut process = self.process.lock().await;
        let alive = process.as_mut().map(|item| item.is_alive());
        match alive {
            Some(true) => Some(health),
            Some(false) => {
                *process = None;
                None
            }
            None => None,
        }
    }

    pub async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, ApiError> {
        let id = format!("r{}", self.next_id.fetch_add(1, Ordering::SeqCst));
        let (tx, rx) = oneshot::channel::<RpcReply>();
        {
            let mut pending = self.pending.lock().unwrap();
            pending.insert(id.clone(), tx);
        }

        let payload = json!({ "id": id, "method": method, "params": params });
        let mut line = serde_json::to_vec(&payload)
            .map_err(|err| ApiError::internal(format!("无法序列化引擎请求：{err}")))?;
        line.push(b'\n');

        let write_result = {
            let mut process = self.process.lock().await;
            match process.as_mut() {
                Some(process) => process.write_line(&line).await,
                None => {
                    drop(process);
                    self.pending.lock().unwrap().remove(&id);
                    return Err(ApiError::new("ENGINE_NOT_READY", "下载引擎尚未启动。"));
                }
            }
        };

        if let Err(err) = write_result {
            self.pending.lock().unwrap().remove(&id);
            return Err(
                ApiError::new("ENGINE_WRITE_FAILED", "无法向下载引擎发送请求。")
                    .with_detail(err.to_string()),
            );
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(reply)) => {
                if reply.ok {
                    Ok(reply.result.unwrap_or(Value::Null))
                } else {
                    Err(reply.error.unwrap_or_else(|| {
                        ApiError::new("ENGINE_ERROR", "下载引擎返回了未知错误。")
                    }))
                }
            }
            Ok(Err(_)) => Err(ApiError::new("ENGINE_EXITED", "下载引擎已停止运行。")),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(ApiError::new(
                    "ENGINE_TIMEOUT",
                    "下载引擎响应超时，请稍后重试。",
                ))
            }
        }
    }

    async fn read_protocol<R>(
        self: Arc<Self>,
        reader: R,
        generation: u64,
        state: Weak<AppState>,
    ) where
        R: AsyncRead + Unpin,
    {
        let mut lines = BufReader::new(reader).lines();
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    self.handle_protocol_line(trimmed, &state).await;
                }
                Ok(None) => break,
                Err(err) => {
                    self.push_log(format!("[engine] protocol read error: {err}"));
                    break;
                }
            }
        }
        self.handle_process_exit(generation, &state).await;
    }

    async fn read_stderr(self: Arc<Self>, stderr: ChildStderr) {
        let mut lines = BufReader::new(stderr).lines();
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => self.push_log(line),
                Ok(None) => break,
                Err(err) => {
                    self.push_log(format!("[engine] stderr read error: {err}"));
                    break;
                }
            }
        }
    }

    async fn handle_protocol_line(self: &Arc<Self>, line: &str, state: &Weak<AppState>) {
        let value: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(err) => {
                self.push_log(format!("[engine] invalid protocol line: {err}: {line}"));
                return;
            }
        };
        let object = match value.as_object() {
            Some(object) => object,
            None => return,
        };

        if let (Some(id), Some(ok)) = (
            object.get("id").and_then(Value::as_str),
            object.get("ok").and_then(Value::as_bool),
        ) {
            let sender = self.pending.lock().unwrap().remove(id);
            if let Some(sender) = sender {
                let error = object.get("error").and_then(|value| {
                    serde_json::from_value::<ApiError>(value.clone()).ok()
                });
                let _ = sender.send(RpcReply {
                    ok,
                    result: object.get("result").cloned(),
                    error,
                });
            }
            return;
        }

        if let Some(event) = object.get("event").and_then(Value::as_str) {
            let data = object.get("data").cloned().unwrap_or_else(|| json!({}));
            if let Some(state) = state.upgrade() {
                crate::state::handle_engine_event(state, event.to_string(), data).await;
            }
            return;
        }

        self.push_log(format!("[engine] unrecognized protocol message: {line}"));
    }

    async fn handle_process_exit(self: &Arc<Self>, generation: u64, state: &Weak<AppState>) {
        let exited = {
            let mut process = self.process.lock().await;
            let is_current = process
                .as_ref()
                .map(|item| item.generation == generation)
                .unwrap_or(false);
            if is_current {
                process
                    .take()
                    .map(|mut item| (item.reap_status(), item.loopback_token()))
            } else {
                None
            }
        };

        let Some((status, loopback_token)) = exited else {
            return;
        };

        if let Some(token) = loopback_token {
            self.push_log("[engine] embedded bridge connection closed");
            #[cfg(target_os = "android")]
            {
                // Stop the embedded bridge before reporting the exit so a
                // reconnect started by `handle_engine_exit` cannot race with
                // this cleanup and lose its freshly started server.
                if let Err(err) = crate::mobile::stop_engine(&self.app, Some(token)).await {
                    self.push_log(format!("[engine] failed to stop embedded bridge: {err}"));
                }
            }
            #[cfg(not(target_os = "android"))]
            let _ = token;
        } else {
            self.push_log(format!(
                "[engine] process exited: {}",
                status.unwrap_or_else(|| "unknown".to_string())
            ));
        }
        if let Ok(mut guard) = self.health.lock() {
            *guard = None;
        }
        self.fail_pending(ApiError::new("ENGINE_EXITED", "下载引擎已停止运行。"));
        let status = EngineStatus {
            ready: false,
            health: None,
            error: Some("下载引擎已停止运行。".to_string()),
        };
        self.emit_status(&status);

        if let Some(state) = state.upgrade() {
            crate::state::handle_engine_exit(state).await;
        }
    }

    fn fail_pending(&self, error: ApiError) {
        let senders: Vec<oneshot::Sender<RpcReply>> = {
            let mut pending = self.pending.lock().unwrap();
            pending.drain().map(|(_, sender)| sender).collect()
        };
        for sender in senders {
            let _ = sender.send(RpcReply {
                ok: false,
                result: None,
                error: Some(error.clone()),
            });
        }
    }

    async fn stop_process(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        let loopback_token = {
            let mut process = self.process.lock().await;
            if let Some(mut item) = process.take() {
                let token = item.loopback_token();
                item.kill();
                token
            } else {
                None
            }
        };
        if let Some(token) = loopback_token {
            #[cfg(target_os = "android")]
            {
                if let Err(err) = crate::mobile::stop_engine(&self.app, Some(token)).await {
                    self.push_log(format!("[engine] failed to stop embedded bridge: {err}"));
                }
            }
            #[cfg(not(target_os = "android"))]
            let _ = token;
        }
        if let Ok(mut guard) = self.health.lock() {
            *guard = None;
        }
        self.fail_pending(ApiError::new("ENGINE_STOPPED", "下载引擎已停止。"));
    }

    pub async fn shutdown(&self) {
        self.stop_process().await;
    }

    pub async fn restart(
        self: &Arc<Self>,
        state: &Arc<AppState>,
    ) -> Result<EngineHealth, ApiError> {
        self.stop_process().await;
        self.start(Arc::downgrade(state)).await
    }
}

fn resolve_launch(app: &AppHandle, mock: bool) -> EngineLaunch {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        EngineLaunch::Loopback { mock }
    }
    #[cfg(all(not(target_os = "android"), debug_assertions))]
    {
        let _ = app;
        let project_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        #[cfg(windows)]
        let venv_python = project_root.join("engine").join(".venv").join("Scripts").join("python.exe");
        #[cfg(not(windows))]
        let venv_python = project_root.join("engine").join(".venv").join("bin").join("python");

        let program = if venv_python.exists() {
            venv_python
        } else {
            PathBuf::from("python")
        };
        EngineLaunch::DevPython {
            program,
            script: project_root.join("engine").join("jm_bridge.py"),
            cwd: project_root,
            mock,
        }
    }
    #[cfg(all(not(target_os = "android"), not(debug_assertions)))]
    {
        use tauri::Manager;
        let resource_dir = app
            .path()
            .resource_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        let engine_dir = resource_dir.join("engine");
        let program = if cfg!(windows) {
            engine_dir.join("jm-engine.exe")
        } else {
            engine_dir.join("jm-engine")
        };
        EngineLaunch::Packaged {
            program,
            cwd: engine_dir,
            mock,
        }
    }
}
