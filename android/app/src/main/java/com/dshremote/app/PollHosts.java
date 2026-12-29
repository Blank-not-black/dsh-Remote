package com.dshremote.app;

import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URI;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Immutable after parsing. A paired computer owns its routes, never its display group. */
final class PollHosts {
  final Map<String, Host> hosts = new LinkedHashMap<>();
  final String clientId;
  final String active;

  static final class Route {
    final PendingNotifications.Owner owner;
    final String pin;
    final boolean allowPlainRelay;

    Route(String base, String pin, String token, String id, String name, boolean allowPlainRelay) {
      owner = new PendingNotifications.Owner(base, token, id, name);
      this.pin = pin;
      this.allowPlainRelay = allowPlainRelay;
    }
  }

  static final class Host {
    final List<Route> routes;
    final PendingNotifications.Owner owner;
    final String prefix;

    Host(List<Route> routes) {
      this.routes = routes;
      owner = routes.get(0).owner;
      prefix = "poll:" + owner.key + ":";
    }

    boolean sameRoutes(Host other) {
      if (other == null || !owner.key.equals(other.owner.key)
          || !owner.name.equals(other.owner.name) || routes.size() != other.routes.size()) return false;
      for (int i = 0; i < routes.size(); i++) {
        Route a = routes.get(i), b = other.routes.get(i);
        if (!a.owner.base.equals(b.owner.base) || !a.pin.equals(b.pin) || a.allowPlainRelay != b.allowPlainRelay) return false;
      }
      return true;
    }

    Route find(String base) {
      for (Route route : routes) if (route.owner.base.equals(base)) return route;
      return null;
    }
  }

  private static boolean validBase(String base, boolean legacy) {
    try {
      URI uri = new URI(base);
      return ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))
          && uri.getHost() != null && uri.getUserInfo() == null
          && uri.getRawQuery() == null && uri.getRawFragment() == null
          && (legacy || uri.getRawPath().isEmpty()) && uri.getPort() != 0 && uri.getPort() <= 65535;
    } catch (Exception invalid) { return false; }
  }

  private static boolean validPin(String base, String pin) {
    return pin.isEmpty() || base.startsWith("https://") && pin.matches("[a-f0-9]{64}");
  }

  private static String displayName(String name) {
    String safe = name.replaceAll("[\\p{Cc}\\p{Cf}]", "").trim();
    return safe.substring(0, safe.offsetByCodePoints(0, Math.min(32, safe.codePointCount(0, safe.length()))));
  }

  PollHosts(String base, String token, String pairingId, String pairingPin, String clientId, JSONArray rows) {
    this.clientId = clientId;
    base = PollBatch.normalizeBase(base);
    Set<String> added = new HashSet<>();
    if (rows != null) for (int i = 0; i < rows.length(); i++) {
      JSONObject row = rows.optJSONObject(i);
      if (row == null) continue;
      String id = row.optString("pairingId"), credential = row.optString("token");
      JSONArray addresses = row.optJSONArray("routes");
      if (!id.matches("[a-f0-9]{32}") || credential.isEmpty() || addresses == null || added.contains(id)) continue;
      List<Route> routes = new ArrayList<>();
      Set<String> seen = new HashSet<>();
      String name = displayName(row.optString("name"));
      for (int k = 0; k < addresses.length(); k++) {
        JSONObject entry = addresses.optJSONObject(k);
        if (entry == null) continue;
        String url = PollBatch.normalizeBase(entry.optString("base")), pin = entry.optString("pairingPin");
        if (!validBase(url, false) || !validPin(url, pin) || !seen.add(url)) continue;
        routes.add(new Route(url, pin, credential, id, name, Boolean.TRUE.equals(entry.opt("allowPlainRelay"))));
      }
      if (routes.isEmpty()) continue;
      added.add(id);
      Host host = new Host(routes);
      hosts.put(host.owner.key, host);
    }

    // Older installs have no rows. Only the explicitly selected legacy URL may
    // be polled without a host ID. Never turn a filtered paired URL into one.
    if ((rows == null || pairingId.isEmpty())
        && (pairingId.isEmpty() || pairingId.matches("[a-f0-9]{32}"))
        && !token.isEmpty() && validBase(base, pairingId.isEmpty()) && validPin(base, pairingPin)
        && find(base, token) == null) {
      Route route = new Route(base, pairingPin, token, pairingId, "", false);
      hosts.put(route.owner.key, new Host(java.util.Collections.singletonList(route)));
    }
    PendingNotifications.Owner current = find(base, token);
    active = current == null ? "" : current.key;
  }

  PendingNotifications.Owner find(String base, String token) {
    String normalized = PollBatch.normalizeBase(base);
    PendingNotifications.Owner found = null;
    for (Host host : hosts.values()) {
      if (!host.owner.token.equals(token)) continue;
      Route candidate = host.find(normalized);
      if (candidate == null) continue;
      if (found != null) return null;
      found = candidate.owner;
    }
    return found;
  }

  /** Per-host proof lease and failure budget. Only the matching current route
   * may rotate the selector, even if an old channel returns much later. */
  static final class Selection {
    final Host host;
    private int index, failed, rejected, deniedRounds;
    private volatile int revision;
    private long verifiedUntil;
    private boolean exhausted;

    Selection(Host host) { this.host = host; }

    Route route() { return host.routes.get(index); }
    int revision() { return revision; }
    boolean needsProof(long now) { return now >= verifiedUntil; }
    boolean expired() { return deniedRounds >= 3; }
    boolean exhausted() { return exhausted; }

    void verified(long now) { verifiedUntil = now + 15000; }

    void success(Route route) {
      if (route != route()) return;
      failed = rejected = deniedRounds = 0;
      exhausted = false;
    }

    void failure(Route route, int status) {
      if (route != route()) return;
      revision++;
      verifiedUntil = 0;
      if (status == 401 || status == 403 || status == 426) rejected++;
      index = (index + 1) % host.routes.size();
      exhausted = ++failed >= host.routes.size();
      if (exhausted) {
        deniedRounds = rejected == failed ? deniedRounds + 1 : 0;
        failed = rejected = 0;
      }
    }
  }
}
