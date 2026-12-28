package com.dshremote.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.PixelFormat;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowMetrics;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.function.Consumer;

/** One small, non-focusable window. Touches outside the shortcut go to the underlying app. */
final class FloatingShortcutWindow {
  private final FloatingShortcutService service;
  private final SharedPreferences prefs;
  private final Consumer<String> open;
  private final Runnable stop;
  private Context context;
  private Context labels;
  private WindowManager wm;
  private WindowManager.LayoutParams params;
  private FrameLayout root;
  private boolean expanded, right;
  private float heightFraction;
  private int width, height;
  private int ink, link, divider;
  private boolean dark;

  FloatingShortcutWindow(FloatingShortcutService service, SharedPreferences prefs, Consumer<String> open, Runnable stop) {
    this.service = service;
    this.prefs = prefs;
    this.open = open;
    this.stop = stop;
  }

  void show() {
    if (root != null) return;
    try {
      int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
          : WindowManager.LayoutParams.TYPE_PHONE;
      context = service;
      if (Build.VERSION.SDK_INT >= 30) {
        Display display = service.getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
        context = service.createDisplayContext(display).createWindowContext(type, null);
      }
      wm = context.getSystemService(WindowManager.class);
      Configuration config = new Configuration(context.getResources().getConfiguration());
      config.setLocale(prefs.getBoolean("english", false) ? java.util.Locale.ENGLISH : java.util.Locale.SIMPLIFIED_CHINESE);
      labels = context.createConfigurationContext(config);
      String palette = prefs.getString("palette", "fish");
      dark = "dark".equals(palette);
      boolean fish = "fish".equals(palette);
      ink = dark ? 0xffeff3fb : fish ? 0xff17284f : 0xff172030;
      link = dark ? 0xff75b5ff : fish ? 0xff2f52ce : 0xff1765cf;
      divider = dark ? 0xff303948 : fish ? 0xffdce7f8 : 0xffdfe5ed;
      params = new WindowManager.LayoutParams(type, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
          | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH, PixelFormat.TRANSLUCENT);
      params.gravity = Gravity.TOP | Gravity.LEFT;
      params.setTitle("Remote shortcut");
      right = prefs.getBoolean("right", true);
      heightFraction = prefs.getFloat("height", 0.58f);
      root = new FrameLayout(context) {
        @Override public boolean dispatchTouchEvent(MotionEvent event) {
          if (event.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
            if (expanded) render(false);
            return false;
          }
          return super.dispatchTouchEvent(event);
        }
      };
      render(false);
      wm.addView(root, params);
    } catch (RuntimeException error) { service.fail(); }
  }

  void hide() {
    if (root == null) return;
    try { wm.removeViewImmediate(root); } catch (IllegalArgumentException ignored) {}
    root = null;
    wm = null;
    labels = null;
    context = null;
  }

  private int dp(int value) { return Math.round(value * context.getResources().getDisplayMetrics().density); }

  private void measureScreen() {
    if (Build.VERSION.SDK_INT >= 30) {
      WindowMetrics metrics = wm.getCurrentWindowMetrics();
      Insets bars = metrics.getWindowInsets().getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
      width = metrics.getBounds().width() - bars.left - bars.right;
      height = metrics.getBounds().height() - bars.top - bars.bottom;
    } else {
      android.graphics.Point size = new android.graphics.Point();
      wm.getDefaultDisplay().getSize(size);
      width = size.x; height = size.y;
    }
  }

  private Drawable surface(int color, int radius) {
    GradientDrawable shape = new GradientDrawable();
    shape.setCornerRadius(dp(radius));
    shape.setColor(color);
    return shape;
  }

  private void render(boolean menu) {
    expanded = menu;
    measureScreen();
    root.removeAllViews();
    View content = menu ? menu() : button();
    int margin = dp(6);
    root.setPadding(margin, margin, margin, margin);
    // Keep the menu close to its edge and leave the rest of the screen touchable.
    float fontScale = context.getResources().getConfiguration().fontScale;
    int menuWidth = Math.min(Math.max(1, width - 2 * margin), dp(Math.round(208 * Math.max(1f, fontScale))));
    root.addView(content, new FrameLayout.LayoutParams(menu ? menuWidth : dp(50),
        menu ? FrameLayout.LayoutParams.WRAP_CONTENT : dp(50)));
    root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.AT_MOST),
        View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST));
    params.width = root.getMeasuredWidth();
    params.height = root.getMeasuredHeight();
    snap();
  }

  private void snap() {
    move(right ? width - params.width : 0, Math.round(heightFraction * (height - params.height)));
  }

  private void move(int x, int y) {
    params.x = Math.max(0, Math.min(width - params.width, x));
    params.y = Math.max(0, Math.min(height - params.height, y));
    if (root != null && root.isAttachedToWindow()) {
      try { wm.updateViewLayout(root, params); }
      catch (RuntimeException error) { service.fail(); }
    }
  }

  // Use the installed launcher's adaptive mask and original artwork, including on themed menus.
  private Drawable appIcon() {
    return context.getApplicationInfo().loadIcon(context.getPackageManager()).mutate();
  }

  private View button() {
    ImageButton button = new ImageButton(context);
    button.setPadding(0, 0, 0, 0);
    button.setContentDescription(labels.getString(R.string.floating_hint));
    button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24000000), appIcon(), null));
    button.setElevation(dp(4));
    button.setOnClickListener(view -> render(true));
    button.setOnLongClickListener(view -> { open.accept("open"); return true; });
    button.setOnTouchListener(new View.OnTouchListener() {
      final int slop = ViewConfiguration.get(context).getScaledTouchSlop();
      float downX, downY;
      int startX, startY;
      boolean dragging;

      @Override public boolean onTouch(View view, MotionEvent event) {
        float dx = event.getRawX() - downX, dy = event.getRawY() - downY;
        switch (event.getActionMasked()) {
          case MotionEvent.ACTION_DOWN:
            downX = event.getRawX(); downY = event.getRawY();
            startX = params.x; startY = params.y;
            dragging = false;
            break;
          case MotionEvent.ACTION_MOVE:
            if (!dragging && Math.hypot(dx, dy) > slop) {
              dragging = true;
              view.cancelLongPress();
              view.setPressed(false);
            }
            if (dragging) move(startX + Math.round(dx), startY + Math.round(dy));
            break;
          case MotionEvent.ACTION_UP:
            if (!dragging) return false;
            right = params.x + params.width / 2 >= width / 2;
            heightFraction = params.y / (float) Math.max(1, height - params.height);
            prefs.edit().putBoolean("right", right).putFloat("height", heightFraction).apply();
            snap();
            return true;
          case MotionEvent.ACTION_CANCEL:
            snap();
            return false;
        }
        return dragging;
      }
    });
    return button;
  }

  private View menu() {
    LinearLayout rows = new LinearLayout(context);
    rows.setOrientation(LinearLayout.VERTICAL);
    row(rows, R.string.floating_open, appIcon(), link, () -> open.accept("open"));
    row(rows, R.string.floating_pending, R.drawable.ic_remote_approval, ink, () -> open.accept("pending"));
    row(rows, R.string.floating_new, R.drawable.ic_remote_add, ink, () -> open.accept("new"));
    row(rows, R.string.floating_close, R.drawable.ic_remote_close, dark ? 0xffffb4ab : 0xffb6312b, stop);
    ScrollView panel = new ScrollView(context);
    panel.setBackground(surface(dark ? 0xff191f29 : 0xffffffff, 16));
    panel.setClipToOutline(true);
    panel.setElevation(dp(4));
    panel.addView(rows);
    return panel;
  }

  private void row(LinearLayout parent, int title, int icon, int color, Runnable action) {
    Drawable glyph = context.getDrawable(icon).mutate();
    glyph.setTint(color);
    row(parent, title, glyph, color, action);
  }

  private void row(LinearLayout parent, int title, Drawable drawable, int color, Runnable action) {
    boolean launcher = title == R.string.floating_open;
    if (parent.getChildCount() > 0) {
      View rule = new View(context);
      rule.setBackgroundColor(divider);
      LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 1);
      size.setMarginStart(dp(16));
      parent.addView(rule, size);
    }
    TextView row = new TextView(context);
    row.setMinHeight(dp(52));
    row.setMinWidth(dp(176));
    row.setGravity(Gravity.CENTER_VERTICAL);
    row.setPaddingRelative(dp(launcher ? 12 : 16), dp(6), dp(16), dp(6));
    row.setTextSize(16);
    row.setText(labels.getString(title));
    row.setTextColor(color);
    int size = dp(launcher ? 29 : 21);
    drawable.setBounds(0, 0, size, size);
    row.setCompoundDrawablesRelative(drawable, null, null, null);
    row.setCompoundDrawablePadding(dp(launcher ? 8 : 12));
    row.setBackground(new RippleDrawable(ColorStateList.valueOf(0x30909de0), null, surface(0xffffffff, 0)));
    row.setOnClickListener(v -> { render(false); action.run(); });
    parent.addView(row, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
  }
}
