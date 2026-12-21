package com.jmcomic.desktop

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.util.Locale

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private val mainHandler = Handler(Looper.getMainLooper())
  private var safeInsetsCss = "0,0,0,0"
  private var insetsRetries = 0

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // WebView cannot read env(safe-area-inset-*) reliably on Android, so push
    // the live system-bar / cutout insets to CSS as soon as they change.
    ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { _, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
      )
      val density = resources.displayMetrics.density.takeIf { it > 0f } ?: 1f
      safeInsetsCss = String.format(
        Locale.US,
        "%.2f,%.2f,%.2f,%.2f",
        bars.top / density,
        bars.right / density,
        bars.bottom / density,
        bars.left / density,
      )
      insetsRetries = 0
      pushSafeInsets()
      insets
    }

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val view = webView
        if (view == null) {
          moveTaskToBack(true)
          return
        }
        // Let the React app close the reader / modal / non-home tab first.
        view.evaluateJavascript(
          "(function(){try{return window.__jmHandleBack?window.__jmHandleBack():false}catch(e){return false}})()",
        ) { result ->
          if (result != "true") {
            moveTaskToBack(true)
          }
        }
      }
    })

    requestNotificationPermissionIfNeeded()
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    insetsRetries = 0
    pushSafeInsets()
  }

  override fun onDestroy() {
    mainHandler.removeCallbacksAndMessages(null)
    super.onDestroy()
  }

  private fun pushSafeInsets() {
    val view = webView ?: return
    val script =
      "(function(){if(typeof window.__jmApplyInsets!=='function')return 0;" +
        "window.__jmApplyInsets($safeInsetsCss);return 1;})()"
    view.evaluateJavascript(script) { result ->
      if (result != "1" && insetsRetries < 60) {
        // The React bundle may still be loading; retry until the hook exists.
        insetsRetries += 1
        mainHandler.postDelayed({ pushSafeInsets() }, 250)
      }
    }
  }

  private fun requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED
    ) {
      return
    }
    ActivityCompat.requestPermissions(
      this,
      arrayOf(Manifest.permission.POST_NOTIFICATIONS),
      NOTIFICATION_PERMISSION_REQUEST,
    )
  }

  companion object {
    private const val NOTIFICATION_PERMISSION_REQUEST = 1001
  }
}
