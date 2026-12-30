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
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.io.InputStreamReader;
import java.util.zip.GZIPInputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Map;
import java.util.HashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 前台服务：App 退后台后定时轮询网关事件。
 *
 * Doze 说明：灭屏后系统会冻结后台任务，实际轮询间隔可能被拉长。
 * 返回前台会恢复已启用的服务；启动失败与系统时限会保留可诊断状态。
 */
public class RemotePollService extends Service {

  private static final String PREFS = "dsh_remote_bg";
  private static final String KEY_ENABLED = "enabled";
  private static final String KEY_INTERVAL_MIN = "interval_min";
  private static final String KEY_LOGIN_EXPIRED = "login_expired";
  private static final String KEY_NOTIFY_TASK_DONE = "notify_task_done";
  private static final int MAX_PARALLEL_CHANNELS = 16;
  private static final int MAX_POLL_CHARS = 12 * 1024 * 1024;
  private static final java.util.concurrent.Semaphore LARGE_POLLS = new java.util.concurrent.Semaphore(2, true);

  // A broken transport should not cost a full quiet-poll interval. Bound the
  // burst, then back off to the user's interval for a persistently offline host.
  static long retryDelay(int failures, long interval) {
    if (failures <= 0 || failures > 9) return interval;
    long delay = failures == 1 ? 500L : failures == 2 ? 1000L
        : failures <= 6 ? 2000L : 2000L << (failures - 6);
    return Math.min(interval, delay);
  }

  static int waitMillis(int hosts) {
    // Both channels return to the tail of the FIFO after every response.
    // A round through all healthy listeners should take about one long poll.
    int lanes = MAX_PARALLEL_CHANNELS / 2;
    int waves = Math.max(1, (hosts + lanes - 1) / lanes);
    return Math.max(1000, 25000 / waves);
  }

  private static final String CHANNEL_ID = "dsh_remote_background";
  private static final int NOTIFICATION_ID = 1001;
  private static final int EVENT_NOTIFICATION_ID = 1002;
  private static final int INBOX_NOTIFICATION_ID = 1012;
  private static volatile boolean running = false;
  private static volatile long startingAt = 0;

  public static boolean isRunning() { return running; }

  public static synchronized boolean restoreIfEnabled(Context context, boolean refresh) {
    SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    if (!prefs.getBoolean(KEY_ENABLED, false) || prefs.getBoolean(KEY_LOGIN_EXPIRED, false)
        || PollStore.read(prefs).hosts.isEmpty()) return false;
    long now = android.os.SystemClock.elapsedRealtime();
    if (!refresh && (running || startingAt > 0 && now - startingAt < 10000)) return true;
    startingAt = now;
    prefs.edit().putString("service_state", "starting").remove("service_error").apply();
    try {
      Intent intent = new Intent(context, RemotePollService.class);
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
      else context.startService(intent);
      return true;
    } catch (RuntimeException error) {
      startingAt = 0;
      prefs.edit().putString("service_state", "start-failed").putString("service_error", error.getClass().getSimpleName()).apply();
      android.util.Log.w("DshRemotePoll", "Unable to start background receiver: " + error.getClass().getSimpleName());
      return false;
    }
  }

  private static volatile RemotePollService receiver;
  private final Map<String, Summary> summaries = new HashMap<>();
  private final Map<String, Listener> listeners = new HashMap<>();
  private HandlerThread thread;
  private Handler handler;
  private ExecutorService pollExecutor;
  private ConnectivityManager connectivityManager;
  private volatile boolean stopped = false;
  private volatile int generation = 0;

  @Override
  public void onCreate() {
    super.onCreate();
    createChannel();
    clearEventNotification();
    thread = new HandlerThread("RemotePollService");
    thread.start();
    handler = new Handler(thread.getLooper());
    pollExecutor = Executors.newFixedThreadPool(MAX_PARALLEL_CHANNELS);
    receiver = this;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      connectivityManager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
      try {
        if (connectivityManager != null) connectivityManager.registerDefaultNetworkCallback(networkCallback);
      } catch (Exception ignored) {}
    }
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    stopped = false;
    try {
      startForegroundWithNotification();
      running = true;
      startingAt = 0;
      getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("service_state", "running").remove("service_error").apply();
    } catch (RuntimeException error) {
      running = false;
      startingAt = 0;
      stopped = true;
      getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("service_state", "start-failed").putString("service_error", error.getClass().getSimpleName()).apply();
      stopSelf();
      return START_NOT_STICKY;
    }
    synchronized (PendingNotifications.class) {
      SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
      PollStore.migrate(this, prefs);
      PollHosts targets = PollStore.read(prefs);
      if (!prefs.getBoolean(KEY_ENABLED, false) || prefs.getBoolean(KEY_LOGIN_EXPIRED, false) || targets.hosts.isEmpty()) {
        stopped = true;
        running = false;
        stopSelf();
        return START_NOT_STICKY;
      }
      reconcile(targets, true, false);
    }
    return START_STICKY;
  }

  @Override
  public void onDestroy() {
    stopped = true;
    receiver = null;
    running = false;
    startingAt = 0;
    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    if ("running".equals(prefs.getString("service_state", ""))) prefs.edit().putString("service_state", "stopped").apply();
    synchronized (PendingNotifications.class) {
      for (Listener listener : listeners.values()) listener.cancel();
      listeners.clear();
      clearEventNotification();
    }
    if (pollExecutor != null) pollExecutor.shutdownNow();
    if (connectivityManager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      try { connectivityManager.unregisterNetworkCallback(networkCallback); } catch (Exception ignored) {}
    }
    if (thread != null) thread.quitSafely();
    super.onDestroy();
  }

  @Override
  public void onTimeout(int startId, int foregroundServiceType) {
    // Android 15 dataSync budget is finite. Stop cleanly instead of crashing;
    // a later visible Activity can restore the user's enabled receiver.
    stopped = true;
    running = false;
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("service_state", "system-timeout").apply();
    stopForeground(true);
    stopSelf();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  private final ConnectivityManager.NetworkCallback networkCallback = new ConnectivityManager.NetworkCallback() {
    @Override
    public void onAvailable(Network network) {
      if (handler == null) return;
      synchronized (PendingNotifications.class) {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        reconcile(PollStore.read(prefs), prefs.getBoolean(KEY_ENABLED, false), true);
      }
    }
  };

  private void createChannel() {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationChannel channel = new NotificationChannel(
        CHANNEL_ID,
        getString(R.string.bg_channel_name),
        NotificationManager.IMPORTANCE_LOW);
    channel.setDescription(getString(R.string.bg_channel_desc));
    NotificationManager nm = getSystemService(NotificationManager.class);
    if (nm != null) nm.createNotificationChannel(channel);
  }

  private void startForegroundWithNotification() {
    Notification notification = buildNotification(
        getString(R.string.bg_notification_title),
        getString(R.string.bg_notification_text),
        true, new Intent(this, MainActivity.class));
    if (Build.VERSION.SDK_INT >= 29) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
    } else {
      startForeground(NOTIFICATION_ID, notification);
    }
  }

  private Notification buildNotification(String title, String text, boolean ongoing, Intent open) {
    open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    PendingIntent pi = PendingIntent.getActivity(
        this, 0, open,
        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Notification.Builder builder = Build.VERSION.SDK_INT >= 26
        ? new Notification.Builder(this, CHANNEL_ID)
        : new Notification.Builder(this);
    builder.setSmallIcon(ongoing ? R.drawable.ic_remote_status : R.drawable.ic_remote_message)
        .setCategory(ongoing ? Notification.CATEGORY_SERVICE : Notification.CATEGORY_MESSAGE)
        .setOnlyAlertOnce(true).setShowWhen(!ongoing)
        .setContentTitle(title)
        .setContentText(text)
        .setContentIntent(pi)
        .setOngoing(ongoing);
    return builder.build();
  }

  static void configChanged(PollHosts next, boolean enabled, boolean intervalChanged) {
    RemotePollService service = receiver;
    if (service != null) service.reconcile(next, enabled, intervalChanged);
    // The bridge calls stopService after disabling. A quick re-enable must
    // request a fresh start even before onDestroy arrives for the old one.
    if (!enabled) {
      startingAt = 0;
      running = false;
    }
  }

  // The bridge, the network callback and service lifecycle may all enqueue
  // changes. Revoke membership synchronously before the next batch can post.
  private void reconcile(PollHosts next, boolean enabled, boolean restart) {
    synchronized (PendingNotifications.class) {
      if (stopped || !running) return;
      if (restart || !enabled) generation++;
      SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
      for (Listener listener : new ArrayList<>(listeners.values())) {
        PollHosts.Host replacement = next.hosts.get(listener.host.owner.key);
        if (enabled && !restart && listener.host.sameRoutes(replacement)
            && listener.clientId.equals(next.clientId)
            && listener.notice.equals(inboxNotice(prefs, replacement))) continue;
        listener.cancel();
        listeners.remove(listener.host.owner.key);
      }
      for (String identity : new ArrayList<>(summaries.keySet())) {
        if (!enabled || !next.hosts.containsKey(identity)) clearSummary(identity);
      }
      if (!enabled) return;
      for (PollHosts.Host host : next.hosts.values()) {
        if (!listeners.containsKey(host.owner.key)) {
          Listener listener = new Listener(host, next.clientId, inboxNotice(prefs, host));
          listeners.put(host.owner.key, listener);
          listener.start();
        }
      }
    }
  }

  private static String inboxNotice(SharedPreferences prefs, PollHosts.Host host) {
    return prefs.getBoolean("notify_inbox", false) ? prefs.getString(host.prefix + "inbox_notice", "") : "";
  }

  static void clearInbox(Context context, String key) {
    NotificationManager nm = context.getSystemService(NotificationManager.class);
    if (nm != null) nm.cancel("inbox:" + key, INBOX_NOTIFICATION_ID);
  }

  private static boolean validInboxSnapshot(String pending) {
    return pending != null && pending.length() <= 500
        && (pending.isEmpty() || pending.matches("[a-f0-9]{24}(,[a-f0-9]{24}){0,19}"));
  }

  // Apply only after the same membership, generation and route checks as events.
  void inboxSnapshot(SharedPreferences prefs, PendingNotifications.Owner owner, String prefix,
      String notice, String pending) {
    if (notice.isEmpty() || !prefs.getBoolean("notify_inbox", false)
        || !notice.equals(prefs.getString(prefix + "inbox_notice", "")) || !validInboxSnapshot(pending)) return;
    String previous = prefs.getString(prefix + "inbox_seen", "");
    if (previous.equals(pending)) return;
    boolean fresh = false;
    for (String id : pending.split(",")) {
      if (!id.isEmpty() && !("," + previous + ",").contains("," + id + ",")) fresh = true;
    }
    if (pending.isEmpty()) clearInbox(this, owner.key);
    else if (fresh) {
      NotificationManager nm = getSystemService(NotificationManager.class);
      if (nm == null || (Build.VERSION.SDK_INT >= 24 && !nm.areNotificationsEnabled())) return;
      Intent open = owner.target(new Intent(this, MainActivity.class))
          .setAction(PendingNotifications.ACTION_OPEN)
          .setData(android.net.Uri.parse("dshremote://inbox/" + owner.key))
          .putExtra("pending_host_only", true).putExtra("pending_inbox", true);
      try {
        nm.notify("inbox:" + owner.key, INBOX_NOTIFICATION_ID, buildNotification(
            owner.title(getString(R.string.bg_inbox_title)), getString(R.string.bg_inbox_text), false, open));
      } catch (SecurityException denied) { return; }
    }
    prefs.edit().putString(prefix + "inbox_seen", pending).apply();
  }

  private static final class Summary {
    final PollBatch.Messages messages;
    final PendingNotifications.Owner owner;
    final long stamp = TaskNotifications.nextStamp();
    Summary(PollBatch.Messages messages, PendingNotifications.Owner owner) {
      this.messages = messages;
      this.owner = owner;
    }
  }

  static void readMessages(String identity, String sid, long before, int throughSeq) {
    synchronized (PendingNotifications.class) {
      RemotePollService service = receiver;
      if (service == null || service.stopped) return;
      Summary summary = service.summaries.get(identity);
      if (summary == null || summary.stamp >= before || !summary.messages.read(sid, throughSeq)) return;
      if (summary.messages.count == 0) service.clearSummary(identity);
      else service.showSummary(summary);
    }
  }

  private void showSummary(Summary summary) {
    if (stopped) return;
    PendingNotifications.Owner owner = summary.owner;
    PollHosts.Host host = PollStore.read(getSharedPreferences(PREFS, MODE_PRIVATE)).hosts.get(owner.key);
    if (host == null) return;
    if (!host.owner.name.equals(owner.name)) {
      owner = new PendingNotifications.Owner(owner.base, owner.token, owner.pairingId, host.owner.name);
    }
    String sid = summary.messages.singleSession();
    Intent open = owner.target(new Intent(this, MainActivity.class))
        .setAction(PendingNotifications.ACTION_OPEN)
        .setData(android.net.Uri.parse("dshremote://messages/" + owner.key))
        .putExtra("pending_messages", true)
        .putExtra("pending_session", sid)
        .putExtra("pending_host_only", sid.isEmpty());
    Notification notification = buildNotification(
        owner.title(getString(R.string.bg_events_title, summary.messages.count)),
        getString(R.string.bg_events_text), false, open);
    NotificationManager nm = getSystemService(NotificationManager.class);
    if (nm == null) return;
    try {
      nm.notify(owner.key, EVENT_NOTIFICATION_ID, notification);
      summaries.put(owner.key, summary);
    } catch (SecurityException ignored) {}
  }

  private void clearSummary(String identity) {
    summaries.remove(identity);
    NotificationManager nm = getSystemService(NotificationManager.class);
    if (nm != null) nm.cancel(identity, EVENT_NOTIFICATION_ID);
  }

  private void clearEventNotification() {
    synchronized (PendingNotifications.class) {
      summaries.clear();
      NotificationManager nm = getSystemService(NotificationManager.class);
      if (nm == null) return;
      nm.cancel(EVENT_NOTIFICATION_ID); // Upgrade from the single-host receiver.
      if (Build.VERSION.SDK_INT >= 23) {
        try {
          for (android.service.notification.StatusBarNotification row : nm.getActiveNotifications()) {
            if (row.getId() == EVENT_NOTIFICATION_ID && row.getTag() != null)
              nm.cancel(row.getTag(), EVENT_NOTIFICATION_ID);
          }
        } catch (SecurityException ignored) {}
      }
    }
  }

  /** Two independently paced channels per host. Never wait for another host
   * (or for an idle 25-second host poll) to pick up the next message. */
  private final class Listener {
    final PollHosts.Host host;
    final String clientId, notice;
    final PollHosts.Selection selection;
    final int pollGeneration = generation;
    final Channel mux = new Channel("mux"), status = new Channel("host");
    volatile boolean cancelled;

    Listener(PollHosts.Host host, String clientId, String notice) {
      this.notice = notice;
      this.host = host;
      this.clientId = clientId;
      selection = new PollHosts.Selection(host);
    }

    void start() {
      handler.post(mux);
      handler.post(status);
    }

    boolean current() {
      return !stopped && !cancelled && generation == pollGeneration;
    }

    void cancel() {
      cancelled = true;
      handler.removeCallbacks(mux);
      handler.removeCallbacks(status);
      // Disconnect off the UI thread. An in-flight proof has a short deadline
      // and must pass current() again before it may send any bearer.
      handler.post(() -> {
        mux.disconnect();
        status.disconnect();
      });
    }

    private final class Channel implements Runnable {
      final String kind;
      boolean longPoll;
      int transportFailures;
      String inboxCursor;
      volatile int connectionRevision;
      volatile HttpURLConnection connection;
      Listener listener() { return Listener.this; }

      Channel(String kind) { this.kind = kind; }

      void disconnect() {
        HttpURLConnection pending = connection;
        if (pending != null) pending.disconnect();
      }

      void disconnectBefore(int revision) {
        HttpURLConnection pending = connection;
        if (pending != null && connectionRevision < revision) handler.post(pending::disconnect);
      }

      @Override public void run() {
        if (!current()) return;
        try { pollExecutor.execute(this::receive); }
        catch (java.util.concurrent.RejectedExecutionException ignored) { /* receiver stopped */ }
      }

      private void receive() {
        if (!current()) return;
        long delay = readIntervalMs();
        try {
          PollHosts.Route route;
          int revision, code = 200;
          // Share a short proof lease for mux and host, never across network
          // changes. No global lock is held during a network request.
          synchronized (selection) {
            if (!current()) return;
            route = selection.route();
            revision = selection.revision();
            if (selection.needsProof(android.os.SystemClock.elapsedRealtime())) {
              PendingNotifications.Owner owner = route.owner;
              code = PairedRoute.check(RemotePollService.this, owner.base, owner.token, owner.pairingId, route.pin, route.allowPlainRelay);
              if (code == 200) selection.verified(android.os.SystemClock.elapsedRealtime());
              else selection.failure(route, code);
            }
          }
          if (!current()) return;
          if (code == 200) code = pollKind(this, route, revision);
          boolean expired;
          synchronized (selection) {
            if (selection.revision() == revision) {
              if (code == 200) selection.success(route);
              else selection.failure(route, code);
            }
            // Wake the other channel when its old route is no longer valid.
            // Never cancel a request that already uses the replacement.
            if (selection.revision() != revision) {
              mux.disconnectBefore(selection.revision());
              status.disconnectBefore(selection.revision());
            }
            expired = selection.expired();
            if (code != 0) transportFailures = 0;
            if (expired) delay = Math.max(delay, 90000L);
            else if (code == 200 ? longPoll : !selection.exhausted()) delay = 250L;
            else if (code == 0) {
              transportFailures = Math.min(10, transportFailures + 1);
              delay = retryDelay(transportFailures, delay);
            }
          }
          synchronized (PendingNotifications.class) {
            if (!current()) return;
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            SharedPreferences.Editor edit = prefs.edit().putBoolean(host.prefix + "expired", expired);
            PollHosts hosts = PollStore.read(prefs);
            edit.putInt(host.prefix + "last_http_status", code);
            if (expired) {
              clearInbox(RemotePollService.this, host.owner.key);
              edit.remove(host.prefix + "inbox_seen");
            }
            if (expired && hosts.hosts.size() == 1) {
              edit.putBoolean(KEY_LOGIN_EXPIRED, true).putString("service_state", "auth-expired");
              stopped = true;
              running = false;
              stopSelf();
            }
            edit.apply();
          }
        } finally {
          if (current()) handler.postDelayed(this, delay);
        }
      }
    }
  }

  private int pollKind(Listener.Channel channel, PollHosts.Route route, int revision) {
    Listener listener = channel.listener();
    PendingNotifications.Owner owner = route.owner;
    String base = owner.base, token = owner.token, clientId = listener.clientId;
    String prefix = listener.host.prefix, kind = channel.kind;
    int pollGeneration = listener.pollGeneration;
    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    int since = prefs.getInt(prefix + "seq_" + kind, 0);
    HttpURLConnection conn = null;
    try {
      String epoch = prefs.getString(prefix + "epoch_" + kind, "");
      // pending=1 asks the gateway for a narrow replay of still-pending
      // approval/question requests on every incremental round. Older gateways
      // ignore the unknown parameter, so the app stays backward compatible.
      int wait;
      synchronized (PendingNotifications.class) { wait = waitMillis(listeners.size()); }
      String url = base.replaceAll("/+$", "")
          + "/api/events.poll?kind=" + kind + "&since=" + since + "&wait=" + wait + "&pending=1&epoch=" + epoch.replaceAll("[^A-Za-z0-9_-]", "");
      // Pair removal or a change of encryption mode can occur between proof
      // and poll. Resolve the request under the same lock as the pin check.
      synchronized (E2eeBridge.get(this)) {
        if (!PairedRoute.pinMatches(this, base, route.pin, route.allowPlainRelay)) return 401;
        conn = E2eeBridge.open(this, url);
      }
      channel.connectionRevision = revision;
      channel.connection = conn;
      if (!listener.current() || revision != listener.selection.revision()) return 0;
      conn.setRequestMethod("GET");
      conn.setInstanceFollowRedirects(false);
      conn.setConnectTimeout(10000);
      conn.setReadTimeout(45000);
      String notice = "mux".equals(kind) ? listener.notice : "";
      if (!notice.isEmpty()) {
        conn.setRequestProperty("X-Dsh-Remote-Inbox-Notice", notice);
        String cursor = channel.inboxCursor;
        if (cursor == null) cursor = prefs.getString(prefix + "inbox_seen", "");
        conn.setRequestProperty("X-Dsh-Remote-Inbox-Since", cursor.isEmpty() ? "-" : cursor);
      }
      conn.setRequestProperty("Accept-Encoding", "gzip");
      conn.setRequestProperty("Authorization", "Bearer " + token);
      conn.setRequestProperty("X-Dsh-Remote-Client", "app");
      if (clientId != null && !clientId.isEmpty()) {
        conn.setRequestProperty("X-Dsh-Remote-Client-Id", clientId);
      }

      int code = conn.getResponseCode();
      if (code != 200) return code;

      InputStream stream = conn.getInputStream();
      if ("gzip".equalsIgnoreCase(conn.getContentEncoding())) stream = new GZIPInputStream(stream);
      try (PollReader reader = new PollReader(stream)) {
        JSONObject obj = reader.read();
        synchronized (PendingNotifications.class) {
          // A revoked route must never commit a late batch, even after re-adding
          // a computer with the same credential during the in-flight poll.
          if (stopped || pollGeneration != generation || !prefs.getBoolean(KEY_ENABLED, false)
              || listener.cancelled || listeners.get(owner.key) != listener
              || revision != listener.selection.revision()) return 0;
          // A pure rename keeps this listener and its proof lease alive.
          // Resolve the current label under the same lock as membership.
          owner = PollStore.read(prefs).find(base, token);
          if (owner == null || !owner.key.equals(listener.host.owner.key)) return 0;
          channel.longPoll = obj.optBoolean("waitSupported", false);
          String pending = obj.optString("inboxPending", null);
          if (!notice.isEmpty() && validInboxSnapshot(pending)) {
            // Transport progress is separate from the successful-notification receipt.
            // A denied notification must not turn a long poll into a busy loop.
            channel.inboxCursor = pending;
            inboxSnapshot(prefs, owner, prefix, notice, pending);
          }
          JSONArray events = obj.optJSONArray("events");
          int latestSeq = obj.optInt("latestSeq", since);
          String currentEpoch = obj.optString("epoch", "");
          boolean reset = PollBatch.shouldReset(
              obj.optBoolean("reset", false), obj.optBoolean("truncated", false),
              latestSeq, since, epoch, currentEpoch);
          int effectiveSince = PollBatch.effectiveSince(reset, since);
          boolean seed = PollBatch.isSeed(prefs.getBoolean(prefix + "seeded_" + kind, false), reset);
          // Baseline + still-new events + the narrow pending replay share one batch,
          // so a resolution in this round is applied before any reminder is posted.
          JSONArray batch = PollBatch.merge(
              obj.optJSONArray("baseline"), events, obj.optJSONArray("pending"), effectiveSince);
          PollBatch.Messages messages = new PollBatch.Messages();
          if (events != null) {
            for (int i = 0; i < events.length(); i++) {
              JSONObject ev = events.optJSONObject(i);
              if (ev == null || !PollBatch.isNewEvent(ev.optInt("seq", 0), effectiveSince)) continue;
              JSONObject full = ev.optJSONObject("event");
              if (full == null) continue;
              TaskNotifications.handle(this, owner, full, prefs.getBoolean(KEY_NOTIFY_TASK_DONE, true), seed);
              messages.add(full);
            }
          }
          PendingNotifications.handleBatch(this, owner, batch, prefs.getBoolean("notify_pending", false));
          if (messages.count > 0 && !seed) {
            showSummary(new Summary(messages, owner));
          }

          int nextSeq = latestSeq;
          if (nextSeq >= since || reset) {
            prefs.edit()
                .putLong(prefix + "last_success_at", System.currentTimeMillis())
                .putInt(prefix + "seq_" + kind, nextSeq)
                .putString(prefix + "epoch_" + kind, currentEpoch)
                .putBoolean(prefix + "seeded_" + kind, true)
                .apply();
          }
          return 200;
        }
      }
    } catch (Exception e) {
      return 0;
    } finally {
      channel.connection = null;
      if (conn != null) { E2eeBridge.release(conn); conn.disconnect(); }
    }
  }

  private long readIntervalMs() {
    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    double minutes = prefs.getFloat(KEY_INTERVAL_MIN, 0.5f);
    if (minutes <= 0) minutes = 0.5;
    return (long) (minutes * 60_000L);
  }

  // Limit the decoded body, including gzip, before parsing it. A truncated
  // batch must never advance the cursor. Keep the permit until delivery ends.
  static final class PollReader implements java.io.Closeable {
    private final InputStreamReader reader;
    private boolean large;

    PollReader(InputStream stream) { reader = new InputStreamReader(stream, StandardCharsets.UTF_8); }

    JSONObject read() throws Exception {
      StringBuilder body = new StringBuilder();
      char[] block = new char[8192];
      int count;
      while ((count = reader.read(block)) >= 0) {
        if (body.length() + count > MAX_POLL_CHARS) throw new java.io.IOException("Poll response too large");
        if (!large && body.length() + count > 128 * 1024) {
          LARGE_POLLS.acquire();
          large = true;
        }
        body.append(block, 0, count);
      }
      return new JSONObject(body.toString());
    }

    @Override public void close() throws java.io.IOException {
      try { reader.close(); }
      finally { if (large) { large = false; LARGE_POLLS.release(); } }
    }
  }
}
