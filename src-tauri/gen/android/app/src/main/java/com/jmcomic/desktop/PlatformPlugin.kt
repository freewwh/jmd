package com.jmcomic.desktop

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.view.WindowManager
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@InvokeArg
class SyncDownloadArgs {
  var active: Boolean = false
  var title: String = ""
  var message: String? = null
  var progress: Double = -1.0
  var indeterminate: Boolean = true
}

@InvokeArg
class FilePathArgs {
  lateinit var path: String
}

@InvokeArg
class ShareFileArgs {
  lateinit var path: String
  var title: String? = null
}

@InvokeArg
class ToggleArgs {
  var enabled: Boolean = false
}

/**
 * Native Android capabilities that have no desktop equivalent: foreground
 * download notification, FileProvider based open/share, MediaStore export,
 * keep-screen-on and immersive mode.
 */
@TauriPlugin
class PlatformPlugin(private val activity: Activity) : Plugin(activity) {
  private val executor: ExecutorService = Executors.newSingleThreadExecutor()

  @Command
  fun syncDownload(invoke: Invoke) {
    val args = invoke.parseArgs(SyncDownloadArgs::class.java)
    try {
      DownloadService.sync(
        activity.applicationContext,
        args.active,
        args.title,
        args.message,
        args.progress,
        args.indeterminate,
      )
      invoke.resolve()
    } catch (error: Exception) {
      invoke.reject("Failed to sync download notification: ${error.message}", error)
    }
  }

  @Command
  fun openFile(invoke: Invoke) {
    val args = invoke.parseArgs(FilePathArgs::class.java)
    val file = File(args.path)
    if (!file.isFile) {
      invoke.reject("文件不存在，可能已被移动或删除。")
      return
    }
    val uri = try {
      FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
    } catch (error: IllegalArgumentException) {
      invoke.reject("无法访问该文件：${error.message}", error)
      return
    }
    val mime = mimeTypeFor(file.name)
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, mime)
      clipData = ClipData.newUri(activity.contentResolver, file.name, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.runOnUiThread {
      try {
        activity.startActivity(intent)
        invoke.resolve()
      } catch (error: ActivityNotFoundException) {
        invoke.reject("没有可打开此文件的应用。", error)
      } catch (error: Exception) {
        invoke.reject("无法打开文件：${error.message}", error)
      }
    }
  }

  @Command
  fun shareFile(invoke: Invoke) {
    val args = invoke.parseArgs(ShareFileArgs::class.java)
    val file = File(args.path)
    if (!file.isFile) {
      invoke.reject("文件不存在，可能已被移动或删除。")
      return
    }
    val uri = try {
      FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
    } catch (error: IllegalArgumentException) {
      invoke.reject("无法访问该文件：${error.message}", error)
      return
    }
    val mime = mimeTypeFor(file.name)
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mime
      putExtra(Intent.EXTRA_STREAM, uri)
      putExtra(Intent.EXTRA_SUBJECT, file.name)
      clipData = ClipData.newUri(activity.contentResolver, file.name, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(send, args.title?.takeIf { it.isNotBlank() } ?: "分享文件")
    activity.runOnUiThread {
      try {
        activity.startActivity(chooser)
        invoke.resolve()
      } catch (error: Exception) {
        invoke.reject("无法分享文件：${error.message}", error)
      }
    }
  }

  @Command
  fun exportToDownloads(invoke: Invoke) {
    val args = invoke.parseArgs(FilePathArgs::class.java)
    executor.execute {
      try {
        val displayPath = exportToPublicDownloads(args.path)
        val result = JSObject()
        result.put("path", displayPath)
        invoke.resolve(result)
      } catch (error: Exception) {
        invoke.reject("无法导出到系统下载目录：${error.message}", error)
      }
    }
  }

  @Command
  fun installUpdateApk(invoke: Invoke) {
    val args = invoke.parseArgs(FilePathArgs::class.java)
    val file = File(args.path)
    if (!file.isFile) {
      invoke.reject("更新包不存在，请重新下载。")
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      !activity.packageManager.canRequestPackageInstalls()
    ) {
      activity.runOnUiThread {
        try {
          val settings = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${activity.packageName}"),
          ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
          activity.startActivity(settings)
          invoke.reject("请在系统设置中允许“安装未知应用”，然后返回重试。")
        } catch (error: Exception) {
          invoke.reject("无法打开安装权限设置：${error.message}", error)
        }
      }
      return
    }
    val uri = try {
      FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
    } catch (error: IllegalArgumentException) {
      invoke.reject("无法访问更新包：${error.message}", error)
      return
    }
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      clipData = ClipData.newUri(activity.contentResolver, file.name, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
    }
    activity.runOnUiThread {
      try {
        activity.startActivity(intent)
        invoke.resolve()
      } catch (error: ActivityNotFoundException) {
        invoke.reject("没有可用的系统安装器，请前往发布页手动下载。", error)
      } catch (error: Exception) {
        invoke.reject("无法启动系统安装器：${error.message}", error)
      }
    }
  }

  @Command
  fun setKeepScreenOn(invoke: Invoke) {
    val args = invoke.parseArgs(ToggleArgs::class.java)
    activity.runOnUiThread {
      if (args.enabled) {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
      invoke.resolve()
    }
  }

  @Command
  fun setImmersive(invoke: Invoke) {
    val args = invoke.parseArgs(ToggleArgs::class.java)
    activity.runOnUiThread {
      try {
        val window = activity.window
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (args.enabled) {
          controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
          controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
          controller.show(WindowInsetsCompat.Type.systemBars())
        }
        invoke.resolve()
      } catch (error: Exception) {
        invoke.reject("无法切换沉浸模式：${error.message}", error)
      }
    }
  }

  private fun mimeTypeFor(name: String): String {
    return when (name.substringAfterLast('.', "").lowercase()) {
      "pdf" -> "application/pdf"
      "epub" -> "application/epub+zip"
      "zip" -> "application/zip"
      "jpg", "jpeg" -> "image/jpeg"
      "png" -> "image/png"
      "webp" -> "image/webp"
      "gif" -> "image/gif"
      "bmp" -> "image/bmp"
      "txt", "log" -> "text/plain"
      "json" -> "application/json"
      else -> "application/octet-stream"
    }
  }

  private fun exportToPublicDownloads(path: String): String {
    val source = File(path)
    if (!source.isFile) {
      throw IOException("文件不存在，可能已被移动或删除。")
    }
    val name = source.name
    val mime = mimeTypeFor(name)
    val relativeDir = Environment.DIRECTORY_DOWNLOADS + "/JMComic Desk"
    val resolver = activity.contentResolver

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, relativeDir)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: throw IOException("无法在系统下载目录创建文件。")
      try {
        val output = resolver.openOutputStream(uri) ?: throw IOException("无法写入系统下载目录。")
        output.use { out ->
          source.inputStream().use { input -> input.copyTo(out) }
        }
        val done = ContentValues().apply {
          put(MediaStore.MediaColumns.IS_PENDING, 0)
        }
        resolver.update(uri, done, null, null)
      } catch (error: Exception) {
        try {
          resolver.delete(uri, null, null)
        } catch (_: Exception) {
        }
        throw error
      }
      val displayName = queryDisplayName(uri) ?: name
      return "$relativeDir/$displayName"
    }

    val granted = ContextCompat.checkSelfPermission(
      activity,
      android.Manifest.permission.WRITE_EXTERNAL_STORAGE,
    ) == PackageManager.PERMISSION_GRANTED
    if (!granted) {
      throw SecurityException("当前系统版本需要存储权限才能导出到下载目录。")
    }
    @Suppress("DEPRECATION")
    val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "JMComic Desk")
    if (!dir.exists() && !dir.mkdirs()) {
      throw IOException("无法创建下载目录。")
    }
    val target = File(dir, name)
    source.inputStream().use { input ->
      target.outputStream().use { output -> input.copyTo(output) }
    }
    MediaScannerConnection.scanFile(activity, arrayOf(target.absolutePath), arrayOf(mime), null)
    return "$relativeDir/${target.name}"
  }

  private fun queryDisplayName(uri: Uri): String? {
    return try {
      activity.contentResolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
          if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    } catch (_: Exception) {
      null
    }
  }
}
