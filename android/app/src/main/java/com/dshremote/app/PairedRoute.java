package com.dshremote.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Background services can wake before WebView. Challenge a saved route
 * before sending a credential to what could now be a different DHCP lease. */
final class PairedRoute {
  private PairedRoute() {}

  private static String sign(String token, JSONArray fields) throws Exception {
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(token.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    return LanPairCrypto.hex(mac.doFinal(fields.toString().getBytes(StandardCharsets.UTF_8)));
  }

  static boolean verify(Context context, String base, String token, SharedPreferences prefs) {
    String id = prefs.getString("pairing_id", ""), pin = prefs.getString("pairing_pin", "");
    if (!base.equals(prefs.getString("base", "")) || !token.equals(prefs.getString("token", ""))) return false;
    return check(context, base, token, id, pin, false) == 200;
  }

  static boolean pinMatches(Context context, String base, String pin, boolean allowPlainRelay) throws Exception {
    if (pin.isEmpty()) return true;
    JSONObject pair = new JSONObject(E2eeBridge.get(context).info(base));
    return pair.optBoolean("configured") && (pair.optBoolean("encrypted") || allowPlainRelay)
        && pair.optString("error").isEmpty()
        && pin.equals(pair.optString("fingerprint"));
  }

  /** Only an address proof from the paired host authorizes a saved alternate. */
  static int check(Context context, String base, String token, String id, String pin, boolean allowPlainRelay) {
    if (!id.isEmpty() && !id.matches("[a-f0-9]{32}")) return 0;
    HttpURLConnection probe = null;
    try {
      if (!pinMatches(context, base, pin, allowPlainRelay)) return 401;
      if (id.isEmpty()) return 200; // Active legacy route only. Never expand it into alternates.
      byte[] random = new byte[16]; new SecureRandom().nextBytes(random);
      String nonce = LanPairCrypto.hex(random);
      JSONArray request = new JSONArray().put("dsh-addresses-v1").put("request").put(nonce);
      probe = E2eeBridge.open(context, base + "/health?probe=addresses");
      probe.setInstanceFollowRedirects(false);
      probe.setUseCaches(false);
      probe.setConnectTimeout(3000); probe.setReadTimeout(3000);
      probe.setRequestProperty("Authorization", "DSH-Addresses " + nonce + "." + sign(token, request));
      int status = probe.getResponseCode();
      if (status == 401 || status == 403 || status == 426) return 401;
      if (status != 200) return 0;
      try (InputStream in = probe.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
        byte[] buffer = new byte[1024]; int n;
        while ((n = in.read(buffer)) != -1) {
          if (out.size() + n > 4096) return 0;
          out.write(buffer, 0, n);
        }
        JSONObject reply = new JSONObject(out.toString("UTF-8"));
        JSONArray result = reply.getJSONArray("result");
        if (result.length() != 5 || !id.equals(result.getString(0))) return 0;
        String host = new URI(base).getHost();
        if (host.matches("[0-9.]+") && !host.equals(result.getString(4))) return 0;
        JSONArray fields = new JSONArray().put("dsh-addresses-v1").put("reply").put(nonce).put(result);
        return MessageDigest.isEqual(sign(token, fields).getBytes(StandardCharsets.UTF_8),
            reply.getString("proof").getBytes(StandardCharsets.UTF_8)) ? 200 : 0;
      }
    } catch (Exception ignored) { return 0; }
    finally {
      if (probe != null) { E2eeBridge.release(probe); probe.disconnect(); }
    }
  }
}
