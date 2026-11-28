package app.vercel.palatto.twa;

import android.app.Activity;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.animation.ObjectAnimator;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class KitchenAlertActivity extends Activity {
    public static final String EXTRA_TITLE = "kitchen_title";
    public static final String EXTRA_BODY = "kitchen_body";
    public static final String EXTRA_OPEN_INTENT = "kitchen_open_intent";
    public static final String EXTRA_PLATFORM_TAG = "kitchen_platform_tag";
    public static final String EXTRA_PLATFORM_ID = "kitchen_platform_id";

    private static final int BACKGROUND = Color.rgb(25, 22, 19);
    private static final int SURFACE = Color.rgb(39, 34, 29);
    private static final int ORANGE = Color.rgb(247, 151, 53);
    private static final int TEXT = Color.rgb(250, 246, 239);
    private static final int MUTED = Color.rgb(196, 185, 171);
    private static final long ALERT_TIMEOUT_MS = 5 * 60 * 1000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private MediaPlayer player;
    private Vibrator vibrator;
    private PendingIntent openIntent;
    private String platformTag;
    private int platformId;
    private boolean dismissed;

    private final Runnable timeout = this::finishAlert;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configureWindow();
        openIntent = getOpenIntent(getIntent());
        platformTag = getIntent().getStringExtra(EXTRA_PLATFORM_TAG);
        platformId = getIntent().getIntExtra(EXTRA_PLATFORM_ID, 0);
        render();
        startAlarm();
        handler.postDelayed(timeout, ALERT_TIMEOUT_MS);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        stopAlarm();
        openIntent = getOpenIntent(intent);
        platformTag = intent.getStringExtra(EXTRA_PLATFORM_TAG);
        platformId = intent.getIntExtra(EXTRA_PLATFORM_ID, 0);
        render();
        startAlarm();
        handler.removeCallbacks(timeout);
        handler.postDelayed(timeout, ALERT_TIMEOUT_MS);
    }

    private void configureWindow() {
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);
        window.setStatusBarColor(BACKGROUND);
        window.setNavigationBarColor(BACKGROUND);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
    }

    private void render() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(dp(28), dp(32), dp(28), dp(28));
        root.setBackgroundColor(BACKGROUND);

        TextView brand = text("PALATTO  ·  COCINA", 14, ORANGE, true);
        brand.setLetterSpacing(0.12f);
        add(root, brand, 0, 0, dp(28));

        TextView pulse = text("!", 38, ORANGE, true);
        pulse.setGravity(Gravity.CENTER);
        GradientDrawable badge = new GradientDrawable();
        badge.setShape(GradientDrawable.OVAL);
        badge.setColor(SURFACE);
        badge.setStroke(dp(2), ORANGE);
        pulse.setBackground(badge);
        LinearLayout.LayoutParams badgeParams = new LinearLayout.LayoutParams(dp(88), dp(88));
        badgeParams.gravity = Gravity.CENTER;
        root.addView(pulse, badgeParams);
        ObjectAnimator pulseAnimation = ObjectAnimator.ofFloat(pulse, View.SCALE_X, 1f, 1.08f, 1f);
        pulseAnimation.setDuration(1100);
        pulseAnimation.setRepeatCount(ObjectAnimator.INFINITE);
        pulseAnimation.setInterpolator(new AccelerateDecelerateInterpolator());
        pulseAnimation.start();
        ObjectAnimator pulseY = ObjectAnimator.ofFloat(pulse, View.SCALE_Y, 1f, 1.08f, 1f);
        pulseY.setDuration(1100);
        pulseY.setRepeatCount(ObjectAnimator.INFINITE);
        pulseY.setInterpolator(new AccelerateDecelerateInterpolator());
        pulseY.start();

        TextView heading = text("Solicitud para cocina", 30, TEXT, true);
        heading.setGravity(Gravity.CENTER);
        add(root, heading, 0, dp(24), dp(10));

        TextView instruction = text("Indica el tiempo de preparación", 16, MUTED, false);
        instruction.setGravity(Gravity.CENTER);
        add(root, instruction, 0, 0, dp(24));

        TextView details = text(getIntent().getStringExtra(EXTRA_BODY), 20, TEXT, true);
        details.setMaxLines(4);
        details.setEllipsize(android.text.TextUtils.TruncateAt.END);
        details.setGravity(Gravity.CENTER);
        details.setPadding(dp(20), dp(20), dp(20), dp(20));
        details.setBackground(rounded(SURFACE, dp(18), 0, Color.TRANSPARENT));
        add(root, details, 0, 0, dp(30));

        Button answer = new Button(this);
        answer.setText("Atender solicitud");
        answer.setTextSize(17);
        answer.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        answer.setTextColor(BACKGROUND);
        answer.setAllCaps(false);
        answer.setMinHeight(dp(58));
        answer.setBackground(rounded(ORANGE, dp(18), 0, Color.TRANSPARENT));
        answer.setOnClickListener(view -> openPalatto());
        add(root, answer, 0, 0, dp(10));

        Button silence = new Button(this);
        silence.setText("Silenciar");
        silence.setTextSize(16);
        silence.setTextColor(TEXT);
        silence.setAllCaps(false);
        silence.setMinHeight(dp(52));
        silence.setBackground(rounded(BACKGROUND, dp(18), dp(1), MUTED));
        silence.setOnClickListener(view -> finishAlert());
        add(root, silence, 0, 0, 0);

        setContentView(root);
    }

    private void startAlarm() {
        try {
            player = MediaPlayer.create(this, R.raw.kitchen_request);
            if (player != null) {
                player.setLooping(true);
                player.start();
            }
        } catch (RuntimeException ignored) {
            stopAlarm();
        }
        try {
            vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = { 0, 500, 250, 500, 250, 900 };
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vibrator.vibrate(pattern, 0);
                }
            }
        } catch (RuntimeException ignored) { }
    }

    private void openPalatto() {
        dismissNotification();
        stopAlarm();
        dismissed = true;
        try {
            if (openIntent != null) {
                openIntent.send();
            } else {
                startActivity(new Intent(this, LauncherActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP));
            }
        } catch (PendingIntent.CanceledException exception) {
            startActivity(new Intent(this, LauncherActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP));
        }
        finish();
    }

    private void finishAlert() {
        if (dismissed) return;
        dismissed = true;
        handler.removeCallbacks(timeout);
        dismissNotification();
        stopAlarm();
        finish();
    }

    private void dismissNotification() {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(platformTag, platformId);
    }

    private void stopAlarm() {
        if (player != null) {
            try { if (player.isPlaying()) player.stop(); } catch (RuntimeException ignored) { }
            player.release();
            player = null;
        }
        if (vibrator != null) {
            try { vibrator.cancel(); } catch (RuntimeException ignored) { }
            vibrator = null;
        }
    }

    private static PendingIntent getOpenIntent(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(EXTRA_OPEN_INTENT, PendingIntent.class);
        //noinspection deprecation
        return intent.getParcelableExtra(EXTRA_OPEN_INTENT);
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value == null || value.trim().isEmpty() ? "Nuevo pedido" : value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        return view;
    }

    private void add(LinearLayout root, View view, int width, int top, int bottom) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                width == 0 ? LinearLayout.LayoutParams.MATCH_PARENT : width,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.gravity = Gravity.CENTER_HORIZONTAL;
        params.topMargin = top;
        params.bottomMargin = bottom;
        root.addView(view, params);
    }

    private GradientDrawable rounded(int color, int radius, int stroke, int strokeColor) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(radius);
        if (stroke > 0) drawable.setStroke(stroke, strokeColor);
        return drawable;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(timeout);
        stopAlarm();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        finishAlert();
    }
}
