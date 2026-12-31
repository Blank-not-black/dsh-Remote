package com.dshremote.app;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.Settings;
import android.widget.Toast;

import java.util.concurrent.atomic.AtomicReference;

/** User-controlled shortcut only. No host configuration, polling or session data. */
public final class FloatingShortcutService extends Service {
  private static final String CHANNEL = "dsh_remote_floating";
  private static final String STOP = "com.dshremote.app.STOP_SHORTCUT";
  private static final int ID = 8830;
  // Only this process can enqueue an action, never extras of the exported Activity.
  private static final AtomicReference<String> shortcut = new AtomicReference<>();
  private static FloatingShortcutService live;
  private static boolean remoteVisible;
  private FloatingShortcutWindow window;

  private static SharedPreferences prefs(Context context) {
    return context.getSharedPreferences(CHANNEL, MODE_PRIVATE);
  }

  static boolean enabled(Context context) {
    return prefs(context).getBoolean("enabled", false);
  }

  static void appearance(Context context, String palette, boolean english) {
    if (!"light".equals(palette) && !"dark".equals(palette) && !"fish".equals(palette)) return;
    prefs(context).edit().putString("palette", palette).putBoolean("english", english).apply();
  }

  static String takeShortcut() { return shortcut.getAndSet(null); }

  // All lifecycle and window changes run on the main thread.
  static void visible(boolean visible) {
    remoteVisible = visible;
    if (live != null) live.refresh();
  }

  static void setEnabled(Context context, boolean enabled) {
    if (enabled && !Settings.canDrawOverlays(context)) {
      enabled = false;
      Toast.makeText(context, R.string.floating_denied, Toast.LENGTH_SHORT).show();
    }
    prefs(context).edit().putBoolean("enabled", enabled).apply();
    Intent service = new Intent(context, FloatingShortcutService.class);
    if (!enabled) {
      shortcut.set(null);
      context.stopService(service);
    } else if (live == null) {
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(service);
        else context.startService(service);
      } catch (RuntimeException error) {
        prefs(context).edit().putBoolean("enabled", false).apply();
        Toast.makeText(context, R.string.floating_failed, Toast.LENGTH_SHORT).show();
      }
    }
  }

  private final BroadcastReceiver screen = new BroadcastReceiver() {
    @Override public void onReceive(Context context, Intent intent) {
      if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) window.hide();
      else refresh();
    }
  };

  @Override public void onCreate() {
    super.onCreate();
    window = new FloatingShortcutWindow(this, prefs(this), this::open, () -> setEnabled(this, false));
    IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
    filter.addAction(Intent.ACTION_USER_PRESENT);
    filter.addAction(Intent.ACTION_SCREEN_ON);
    if (Build.VERSION.SDK_INT >= 33) registerReceiver(screen, filter, RECEIVER_NOT_EXPORTED);
    else registerReceiver(screen, filter);
  }

  @Override public int onStartCommand(Intent intent, int flags, int startId) {
    if (intent != null && STOP.equals(intent.getAction())) {
      setEnabled(this, false);
      return START_NOT_STICKY;
    }
    if (!enabled(this) || !Settings.canDrawOverlays(this)) {
      setEnabled(this, false);
      return START_NOT_STICKY;
    }
    try {
      Notification note = notification();
      if (Build.VERSION.SDK_INT >= 34) startForeground(ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
      else startForeground(ID, note);
      live = this;
      refresh();
      return START_STICKY;
    } catch (RuntimeException error) {
      fail();
      return START_NOT_STICKY;
    }
  }

  private Notification notification() {
    if (Build.VERSION.SDK_INT >= 26) {
      NotificationChannel channel = new NotificationChannel(CHANNEL, getString(R.string.floating_channel), NotificationManager.IMPORTANCE_LOW);
      channel.setShowBadge(false);
      getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }
    int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
    PendingIntent open = PendingIntent.getActivity(this, ID, new Intent(this, MainActivity.class), flags);
    PendingIntent close = PendingIntent.getService(this, ID, new Intent(this, FloatingShortcutService.class).setAction(STOP), flags);
    Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
    return builder.setSmallIcon(R.drawable.ic_remote_status).setCategory(Notification.CATEGORY_SERVICE)
        .setContentTitle(getString(R.string.floating_channel)).setContentText(getString(R.string.floating_hint))
        .setContentIntent(open).setOnlyAlertOnce(true).setOngoing(true).setShowWhen(false).setPriority(Notification.PRIORITY_LOW)
        .addAction(new Notification.Action.Builder(null, getString(R.string.floating_close), close).build()).build();
  }

  private boolean canShow() {
    return !remoteVisible && getSystemService(PowerManager.class).isInteractive()
        && !getSystemService(KeyguardManager.class).isKeyguardLocked();
  }

  private void refresh() {
    if (!enabled(this) || !Settings.canDrawOverlays(this)) {
      setEnabled(this, false);
      return;
    }
    if (canShow()) window.show();
    else window.hide();
  }

  private void open(String action) {
    if (!canShow()) { window.hide(); return; }
    shortcut.set(action);
    try {
      startActivity(new Intent(this, MainActivity.class)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP));
    } catch (RuntimeException error) {
      shortcut.set(null);
      Toast.makeText(this, R.string.floating_failed, Toast.LENGTH_SHORT).show();
    }
  }

  void fail() {
    setEnabled(this, false);
    Toast.makeText(this, R.string.floating_failed, Toast.LENGTH_SHORT).show();
  }

  @Override public void onConfigurationChanged(Configuration config) {
    super.onConfigurationChanged(config);
    window.hide();
    refresh();
  }

  @Override public void onDestroy() {
    if (live == this) live = null;
    unregisterReceiver(screen);
    window.hide();
    stopForeground(STOP_FOREGROUND_REMOVE);
    super.onDestroy();
  }

  @Override public IBinder onBind(Intent intent) { return null; }
}
