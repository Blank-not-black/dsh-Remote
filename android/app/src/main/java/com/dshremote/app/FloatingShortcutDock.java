package com.dshremote.app;

/** Stored relative to the usable display so rotating or resizing keeps the same edge. */
final class FloatingShortcutDock {
  final boolean right, tucked;
  final float fraction;

  FloatingShortcutDock(boolean right, boolean tucked, float fraction) {
    this.right = right;
    this.tucked = tucked;
    this.fraction = Float.isFinite(fraction) ? Math.max(0f, Math.min(1f, fraction)) : 0.58f;
  }

  int x(int travel) { return right ? Math.max(0, travel) : 0; }
  int y(int travel) { return Math.round(fraction * Math.max(0, travel)); }

  FloatingShortcutDock withTuck(boolean value) {
    return new FloatingShortcutDock(right, value, fraction);
  }

  FloatingShortcutDock drop(int travelX, int travelY, int dx, int dy, int threshold) {
    int end = x(travelX) + dx;
    boolean toRight = travelX > 0 ? end >= travelX / 2f : right;
    // Use the unclamped drag distance. At the edge the window itself can no longer move.
    int outward = toRight ? dx : -dx;
    int distance = toRight ? travelX - end : end;
    boolean hide = tucked && toRight == right
        ? outward > -threshold
        : outward >= threshold && distance <= threshold;
    float next = travelY > 0 && dy != 0 ? (y(travelY) + dy) / (float) travelY : fraction;
    return new FloatingShortcutDock(toRight, hide, next);
  }
}
