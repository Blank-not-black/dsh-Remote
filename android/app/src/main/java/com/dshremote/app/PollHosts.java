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
          || routes.size() != other.routes.size()) return false;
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

  private static String limit(String text, int size) {
    int count = text.codePointCount(0, text.length());
    return count <= size ? text : text.substring(0, text.offsetByCodePoints(0, size));
  }

  static String displayName(Object name) {
    if (!(name instanceof String)) return "";
    String safe = ((String) name).replaceAll("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]", "")
        .replaceAll("^\\p{Zs}+|\\p{Zs}+$", "");
    // JS allows 26 code points plus a duplicate suffix. Never split a surrogate pair.
    return limit(safe, 32).trim();
  }

  // A defensive last pass for older clients and names which coincide only
  // after removing control characters or truncating. Focus order is volatile.
  private void addHosts(Map<String, List<Route>> selected) {
    Set<String> used = new HashSet<>();
    for (List<Route> routes : new java.util.TreeMap<>(selected).values()) {
      String label = routes.get(0).owner.name;
      String name = !label.isEmpty() || selected.size() == 1 ? label : "#1";
      for (int n = 2; !used.add(name); n++) {
        String suffix = " (" + n + ")";
        name = label.isEmpty() ? "#" + n : limit(label, 32 - suffix.length()) + suffix;
      }
      for (int i = 0; i < routes.size(); i++) {
        Route route = routes.get(i);
        PendingNotifications.Owner owner = route.owner;
        if (!name.equals(owner.name)) {
          routes.set(i, new Route(owner.base, route.pin, owner.token, owner.pairingId, name, route.allowPlainRelay));
        }
      }
    }
    for (List<Route> routes : selected.values()) {
      Host host = new Host(routes);
      hosts.put(host.owner.key, host);
    }
  }

  PollHosts(String base, String token, String pairingId, String pairingPin, String clientId, JSONArray rows) {
    this(base, token, pairingId, pairingPin, clientId, rows, "");
  }

  PollHosts(String base, String token, String pairingId, String pairingPin, String clientId, JSONArray rows, String activeName) {
    this.clientId = clientId;
    base = PollBatch.normalizeBase(base);
    Map<String, List<Route>> selected = new LinkedHashMap<>();
    Map<String, Route> claimed = new LinkedHashMap<>();
    Set<String> blocked = new HashSet<>();
    if (rows != null) for (int i = 0; i < rows.length(); i++) {
      JSONObject row = rows.optJSONObject(i);
      if (row == null) continue;
      String id = row.optString("pairingId"), credential = row.optString("token");
      JSONArray addresses = row.optJSONArray("routes");
      if (!id.matches("[a-f0-9]{32}") || credential.isEmpty() || addresses == null) continue;
      // One selected grant per computer. Never switch to an older credential
      // just because a stale duplicate happens to precede the active one.
      if (id.equals(pairingId) && !token.isEmpty() && !credential.equals(token)) continue;
      List<Route> routes = new ArrayList<>();
      String name = displayName(row.opt("name"));
      if (name.isEmpty() && id.equals(pairingId) && credential.equals(token)) name = displayName(activeName);
      for (int k = 0; k < addresses.length(); k++) {
        JSONObject entry = addresses.optJSONObject(k);
        if (entry == null) continue;
        String url = PollBatch.normalizeBase(entry.optString("base")), pin = entry.optString("pairingPin");
        if (!validBase(url, false)) continue;
        String key = url + "\n" + credential;
        boolean plain = Boolean.TRUE.equals(entry.opt("allowPlainRelay"));
        if (!validPin(url, pin) || (url.equals(base) && credential.equals(token) && !pairingId.isEmpty() &&
            (!id.equals(pairingId) || !pairingPin.isEmpty() && !pairingPin.equals(pin)))) {
          blocked.add(key);
          continue;
        }
        Route prior = claimed.get(key);
        if (prior != null) {
          if (!prior.owner.pairingId.equals(id) || !prior.pin.equals(pin) || prior.allowPlainRelay != plain) blocked.add(key);
          continue;
        }
        Route route = new Route(url, pin, credential, id, name, plain);
        claimed.put(key, route);
        routes.add(route);
      }
      if (!routes.isEmpty()) selected.putIfAbsent(id, routes);
    }
    for (List<Route> routes : selected.values()) {
      routes.removeIf(route -> blocked.contains(route.owner.base + "\n" + route.owner.token));
    }
    selected.values().removeIf(List::isEmpty);

    // Older installs have no rows. Only the explicitly selected legacy URL may
    // be polled without a host ID. Never turn a filtered paired URL into one.
    String key = base + "\n" + token;
    if ((rows == null || pairingId.isEmpty())
        && (pairingId.isEmpty() || pairingId.matches("[a-f0-9]{32}"))
        && !token.isEmpty() && validBase(base, pairingId.isEmpty()) && validPin(base, pairingPin)
        && !claimed.containsKey(key) && !blocked.contains(key)) {
      Route route = new Route(base, pairingPin, token, pairingId, displayName(activeName), false);
      selected.put(pairingId, new ArrayList<>(java.util.Collections.singletonList(route)));
    }
    addHosts(selected);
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
