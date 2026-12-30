package com.dshremote.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;

/** Accessed under the same lock as foreground reminders and poll deliveries. */
final class PollStore {
  private static final String ACTIVE_NAME = "active_host_name";
  private static final String ROWS = "paired_hosts_v1";
  private static final String[] TRACKED = {
      "seq_mux", "seq_host", "epoch_mux", "epoch_host", "seeded_mux", "seeded_host",
      "last_success_at", "last_http_status", "expired", "inbox_notice", "inbox_seen"
  };
  private static PollHosts saved;

  private PollStore() {}

  static PollHosts read(SharedPreferences prefs) {
    synchronized (PendingNotifications.class) {
      if (saved != null) return saved;
      JSONArray rows = null;
      if (prefs.contains(ROWS)) {
        try { rows = new JSONArray(prefs.getString(ROWS, "[]")); }
        catch (Exception invalid) { rows = new JSONArray(); }
      }
      saved = new PollHosts(prefs.getString("base", ""), prefs.getString("token", ""),
          prefs.getString("pairing_id", ""), prefs.getString("pairing_pin", ""),
          prefs.getString("client_id", ""), rows, prefs.getString(ACTIVE_NAME, ""));
      return saved;
    }
  }

  static int expired(SharedPreferences prefs) {
    synchronized (PendingNotifications.class) {
      int count = 0;
      for (PollHosts.Host host : read(prefs).hosts.values()) {
        if (prefs.getBoolean(host.prefix + "expired", false)) count++;
      }
      return count;
    }
  }

  /** Run at most once after upgrade. Do not give another host the old cursor. */
  static void migrate(Context context, SharedPreferences prefs) {
    synchronized (PendingNotifications.class) {
      if (prefs.getBoolean("poll_by_host", false)) return;
      PollHosts old = read(prefs);
      PollHosts.Host host = old.hosts.get(old.active);
      SharedPreferences.Editor editor = prefs.edit();
      if (host != null) {
        for (String kind : new String[]{"mux", "host"}) {
          editor.putInt(host.prefix + "seq_" + kind, prefs.getInt("seq_" + kind, 0))
              .putString(host.prefix + "epoch_" + kind, prefs.getString("epoch_" + kind, ""))
              .putBoolean(host.prefix + "seeded_" + kind, prefs.getBoolean("seeded_" + kind, false));
        }
        editor.putLong(host.prefix + "last_success_at", prefs.getLong("last_success_at", 0))
            .putInt(host.prefix + "last_http_status", prefs.getInt("last_http_status", 0));
        if (!host.owner.pairingId.isEmpty()) {
          PendingNotifications.clearForIdentity(context, host.owner.base, host.owner.token);
          TaskNotifications.clearForIdentity(context, host.owner.base, host.owner.token);
        }
      }
      for (String key : TRACKED) editor.remove(key);
      editor.remove("summary_identity").putBoolean("poll_by_host", true).apply();
    }
  }

  /** Commit membership with the active config so no late poll can post as a removed host. */
  static boolean replace(Context context, SharedPreferences prefs, SharedPreferences.Editor editor,
      JSONObject input, boolean enabled) {
    synchronized (PendingNotifications.class) {
      migrate(context, prefs);
      PollHosts old = read(prefs);
      JSONArray rows = input.optJSONArray("hosts");
      String name = PollHosts.displayName(input.opt("name"));
      editor.putString(ACTIVE_NAME, name);
      PollHosts next = new PollHosts(input.optString("base"), input.optString("token"),
          input.optString("pairingId"), input.optString("pairingPin"), input.optString("clientId"), rows, name);
      // Never leave an old listener running after an empty/invalid update.
      if (next.hosts.isEmpty()) enabled = false;
      float interval = (float) input.optDouble("intervalMin", 0.5);
      if (!(interval > 0) || Float.isInfinite(interval)) interval = 0.5f;
      boolean intervalChanged = prefs.getFloat("interval_min", 0.5f) != interval;
      editor.putBoolean("enabled", enabled).putFloat("interval_min", interval);
      if (rows != null) editor.putString(ROWS, rows.toString());
      else editor.remove(ROWS);
      boolean inbox = input.optBoolean("notifyInbox", false);
      editor.putBoolean("notify_inbox", inbox);
      for (PollHosts.Host host : old.hosts.values()) {
        if (!enabled || !inbox || !next.hosts.containsKey(host.owner.key)) {
          RemotePollService.clearInbox(context, host.owner.key);
          editor.remove(host.prefix + "inbox_seen");
        }
        if (next.hosts.containsKey(host.owner.key)) continue;
        PendingNotifications.clearForIdentity(context, host.owner.scope, host.owner.token);
        TaskNotifications.clearForIdentity(context, host.owner.scope, host.owner.token);
        for (String key : TRACKED) editor.remove(host.prefix + key);
      }
      boolean enabling = enabled && !prefs.getBoolean("enabled", false);
      for (PollHosts.Host host : next.hosts.values()) {
        if (enabling || !host.sameRoutes(old.hosts.get(host.owner.key))) editor.remove(host.prefix + "expired");
      }
      PollHosts.Host current = next.hosts.get(next.active);
      if (enabling || next.hosts.size() != 1 || current == null || !current.sameRoutes(old.hosts.get(old.active))) {
        editor.putBoolean("login_expired", false);
      }
      editor.apply();
      saved = next;
      RemotePollService.configChanged(next, enabled, intervalChanged);
      return enabled;
    }
  }
}
