package com.dshremote.app;

import android.app.DownloadManager;
import android.database.Cursor;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicReference;

import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
  private final CloudRelayRegistration cloudRelayRegistration = new CloudRelayRegistration(this, this::checkCloudRelayMessages);
  private boolean cloudRelayPortalOpened;
  private boolean cloudRelayForeground;
  private boolean firstResume = true;
  private FirstNavigation firstNavigation;
  private final UpdateBridge updateBridge = new UpdateBridge();
  private static final java.util.concurrent.atomic.AtomicBoolean updating = new java.util.concurrent.atomic.AtomicBoolean();
  private static final int UPDATE_READY = 90407;
  private static volatile String downloadStatus = "{\"phase\":\"idle\"}";
  private final AtomicReference<String> pendingRelayActivation = new AtomicReference<>();
  private final ActivityResultLauncher<Intent> overlayAccess = registerForActivityResult(
      new ActivityResultContracts.StartActivityForResult(), result -> updateFloatingShortcut(true));

  private void updateFloatingShortcut(boolean enabled) {
    FloatingShortcutService.setEnabled(this, enabled);
    if (getBridge() != null) getBridge().getWebView().evaluateJavascript(
        "window.dispatchEvent(new Event('dsh-floating-changed'))", null);
  }
  private final ActivityResultLauncher<Intent> cloudRelayPortal = registerForActivityResult(
      new ActivityResultContracts.StartActivityForResult(), result -> {
        Intent data = result.getData();
        if (result.getResultCode() != RESULT_OK || data == null) return;
        String activation = data.getStringExtra(CloudRelayActivity.RESULT_ACTIVATION);
        if (activation == null || activation.length() > 1024) return;
        pendingRelayActivation.set(activation);
        if (getBridge() != null) getBridge().getWebView().evaluateJavascript(
            "window.dispatchEvent(new Event('dsh-relay-activation'))", null);
      });
  @Override
  protected void load() {
    // Clear only the resource cache, before Capacitor starts loading the page.
    // SharedPreferences, cookies, localStorage and IndexedDB are not touched.
    try (InputStream input = getAssets().open("public/build.json")) {
      java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
      byte[] buffer = new byte[1024]; int count;
      while ((count = input.read(buffer)) >= 0) {
        bytes.write(buffer, 0, count);
        if (bytes.size() > 4096) throw new java.io.IOException("INVALID_BUILD_METADATA");
      }
      String build = new JSONObject(bytes.toString("UTF-8")).getString("buildId");
      if (!build.matches("[a-f0-9]{64}")) throw new java.io.IOException("INVALID_BUILD_METADATA");
      SharedPreferences state = getSharedPreferences("dsh-resource-build", Context.MODE_PRIVATE);
      if (!build.equals(state.getString("loaded", ""))) {
        // BridgeActivity has inflated the real WebView before calling load().
        // A second WebView here needlessly starts another renderer on upgrades.
        android.webkit.WebView web = findViewById(com.getcapacitor.android.R.id.webview);
        if (web != null) {
          web.clearCache(true);
          state.edit().putString("loaded", build).apply();
        }
      }
    } catch (Exception ignored) {
      // Missing metadata is not permission to clear application data.
    }
    super.load();
  }

  private final Handler main = new Handler(Looper.getMainLooper());
  private final Runnable pollCloudRelay = new Runnable() {
    @Override public void run() {
      if (!cloudRelayForeground || cloudRelayPortalOpened || "none".equals(cloudRelayRegistration.status())) return;
      cloudRelayRegistration.refresh();
      main.postDelayed(this, 60000);
    }
  };

  private void checkCloudRelayMessages() {
    if (!cloudRelayForeground) return;
    if ("none".equals(cloudRelayRegistration.status())) main.removeCallbacks(pollCloudRelay);
  }
  private volatile String overlapInsets = "{\"top\":0,\"bottom\":0,\"mode\":\"overlap\"}";
  private volatile String pendingNavigation = "";
  private final Object navigationLock = new Object();
  private long navigationSequence;
  private LanDiscovery lanDiscovery;
  private static final int DIAGNOSTIC_EXPORT_REQUEST = 0x4453;
  private static final int SKIN_EXPORT_REQUEST = 0x4454;
  private static final class DocumentExport {
    volatile byte[] pending;
    volatile String status = "idle";
  }
  private final DocumentExport diagnostics = new DocumentExport();
  private final DocumentExport skinExport = new DocumentExport();

  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    if (requestCode != DIAGNOSTIC_EXPORT_REQUEST && requestCode != SKIN_EXPORT_REQUEST) {
      super.onActivityResult(requestCode, resultCode, data);
      return;
    }
    final DocumentExport job = requestCode == SKIN_EXPORT_REQUEST ? skinExport : diagnostics;
    final byte[] bytes = job.pending;
    job.pending = null;
    if (resultCode != RESULT_OK || data == null || data.getData() == null || bytes == null) {
      job.status = "cancelled";
      return;
    }
    final Uri destination = data.getData();
    new Thread(() -> {
      try {
        try (java.io.OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
          if (output == null) throw new java.io.IOException("Unable to open export destination");
          output.write(bytes);
        }
        job.status = "saved";
      } catch (Exception error) {
        job.status = "error";
      }
    }, "DSH-document-export").start();
  }

  private void rememberPendingNavigation(Intent intent) {
    if (intent == null || !PendingNotifications.ACTION_OPEN.equals(intent.getAction())) return;
    boolean hostOnly = intent.getBooleanExtra("pending_host_only", false);
    String session = intent.getStringExtra("pending_session");
    if (!hostOnly && (session == null || session.isEmpty())) return;
    try {
      JSONObject value = new JSONObject();
      String base = intent.getStringExtra("pending_base"), identity = intent.getStringExtra("pending_identity");
      String pairingId = intent.getStringExtra("pending_pairing_id");
      if (base == null || base.isEmpty() || identity == null || !identity.matches("[a-f0-9]{64}")) return;
      if (pairingId != null && !pairingId.isEmpty()) {
        if (!pairingId.matches("[a-f0-9]{32}")) return;
        value.put("pairingId", pairingId);
      }
      value.put("base", base);
      value.put("identity", identity);
      if (hostOnly) value.put("hostOnly", true);
      else value.put("sessionId", session);
      if (hostOnly && intent.getBooleanExtra("pending_inbox", false)) value.put("kind", "inbox");
      if (intent.getBooleanExtra("pending_messages", false)) value.put("kind", "messages");
      String request = intent.getStringExtra("pending_request");
      if (request != null && !request.isEmpty()) {
        if (request.length() <= 1024) value.put("request", request);
        else value.put("requestOverflow", true);
      }
      if (intent.getBooleanExtra("pending_task", false)) {
        value.put("task", true);
        String focus = intent.getStringExtra("pending_focus");
        int seq = intent.getIntExtra("pending_seq", 0);
        if (seq > 0 && ("checks".equals(focus) || "failure".equals(focus) || "delivery".equals(focus))) {
          value.put("focus", focus);
          value.put("eventSeq", seq);
        }
      }
      // A second tap can arrive while the WebView verifies another host.
      // An acknowledgement must only consume the exact tap that it read.
      synchronized (navigationLock) {
        value.put("navigationId", ++navigationSequence);
        pendingNavigation = value.toString();
      }
      if (bridge != null) main.post(() -> bridge.getWebView().evaluateJavascript("window.dispatchEvent(new Event('dsh-pending-navigation'))", null));
    } catch (Exception ignored) {}
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    rememberPendingNavigation(intent);
  }

  private void updateOverlapInsets() {
    try {
      android.view.View decor = getWindow().getDecorView(), web = bridge.getWebView();
      android.view.WindowInsets ins = decor.getRootWindowInsets();
      if (ins == null || web.getHeight() == 0) return;
      int top, bottom;
      if (Build.VERSION.SDK_INT >= 30) {
        android.graphics.Insets bars = ins.getInsets(android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
        top = bars.top; bottom = bars.bottom;
      } else {
        top = ins.getSystemWindowInsetTop(); bottom = ins.getStableInsetBottom();
      }
      int[] windowPosition = new int[2], webPosition = new int[2];
      decor.getLocationOnScreen(windowPosition); web.getLocationOnScreen(webPosition);
      float density = getResources().getDisplayMetrics().density;
      int remainingTop = Math.max(0, windowPosition[1] + top - webPosition[1]);
      int remainingBottom = Math.max(0, webPosition[1] + web.getHeight() - (windowPosition[1] + decor.getHeight() - bottom));
      String next = "{\"top\":" + (int)Math.ceil(remainingTop / density) + ",\"bottom\":" + (int)Math.ceil(remainingBottom / density)
          + ",\"systemTop\":" + (int)Math.ceil(top / density) + ",\"webTop\":" + (int)Math.ceil((webPosition[1]-windowPosition[1]) / density) + ",\"mode\":\"overlap\"}";
      if (next.equals(overlapInsets)) return;
      overlapInsets = next;
      bridge.getWebView().evaluateJavascript("window.dispatchEvent(new Event('dsh-native-insets'))", null);
    } catch (Throwable ignored) {}
  }

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    new Thread(() -> EncryptedDownloads.cleanup(getApplicationContext()), "DSH-download-cleanup").start();
    rememberPendingNavigation(getIntent());
    // DSH Remote 走局域网 http 网关: 显式允许混合内容(https 壳加载 http API)
    try {
      WebSettings settings = bridge.getWebView().getSettings();
      settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
    } catch (Throwable ignored) {
    }
    bridge.getWebView().getViewTreeObserver().addOnGlobalLayoutListener(this::updateOverlapInsets);
    main.post(this::updateOverlapInsets);
    // JS 桥: 下载 APK 并打开系统安装器(不依赖 Capacitor 插件路由)
    // 同一桥再以 NativeFile 暴露: 文件页下载到系统 Downloads(Android 10+ 无需存储权限)
    try {
      bridge.getWebView().addJavascriptInterface(updateBridge, "NativeUpdate");
      bridge.getWebView().addJavascriptInterface(updateBridge, "NativeFile");
      BackgroundBridge backgroundBridge = new BackgroundBridge();
      bridge.getWebView().addJavascriptInterface(backgroundBridge, "NativeBackground");
      lanDiscovery = new LanDiscovery(this, () -> runOnUiThread(() -> {
        if (!isFinishing() && !isDestroyed() && getBridge() != null) {
          getBridge().getWebView().evaluateJavascript("window.dispatchEvent(new Event('dshremote:route-change'))", null);
        }
      }));
      bridge.getWebView().addJavascriptInterface(lanDiscovery, "NativeLan");
      bridge.getWebView().addJavascriptInterface(E2eeBridge.get(this), "NativeE2ee");
    } catch (Throwable ignored) {
    }
  }

  @Override
  public void onStart() {
    super.onStart();
    FloatingShortcutService.visible(true);
    // The first traversal would draw an empty WebView and wait for its GPU
    // setup while Chromium is trying to commit the local navigation.
    if (firstResume && bridge != null && !bridge.getWebView().willNotDraw()) {
      firstNavigation = new FirstNavigation();
      bridge.addWebViewListener(firstNavigation);
      bridge.getWebView().setWillNotDraw(true);
      main.postDelayed(firstNavigation, 100);
    } else {
      restoreBackgroundServices();
    }
  }

  private void restoreBackgroundServices() {
    RemotePollService.restoreIfEnabled(this, false);
    PeakReminderService.restoreIfEnabled(this, false);
  }

  private final class FirstNavigation extends WebViewListener implements Runnable {
    // Capacitor iterates a live listener list. Remove this listener only
    // after the callback returns. Never wait for JS or for page completion.
    @Override public void onPageStarted(WebView view) { main.post(this); }
    @Override public void onReceivedError(WebView view) { main.post(this); }
    @Override public void onReceivedHttpError(WebView view) { main.post(this); }

    @Override public void run() {
      if (firstNavigation != this) return;
      cancel();
      restoreBackgroundServices();
    }

    void cancel() {
      firstNavigation = null;
      main.removeCallbacks(this);
      bridge.removeWebViewListener(this);
      WebView web = bridge.getWebView();
      web.setWillNotDraw(false);
      web.invalidate();
    }
  }

  @Override
  public void onResume() {
    super.onResume();
    if (FloatingShortcutService.enabled(this)) FloatingShortcutService.setEnabled(this, true);
    cloudRelayForeground = true;
    main.post(updateBridge::showPendingUpdate);
    boolean returningFromPortal = cloudRelayPortalOpened;
    if (returningFromPortal) {
      cloudRelayPortalOpened = false;
      cloudRelayRegistration.invalidate();
    }
    main.removeCallbacks(pollCloudRelay);
    // The automatic registration check creates a second WebView. Give the
    // home page a head start. Explicit requests and later resumes stay immediate.
    if (firstResume && !returningFromPortal) main.postDelayed(pollCloudRelay, 1000);
    else main.post(pollCloudRelay);
    firstResume = false;
    // Chromium may deliver visibilitychange late (or not at all) when a frozen
    // WebView resumes; give the client an explicit recovery signal in parallel.
    if (firstNavigation == null && getBridge() != null) {
      getBridge().getWebView().evaluateJavascript(
          "window.dispatchEvent(new Event('dshremote:resume'))", null);
    }
  }

  @Override
  public void onPause() {
    // Hand off immediately even if Home or Lock beat the navigation.
    if (firstNavigation != null) firstNavigation.cancel();
    cloudRelayForeground = false;
    main.removeCallbacks(pollCloudRelay);
    cloudRelayRegistration.dispose();
    if (lanDiscovery != null) lanDiscovery.cancel();
    restoreBackgroundServices();
    super.onPause();
  }

  @Override public void onStop() {
    FloatingShortcutService.visible(false);
    super.onStop();
  }

  @Override public void onDestroy() {
    if (firstNavigation != null) firstNavigation.cancel();
    main.removeCallbacks(pollCloudRelay);
    cloudRelayRegistration.dispose();
    if (lanDiscovery != null) lanDiscovery.destroy();
    super.onDestroy();
  }

  private class UpdateBridge {
    /** Local JSON export uses the system picker, including while offline. */
    @JavascriptInterface
    public synchronized boolean exportDiagnostics(String json) {
      if (json == null || json.length() > 256 * 1024) return false;
      try {
        JSONObject report = new JSONObject(json);
        if (report.optInt("schema", 0) != 1 || report.optJSONArray("events") == null || report.getJSONArray("events").length() > 160) return false;
      } catch (Exception error) { return false; }
      return startExport(diagnostics, DIAGNOSTIC_EXPORT_REQUEST, json, "dsh-diagnostics-" + System.currentTimeMillis() + ".json");
    }

    @JavascriptInterface
    public synchronized boolean exportSkin(String json) {
      if (json == null || json.length() > 2 * 1024 * 1024 ||
          json.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 2 * 1024 * 1024) return false;
      try {
        JSONObject skin = new JSONObject(json);
        String id = skin.getString("id");
        int version = skin.optInt("version");
        if (!"dsh-skin".equals(skin.optString("schema")) || (version != 1 && version != 2 && version != 3) ||
            !id.matches("[a-z][a-z0-9-]{0,39}") || skin.optJSONObject("colors") == null) return false;
        return startExport(skinExport, SKIN_EXPORT_REQUEST, json, id + ".dshskin.json");
      } catch (Exception error) { return false; }
    }

    // Only the fixed, packaged skill can be exported. No file path, URL or
    // executable bytes come from the web page or an imported skin.
    @JavascriptInterface
    public synchronized boolean exportSkinSkill() {
      return exportBundledSkill("public/skins/custom/skill.json", "dsh-remote-skin.zip", 128 * 1024);
    }

    @JavascriptInterface
    public synchronized boolean exportPageSkill() {
      return exportBundledSkill("public/page-skill.json", "dsh-remote-page.zip", 192 * 1024);
    }

    private boolean exportBundledSkill(String asset, String filename, int maxBytes) {
      try (InputStream input = getAssets().open(asset)) {
        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int length;
        while ((length = input.read(buffer)) != -1) {
          if (bytes.size() + length > maxBytes) return false;
          bytes.write(buffer, 0, length);
        }
        String encoded = new JSONObject(bytes.toString("UTF-8")).getString("zip");
        if (!encoded.startsWith("UEsDB")) return false;
        byte[] zip = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT);
        return startExport(skinExport, SKIN_EXPORT_REQUEST, zip, filename, "application/zip");
      } catch (Exception error) { return false; }
    }

    private boolean startExport(DocumentExport job, int request, String json, String filename) {
      return startExport(job, request, json.getBytes(java.nio.charset.StandardCharsets.UTF_8), filename, "application/json");
    }

    private boolean startExport(DocumentExport job, int request, byte[] bytes, String filename, String type) {
      if ("picking".equals(diagnostics.status) || "picking".equals(skinExport.status)) return false;
      job.pending = bytes;
      job.status = "picking";
      main.post(() -> {
        try {
          Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT);
          picker.addCategory(Intent.CATEGORY_OPENABLE);
          picker.setType(type);
          picker.putExtra(Intent.EXTRA_TITLE, filename);
          startActivityForResult(picker, request);
        } catch (RuntimeException error) {
          job.pending = null;
          job.status = "error";
        }
      });
      return true;
    }

    @JavascriptInterface
    public String getDiagnosticExportStatus() { return diagnostics.status; }

    @JavascriptInterface
    public String getSkinExportStatus() { return skinExport.status; }

    private volatile String officialReleaseStatus = "{\"phase\":\"idle\"}";

    @JavascriptInterface
    public String getDownloadStatus() { return downloadStatus; }

    @JavascriptInterface
    public synchronized void checkOfficialRelease() {
      if (officialReleaseStatus.equals("{\"phase\":\"checking\"}")) return;
      officialReleaseStatus = "{\"phase\":\"checking\"}";
      new Thread(() -> {
        try { officialReleaseStatus = OfficialAndroidRelease.latest().toString(); }
        catch (Exception error) { officialReleaseStatus = "{\"phase\":\"error\"}"; }
      }, "DSH-official-update-check").start();
    }

    @JavascriptInterface
    public String getOfficialReleaseStatus() { return officialReleaseStatus; }

    @JavascriptInterface
    public String getInstalledVersion() {
      try {
        return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
      } catch (android.content.pm.PackageManager.NameNotFoundException error) {
        return "";
      }
    }

    // Read only the installed APK's release notes, even when the gateway is
    // offline or already advertises a different build.
    @JavascriptInterface
    public String getInstalledUpdateNotes() {
      try (InputStream input = getAssets().open("public/update.json")) {
        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int count;
        while ((count = input.read(buffer)) >= 0) {
          bytes.write(buffer, 0, count);
          if (bytes.size() > 256 * 1024) return "";
        }
        JSONObject manifest = new JSONObject(bytes.toString("UTF-8"));
        String installed = getInstalledVersion().replace(".rc.", "-rc.");
        return installed.equals(manifest.optString("version")) ? manifest.optString("notes", "") : "";
      } catch (Exception ignored) {
        return "";
      }
    }

    // The previous APK may predate feature notices. Keep install timestamps local.
    @JavascriptInterface
    public boolean isAppUpdate() {
      try {
        android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
        return info.firstInstallTime > 0 && info.lastUpdateTime > info.firstInstallTime;
      } catch (android.content.pm.PackageManager.NameNotFoundException error) {
        return false;
      }
    }

    private void progress(String phase, long received, long total) {
      updateStatus(phase, received, total, "", "");
    }

    private void updateStatus(String phase, long received, long total, String code, String error) {
      try {
        JSONObject value = new JSONObject();
        value.put("phase", phase);
        value.put("received", received);
        value.put("total", total);
        value.put("code", code);
        value.put("error", error);
        downloadStatus = value.toString();
      } catch (Exception ignored) {}
    }

    private synchronized void finishDownload(String phase, long received, long total, String code, String error) {
      updateStatus(phase, received, total, code, error);
      updating.set(false);
    }
    /** 把系统栏真实 inset(dp) 交给前端, 处理刘海/状态栏/手势条 */
    @JavascriptInterface
    public String getInsets() {
      return overlapInsets;
    }

    @JavascriptInterface
    public String downloadToDownloads(String url, String filename, String token) {
      if (url == null || !url.matches("(?i)^https?://.+")) return "";
      String safeName = safeFileName(filename);
      File destination = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "dsh-remote/" + safeName);
      if (destination.exists()) {
        int dot = safeName.lastIndexOf('.');
        String suffix = "-" + System.currentTimeMillis();
        safeName = dot > 0 ? safeName.substring(0, dot) + suffix + safeName.substring(dot) : safeName + suffix;
      }
      try {
        // DownloadManager persists requests beyond our process. Never give it
        // an ephemeral local proxy URL which another app could later bind.
        if (!url.equals(E2eeBridge.rewrite(MainActivity.this, url))) return EncryptedDownloads.enqueue(MainActivity.this,url,safeName,token);
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) throw new IllegalStateException("DownloadManager unavailable");
        DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
        request.setTitle(safeName);
        request.setDescription("DSH Remote 文件传输");
        // 统一放到 Downloads/dsh-remote/ 子目录, 方便用户在系统下载里找到
        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "dsh-remote/" + safeName);
        if (token != null && !token.isEmpty()) request.addRequestHeader("Authorization", "Bearer " + token);
        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        request.setAllowedOverMetered(true);
        request.setAllowedOverRoaming(true);
        long id = dm.enqueue(request);
        if (id < 0) throw new IllegalStateException("enqueue 失败");
        SharedPreferences downloads = getSharedPreferences("dsh_remote_downloads", MODE_PRIVATE);
        SharedPreferences.Editor edit = downloads.edit();
        // Keep ownership metadata across Activity recreation, without retaining credentials.
        if (downloads.getAll().size() >= 200) {
          long oldest = Long.MAX_VALUE; String oldestKey = null;
          for (String key : downloads.getAll().keySet()) {
            try { long value = Long.parseLong(key); if (value < oldest) { oldest = value; oldestKey = key; } } catch (Exception ignored) {}
          }
          if (oldestKey != null) edit.remove(oldestKey);
        }
        edit.putString(String.valueOf(id), safeName).apply();
        return String.valueOf(id);
      } catch (Exception e) {
        String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
        main.post(() -> Toast.makeText(MainActivity.this, "文件下载失败：" + msg, Toast.LENGTH_LONG).show());
        return "";
      }
    }

    @JavascriptInterface
    public String getFileDownloadStatus(String id) {
      if (id != null && id.startsWith("e2ee-")) return EncryptedDownloads.status(MainActivity.this,id);
      JSONObject result = new JSONObject();
      try {
        String name = getSharedPreferences("dsh_remote_downloads", MODE_PRIVATE).getString(id, null);
        result.put("phase", "unknown");
        if (name == null) return result.toString();
        result.put("name", name);
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) throw new IllegalStateException("系统下载服务不可用");
        try (Cursor cursor = dm.query(new DownloadManager.Query().setFilterById(Long.parseLong(id)))) {
          if (cursor != null && cursor.moveToFirst()) {
            int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            int reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
            result.put("phase", status == DownloadManager.STATUS_SUCCESSFUL ? "complete" : status == DownloadManager.STATUS_FAILED ? "error" : status == DownloadManager.STATUS_PAUSED ? "paused" : "downloading");
            if (status == DownloadManager.STATUS_FAILED) {
              String message = reason == 401 || reason == 403 ? "下载鉴权失败，请重新连接服务器后重试" : reason == 404 ? "主机文件不存在" : reason == DownloadManager.ERROR_INSUFFICIENT_SPACE ? "手机存储空间不足" : reason == DownloadManager.ERROR_FILE_ALREADY_EXISTS ? "同名文件已存在，请重试" : "系统下载失败（" + reason + "），请重试";
              result.put("error", message);
            }
          }
        }
      } catch (Exception e) {
        try { result.put("phase", "error"); result.put("error", e.getMessage()); } catch (Exception ignored) {}
      }
      return result.toString();
    }

    private String safeFileName(String name) {
      if (name == null || name.trim().isEmpty()) name = "download-" + System.currentTimeMillis();
      String safe = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
      return safe.isEmpty() || safe.equals(".") || safe.equals("..") ? "download-" + System.currentTimeMillis() : safe;
    }

    @JavascriptInterface
    public boolean downloadOfficialRelease(String version, String expectedHash) {
      try { return downloadUpdate(OfficialAndroidRelease.apkUrl(version), expectedHash, true); }
      catch (IllegalArgumentException error) { return false; }
    }

    @JavascriptInterface
    public boolean downloadVerifiedAndInstall(String url, String expectedHash) {
      return downloadUpdate(url, expectedHash, false);
    }

    private SharedPreferences updates() {
      return getSharedPreferences("verified-apk", MODE_PRIVATE);
    }

    private File cachedApk() { return new File(getCacheDir(), "verified-update.apk"); }

    private long currentInstall() {
      try { return getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime; }
      catch (Exception unavailable) { return -1; }
    }

    @JavascriptInterface
    public boolean hasVerifiedUpdate() {
      SharedPreferences saved = updates();
      long installed = currentInstall();
      return !updating.get() && installed > 0 && installed == saved.getLong("installed", 0)
          && saved.getString("sha256", "").matches("(?i)[a-f0-9]{64}")
          && cachedApk().length() >= 1024 && cachedApk().length() == saved.getLong("size", 0);
    }

    private void refreshUpdateButton() {
      if (!isDestroyed() && getBridge() != null)
        getBridge().getWebView().evaluateJavascript("window.dispatchEvent(new Event('dshremote:update-ready'))", null);
    }

    private void notifyReady() {
      try {
        android.app.NotificationManager manager = getSystemService(android.app.NotificationManager.class);
        String channel = "verified-updates";
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
            new android.app.NotificationChannel(channel, "应用更新", android.app.NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = new Intent(MainActivity.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        android.app.PendingIntent click = android.app.PendingIntent.getActivity(MainActivity.this, UPDATE_READY, open,
            android.app.PendingIntent.FLAG_IMMUTABLE | android.app.PendingIntent.FLAG_UPDATE_CURRENT);
        android.app.Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new android.app.Notification.Builder(MainActivity.this, channel) : new android.app.Notification.Builder(MainActivity.this);
        manager.notify(UPDATE_READY, builder.setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("DSH Remote 更新已下载").setContentText("点击返回应用安装，无需重新下载")
            .setContentIntent(click).setAutoCancel(true).build());
      } catch (Exception ignored) { /* The in-app prompt also works without notification permission. */ }
    }

    private void showPendingUpdate() {
      if (!cloudRelayForeground || isFinishing() || isDestroyed() || !hasVerifiedUpdate() || !updates().getBoolean("prompt", false)) return;
      updates().edit().putBoolean("prompt", false).apply();
      getSystemService(android.app.NotificationManager.class).cancel(UPDATE_READY);
      new android.app.AlertDialog.Builder(MainActivity.this)
          .setTitle("更新已下载").setMessage("安装包已校验。现在安装，或稍后在“版本与更新”中继续。")
          .setPositiveButton("安装", (dialog, which) -> installVerifiedUpdate())
          .setNegativeButton("稍后", null).show();
    }

    @JavascriptInterface
    public void installVerifiedUpdate() {
      if (!hasVerifiedUpdate() || !updating.compareAndSet(false, true)) return;
      String expected = updates().getString("sha256", "");
      new Thread(() -> {
        File apk = cachedApk();
        try (InputStream input = new java.io.FileInputStream(apk)) {
          java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
          byte[] buffer = new byte[65536];
          int count;
          while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
          StringBuilder actual = new StringBuilder();
          for (byte b : digest.digest()) actual.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
          if (!actual.toString().equalsIgnoreCase(expected)) throw new java.io.IOException("APK checksum mismatch");
          main.post(this::openVerifiedInstaller);
        } catch (Exception invalid) {
          updates().edit().clear().apply();
          apk.delete();
          finishDownload("error", 0, 0, "verify", "");
          main.post(() -> {
            refreshUpdateButton();
            Toast.makeText(MainActivity.this, "安装包已失效，请重新下载", Toast.LENGTH_LONG).show();
          });
        }
      }, "DSH-apk-recheck").start();
    }

    private void openVerifiedInstaller() {
      File apk = cachedApk();
      long size = apk.length();
      if (!cloudRelayForeground || isFinishing() || isDestroyed()) {
        updates().edit().putBoolean("prompt", true).apply();
        finishDownload("complete", size, size, "", "");
        notifyReady();
        return;
      }
      try {
        Intent intent = new Intent(Intent.ACTION_VIEW);
        Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", apk);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivity(intent);
        updates().edit().putBoolean("prompt", false).apply();
        finishDownload("installer", size, size, "", "");
      } catch (Exception error) {
        finishDownload("error", size, size, "installer", "");
        Toast.makeText(MainActivity.this, "无法打开安装器，可在版本与更新中重试", Toast.LENGTH_LONG).show();
      }
      refreshUpdateButton();
    }

    private synchronized boolean downloadUpdate(String url, String expectedHash, boolean official) {
      if (url == null || !url.matches("(?i)^https?://.+")
          || expectedHash == null || !expectedHash.matches("(?i)[a-f0-9]{64}")
          || !updating.compareAndSet(false, true)) return false;
      progress("downloading", 0, 0);
      new Thread(() -> {
        File apk = null;
        HttpURLConnection conn = null;
        long received = 0, total = 0;
        String failure = "storage", detail = "";
        try {
          apk = new File(getCacheDir(), "verified-update.part");

          failure = "unavailable";
          String transportUrl = official ? url : E2eeBridge.rewrite(MainActivity.this, url);
          conn = official ? (HttpURLConnection) new URL(url).openConnection() : E2eeBridge.open(MainActivity.this, url);
          conn.setConnectTimeout(15000);
          conn.setReadTimeout(60000);
          conn.setInstanceFollowRedirects(transportUrl.equals(url));
          conn.setRequestProperty("Accept", "application/vnd.android.package-archive");
          int status = conn.getResponseCode();
          if (status != 200) {
            if (status >= 300 && status < 500 && status != 404 && status != 408 && status != 429) failure = "http";
            if (status >= 100) detail = "HTTP " + status;
            throw new java.io.IOException("APK response unavailable");
          }
          total = Math.max(0, conn.getContentLengthLong());
          java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
          long lastUpdate = 0;
          try (InputStream in = conn.getInputStream()) {
            failure = "storage";
            try (FileOutputStream out = new FileOutputStream(apk)) {
              byte[] buf = new byte[65536];
              for (;;) {
                failure = "unavailable";
                int n = in.read(buf);
                failure = "storage";
                if (n == -1) break;
                out.write(buf, 0, n);
                digest.update(buf, 0, n);
                received += n;
                long now = SystemClock.elapsedRealtime();
                if (now - lastUpdate >= 200) {
                  progress("downloading", received, total);
                  lastUpdate = now;
                }
              }
            }
          }
          failure = "unavailable";
          if (total > 0 && received != total) throw new java.io.IOException("Incomplete APK");
          failure = "verify";
          if (!apk.exists() || apk.length() < 1024) throw new IllegalStateException("下载内容为空");
          progress("verifying", received, total);
          StringBuilder actual = new StringBuilder();
          for (byte b : digest.digest()) actual.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
          if (!actual.toString().equalsIgnoreCase(expectedHash)) throw new IllegalStateException("APK checksum mismatch");

          failure = "storage";
          if (!apk.renameTo(cachedApk())) throw new java.io.IOException("APK cache unavailable");
          if (!updates().edit().putString("sha256", expectedHash).putLong("size", received)
              .putLong("installed", currentInstall()).putBoolean("prompt", true).commit())
            throw new java.io.IOException("APK state unavailable");
          main.post(this::openVerifiedInstaller);
        } catch (Exception error) {
          if (apk != null) apk.delete();
          finishDownload("error", received, total, failure, detail);
        } finally {
          if (conn != null) {
            if (!official) E2eeBridge.release(conn);
            conn.disconnect();
          }
        }
      }, "DSH-apk-download").start();
      return true;
    }
  }

  private class BackgroundBridge {
    @JavascriptInterface
    public void setFloatingAppearance(String palette, boolean english) {
      FloatingShortcutService.appearance(MainActivity.this, palette, english);
    }

    @JavascriptInterface
    public boolean floatingShortcutEnabled() {
      return FloatingShortcutService.enabled(MainActivity.this) && Settings.canDrawOverlays(MainActivity.this);
    }

    @JavascriptInterface
    public void setFloatingShortcut(boolean enabled) {
      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        if (!enabled || Settings.canDrawOverlays(MainActivity.this)) {
          updateFloatingShortcut(enabled);
          return;
        }
        try {
          overlayAccess.launch(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException unavailable) {
          updateFloatingShortcut(false);
          Toast.makeText(MainActivity.this, R.string.floating_failed, Toast.LENGTH_SHORT).show();
        }
      });
    }

    @JavascriptInterface
    public String takeFloatingShortcut() {
      return FloatingShortcutService.takeShortcut();
    }

    // Only public product information. Never read a user-assigned name or a device identifier.
    @JavascriptInterface
    public String getDeviceLabel() {
      String brand = Build.BRAND == null ? "" : Build.BRAND.trim();
      if (brand.isEmpty() || Build.UNKNOWN.equalsIgnoreCase(brand)) {
        brand = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
      }
      if (Build.UNKNOWN.equalsIgnoreCase(brand)) brand = "";
      String model = Build.MODEL == null ? "" : Build.MODEL.trim();
      if (Build.UNKNOWN.equalsIgnoreCase(model)) model = "";
      return model.regionMatches(true, 0, brand, 0, brand.length()) ? model : (brand + " " + model).trim();
    }

    @JavascriptInterface
    public void openCloudRelay() {
      openCloudRelayPortal(false, false);
    }

    @JavascriptInterface
    public void openCloudRelayManagement() { openCloudRelayPortal(true, false); }

    @JavascriptInterface
    public void openCloudRelayRenewal() { openCloudRelayPortal(true, false, null, false, "renew"); }

    @JavascriptInterface
    public void openCloudRelayHostBilling(String session) {
      if (session != null && session.matches("R[A-F0-9]{16}\\.hr1\\.[A-Za-z0-9_-]{43}"))
        openCloudRelayPortal(true, false, null, false, "bound", session);
    }

    @JavascriptInterface
    public void openCloudRelayAddPacks() { openCloudRelayPortal(true, false, null, false, "add-packs"); }

    @JavascriptInterface
    public void openCloudRelayInbox() { openCloudRelayPortal(true, true); }

    @JavascriptInterface
    public void openCloudRelayOrderInbox() { openCloudRelayPortal(true, false, null, true); }

    @JavascriptInterface
    public String cloudRelayReminder() { return cloudRelayRegistration.reminder(); }

    @JavascriptInterface
    public void openCloudRelayAutomaticCheckout(String ticket) {
      if (ticket != null && ticket.matches("[a-f0-9]{32}")) openCloudRelayPortal(false, false, ticket, false);
    }

    @JavascriptInterface
    public boolean cloudRelayCheckoutReady(String ticket) { return cloudRelayRegistration.ready(ticket); }

    @JavascriptInterface
    public String cloudRelayAutomaticActivation(String ticket) { return cloudRelayRegistration.activation(ticket); }

    @JavascriptInterface
    public void refreshCloudRelayAutomaticActivation(String ticket) {
      if (ticket != null && ticket.matches("[a-f0-9]{32}")) {
        runOnUiThread(() -> { if (cloudRelayForeground && !cloudRelayPortalOpened) cloudRelayRegistration.refresh(ticket); });
      }
    }

    @JavascriptInterface
    public String cloudRelayRegistration() { return cloudRelayRegistration.status(); }

    @JavascriptInterface
    public long cloudRelayRegistrationExpiresAt() { return cloudRelayRegistration.expiresAt(); }

    @JavascriptInterface
    public boolean cloudRelayRegistrationCanAddPacks() { return cloudRelayRegistration.addonAvailable(); }

    @JavascriptInterface
    public int cloudRelayUnreadMessages() { return cloudRelayRegistration.unreadMessages(); }

    @JavascriptInterface
    public String takeCloudRelayActivation() { return pendingRelayActivation.getAndSet(null); }

    @JavascriptInterface
    public void refreshCloudRelayRegistration() {
      runOnUiThread(() -> { if (cloudRelayForeground && !cloudRelayPortalOpened) cloudRelayRegistration.refresh(); });
    }

    private void openCloudRelayPortal(boolean manage, boolean inbox) {
      openCloudRelayPortal(manage, inbox, null, false);
    }

    private void openCloudRelayPortal(boolean manage, boolean inbox, String ticket, boolean orderInbox) {
      openCloudRelayPortal(manage, inbox, ticket, orderInbox, null);
    }

    private void openCloudRelayPortal(boolean manage, boolean inbox, String ticket, boolean orderInbox, String orderAction) {
      openCloudRelayPortal(manage, inbox, ticket, orderInbox, orderAction, null);
    }

    private void openCloudRelayPortal(boolean manage, boolean inbox, String ticket, boolean orderInbox, String orderAction, String billing) {
      runOnUiThread(() -> {
        if (!cloudRelayForeground || cloudRelayPortalOpened || isFinishing() || isDestroyed()) return;
        cloudRelayPortalOpened = true;
        cloudRelayRegistration.invalidate();
        cloudRelayPortal.launch(new Intent(MainActivity.this, CloudRelayActivity.class)
            .putExtra(CloudRelayActivity.EXTRA_MANAGE, manage).putExtra(CloudRelayActivity.EXTRA_INBOX, inbox)
            .putExtra(CloudRelayActivity.EXTRA_ORDER_INBOX, orderInbox)
            .putExtra(CloudRelayActivity.EXTRA_ORDER_ACTION, orderAction)
            .putExtra(CloudRelayActivity.EXTRA_BILLING, billing)
            .putExtra(CloudRelayActivity.EXTRA_AUTOMATIC_TICKET, ticket));
      });
    }

    @JavascriptInterface
    public void handleTaskEvent(String base, String token, String json, boolean replay) {
      try {
        synchronized (PendingNotifications.class) {
          SharedPreferences prefs = getSharedPreferences("dsh_remote_bg", MODE_PRIVATE);
          PendingNotifications.Owner owner = PollStore.read(prefs).find(base, token);
          if (owner == null) return;
          TaskNotifications.handle(MainActivity.this, owner, new JSONObject(json), prefs.getBoolean("notify_task_done", true), replay);
        }
      } catch (Exception ignored) {}
    }

    @JavascriptInterface
    public long notificationReadBoundary() {
      return TaskNotifications.nextStamp();
    }

    @JavascriptInterface
    public void readSessionNotifications(String base, String token, String sid, long before, int resultSeq, int messageSeq) {
      if (base == null || base.isEmpty() || token == null || token.isEmpty()
          || sid == null || sid.isEmpty() || sid.length() > 1000 || before <= 0) return;
      synchronized (PendingNotifications.class) {
        SharedPreferences prefs = getSharedPreferences("dsh_remote_bg", MODE_PRIVATE);
        PendingNotifications.Owner owner = PollStore.read(prefs).find(base, token);
        if (owner == null) return;
        String identity = owner.key;
        if (resultSeq > 0) TaskNotifications.readSession(MainActivity.this, identity, sid, before, resultSeq);
        if (messageSeq > 0) RemotePollService.readMessages(identity, sid, before, messageSeq);
      }
    }

    @JavascriptInterface
    public void openNotificationChannel(String kind) {
      String channel;
      if ("approval".equals(kind) || "question".equals(kind)) channel = PendingNotifications.CHANNEL;
      else if ("peak".equals(kind) || "valley".equals(kind)) channel = PeakReminderService.ALERT_CHANNEL;
      else if ("goal".equals(kind) || "turn".equals(kind) || "error".equals(kind)) channel = TaskNotifications.CHANNEL;
      else return;
      runOnUiThread(() -> {
        if (Build.VERSION.SDK_INT >= 26) {
          try {
            startActivity(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()).putExtra(Settings.EXTRA_CHANNEL_ID, channel));
            return;
          } catch (RuntimeException ignored) {}
        }
        try {
          startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException ignored) {}
      });
    }

    @JavascriptInterface
    public void dismissTestNotification(String kind) {
      if (kind == null || !kind.matches("approval|question|turn|goal|error|peak|valley")) return;
      getSystemService(android.app.NotificationManager.class).cancel("result:test:" + kind, 1);
    }

    @JavascriptInterface
    public boolean testNotification(String kind) {
      if ("peak".equals(kind) || "valley".equals(kind)) return PeakReminderService.test(MainActivity.this, "peak".equals(kind));
      SharedPreferences prefs = getSharedPreferences("dsh_remote_bg", MODE_PRIVATE);
      return TaskNotifications.test(MainActivity.this, prefs.getString("base", ""), prefs.getString("token", ""), kind);
    }

    @JavascriptInterface
    public void handlePendingEvent(String base, String token, String json, boolean enabled) {
      try {
        JSONObject frame = new JSONObject(json);
        synchronized (PendingNotifications.class) {
          // The active view may belong to a different computer. Only a route
          // still owned by this exact saved credential can deliver a reminder.
          SharedPreferences prefs = getSharedPreferences("dsh_remote_bg", MODE_PRIVATE);
          PendingNotifications.Owner owner = PollStore.read(prefs).find(base, token);
          if (owner == null) return;
          PendingNotifications.handle(MainActivity.this, owner, frame, enabled);
        }
      } catch (Exception ignored) {}
    }

    @JavascriptInterface
    public void setPendingNotificationsEnabled(boolean enabled) {
      synchronized (PendingNotifications.class) {
        getSharedPreferences("dsh_remote_bg", MODE_PRIVATE).edit().putBoolean("notify_pending", enabled).apply();
        if (!enabled) PendingNotifications.clear(MainActivity.this);
      }
    }

    @JavascriptInterface
    public String getPendingNavigation() { return pendingNavigation; }

    @JavascriptInterface
    public boolean matchesPendingNavigation(String base, String token, String identity) {
      return base != null && !base.isEmpty() && token != null && !token.isEmpty()
          && PendingNotifications.identity(base, token).equals(identity);
    }

    @JavascriptInterface
    public void acknowledgePendingNavigation(String value) {
      synchronized (navigationLock) {
        if (pendingNavigation.equals(value)) pendingNavigation = "";
      }
    }

    @JavascriptInterface
    public void subscribeInbox(String base, String token, String notice) {
      if (notice == null || !notice.matches("[a-f0-9]{64}")) return;
      SharedPreferences prefs = getSharedPreferences("dsh_remote_bg", MODE_PRIVATE);
      synchronized (PendingNotifications.class) {
        PendingNotifications.Owner owner = PollStore.read(prefs).find(base, token);
        if (owner == null) return;
        String prefix = "poll:" + owner.key + ":";
        if (!notice.equals(prefs.getString(prefix + "inbox_notice", ""))) {
          RemotePollService.clearInbox(MainActivity.this, owner.key);
          prefs.edit().putString(prefix + "inbox_notice", notice).remove(prefix + "inbox_seen").apply();
          // Reconcile just the changed subscription instead of waiting out an old long poll.
          if (prefs.getBoolean("enabled", false) && prefs.getBoolean("notify_inbox", false)) {
            RemotePollService.configChanged(PollStore.read(prefs), true, false);
          }
        }
      }
    }

    /** JS 开关变化时保存后台轮询配置，并启动/停止前台服务。 */
    @JavascriptInterface
    public boolean saveBackgroundConfig(String json) {
      try {
        JSONObject o = new JSONObject(json == null ? "{}" : json);
        boolean enabled = o.optBoolean("enabled", false);
        String base = o.optString("base", "");
        String token = o.optString("token", "");
        String clientId = o.optString("clientId", "");
        boolean notifyTaskDone = o.optBoolean("notifyTaskDone", true);
        boolean polling;
        SharedPreferences prefs = getSharedPreferences("dsh_remote_bg", MODE_PRIVATE);
        synchronized (PendingNotifications.class) {
          SharedPreferences.Editor editor = prefs.edit()
              .putString("base", base == null ? "" : base)
              .putString("token", token == null ? "" : token)
              .putString("pairing_id", o.optString("pairingId", ""))
              .putString("pairing_pin", o.optString("pairingPin", ""))
              .putString("client_id", clientId == null ? "" : clientId)
              .putBoolean("notify_task_done", notifyTaskDone);
          polling = PollStore.replace(MainActivity.this, prefs, editor, o, enabled);
        }
        Intent intent = new Intent(MainActivity.this, RemotePollService.class);
        if (polling) {
          // Running listeners are reconciled in place, independent of which
          // host the user is viewing. Start only if no receiver is running.
          return RemotePollService.restoreIfEnabled(MainActivity.this, false);
        } else {
          stopService(intent);
          prefs.edit().putString("service_state", "disabled").remove("service_error").apply();
        }
        return !enabled;
      } catch (Throwable ignored) {
        return false;
      }
    }

    // Restore the switches before JS syncs the paired hosts. Channel, power and
    // per-host diagnostics are only needed when opening notification settings.
    private JSONObject backgroundPreferences(SharedPreferences prefs) throws org.json.JSONException {
      JSONObject o = new JSONObject();
      o.put("enabled", prefs.getBoolean("enabled", false));
      o.put("intervalMin", prefs.getFloat("interval_min", 0.5f));
      o.put("loginExpired", prefs.getBoolean("login_expired", false));
      o.put("notifyTaskDone", prefs.getBoolean("notify_task_done", true));
      o.put("notifyInbox", prefs.getBoolean("notify_inbox", false));
      o.put("serviceRunning", RemotePollService.isRunning());
      o.put("serviceState", prefs.getString("service_state", "stopped"));
      return o;
    }

    @JavascriptInterface
    public String getBackgroundPreferences() {
      try {
        return backgroundPreferences(getSharedPreferences("dsh_remote_bg", MODE_PRIVATE)).toString();
      } catch (Exception error) {
        return getBackgroundConfig();
      }
    }

    @JavascriptInterface
    public String getBackgroundConfig() {
      try {
        SharedPreferences prefs = getSharedPreferences("dsh_remote_bg", MODE_PRIVATE);
        JSONObject o = backgroundPreferences(prefs);
        synchronized (PendingNotifications.class) {
          PollHosts hosts = PollStore.read(prefs);
          PollHosts.Host host = hosts.hosts.get(hosts.active);
          String prefix = host != null && prefs.getBoolean("poll_by_host", false) ? host.prefix : "";
          o.put("hostCount", hosts.hosts.size());
          o.put("expiredHostCount", PollStore.expired(prefs));
          o.put("lastSuccessAt", prefs.getLong(prefix + "last_success_at", 0));
          o.put("lastHttpStatus", prefs.getInt(prefix + "last_http_status", 0));
        }
        o.put("serviceError", prefs.getString("service_error", ""));
        o.put("apiLevel", android.os.Build.VERSION.SDK_INT);
        android.os.PowerManager power = (android.os.PowerManager) getSystemService(POWER_SERVICE);
        if (power != null) {
          o.put("powerSave", power.isPowerSaveMode());
          o.put("ignoreBatteryOptimizations", power.isIgnoringBatteryOptimizations(getPackageName()));
        }
        android.app.NotificationManager notifications = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (notifications != null && android.os.Build.VERSION.SDK_INT >= 24) o.put("notificationsEnabled", notifications.areNotificationsEnabled());
        PendingNotifications.channel(MainActivity.this);
        TaskNotifications.channel(MainActivity.this);
        PeakReminderService.channels(MainActivity.this);
        if (notifications != null && android.os.Build.VERSION.SDK_INT >= 26) {
          android.app.NotificationChannel attention = notifications.getNotificationChannel(PendingNotifications.CHANNEL);
          android.app.NotificationChannel results = notifications.getNotificationChannel(TaskNotifications.CHANNEL);
          android.app.NotificationChannel peak = notifications.getNotificationChannel(PeakReminderService.ALERT_CHANNEL);
          o.put("peakChannelEnabled", peak != null && peak.getImportance() != android.app.NotificationManager.IMPORTANCE_NONE);
          o.put("attentionChannelEnabled", attention != null && attention.getImportance() != android.app.NotificationManager.IMPORTANCE_NONE);
          o.put("taskChannelEnabled", results != null && results.getImportance() != android.app.NotificationManager.IMPORTANCE_NONE);
        }
        return o.toString();
      } catch (Throwable t) {
        return "{\"enabled\":false,\"intervalMin\":1,\"loginExpired\":false,\"notifyTaskDone\":true}";
      }
    }

    @JavascriptInterface
    public boolean savePeakReminderConfig(String json) {
      try {
        JSONObject value = new JSONObject(json == null ? "{}" : json);
        return PeakReminderService.configure(MainActivity.this, value);
      } catch (Exception error) { return false; }
    }

    @JavascriptInterface
    public String getPeakReminderConfig() {
      try {
        synchronized (PeakReminderService.class) {
          SharedPreferences p = getSharedPreferences(PeakReminderService.PREFS, MODE_PRIVATE);
          return new JSONObject().put("enabled", p.getBoolean("enabled", false)).put("running", PeakReminderService.isRunning())
              .put("status", p.getString("status", "stopped")).put("lastSyncAt", p.getLong("last_sync_at", 0)).toString();
        }
      } catch(Exception error) { return "{}"; }
    }

    /** Cached pages can only restore a configured plugin-backed receiver. */
    @JavascriptInterface
    public boolean startPeakReminder() {
      return PeakReminderService.restoreIfEnabled(MainActivity.this, false);
    }

    @JavascriptInterface
    public boolean stopPeakReminder() {
      try {
        return PeakReminderService.configure(MainActivity.this, new JSONObject());
      } catch (Throwable ignored) {
        return false;
      }
    }
  }

}
