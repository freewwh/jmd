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
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStderr, ChildStdout, Command};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

use crate::models::{ApiError, EngineHealth, EngineStatus};
use crate::state::AppState;

const MAX_LOG_LINES: usize = 500;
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
        }
    }
}

struct EngineProcess {
    child: Child,
    stdin: ChildStdin,
    generation: u64,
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
            if let Some(existing) = process.as_mut() {
                if existing.child.try_wait().ok().flatten().is_some() {
                    *process = None;
                }
            }
        }

        self.push_log(format!("[engine] starting {}", self.launch.describe()));
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;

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
        };

        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1");
        if matches!(
            &self.launch,
            EngineLaunch::DevPython { mock: true, .. } | EngineLaunch::Packaged { mock: true, .. }
        ) {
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

        let stdin = child.stdin.take().ok_or_else(|| {
            ApiError::internal("下载引擎标准输入不可用。")
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            ApiError::internal("下载引擎标准输出不可用。")
        })?;
        let stderr = child.stderr.take().ok_or_else(|| {
            ApiError::internal("下载引擎错误输出不可用。")
        })?;

        {
            let mut process = self.process.lock().await;
            *process = Some(EngineProcess {
                child,
                stdin,
                generation,
            });
        }

        let stdout_manager = Arc::clone(&self);
        let stdout_state = state.clone();
        tauri::async_runtime::spawn(async move {
            stdout_manager
                .read_stdout(stdout, generation, stdout_state)
                .await;
        });

        let stderr_manager = Arc::clone(&self);
        tauri::async_runtime::spawn(async move {
            stderr_manager.read_stderr(stderr).await;
        });

        let health_result = self
            .request("engine.health", json!({}), Duration::from_secs(25))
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

    async fn alive_health(&self) -> Option<EngineHealth> {
        let health = self.health.lock().ok().and_then(|guard| guard.clone())?;
        let mut process = self.process.lock().await;
        let existing = process.as_mut()?;
        match existing.child.try_wait() {
            Ok(None) => Some(health),
            _ => {
                *process = None;
                None
            }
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
                Some(process) => {
                    let stdin = &mut process.stdin;
                    async {
                        stdin.write_all(&line).await?;
                        stdin.flush().await
                    }
                    .await
                }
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

    async fn read_stdout(
        self: Arc<Self>,
        stdout: ChildStdout,
        generation: u64,
        state: Weak<AppState>,
    ) {
        let mut lines = BufReader::new(stdout).lines();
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
                process.take().map(|mut item| item.child.try_wait().ok().flatten())
            } else {
                None
            }
        };

        let Some(status) = exited else {
            return;
        };

        self.push_log(format!(
            "[engine] process exited: {}",
            status
                .map(|value| value.to_string())
                .unwrap_or_else(|| "unknown".to_string())
        ));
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
        {
            let mut process = self.process.lock().await;
            if let Some(mut item) = process.take() {
                let _ = item.child.start_kill();
            }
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
    #[cfg(debug_assertions)]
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
    #[cfg(not(debug_assertions))]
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
