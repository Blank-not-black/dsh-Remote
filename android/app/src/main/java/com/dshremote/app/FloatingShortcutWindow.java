package com.dshremote.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.Outline;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.RippleDrawable;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewOutlineProvider;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowMetrics;
import android.view.accessibility.AccessibilityManager;
import android.view.animation.OvershootInterpolator;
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
  private boolean expanded;
  private FloatingShortcutDock dock;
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
      dock = new FloatingShortcutDock(prefs.getBoolean("right", true),
          prefs.getBoolean("tucked", false), prefs.getFloat("height", 0.58f));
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
    // Shrink the window itself: the hidden part must not intercept touches in other apps.
    boolean handle = !menu && dock.tucked;
    int buttonWidth = dp(50);
    if (handle) buttonWidth = dp(context.getSystemService(AccessibilityManager.class).isEnabled() ? 48 : 28);
    View content = menu ? menu() : button(buttonWidth);
    int margin = dp(6);
    int side = handle ? 0 : margin;
    root.setPadding(side, margin, side, margin);
    // Keep the menu close to its edge and leave the rest of the screen touchable.
    float fontScale = context.getResources().getConfiguration().fontScale;
    int menuWidth = Math.min(Math.max(1, width - 2 * margin), dp(Math.round(208 * Math.max(1f, fontScale))));
    root.addView(content, new FrameLayout.LayoutParams(menu ? menuWidth : buttonWidth,
        menu ? FrameLayout.LayoutParams.WRAP_CONTENT : dp(50)));
    root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.AT_MOST),
        View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST));
    params.width = root.getMeasuredWidth();
    params.height = root.getMeasuredHeight();
    snap();
  }

  private void snap() {
    move(dock.x(width - params.width), dock.y(height - params.height));
  }

  private void settle(FloatingShortcutDock next) {
    boolean changed = next.tucked != dock.tucked;
    dock = next;
    prefs.edit().putBoolean("right", dock.right).putBoolean("tucked", dock.tucked)
        .putFloat("height", dock.fraction).apply();
    render(false);
    if (changed && root != null && Build.VERSION.SDK_INT >= 26
        && android.animation.ValueAnimator.areAnimatorsEnabled()) {
      View child = root.getChildAt(0);
      child.setTranslationX(dp(16) * (dock.right ? 1 : -1));
      child.animate().translationX(0).setInterpolator(new OvershootInterpolator(0.5f)).setDuration(190).start();
    }
  }

  private void move(int x, int y) {
    params.x = Math.max(0, Math.min(width - params.width, x));
    params.y = Math.max(0, Math.min(height - params.height, y));
    if (root != null && root.isAttachedToWindow()) {
      try { wm.updateViewLayout(root, params); }
      catch (RuntimeException error) { service.fail(); }
    }
  }

  // Preserve the original launcher artwork, including on themed menus.
  private Drawable appIcon() {
    return context.getApplicationInfo().loadIcon(context.getPackageManager()).mutate();
  }

  private void styleHandle(ImageButton button, int handleWidth) {
    GradientDrawable tab = new GradientDrawable();
    float r = dp(20);
    tab.setCornerRadii(new float[]{r, r, 0, 0, 0, 0, r, r});
    tab.setColor(dark ? 0xff222d3e : 0xfff0f5ff);
    tab.setStroke(dp(1), divider);
    button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x30909de0), tab, null));
    button.setImageResource(R.drawable.ic_remote_edge);
    button.setImageTintList(ColorStateList.valueOf(link));
    button.setScaleX(dock.right ? 1 : -1);
    button.setContentDescription(labels.getString(R.string.floating_restore));
    // Only the handle competes with Android's back gesture. Leave the rest of the edge free.
    if (Build.VERSION.SDK_INT >= 29) button.setSystemGestureExclusionRects(
        java.util.Collections.singletonList(new Rect(0, 0, handleWidth, dp(50))));
    button.setOnClickListener(view -> settle(dock.withTuck(false)));
  }

  private View button(int buttonWidth) {
    ImageButton button = new ImageButton(context);
    button.setPadding(0, 0, 0, 0);
    if (dock.tucked) {
      styleHandle(button, buttonWidth);
    } else {
      button.setContentDescription(labels.getString(R.string.floating_hint));
      // Legacy launchers may include a transparent border around their square bitmap.
      LayerDrawable artwork = new LayerDrawable(new Drawable[]{surface(0xffffffff, 0), appIcon()});
      button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24000000), artwork, null));
      // The launcher mask may be a rounded square. Clip the artwork, ripple and shadow together.
      button.setOutlineProvider(new ViewOutlineProvider() {
        @Override public void getOutline(View view, Outline outline) {
          outline.setOval(0, 0, view.getWidth(), view.getHeight());
        }
      });
      button.setClipToOutline(true);
      button.setOnClickListener(view -> render(true));
    }
    button.setElevation(dp(4));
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
            settle(dock.drop(width - params.width, height - params.height,
                Math.round(dx), Math.round(dy), Math.max(dp(12), slop)));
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

  private void choose(String action) {
    render(false);
    open.accept(action);
  }

  private View menu() {
    LinearLayout rows = new LinearLayout(context);
    rows.setOrientation(LinearLayout.VERTICAL);
    row(rows, R.string.floating_open, appIcon(), link, () -> choose("open"));
    row(rows, R.string.floating_pending, R.drawable.ic_remote_approval, ink, () -> choose("pending"));
    row(rows, R.string.floating_new, R.drawable.ic_remote_add, ink, () -> choose("new"));
    row(rows, R.string.floating_hide, R.drawable.ic_remote_edge, ink, () -> settle(dock.withTuck(true)));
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
    row.setOnClickListener(v -> action.run());
    parent.addView(row, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
  }
}
