package com.dshremote.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;

/** Task outcomes have their own audible channel; the foreground-service channel stays quiet. */
final class TaskNotifications {
  static final String CHANNEL = "dsh_remote_task_results";
  private static final String PREFS = "dsh_remote_task_results";
  private static final String[] STATE_PREFIXES = {"run:", "running:", "posted:", "host:", "time:"};
  private static final String POSTED_PREFIX = "posted-notification:";
  // Order deliveries and history requests even when they occur in the same millisecond.
  private static long lastStamp;
  static synchronized long nextStamp() {
    return lastStamp = Math.max(System.currentTimeMillis(), lastStamp + 1);
  }
  private static final Map<String, TaskEvidence> evidence = new LinkedHashMap<>(32, 0.75f, true);

  static synchronized String approvalName(String host, JSONObject request) {
    String sid = request.optString("sessionId");
    TaskEvidence details = sid.isEmpty() ? null : evidence.get(host + ":" + PendingNotifications.identity(sid, ""));
    return TaskEvidence.approvalName(request, details);
  }

  // Independent host and mux polls can finish in either order. Update only the
  // same still-visible notification. Never resurrect one the user dismissed.
  private static boolean visible(Context context, String tag) {
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    if (manager == null) return false;
    try {
      for (android.service.notification.StatusBarNotification notice : manager.getActiveNotifications()) {
        if (notice.getId() == 1 && tag.equals(notice.getTag())) return true;
      }
    } catch (SecurityException ignored) {}
    return false;
  }

  static void channel(Context context) {
    if (Build.VERSION.SDK_INT >= 26) {
      NotificationManager manager = context.getSystemService(NotificationManager.class);
      if (manager != null) {
        NotificationChannel channel = new NotificationChannel(
            CHANNEL, context.getString(R.string.task_result_channel), NotificationManager.IMPORTANCE_HIGH);
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
      }
    }
  }

  static void handle(Context context, String base, String token, JSONObject frame,
      boolean enabled, boolean replay) {
    handle(context, new PendingNotifications.Owner(base, token, "", ""), frame, enabled, replay);
  }

  static synchronized void handle(Context context, PendingNotifications.Owner owner, JSONObject frame,
      boolean enabled, boolean replay) {
    JSONObject payload = frame.optJSONObject("payload");
    if (payload == null) return;
    JSONObject event = payload.optJSONObject("event");
    if (event == null) event = payload;
    JSONObject data = event.optJSONObject("data");
    if (data == null) data = event;
    String type = event.optString("type");
    if ("turn/end".equals(type)) {
      JSONObject reason = data.optJSONObject("reason");
      if (reason != null && "error".equals(reason.optString("kind"))) type = "agent/error";
    }
    String sid = payload.optString("sessionId", event.optString("sessionId", data.optString("sessionId")));
    if (sid.isEmpty() || sid.length() > 1000) return;
    Boolean active = null;
    if ("turn/start".equals(type)) active = true;
    if ("agent/status".equals(type) || "host/session-status".equals(type)) {
      Object value = data.opt("running");
      if (value instanceof Boolean) active = (Boolean) value;
      else return;
    }
    boolean detail = "tool/call".equals(type) || "tool/result".equals(type)
        || "workspace/changes".equals(type) || "deliverables/presented".equals(type);
    boolean history = replay || payload.optBoolean("replay", false);
    if (detail && history) return;
    if (!detail && active == null && !"turn/end".equals(type) && !"goal/completed".equals(type)
        && !"host/agent-error".equals(type) && !"agent/error".equals(type)) return;
    // Host identity prefixes the per-session key so a host/credential switch can
    // clear exactly the previous identity's task state and delivered results.
    String key = owner.key + ":" + PendingNotifications.identity(sid, "");
    SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    String eventId = detail ? "" : frame.optString("remoteEventId");
    String seen = !eventId.isEmpty() && eventId.length() <= 160
        ? "seen:" + PendingNotifications.identity(key, eventId) : "";
    if (!seen.isEmpty() && prefs.contains(seen)) return;
    TaskReminderPolicy policy = new TaskReminderPolicy();
    policy.run = prefs.getLong("run:" + key, 0);
    policy.running = prefs.getBoolean("running:" + key, false);
    policy.hostKnown = prefs.getBoolean("host:" + key, false);
    policy.posted = prefs.getInt("posted:" + key, 0);
    long before = policy.run;
    TaskEvidence facts = evidence.get(key);
    int at = TaskEvidence.number(event, "seq", 0);
    int turn = TaskEvidence.number(data, "turn", 0);
    boolean host = type.startsWith("host/");
    boolean start = "turn/start".equals(type);
    boolean summary = "workspace/changes".equals(type) && at > 0 && turn > 0 && facts != null
        && at == facts.changesSeq && turn == facts.turn;
    if ("workspace/changes".equals(type) && data.optBoolean("summaryUpdate", false) && !summary) return;
    if (!host && !history && facts != null) {
      boolean retryError = "agent/error".equals(type) && at == facts.seq && policy.posted < TaskReminderPolicy.ERROR;
      if (at > 0 && at <= facts.seq && !summary && !retryError) return;
      if (turn > 0 && facts.turn > 0 && (turn < facts.turn || !start && turn != facts.turn)) return;
      if (facts.endSeq > 0 && type.startsWith("tool/")) return;
    }
    int result = policy.accept(type, active, history);
    if (facts == null || (before != policy.run && facts.run != policy.run) || (start && !history)) {
      // A live mux start may precede its host start. Stage facts without creating a run.
      long runOwner = !policy.running && !host && (start || policy.run == 0) ? policy.run + 1 : policy.run;
      facts = new TaskEvidence(runOwner, facts == null ? 0 : facts.seq);
      evidence.put(key, facts);
      if (evidence.size() > 64) evidence.remove(evidence.keySet().iterator().next());
    }
    if (!history && (!host || "host/agent-error".equals(type))) facts.observe(type, data, host ? 0 : at);
    boolean retry = false, posted = false;
    String notificationTag = "result:" + key + ":" + policy.run;
    if (result == TaskReminderPolicy.NONE && !history && !host && enabled && facts.posted != null
        && facts.run == policy.run && policy.posted != TaskReminderPolicy.NONE
        && (detail || "turn/end".equals(type) || "agent/error".equals(type))) {
      TaskEvidence.Notice updated = facts.notice(context, policy.posted);
      if (!updated.same(facts.posted) && visible(context, notificationTag)
          && prefs.contains(POSTED_PREFIX + notificationTag)
          && post(context, owner, sid, key + ":" + policy.run, updated)) {
        facts.posted = updated;
        prefs.edit().putLong(POSTED_PREFIX + notificationTag, nextStamp()).apply();
      }
    }
    if (detail) return; // No log data or command fingerprints in SharedPreferences.
    if (result != TaskReminderPolicy.NONE && enabled) {
      TaskEvidence.Notice notice = facts.notice(context, result);
      if (post(context, owner, sid, key + ":" + policy.run, notice)) {
        facts.posted = notice;
        policy.delivered(result);
        posted = true;
      } else retry = true;
    } else if (!enabled && result != TaskReminderPolicy.NONE) policy.delivered(result);
    SharedPreferences.Editor edit = prefs.edit().putLong("run:" + key, policy.run)
        .putBoolean("running:" + key, policy.running).putInt("posted:" + key, policy.posted)
        .putBoolean("host:" + key, policy.hostKnown)
        .putLong("time:" + key, System.currentTimeMillis());
    // Track the exact notification tag per identity so an identity switch can
    // cancel this identity's delivered results without touching other hosts.
    if (posted) edit.putLong(POSTED_PREFIX + notificationTag, nextStamp());
    if (!seen.isEmpty() && !retry) edit.putLong(seen, System.currentTimeMillis());
    // Bound persisted session state. Never include tokens or message bodies.
    Map<String, ?> saved = new HashMap<>(prefs.getAll());
    while (saved.size() >= 1016) {
      String oldest = null; long oldestTime = Long.MAX_VALUE;
      for (Map.Entry<String, ?> entry : saved.entrySet()) {
        if ((entry.getKey().startsWith("time:") || entry.getKey().startsWith("seen:")
            || entry.getKey().startsWith(POSTED_PREFIX))
            && !entry.getKey().equals("time:" + key) && !entry.getKey().equals(seen)
            && entry.getValue() instanceof Long && (Long) entry.getValue() < oldestTime) {
          oldest = entry.getKey(); oldestTime = (Long) entry.getValue();
        }
      }
      if (oldest == null) break;
      if (oldest.startsWith("seen:") || oldest.startsWith(POSTED_PREFIX)) {
        edit.remove(oldest); saved.remove(oldest);
      } else for (String prefix : STATE_PREFIXES) {
        String remove = prefix + oldest.substring(5); edit.remove(remove); saved.remove(remove);
      }
    }
    edit.apply();
  }

  /** Clear delivered rows only. Keep lifecycle and replay receipts intact. */
  static synchronized void readSession(Context context, String identity, String sid, long before, int throughSeq) {
    if (sid == null || sid.isEmpty() || sid.length() > 1000 || before <= 0 || before > lastStamp || throughSeq <= 0) return;
    String key = identity + ":" + PendingNotifications.identity(sid, "");
    String prefix = POSTED_PREFIX + "result:" + key + ":";
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    if (manager == null) return;
    SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    SharedPreferences.Editor edit = prefs.edit();
    TaskEvidence facts = evidence.get(key);
    for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
      String row = entry.getKey();
      if (!row.startsWith(prefix) || !(entry.getValue() instanceof Long) || (Long) entry.getValue() >= before) continue;
      if (facts != null && row.equals(prefix + facts.run) && facts.seq > throughSeq) continue;
      manager.cancel(row.substring(POSTED_PREFIX.length()), 1);
      edit.remove(row);
    }
    edit.apply();
  }

  /**
   * Identity removed: cancel the previous identity's delivered task
   * notifications and drop its per-session run state. Deduplication receipts
   * (`seen:` event hashes) are intentionally retained; they only suppress a
   * replay of the same old-identity event.
   */
  static synchronized void clearForIdentity(Context context, String base, String token) {
    if ((base == null || base.isEmpty()) && (token == null || token.isEmpty())) return;
    String hostKeyPrefix = PendingNotifications.identity(base, token) + ":";
    evidence.keySet().removeIf(key -> key.startsWith(hostKeyPrefix));
    String postedPrefix = POSTED_PREFIX + "result:" + hostKeyPrefix;
    SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    SharedPreferences.Editor edit = prefs.edit();
    for (String key : new ArrayList<>(prefs.getAll().keySet())) {
      if (key.startsWith(postedPrefix)) {
        if (manager != null) manager.cancel(key.substring(POSTED_PREFIX.length()), 1);
        edit.remove(key);
        continue;
      }
      for (String prefix : STATE_PREFIXES) {
        if (key.startsWith(prefix + hostKeyPrefix)) { edit.remove(key); break; }
      }
    }
    edit.apply();
  }

  private static boolean post(Context context, PendingNotifications.Owner owner, String sid, String tag, TaskEvidence.Notice notice) {
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    if (manager == null || Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) return false;
    channel(context);
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
    Intent open = owner.target(new Intent(context, MainActivity.class))
        .setData(android.net.Uri.parse("dshremote://result/" + tag))
        .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
        .putExtra("pending_session", sid).putExtra("pending_task", true);
    if (!sid.isEmpty()) open.setAction(PendingNotifications.ACTION_OPEN);
    if (notice.seq > 0) open.putExtra("pending_focus", notice.focus).putExtra("pending_seq", notice.seq);
    PendingIntent target = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, CHANNEL) : new Notification.Builder(context);
    boolean failed = notice.title == R.string.task_result_error || notice.title == R.string.task_result_checks_failed
        || notice.title == R.string.task_result_acl || notice.title == R.string.task_result_restricted;
    Notification notification = builder.setSmallIcon(failed ? R.drawable.ic_remote_failure : R.drawable.ic_remote_done)
        .setCategory(failed ? Notification.CATEGORY_ERROR : Notification.CATEGORY_STATUS)
        .setColor(failed ? 0xffc23332 : 0xff087964)
        .setContentTitle(owner.title(context.getString(notice.title))).setContentText(notice.body)
        .setStyle(new Notification.BigTextStyle().bigText(notice.body)).setContentIntent(target)
        .setAutoCancel(true).setOnlyAlertOnce(true).setPriority(Notification.PRIORITY_HIGH).build();
    try { manager.notify("result:" + tag, 1, notification); return true; }
    catch (SecurityException ignored) { return false; }
  }

  static boolean test(Context context, String base, String token, String kind) {
    if ("approval".equals(kind) || "question".equals(kind)) {
      return PendingNotifications.test(context, kind);
    }
    if (!"error".equals(kind) && !"turn".equals(kind) && !"goal".equals(kind)) return false;
    int title = "error".equals(kind) ? R.string.task_result_error
        : "goal".equals(kind) ? R.string.task_result_goal : R.string.task_result_turn;
    return post(context, new PendingNotifications.Owner(base, token, "", ""), "", "test:" + kind, new TaskEvidence.Notice(title, context.getString(R.string.task_result_test)));
  }
}
