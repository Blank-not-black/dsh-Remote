package com.dshremote.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * Pure polling policy shared by {@link RemotePollService} and the JVM test
 * harness. Deliberately free of Android imports: cursor decisions, the
 * baseline/events/pending merge and the narrow pending filter can be verified
 * with fake JSON classes instead of a device.
 */
final class PollBatch {
  private static final int MAX_REQUEST_ID = 1000;

  private PollBatch() {}

  /** Gateway instance change, cursor regression or a truncated buffer forces a reset. */
  static boolean shouldReset(boolean reset, boolean truncated, int latestSeq, int since,
      String storedEpoch, String currentEpoch) {
    String stored = storedEpoch == null ? "" : storedEpoch;
    String current = currentEpoch == null ? "" : currentEpoch;
    return reset || truncated || latestSeq < since
        || (!stored.isEmpty() && !current.isEmpty() && !stored.equals(current));
  }

  static int effectiveSince(boolean reset, int since) {
    return reset ? 0 : since;
  }

  /** Initial/replay batches only establish state; they must not raise reminders. */
  static boolean isSeed(boolean seeded, boolean reset) {
    return !seeded || reset;
  }

  static boolean isNewEvent(int seq, int effectiveSince) {
    return seq > effectiveSince;
  }

  /**
   * One ordered batch: baseline replay first, then still-new incremental events,
   * then the gateway's narrow pending replay. {@link PendingNotifications}
   * resolves the whole batch before posting any reminder and keeps a tombstone
   * per request, so the same request may safely appear in more than one source.
   */
  static JSONArray merge(JSONArray baseline, JSONArray events, JSONArray pending, int effectiveSince) {
    JSONArray batch = new JSONArray();
    append(batch, baseline);
    if (events != null) {
      for (int i = 0; i < events.length(); i++) {
        JSONObject record = events.optJSONObject(i);
        if (record == null || !isNewEvent(record.optInt("seq", 0), effectiveSince)) continue;
        appendOne(batch, record.optJSONObject("event"));
      }
    }
    append(batch, pendingRequests(pending));
    return batch;
  }

  /**
   * Defensive filter for `/api/events.poll?pending=1`: only approval and question
   * requests that still need an answer are eligible. Resolutions, session
   * projections and malformed ids never become notification candidates, and a
   * repeated request is kept once per batch.
   */
  static JSONArray pendingRequests(JSONArray frames) {
    JSONArray out = new JSONArray();
    if (frames == null) return out;
    Set<String> seen = new HashSet<>();
    for (int i = 0; i < frames.length(); i++) {
      JSONObject frame = frames.optJSONObject(i);
      JSONObject payload = frame == null ? null : frame.optJSONObject("payload");
      if (payload == null) continue;
      String type = payload.optString("type", "");
      String tag;
      if ("approval/requested".equals(type)) tag = "a:" + requestId(payload.optString("approvalId", ""));
      else if ("question/requested".equals(type)) tag = "q:" + requestId(frame.optString("rpcId", ""));
      else continue;
      if (tag.length() <= 2 || !seen.add(tag)) continue;
      out.put(frame);
    }
    return out;
  }

  private static String requestId(String value) {
    if (value == null || value.isEmpty() || value.length() > MAX_REQUEST_ID) return "";
    return value;
  }

  private static void append(JSONArray target, JSONArray frames) {
    if (frames == null) return;
    for (int i = 0; i < frames.length(); i++) appendOne(target, frames.optJSONObject(i));
  }

  private static void appendOne(JSONArray target, JSONObject frame) {
    if (frame != null) target.put(frame);
  }

  static boolean isAssistantMessage(JSONObject full) {
    if (full == null) return false;
    JSONObject payload = full.optJSONObject("payload");
    if (payload == null) return false;
    if ("assistant/message".equals(payload.optString("type", ""))) return true;
    JSONObject event = payload.optJSONObject("event");
    return event != null && "assistant/message".equals(event.optString("type", ""));
  }

  /** The summary covers just the latest delivered poll batch. Keep no message bodies. */
  static final class Messages {
    private final java.util.Map<String, java.util.List<Integer>> sessions = new java.util.HashMap<>();
    int count;

    void add(JSONObject full) {
      if (!isAssistantMessage(full)) return;
      JSONObject payload = full.optJSONObject("payload");
      JSONObject event = payload.optJSONObject("event");
      if (event == null) event = payload;
      String sid = payload.optString("sessionId", event.optString("sessionId"));
      sessions.computeIfAbsent(sid, ignored -> new java.util.ArrayList<>()).add(event.optInt("seq", 0));
      count++;
    }

    String singleSession() {
      return sessions.size() == 1 ? sessions.keySet().iterator().next() : "";
    }

    boolean read(String sid, int throughSeq) {
      java.util.List<Integer> entries = sessions.get(sid);
      if (entries == null || throughSeq <= 0) return false;
      int old = entries.size();
      entries.removeIf(seq -> seq <= throughSeq);
      if (entries.isEmpty()) sessions.remove(sid);
      count -= old - entries.size();
      return old != entries.size();
    }
  }

  /**
   * Credentials/host switch detection. Base URLs are compared without trailing
   * slashes to match {@link PendingNotifications#identity(String, String)}.
   */
  static boolean identityChanged(String oldBase, String oldToken, String base, String token) {
    return !normalizeBase(oldBase).equals(normalizeBase(base))
        || !safe(oldToken).equals(safe(token));
  }

  static String normalizeBase(String value) {
    String text = safe(value);
    while (text.endsWith("/")) text = text.substring(0, text.length() - 1);
    return text;
  }

  private static String safe(String value) {
    return value == null ? "" : value;
  }
}
