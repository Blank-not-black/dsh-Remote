package com.dshremote.app;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Per-process loopback adapter for the packaged WebUI and background services.
 *
 * <p>Each HTTP request still gets its own fully handshaken channel, so every request keeps
 * fresh session keys and a fresh outer/inner TLS handshake. The only optimisation is that the
 * handshake happens ahead of time: a small pool of ready channels is kept warm while the app is
 * active, and a request takes one of them instead of paying the outer TLS + upgrade + inner TLS
 * 1.3 round trips on its critical path. Pooled channels are used exactly once and then closed.</p>
 */
final class E2eeProxy implements Closeable {
  private static final AtomicLong NEXT_PROXY_ID = new AtomicLong();
  final long diagnosticId = NEXT_PROXY_ID.incrementAndGet();
  private final AtomicLong acceptedConnections = new AtomicLong();
  private final AtomicLong busyConnections = new AtomicLong();
  private static final int SLOTS = 32;
  /** Ready channels kept for the next burst. Each one consumes one relay work channel on the host. */
  private static final int READY_TARGET = 4;
  /** The host E2eeEndpoint closes connections whose HTTP headers never arrive within 15s. */
  private static final long READY_TTL_MS = 12000;
  /** Keep the full stock only while requests keep arriving; a lone background poll tops up one. */
  private static final long BURST_GAP_MS = 2000;
  private static final long BURST_HOLD_MS = 5000;
  private static final int READY_SINGLE = 1;
  /** Warm a couple of channels when the app returns to the foreground, before the first tap. */
  private static final int READY_WARM = 2;
  private static final long WARM_HOLD_MS = 8000;
  private static final long DEMAND_WINDOW_MS = 15000;
  private static final long REFILL_IDLE_MS = 200;
  private static final long REFILL_RETRY_MS = 750;
  private static final long SLOT_WAIT_MS = 250;

  private final ServerSocket listener;
  private final ExecutorService tunnels;
  private final ExecutorService readers;
  private final Semaphore slots = new Semaphore(SLOTS);
  private final Set<Closeable> sockets = Collections.synchronizedSet(new HashSet<Closeable>());
  private final Deque<Ready> ready = new ArrayDeque<>();
  private final Object readyLock = new Object();
  private final URI relay;
  private final String route, pin, prefix, deviceHeader;
  private final long expiresAt;
  private final byte[] certificate;
  private final boolean encrypted;
  private final Thread pooler;
  private volatile boolean closed;
  private volatile boolean pairingRejected;
  private volatile long retryBackoffMs = REFILL_RETRY_MS;
  private volatile long lastRequestAt;
  private volatile long activeUntil;
  private volatile long warmUntil;

  private static final class Ready {
    final E2eeTls.Transport transport;
    final long at;
    Ready(E2eeTls.Transport transport, long at) { this.transport = transport; this.at = at; }
  }

  E2eeProxy(URI relay, String route, byte[] certificate, String pin) throws Exception {
    this(relay, route, certificate, pin, true);
  }
  E2eeProxy(URI relay, String route, byte[] certificate, String pin, boolean encrypted) throws Exception {
    this(relay, route, certificate, pin, encrypted, "", Long.MAX_VALUE);
  }
  E2eeProxy(URI relay, String route, byte[] certificate, String pin, boolean encrypted, String deviceHeader, long expiresAt) throws Exception {
    if (encrypted) E2eeTls.certificate(certificate, pin);
    this.encrypted = encrypted;
    if (!deviceHeader.isEmpty() && !deviceHeader.matches("[a-f0-9]{32}\\.[A-Za-z0-9_-]{43}")) throw new IOException("INVALID_E2EE_DEVICE_PAIRING");
    this.deviceHeader = deviceHeader; this.expiresAt = expiresAt;
    this.relay = relay; this.route = route; this.certificate = certificate.clone(); this.pin = pin;
    byte[] secret = new byte[24]; new SecureRandom().nextBytes(secret);
    StringBuilder value = new StringBuilder("/e2ee-"); for (byte b : secret) value.append(String.format(java.util.Locale.ROOT, "%02x", b & 255)); prefix = value.toString();
    listener = new ServerSocket(); listener.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 64);
    tunnels = cached(SLOTS, "DSH-e2ee-tunnel");
    readers = cached(SLOTS + 8, "DSH-e2ee-reader");
    pooler = new Thread(this::poolLoop, "DSH-e2ee-pool"); pooler.setDaemon(true); pooler.start();
    Thread thread = new Thread(this::accept, "DSH-e2ee-loopback"); thread.setDaemon(true); thread.start();
  }
  private static ExecutorService cached(int max, String name) {
    return new ThreadPoolExecutor(0, max, 60L, TimeUnit.SECONDS, new SynchronousQueue<Runnable>(), task -> {
      Thread thread = new Thread(task, name); thread.setDaemon(true); return thread;
    });
  }
  String base() { return "http://127.0.0.1:" + listener.getLocalPort() + prefix; }
  long diagnosticAcceptCount() { return acceptedConnections.get(); }
  long diagnosticBusyCount() { return busyConnections.get(); }
  int diagnosticSlotLimit() { return SLOTS; }
  int diagnosticSlotsUsed() { return SLOTS - slots.availablePermits(); }
  boolean diagnosticListenerOpen() { return !closed && !listener.isClosed(); }
  boolean diagnosticPairingRejected() { return pairingRejected; }
  boolean usesEncryption() { return encrypted; }

  /** Keep a small stock of handshaken channels. Channels that idle past the host's header deadline are dropped. */
  private void poolLoop() {
    while (!closed) {
      if (pairingRejected) { sleep(REFILL_IDLE_MS); continue; }
      long now = System.currentTimeMillis();
      List<E2eeTls.Transport> stale = new ArrayList<>();
      int want;
      synchronized (readyLock) {
        for (Iterator<Ready> it = ready.iterator(); it.hasNext(); ) {
          Ready item = it.next();
          if (now - item.at > READY_TTL_MS) { it.remove(); stale.add(item.transport); }
        }
        int target = now <= activeUntil ? READY_TARGET
          : now <= warmUntil ? READY_WARM
          : lastRequestAt != 0 && now - lastRequestAt <= DEMAND_WINDOW_MS ? READY_SINGLE : 0;
        want = target - ready.size();
      }
      closeAll(stale);
      if (want <= 0) { sleep(REFILL_IDLE_MS); continue; }
      E2eeTls.Transport channel;
      try {
        channel = E2eeTls.open(relay, route, certificate, pin, encrypted);
        retryBackoffMs = REFILL_RETRY_MS;
      }
      catch (E2eeTls.RelayRejected rejected) {
        // 403 means the pairing or transport is invalid: stop refilling until the app
        // rebuilds the proxy. 503/429 stay retryable with the broker's backoff hint.
        if (rejected.status == 403) pairingRejected = true;
        else retryBackoffMs = Math.min(60000, Math.max(1000, rejected.retryAfterMs > 0 ? rejected.retryAfterMs : retryBackoffMs * 2));
        sleep(pairingRejected ? REFILL_IDLE_MS : retryBackoffMs);
        continue;
      }
      catch (Exception error) {
        retryBackoffMs = Math.min(60000, retryBackoffMs * 2);
        sleep(retryBackoffMs);
        continue;
      }
      synchronized (readyLock) {
        if (closed) { closeQuietly(channel); break; }
        ready.addLast(new Ready(channel, System.currentTimeMillis()));
      }
    }
    List<E2eeTls.Transport> left = new ArrayList<>();
    synchronized (readyLock) { for (Ready item : ready) left.add(item.transport); ready.clear(); }
    closeAll(left);
  }

  /** Take one ready channel, discarding any that aged past the TTL. Never blocks on a handshake. */
  private E2eeTls.Transport takeReady() {
    long now = System.currentTimeMillis();
    List<E2eeTls.Transport> stale = new ArrayList<>();
    E2eeTls.Transport taken = null;
    synchronized (readyLock) {
      while (!ready.isEmpty()) {
        Ready item = ready.pollFirst();
        if (now - item.at > READY_TTL_MS) stale.add(item.transport);
        else { taken = item.transport; break; }
      }
      long previous = lastRequestAt;
      lastRequestAt = now;
      if (previous != 0 && now - previous <= BURST_GAP_MS) activeUntil = now + BURST_HOLD_MS;
    }
    closeAll(stale);
    return taken;
  }

  /** Warm a couple of channels when the app comes back to the foreground, before the first tap. */
  void warm() { warmUntil = System.currentTimeMillis() + WARM_HOLD_MS; }

  private void accept() {
    while (!closed) {
      Socket socket = null;
      E2eeHttpDiagnostics.Trace trace = null;
      try {
        socket = listener.accept();
        trace = E2eeHttpDiagnostics.accepted(diagnosticId, acceptedConnections.incrementAndGet());
        if (!slots.tryAcquire(SLOT_WAIT_MS, TimeUnit.MILLISECONDS)) {
          busyConnections.incrementAndGet();
          trace.fail("local-busy", 503);
          busy(socket);
          continue;
        }
        sockets.add(socket);
        final Socket accepted = socket;
        final E2eeHttpDiagnostics.Trace observed = trace;
        try { tunnels.execute(() -> tunnel(accepted, observed)); }
        catch (RejectedExecutionException error) {
          trace.fail("worker-rejected", 0);
          slots.release(); sockets.remove(socket); closeQuietly(socket);
        }
      } catch (InterruptedException error) {
        if (trace != null) trace.fail("accept-interrupted", 0);
        closeQuietly(socket); Thread.currentThread().interrupt(); break;
      } catch (IOException error) {
        closeQuietly(socket); if (!closed) close();
      }
    }
  }
  /** Answer with a retryable HTTP error instead of resetting the connection, so App retries stay meaningful. */
  private static void busy(Socket socket) {
    try {
      socket.getOutputStream().write("HTTP/1.1 503 E2EE Busy\r\nRetry-After: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
    } catch (IOException ignored) { }
    closeQuietly(socket);
  }

  private static boolean fileTraffic(String method, String requestTarget) {
    int query = requestTarget.indexOf('?');
    String path = query < 0 ? requestTarget : requestTarget.substring(0, query);
    if ("POST".equals(method)) return "/fs/upload".equals(path);
    return ("GET".equals(method) || "HEAD".equals(method)) && "/fs/file".equals(path)
        && query >= 0 && java.util.Arrays.asList(requestTarget.substring(query + 1).split("&")).contains("download=1");
  }

  private void tunnel(Socket local, E2eeHttpDiagnostics.Trace trace) {
    E2eeTls.Transport channel = null;
    boolean forwarded = false;
    String quotaCors = "";
    String failureStage = "header-read-failed";
    try {
      local.setSoTimeout(120000); local.setTcpNoDelay(true);
      trace.advance("reading-headers");
      String header = E2eeTls.readHeader(local.getInputStream(), 32768);
      failureStage = "request-line-rejected";
      int end = header.indexOf("\r\n"); String[] first = header.substring(0, end).split(" ", -1);
      if (first.length != 3 || !first[0].matches("GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS")
          || !"HTTP/1.1".equals(first[2]) || !first[1].startsWith(prefix + "/") || first[1].indexOf('#') >= 0) throw new IOException("E2EE_LOCAL_CAPABILITY_REQUIRED");
      trace = E2eeHttpDiagnostics.classify(trace, first[0], first[1].substring(prefix.length()));
      failureStage = "connect-failed";
      if (System.currentTimeMillis() >= expiresAt) throw new IOException("E2EE_DEVICE_EXPIRED");
      failureStage = "request-headers-rejected";
      StringBuilder request = new StringBuilder(first[0] + " " + first[1].substring(prefix.length()) + " HTTP/1.1\r\n");
      for (String line : header.substring(end + 2).split("\r\n")) {
        if (line.isEmpty()) continue;
        int colon = line.indexOf(':');
        if (colon < 1 || Character.isWhitespace(line.charAt(0))) throw new IOException("INVALID_HTTP_HEADER");
        String field = line.substring(0, colon);
        if (field.equalsIgnoreCase("origin")) {
          String origin = line.substring(colon + 1).trim();
          if ("https://localhost".equals(origin) || "http://localhost".equals(origin)) {
            quotaCors = "Access-Control-Allow-Origin: " + origin + "\r\nVary: Origin\r\n";
          }
        }
        if (!field.equalsIgnoreCase("x-dsh-relay-device")) request.append(line).append("\r\n");
      }
      if (!deviceHeader.isEmpty()) request.append("X-DSH-Relay-Device: ").append(deviceHeader).append("\r\n");
      request.append("\r\n");
      failureStage = "connect-failed";
      if (trace != null) trace.advance("opening-channel");
      boolean file = fileTraffic(first[0], first[1].substring(prefix.length()));
      if (!file) channel = takeReady();
      if (channel == null) channel = E2eeTls.open(relay, route, certificate, pin, encrypted, file);
      if (closed) throw new IOException("E2EE_PROXY_CLOSED");
      sockets.add(channel); final E2eeTls.Transport connected = channel;
      // Open the authenticated inner stream before forwarding any HTTP header.
      failureStage = "forward-failed";
      if (trace != null) trace.advance("forwarding-headers");
      byte[] headers = request.toString().getBytes(StandardCharsets.ISO_8859_1); channel.write(headers, 0, headers.length); forwarded = true;
      final E2eeHttpDiagnostics.Trace observed = trace;
      if (observed != null) observed.forwarded();
      final E2eeHttpDiagnostics.Response response = observed == null ? null : new E2eeHttpDiagnostics.Response(observed, header);
      try {
        readers.execute(() -> {
          try {
            byte[] data = new byte[16384]; int n;
            while ((n = connected.read(data)) >= 0) {
              if (response != null) response.observe(data, n);
              local.getOutputStream().write(data, 0, n); local.getOutputStream().flush();
            }
          } catch (SocketTimeoutException ignored) {
            if (observed != null) observed.fail("response-timeout", 0);
          } catch (IOException ignored) { /* Connection loss is handled by the app's existing recovery. */ }
          finally {
            if (observed != null) observed.fail("closed-before-response", 0);
            try { local.close(); connected.close(); } catch (IOException ignored) {}
          }
        });
      } catch (RejectedExecutionException error) {
        closeQuietly(connected);
        throw new IOException("E2EE_READER_BUSY");
      }
      failureStage = "request-closed";
      long remaining = trace == null ? -1 : E2eeHttpDiagnostics.contentLength(header);
      byte[] data = new byte[16384]; int n;
      while ((n = local.getInputStream().read(data)) >= 0) {
        channel.write(data, 0, n);
        if (remaining > 0 && (remaining -= n) <= 0) trace.bodyForwarded();
      }
    } catch (Exception error) {
      if ("header-read-failed".equals(failureStage)) {
        if (error instanceof EOFException) failureStage = "header-eof";
        else if (error instanceof SocketTimeoutException || "E2EE_HEADER_TIMEOUT".equals(error.getMessage())) failureStage = "header-timeout";
        else if ("E2EE_HEADER_TOO_LARGE".equals(error.getMessage())) failureStage = "header-too-large";
      }
      int localStatus = 0;
      if (!forwarded) try {
        if (error instanceof E2eeTls.RelayRejected && "FILE_QUOTA_EXCEEDED".equals(error.getMessage())) {
          String body = "{\"error\":\"FILE_QUOTA_EXCEEDED\"}";
          String response = "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n"
              + quotaCors + "Content-Length: " + body.length() + "\r\nConnection: close\r\n\r\n" + body;
          local.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
          localStatus = 429;
        } else {
          local.getOutputStream().write("HTTP/1.1 503 E2EE Connection Failed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
          localStatus = 503;
        }
      } catch (IOException ignored) {}
      if (trace != null) trace.fail(failureStage, localStatus);
    } finally {
      if (trace != null) trace.fail("request-closed", 0);
      try { local.close(); } catch (IOException ignored) {}
      if (channel != null) { sockets.remove(channel); try { channel.close(); } catch (IOException ignored) {} }
      sockets.remove(local); slots.release();
    }
  }
  private static void closeQuietly(Closeable closeable) { if (closeable == null) return; try { closeable.close(); } catch (IOException ignored) { } }
  private static void closeAll(List<E2eeTls.Transport> channels) { for (E2eeTls.Transport channel : channels) closeQuietly(channel); }
  private static void sleep(long ms) { try { Thread.sleep(ms); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); } }
  @Override public void close() {
    if (!closed) E2eeHttpDiagnostics.listenerClosed(diagnosticId);
    closed = true;
    pooler.interrupt();
    try { listener.close(); } catch (IOException ignored) {}
    List<E2eeTls.Transport> pooled = new ArrayList<>();
    synchronized (readyLock) { for (Ready item : ready) pooled.add(item.transport); ready.clear(); }
    closeAll(pooled);
    synchronized (sockets) { for (Closeable socket : sockets) closeQuietly(socket); sockets.clear(); }
    tunnels.shutdownNow();
    readers.shutdownNow();
  }
}
