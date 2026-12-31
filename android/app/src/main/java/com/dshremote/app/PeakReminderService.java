package com.dshremote.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/** Android delivery only. All transition times come from dsh-cost-meter on the host. */
public class PeakReminderService extends Service {
  static final String PREFS = "dsh_remote_peak";
  private static final String FOREGROUND_CHANNEL = "dsh_remote_peak_receiver";
  static final String ALERT_CHANNEL = "dsh_remote_peak_events";
  private static final int FOREGROUND_ID = 8810;
  private static volatile boolean running = false;
  private static long startingAt = 0;
  // Guard both the configured route and in-flight refreshes with the service
  // class lock. A -> B -> A must invalidate the original request as well.
  private static long revision;
  private static PeakReminderService receiver;
  private HandlerThread thread;
  private Handler handler;
  private volatile boolean stopped;
  private volatile HttpURLConnection connection;
  private long nextFetchAt;
  private static final class Period {
    final int phase;
    final String title, body;
    Period(int phase, String title, String body) {
      this.phase = phase; this.title = title; this.body = body;
    }
  }
  private Period current;

  private static void clearAlerts(Context context) {
    NotificationManager nm = context.getSystemService(NotificationManager.class);
    if (nm == null) return;
    for (int id : new int[]{8811, 8812}) {
      try { nm.cancel(id); }
      catch (SecurityException ignored) { /* Permission can change while switching. */ }
    }
  }

  // The first bridge call selects a route. A later policy response can update
  // that selection, but can never select a different route or re-enable one.
  static synchronized boolean configure(Context context, JSONObject value) {
    SharedPreferences p = context.getSharedPreferences(PREFS, MODE_PRIVATE);
    String base = value.optString("base"), token = value.optString("token");
    String id = value.optString("pairingId"), legacyPin = value.optString("pairingPin");
    String pin = value.optString("relayFingerprint");
    if (pin.isEmpty()) pin = legacyPin;
    boolean plain = value.optBoolean("allowPlainRelay", false);
    boolean valid = !base.isEmpty() && !token.isEmpty() && (id.isEmpty() || id.matches("[a-f0-9]{32}"))
        && (pin.isEmpty() || pin.matches("[a-f0-9]{64}") && (legacyPin.isEmpty() || legacyPin.equals(pin)));
    boolean enabled = value.optBoolean("enabled", false) && valid;
    boolean changed = !enabled || !p.getBoolean("enabled", false)
        || !base.equals(p.getString("base", "")) || !token.equals(p.getString("token", ""))
        || !id.equals(p.getString("pairing_id", "")) || !pin.equals(p.getString("pairing_pin", ""))
        || plain != p.getBoolean("allow_plain_relay", false);
    JSONObject policy = value.optJSONObject("policy");
    boolean accepted = false;
    if (value.has("policy")) {
      if (changed || policy == null) return false;
      accepted = storeSchedule(context, p, policy);
    } else {
      SharedPreferences.Editor edit = p.edit().putBoolean("enabled", enabled)
          .putString("base", enabled ? base : "").putString("token", enabled ? token : "")
          .putString("pairing_id", enabled ? id : "").putString("pairing_pin", enabled ? pin : "")
          .putBoolean("allow_plain_relay", enabled && plain).putString("client_id", enabled ? value.optString("clientId") : "");
      if (changed) edit.remove("schedule").remove("last_fired_at").remove("last_sync_at").remove("status");
      edit.apply();
      if (changed) clearAlerts(context);
    }
    if (changed || policy != null) {
      revision++;
      if (receiver != null) {
        receiver.handler.removeCallbacks(receiver.check);
        if (enabled && !receiver.stopped) {
          long now = System.currentTimeMillis();
          receiver.nextFetchAt = accepted ? now + 5 * 60000 : 0;
          receiver.updateForeground(p, now);
          receiver.handler.post(receiver.check);
        }
      }
    }
    if (enabled) return restoreIfEnabled(context, false);
    if (receiver != null) receiver.stopped = true;
    running = false;
    startingAt = 0;
    context.stopService(new Intent(context, PeakReminderService.class));
    return !value.optBoolean("enabled", false);
  }

  public static boolean isRunning() { return running; }
  public static synchronized boolean restoreIfEnabled(Context context, boolean refresh) {
    SharedPreferences p = context.getSharedPreferences(PREFS, MODE_PRIVATE);
    if (!p.getBoolean("enabled", false) || p.getString("base", "").isEmpty() || p.getString("token", "").isEmpty()) return false;
    long now = android.os.SystemClock.elapsedRealtime();
    if (!refresh && (running || startingAt > 0 && now - startingAt < 10000)) return true;
    startingAt = now;
    try {
      Intent intent = new Intent(context, PeakReminderService.class);
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent); else context.startService(intent);
      return true;
    } catch (RuntimeException error) {
      startingAt = 0;
      p.edit().putString("status", "start-failed").apply();
      return false;
    }
  }

  @Override public void onCreate() {
    super.onCreate();
    channels(this);
    thread = new HandlerThread("DshPeakReminders"); thread.start(); handler = new Handler(thread.getLooper());
  }
  static void channels(Context context) {
    NotificationManager nm = context.getSystemService(NotificationManager.class);
    if (Build.VERSION.SDK_INT >= 26 && nm != null) {
      nm.createNotificationChannel(new NotificationChannel(FOREGROUND_CHANNEL, context.getString(R.string.peak_status_channel), NotificationManager.IMPORTANCE_LOW));
      nm.createNotificationChannel(new NotificationChannel(ALERT_CHANNEL, context.getString(R.string.peak_channel), NotificationManager.IMPORTANCE_HIGH));
    }
  }
  private static Notification notification(Context context, Period period, boolean ongoing) {
    String channel = ongoing ? FOREGROUND_CHANNEL : ALERT_CHANNEL;
    Intent open = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    PendingIntent pi = PendingIntent.getActivity(context, 8810, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, channel) : new Notification.Builder(context);
    int icon = period.phase == 1 ? R.drawable.ic_remote_peak : period.phase == 0 ? R.drawable.ic_remote_valley : R.drawable.ic_remote_time;
    return b.setSmallIcon(icon).setColor(period.phase == 1 ? 0xffbd5600 : period.phase == 0 ? 0xff006a9c : 0xff566476)
        .setCategory(ongoing ? Notification.CATEGORY_SERVICE : Notification.CATEGORY_REMINDER)
        .setContentTitle(period.title).setContentText(period.body).setContentIntent(pi)
        .setOngoing(ongoing).setAutoCancel(!ongoing).setOnlyAlertOnce(ongoing).setShowWhen(!ongoing).build();
  }
  static boolean test(Context context, boolean peak) {
    try {
      NotificationManager nm = context.getSystemService(NotificationManager.class);
      if (nm == null || !nm.areNotificationsEnabled()) return false;
      channels(context);
      if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(ALERT_CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
      Period period = new Period(peak ? 1 : 0, context.getString(peak ? R.string.peak_test : R.string.valley_test),
          context.getString(R.string.attention_test));
      nm.notify(peak ? "result:test:peak" : "result:test:valley", 1, notification(context, period, false));
      return true;
    } catch (RuntimeException error) { return false; }
  }
  @Override public int onStartCommand(Intent intent, int flags, int startId) {
    synchronized (PeakReminderService.class) {
      SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
      if (!p.getBoolean("enabled", false)) { stopSelf(); return START_NOT_STICKY; }
      try {
        current = foregroundContent(p, System.currentTimeMillis());
        Notification note = notification(this, current, true);
        if (Build.VERSION.SDK_INT >= 29) startForeground(FOREGROUND_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(FOREGROUND_ID, note);
        receiver = this;
        revision++;
        running = true; stopped = false; startingAt = 0; nextFetchAt = 0;
        handler.removeCallbacksAndMessages(null); handler.post(check);
        return START_STICKY;
      } catch (RuntimeException error) {
        p.edit().putString("status", "start-failed").apply();
        stopped = true; running = false; startingAt = 0; stopSelf(); return START_NOT_STICKY;
      }
    }
  }
  private boolean isCurrent(long expected) {
    return !stopped && receiver == this && expected == revision;
  }

  private final Runnable check = new Runnable() { @Override public void run() {
    SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
    long expected;
    boolean fetch;
    synchronized (PeakReminderService.class) {
      if (stopped || receiver != PeakReminderService.this) return;
      if (!p.getBoolean("enabled", false)) { stopSelf(); return; }
      expected = revision;
      long now = System.currentTimeMillis();
      fetch = now >= nextFetchAt;
      if (fetch) nextFetchAt = now + 5 * 60000;
    }
    if (fetch) refresh(p, expected);
    synchronized (PeakReminderService.class) {
      if (!isCurrent(expected)) return;
      long checkedAt = System.currentTimeMillis();
      updateForeground(p, checkedAt);
      deliver(p, checkedAt);
      handler.postDelayed(this, 30000);
    }
  }};
  private Period foregroundContent(SharedPreferences p, long now) {
    int value = -1, body = R.string.peak_wait;
    try {
      JSONObject schedule = new JSONObject(p.getString("schedule", "{}"));
      if (!schedule.optBoolean("enabled")) {
        if ("plugin-disabled".equals(p.getString("status", ""))) body = R.string.peak_disabled;
        else if ("plugin-unavailable".equals(p.getString("status", ""))) body = R.string.peak_unavailable;
        else if ("expired".equals(p.getString("status", ""))) body = R.string.peak_expired;
      } else if (schedule.optLong("validUntil", 0) < now) body = R.string.peak_expired;
      else {
        JSONObject phase = schedule.optJSONObject("phase");
        JSONArray transitions = phase == null ? null : phase.optJSONArray("transitions");
        if (phase != null && phase.opt("intoPeak") instanceof Boolean && transitions != null && transitions.length() <= 512) {
          long[] times = new long[transitions.length()]; boolean[] peaks = new boolean[transitions.length()];
          for (int i = 0; i < times.length; i++) {
            JSONObject entry = transitions.getJSONObject(i);
            if (!(entry.opt("intoPeak") instanceof Boolean)) throw new Exception("phase");
            times[i] = entry.getLong("at"); peaks[i] = entry.getBoolean("intoPeak");
          }
          value = PeakReminderPolicy.phaseAt(now, schedule.optLong("generatedAt"), schedule.optLong("validUntil"), phase.getBoolean("intoPeak"), times, peaks);
          if (value >= 0) body = "offline".equals(p.getString("status", "")) ? R.string.peak_offline : R.string.peak_source;
        } else body = R.string.peak_update;
      }
    } catch (Exception ignored) {}
    return new Period(value, getString(value == 1 ? R.string.peak_now : value == 0 ? R.string.valley_now : R.string.peak_unknown), getString(body));
  }
  private void updateForeground(SharedPreferences p, long now) {
    synchronized (PeakReminderService.class) {
      if (stopped || !p.getBoolean("enabled", false)) return;
      Period content = foregroundContent(p, now);
      if (content.title.equals(current.title) && content.body.equals(current.body)) return;
      NotificationManager nm = getSystemService(NotificationManager.class);
      if (nm != null) {
        try {
          nm.notify(FOREGROUND_ID, notification(this, content, true));
          current = content;
        } catch (RuntimeException ignored) { /* Keep checking rules if notifications are temporarily denied. */ }
      }
    }
  }
  private void refresh(SharedPreferences p, long expected) {
    String base, token, id, pin, clientId;
    boolean plain;
    synchronized (PeakReminderService.class) {
      if (!isCurrent(expected)) return;
      base = p.getString("base", "");
      token = p.getString("token", "");
      id = p.getString("pairing_id", "");
      pin = p.getString("pairing_pin", "");
      plain = p.getBoolean("allow_plain_relay", false);
      clientId = p.getString("client_id", "");
    }
    HttpURLConnection c = null;
    try {
      if (PairedRoute.check(this, base, token, id, pin, plain) != 200) throw new Exception("unverified");
      URL url = new URL(base.replaceAll("/+$", "") + "/remote/api/insights/peak-reminders");
      if (!"http".equals(url.getProtocol()) && !"https".equals(url.getProtocol())) throw new Exception("scheme");
      synchronized (PeakReminderService.class) {
        if (!isCurrent(expected)) return;
      }
      // Re-check the pin when resolving the transport, just like RemotePollService.
      synchronized (E2eeBridge.get(this)) {
        if (!PairedRoute.pinMatches(this, base, pin, plain)) throw new Exception("unverified");
        c = E2eeBridge.open(this, url.toString());
      }
      synchronized (PeakReminderService.class) {
        if (!isCurrent(expected)) return;
        connection = c;
      }
      c.setInstanceFollowRedirects(false); c.setConnectTimeout(10000); c.setReadTimeout(10000);
      c.setRequestProperty("Authorization", "Bearer " + token); c.setRequestProperty("X-Dsh-Remote-Client", "app");
      c.setRequestProperty("X-Dsh-Remote-Client-Id", clientId);
      if (c.getResponseCode() != 200) throw new Exception("http");
      byte[] bytes;
      try (InputStream in = c.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
        byte[] buffer = new byte[4096]; int n;
        while ((n = in.read(buffer)) != -1) { if (out.size() + n > 131072) throw new Exception("large"); out.write(buffer,0,n); }
        bytes = out.toByteArray();
      }
      JSONObject data = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
      synchronized (PeakReminderService.class) {
        if (!isCurrent(expected)) return;
        storeSchedule(this, p, data);
      }
    } catch (Exception error) {
      synchronized (PeakReminderService.class) {
        if (isCurrent(expected)) p.edit().putString("status", "offline").apply();
      }
    } finally { if (c != null) { E2eeBridge.release(c); c.disconnect(); } if (connection == c) connection = null; }
  }
  private static boolean storeSchedule(Context context, SharedPreferences p, JSONObject data) {
    long now = System.currentTimeMillis(), generated = data.optLong("generatedAt",0), validUntil = data.optLong("validUntil",0);
    JSONArray events = data.optJSONArray("events");
    if (!data.optBoolean("ok") || data.optInt("schema") != 1 || !"dsh-cost-meter".equals(data.optString("source")) || !data.optBoolean("available")) {
      p.edit().remove("schedule").putString("status", "plugin-unavailable").apply();
      clearAlerts(context);
      return false;
    }
    if (generated > now + 5*60000 || generated < now - 86400000 || validUntil <= now || validUntil > generated + 8*86400000L || events == null || events.length() > 64) return false;
    for (int i=0;i<events.length();i++) {
      JSONObject e=events.optJSONObject(i);
      if (e == null || e.optLong("at",0) <= 0 || e.optLong("at",0) > validUntil || !e.has("intoPeak") || e.optLong("notifyAt",0) <= 0 || e.optLong("notifyAt",0) > e.optLong("at",0) || e.optLong("at",0)-e.optLong("notifyAt",0) > 30*60000) return false;
    }
    boolean enabled = data.optBoolean("enabled");
    p.edit().putString("schedule", data.toString()).putLong("last_sync_at", now)
        .putString("status", enabled ? "ready" : "plugin-disabled").apply();
    if (!enabled) clearAlerts(context);
    return true;
  }
  private void deliver(SharedPreferences p, long now) {
    synchronized (PeakReminderService.class) {
      if (stopped || !p.getBoolean("enabled",false)) return;
      try {
        JSONObject schedule = new JSONObject(p.getString("schedule", "{}"));
        if (!schedule.optBoolean("enabled")) return;
        if (schedule.optLong("validUntil") < now) {
          p.edit().remove("schedule").putString("status", "expired").apply();
          clearAlerts(this);
          return;
        }
        JSONArray events = schedule.optJSONArray("events"); if (events == null) return;
        for (int i=0;i<events.length();i++) {
          JSONObject e=events.optJSONObject(i); if(e==null) continue;
          long at=e.optLong("at"), notifyAt=e.optLong("notifyAt");
          if (!PeakReminderPolicy.isDue(now,notifyAt,at,schedule.optLong("validUntil"),p.getLong("last_fired_at",0))) continue;
          NotificationManager nm=getSystemService(NotificationManager.class);
          if(nm==null || Build.VERSION.SDK_INT>=24 && !nm.areNotificationsEnabled()) return;
          if(Build.VERSION.SDK_INT>=26 && nm.getNotificationChannel(ALERT_CHANNEL)!=null && nm.getNotificationChannel(ALERT_CHANNEL).getImportance()==NotificationManager.IMPORTANCE_NONE) return;
          SimpleDateFormat format=new SimpleDateFormat("MM-dd HH:mm",Locale.CHINA); format.setTimeZone(TimeZone.getTimeZone("Asia/Shanghai"));
          boolean peak=e.optBoolean("intoPeak");
          int title = peak ? (now < at ? R.string.peak_soon : R.string.peak_started)
              : (now < at ? R.string.valley_soon : R.string.valley_started);
          Period period = new Period(peak ? 1 : 0, getString(title), getString(R.string.peak_at, format.format(new Date(at))));
          nm.notify(peak ? 8811 : 8812, notification(this, period, false));
          nm.cancel(peak ? 8812 : 8811);
          p.edit().putLong("last_fired_at",at).apply();
        }
      } catch(Exception ignored) {}
    }
  }
  @Override public void onTimeout(int startId, int type) {
    synchronized (PeakReminderService.class) {
      stopped = true;
      if (receiver == this) {
        running = false;
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("status", "system-timeout").apply();
      }
    }
    stopForeground(true);
    stopSelf();
  }
  @Override public void onDestroy() {
    synchronized (PeakReminderService.class) {
      stopped = true;
      if (receiver == this) {
        receiver = null;
        running = false;
        startingAt = 0;
      }
      if (handler != null) handler.removeCallbacksAndMessages(null);
    }
    HttpURLConnection pending = connection;
    if (pending != null) pending.disconnect();
    if (thread != null) thread.quitSafely();
    super.onDestroy();
  }
  @Override public IBinder onBind(Intent intent) { return null; }
}
