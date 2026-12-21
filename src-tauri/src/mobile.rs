//! Android-only bridge to the Kotlin `EngineBridgePlugin`.
//!
//! The Kotlin plugin boots the embedded Chaquopy Python interpreter and
//! exposes the JSON Lines engine over a loopback TCP socket. Desktop builds do
//! not compile this module.

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Serialize)]
pub struct StartEngineArgs {
    pub token: String,
    pub mock: bool,
}

#[derive(Debug, Deserialize)]
pub struct StartEngineResult {
    pub port: u16,
}

#[derive(Serialize)]
pub struct StopEngineArgs {
    pub token: Option<String>,
}

pub struct EngineBridge<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("engine-bridge")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.jmcomic.desktop", "EngineBridgePlugin")?;
            app.manage(EngineBridge(handle));
            Ok(())
        })
        .build()
}

/// Starts the in-process Python engine and returns the loopback TCP port.
pub async fn start_engine<R: Runtime>(
    app: &AppHandle<R>,
    token: String,
    mock: bool,
) -> Result<u16, String> {
    let bridge = app
        .try_state::<EngineBridge<R>>()
        .ok_or_else(|| "EngineBridge plugin is not registered".to_string())?;
    let result: StartEngineResult = bridge
        .0
        .run_mobile_plugin_async("startEngine", StartEngineArgs { token, mock })
        .await
        .map_err(|err| err.to_string())?;
    Ok(result.port)
}

/// Stops the in-process Python engine loopback server, if it is running.
///
/// Passing the client token makes the stop a no-op when a newer bridge has
/// already replaced the one this caller owned.
pub async fn stop_engine<R: Runtime>(
    app: &AppHandle<R>,
    token: Option<String>,
) -> Result<(), String> {
    let Some(bridge) = app.try_state::<EngineBridge<R>>() else {
        return Ok(());
    };
    bridge
        .0
        .run_mobile_plugin_async::<serde_json::Value>("stopEngine", StopEngineArgs { token })
        .await
        .map(|_| ())
        .map_err(|err| err.to_string())
}
