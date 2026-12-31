package com.dshremote.app;

import org.json.JSONObject;
import java.util.Iterator;

/** Removing a binding leaves a mandatory TLS pin. Only live bindings own slots. */
final class RelayPairCapacity {
  private RelayPairCapacity() {}

  static boolean accepts(JSONObject pairs, String key) {
    int occupied = 0;
    Iterator<String> keys = pairs.keys();
    while (keys.hasNext()) {
      String existing = keys.next();
      JSONObject pair = pairs.optJSONObject(existing);
      if (pair == null) return false;
      if (!existing.equals(key) && !pair.optBoolean("required", false)) occupied++;
    }
    return occupied < 8;
  }
}
