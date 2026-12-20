package com.dshremote.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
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
    if (id.isEmpty()) return true; // Legacy and explicitly configured hosts.
    if (!id.matches("[a-f0-9]{32}")) return false;
    HttpURLConnection probe = null;
    try {
      if (!pin.isEmpty()) {
        JSONObject pair = new JSONObject(E2eeBridge.get(context).info(base));
        if (!pair.optBoolean("configured") || !pair.optBoolean("encrypted") || !pair.optString("error").isEmpty()
            || !pin.equals(pair.optString("fingerprint"))) return false;
      }
      byte[] random = new byte[16]; new SecureRandom().nextBytes(random);
      String nonce = LanPairCrypto.hex(random);
      JSONArray request = new JSONArray().put("dsh-addresses-v1").put("request").put(nonce);
      probe = E2eeBridge.open(context, base + "/health?probe=addresses");
      probe.setInstanceFollowRedirects(false);
      probe.setUseCaches(false);
      probe.setConnectTimeout(3000); probe.setReadTimeout(3000);
      probe.setRequestProperty("Authorization", "DSH-Addresses " + nonce + "." + sign(token, request));
      if (probe.getResponseCode() != 200) return false;
      try (InputStream in = probe.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
        byte[] buffer = new byte[1024]; int n;
        while ((n = in.read(buffer)) != -1) {
          if (out.size() + n > 4096) return false;
          out.write(buffer, 0, n);
        }
        JSONObject reply = new JSONObject(out.toString("UTF-8"));
        JSONArray result = reply.getJSONArray("result");
        if (result.length() != 5 || !id.equals(result.getString(0))) return false;
        String host = new URL(base).getHost();
        if (host.matches("[0-9.]+") && !host.equals(result.getString(4))) return false;
        JSONArray fields = new JSONArray().put("dsh-addresses-v1").put("reply").put(nonce).put(result);
        return MessageDigest.isEqual(sign(token, fields).getBytes(StandardCharsets.UTF_8),
            reply.getString("proof").getBytes(StandardCharsets.UTF_8));
      }
    } catch (Exception ignored) { return false; }
    finally {
      if (probe != null) { E2eeBridge.release(probe); probe.disconnect(); }
    }
  }
}
