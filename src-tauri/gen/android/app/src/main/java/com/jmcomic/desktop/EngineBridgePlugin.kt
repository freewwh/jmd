package com.jmcomic.desktop

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@InvokeArg
class StartEngineArgs {
  lateinit var token: String
  var mock: Boolean = false
}

@InvokeArg
class StopEngineArgs {
  var token: String? = null
}

/**
 * Starts the embedded Python engine (Chaquopy) as a loopback TCP server and
 * reports the port back to Rust. The engine speaks the same JSON Lines
 * protocol as the desktop sidecar.
 */
@TauriPlugin
class EngineBridgePlugin(private val activity: Activity) : Plugin(activity) {
  private val executor: ExecutorService = Executors.newSingleThreadExecutor()

  @Command
  fun startEngine(invoke: Invoke) {
    val args = invoke.parseArgs(StartEngineArgs::class.java)
    executor.execute {
      try {
        if (!Python.isStarted()) {
          Python.start(AndroidPlatform(activity.applicationContext))
        }
        val module = Python.getInstance().getModule("jm_bridge")
        val port = module.callAttr("start_server", args.token, args.mock).toInt()
        val result = JSObject()
        result.put("port", port)
        invoke.resolve(result)
      } catch (error: Exception) {
        invoke.reject("Failed to start embedded engine: ${error.message}", error)
      }
    }
  }

  @Command
  fun stopEngine(invoke: Invoke) {
    val args = invoke.parseArgs(StopEngineArgs::class.java)
    executor.execute {
      try {
        if (!Python.isStarted()) {
          invoke.resolve()
          return@execute
        }
        val module = Python.getInstance().getModule("jm_bridge")
        if (module == null) {
          // Chaquopy can tear the module cache down while the activity is
          // finishing; nothing is left to stop in that case.
          invoke.resolve()
          return@execute
        }
        if (args.token.isNullOrEmpty()) {
          module.callAttr("stop_server")
        } else {
          module.callAttr("stop_server", args.token)
        }
        invoke.resolve()
      } catch (error: Exception) {
        invoke.reject("Failed to stop embedded engine: ${error.message}", error)
      }
    }
  }
}
