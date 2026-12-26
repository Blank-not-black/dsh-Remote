package com.dshremote.app;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Bounded, process-local facts for one host cycle. Never store raw arguments, output or paths. */
final class TaskEvidence {
  private static final Pattern SHELL = Pattern.compile("(?i)shell|bash|pwsh|powershell|exec_command|run_command|terminal");
  private static final Pattern CHECK = Pattern.compile("(?i)^(?:(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?(?:test(?::[\\w-]+)?|check)|node\\s+--test|(?:python3?\\s+-m\\s+)?(?:pytest|unittest)|(?:cargo|go|dotnet|gradle|\\./gradlew)\\s+test|(?:npx\\s+)?(?:jest|vitest))(?:\\s|$)");
  private static final Pattern COMPLEX = Pattern.compile("[;&|\\r\\n<>$\\x60]");
  private static final Pattern COUNTER = Pattern.compile("(?m)^(?:#|ℹ)[ \\t]+(pass|fail|cancelled)[ \\t]+(\\d{1,8})[ \\t]*\\r?$");
  private static final Pattern ACL = Pattern.compile("(?i)grantWrite|SetNamedSecurityInfoW|\\bACL\\b.{0,64}(?:denied|failed|失败)");
  private static final Pattern BLOCKED = Pattern.compile("(?i)SANDBOX_PREPARATION_FAILED|spawn\\s+EPERM");
  private static final int PASS = 1, EXIT = 2, UNKNOWN = 3, RESTRICTED = 4, WRITE_DENIED = 5, FAILED = 6;

  final long run;
  Notice posted;
  int seq, turn, endSeq, changesSeq;
  private int changed = -1, terminalRestriction, errorSeq, deliverySeq;
  private String delivery = "";
  private final Map<String, Call> calls = new LinkedHashMap<>();
  private boolean overflow;

  TaskEvidence(long run, int seq) { this.run = run; this.seq = seq; }

  static final class Notice {
    int title, seq;
    String body, focus = "";
    Notice(int title, String body) { this.title = title; this.body = body; }

    boolean same(Notice other) {
      return other != null && title == other.title && seq == other.seq
          && body.equals(other.body) && focus.equals(other.focus);
    }
  }

  private static String str(JSONObject obj, String key) {
    return obj != null && obj.opt(key) instanceof String ? obj.optString(key) : "";
  }

  static int number(JSONObject obj, String key, int fallback) {
    Object value = obj.opt(key);
    if (!(value instanceof Number)) return fallback;
    int n = ((Number) value).intValue();
    return n >= 0 && n == ((Number) value).doubleValue() ? n : fallback;
  }

  private static JSONObject parse(String text) {
    if (text.length() > 65536 || !text.trim().startsWith("{")) return null;
    try { return new JSONObject(text); } catch (Exception ignored) { return null; }
  }

  private static String basename(String path) {
    if (path.isEmpty() || path.length() > 4096 || path.contains("://")) return "";
    String name = path.substring(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).trim();
    if (name.equals(".") || name.equals("..") || !name.matches("[\\p{L}\\p{N} ._()+-]{1,96}")
        || name.matches("(?i).*(?:\\.env\\b|secret|password|credential|token|id_rsa|api[_-]?key|sk-[a-z0-9]{16,}|\\.(?:pem|p12|key)$).*")) return "";
    return name;
  }

  private static String id(JSONObject data) {
    String id = str(data, "callId");
    if (id.isEmpty()) id = str(data, "toolCallId");
    JSONObject message = data.optJSONObject("message");
    if (id.isEmpty()) id = str(message, "toolCallId");
    if (id.isEmpty() && message != null) id = str(message.optJSONObject("source"), "callId");
    return id.length() > 512 ? "" : id;
  }

  private static final class Call {
    final String tool;
    String file = "", key = "";
    boolean check, retry, completed;
    int status, count, seq;
    Call(JSONObject data, int seq) {
      this.seq = seq;
      String name = data.optString("name", data.optString("toolName", ""));
      tool = name.matches("[a-zA-Z][a-zA-Z0-9_.-]{0,48}") ? name : "";
      Object raw = data.opt("arguments");
      if (raw == null) raw = data.opt("args");
      if (raw == null) raw = data.opt("input");
      String text = raw instanceof String ? (String) raw : "";
      JSONObject args = raw instanceof JSONObject ? (JSONObject) raw : parse(text);
      if (args != null && !SHELL.matcher(tool).matches()) {
        for (String field : new String[]{"file_path", "filePath", "path", "filename", "file"}) {
          file = basename(str(args, field));
          if (!file.isEmpty()) break;
        }
      }
      if (!SHELL.matcher(tool).matches()) return;
      String cmd = args == null ? text : args.optString("command", args.optString("cmd", ""));
      String cwd = data.optString("workdir", data.optString("cwd", ""));
      if (args != null) cwd = args.optString("workdir", args.optString("cwd", cwd));
      cmd = cmd.trim();
      if (cmd.isEmpty() || cmd.length() > 16384 || cwd.length() > 4096) return;
      key = PendingNotifications.identity("check", cmd.length() + ":" + cmd + cwd);
      check = CHECK.matcher(cmd).find() && !COMPLEX.matcher(cmd).find();
      if (check) status = UNKNOWN;
    }
  }

  static String approvalName(JSONObject payload, TaskEvidence evidence) {
    Call direct = new Call(payload, 0);
    if (!direct.file.isEmpty() || evidence == null) return direct.file;
    Call matched = evidence.calls.get(id(payload));
    return matched != null && !direct.tool.isEmpty() && matched.tool.equals(direct.tool) ? matched.file : "";
  }

  private static String tail(String s) { return s.substring(Math.max(0, s.length() - 8192)); }

  private static String errorText(JSONObject data) {
    if (data == null) return "";
    JSONObject error = data.optJSONObject("error");
    return str(data, "code") + "\n" + tail(str(data, "message")) + "\n" + tail(str(data, "error"))
        + "\n" + str(error, "code") + "\n" + tail(str(error, "message"));
  }

  private static int restriction(String text) {
    return ACL.matcher(text).find() ? WRITE_DENIED : BLOCKED.matcher(text).find() ? RESTRICTED : 0;
  }

  private static boolean failed(JSONObject data) {
    Object error = data.opt("error");
    return data.optBoolean("isError", false) || !data.optBoolean("ok", true)
        || error instanceof JSONObject || Boolean.TRUE.equals(error) || !str(data, "error").isEmpty();
  }

  private static boolean partial(JSONObject data) {
    return data.optBoolean("truncated", false) || data.optBoolean("interrupted", false) || data.optBoolean("timedOut", false);
  }

  private static int outcome(JSONObject data, Call call) {
    Object value = data.opt("result");
    if (value == null) value = data.opt("output");
    if (value == null) value = data.opt("message");
    JSONObject result = value instanceof JSONObject ? (JSONObject) value : data;
    String log = value instanceof String ? tail((String) value) : tail(str(result, "stdout")) + "\n" + tail(str(result, "text"));
    JSONArray blocks = result.optJSONArray("content");
    if (blocks != null) {
      for (int i = Math.max(0, blocks.length() - 16); i < blocks.length(); i++)
        log = tail(log + "\n" + tail(str(blocks.optJSONObject(i), "text")));
    }
    JSONObject output = parse(log);
    if (output == null) output = result;
    else log = tail(str(output, "stdout"));
    log = (log + "\n" + tail(str(output, "stderr"))).replaceAll("\u001B\\[[0-9;]*m", "");
    // A successful read or search may quote a source file mentioning grantWrite.
    // Only error fields or recognizable diagnostics establish a restriction.
    int blocked = restriction(errorText(data) + "\n" + errorText(result) + "\n" + errorText(output));
    String diagnostics = log.replaceAll("(?m)^[ \\t]*(?:✔|✓|ok\\s+\\d+|# Subtest:).*$", "");
    if (failed(data) || failed(result) || failed(output) || BLOCKED.matcher(diagnostics).find()
        || ACL.matcher(diagnostics).find() && Pattern.compile("(?i)failed|denied|失败|拒绝").matcher(diagnostics).find())
      blocked = Math.max(blocked, restriction(diagnostics));
    if (!call.check || blocked != 0) return blocked;
    Matcher m = COUNTER.matcher(log);
    boolean zero = false, conflicting = false, counted = false;
    while (m.find()) {
      int n = Integer.parseInt(m.group(2));
      if ("pass".equals(m.group(1))) {
        conflicting |= counted && call.count != n;
        call.count = n;
        counted = true;
      }
      else if (n > 0) return FAILED;
      else if ("fail".equals(m.group(1))) zero = true;
    }
    boolean exitZero = false;
    for (JSONObject item : new JSONObject[]{data, result, output}) {
      Object code = item.opt("exitCode");
      if (code == null) code = item.opt("exit_code");
      if (failed(item) || code instanceof Number && ((Number) code).doubleValue() != 0) return FAILED;
      if (code instanceof Number) exitZero = true;
    }
    if (conflicting || partial(data) || partial(result) || partial(output)) return UNKNOWN;
    if (zero && call.count > 0) return PASS;
    return exitZero ? EXIT : UNKNOWN;
  }

  void observe(String type, JSONObject data, int at) {
    seq = Math.max(seq, at);
    if (turn == 0) turn = number(data, "turn", 0);
    if ("agent/error".equals(type) || "host/agent-error".equals(type)) {
      if (at > 0) errorSeq = at;
      JSONObject reason = data.optJSONObject("reason");
      int blocked = restriction(errorText(data) + "\n" + errorText(reason));
      if (blocked != 0) terminalRestriction = blocked;
    } else if ("turn/end".equals(type)) {
      endSeq = at;
    } else if ("workspace/changes".equals(type) && number(data, "turn", 0) > 0) {
      JSONObject summary = data.optJSONObject("summary");
      if (summary == null) summary = data;
      JSONArray files = summary.optJSONArray("files");
      int total = number(summary, "total", files == null ? -1 : files.length());
      if (total >= 0 || changesSeq != at) changed = total;
      changesSeq = at;
    } else if ("deliverables/presented".equals(type) && number(data, "turn", 0) > 0 && !id(data).isEmpty()) {
      JSONArray files = data.optJSONArray("files");
      if (files == null) return;
      for (int i = 0; i < Math.min(64, files.length()); i++) {
        String name = basename(str(files.optJSONObject(i), "path"));
        if (!name.isEmpty()) { delivery = name; deliverySeq = at; break; }
      }
    } else if ("tool/call".equals(type)) {
      String id = id(data);
      if (id.isEmpty() || calls.containsKey(id)) return;
      if (calls.size() >= 128) { overflow = true; return; }
      calls.put(id, new Call(data, at));
    } else if ("tool/result".equals(type)) {
      Call call = calls.get(id(data));
      if (call == null || call.completed) return;
      call.completed = true;
      call.status = outcome(data, call);
      call.seq = at;
    }
  }

  Notice notice(Context context, int result) {
    int title = result == TaskReminderPolicy.ERROR ? R.string.task_result_error
        : result == TaskReminderPolicy.GOAL ? R.string.task_result_goal : R.string.task_result_turn;
    int status = terminalRestriction, target = errorSeq;
    long count = 0;
    boolean retry = false;
    // Fold in call order. A missing or exit-only retry cannot erase a confirmed failure.
    Map<String, Call> latest = new LinkedHashMap<>();
    for (Map.Entry<String, Call> entry : calls.entrySet()) {
      Call call = entry.getValue();
      if (call.status == 0) continue;
      String key = call.key.isEmpty() ? entry.getKey() : call.key;
      Call previous = latest.get(key);
      if (previous != null && previous.status >= RESTRICTED && call.status < previous.status && call.status != PASS) continue;
      call.retry = previous != null && (previous.status >= RESTRICTED || previous.retry) && call.status == PASS;
      latest.put(key, call);
    }
    for (Call call : latest.values()) {
      if (call.status == PASS) { count += call.count; retry |= call.retry; }
      if (call.status > status || call.status == status && call.seq > target) {
        status = call.status; target = call.seq;
      }
    }
    if (overflow && status < UNKNOWN) status = UNKNOWN;
    ArrayList<String> parts = new ArrayList<>();
    if (status == FAILED) { title = R.string.task_result_checks_failed; parts.add(context.getString(R.string.task_result_failed)); }
    if (status == WRITE_DENIED) { title = R.string.task_result_acl; parts.add(context.getString(R.string.task_result_grant_write)); }
    if (status == RESTRICTED) { title = R.string.task_result_restricted; parts.add(context.getString(R.string.task_result_blocked)); }
    if (changed >= 0) parts.add(context.getString(R.string.task_result_changes, changed));
    if (status == PASS) parts.add(context.getString(retry ? R.string.task_result_retry : R.string.task_result_pass, count));
    if (status == UNKNOWN) parts.add(context.getString(R.string.task_result_unknown));
    if (status == EXIT) parts.add(context.getString(R.string.task_result_exit));
    if (!delivery.isEmpty()) parts.add(context.getString(R.string.task_result_delivery, delivery));
    Notice notice = new Notice(title, parts.isEmpty() ? context.getString(R.string.bg_events_text) : android.text.TextUtils.join(" · ", parts));
    if (status >= RESTRICTED) { notice.focus = "failure"; notice.seq = target; }
    else if (result == TaskReminderPolicy.ERROR) { notice.focus = "failure"; notice.seq = errorSeq; }
    else if (deliverySeq > 0) { notice.focus = "delivery"; notice.seq = deliverySeq; }
    else if (status > 0) { notice.focus = "checks"; notice.seq = endSeq > 0 ? endSeq : target; }
    return notice;
  }
}
