package app.vercel.palatto.twa;

import android.animation.ObjectAnimator;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;

public class DelegationService extends
        com.google.androidbrowserhelper.trusted.DelegationService {
    private static final String KITCHEN_CHANNEL_ID = "palatto_kitchen_requests";
    private static final String QUIET_KITCHEN_CHANNEL_ID = "palatto_kitchen_overlay";
    private static final long ALERT_TIMEOUT_MS = 5 * 60 * 1000L;
    private static final int BACKGROUND = Color.rgb(25, 22, 19);
    private static final int SURFACE = Color.rgb(42, 36, 30);
    private static final int ORANGE = Color.rgb(247, 151, 53);
    private static final int TEXT = Color.rgb(250, 246, 239);
    private static final int MUTED = Color.rgb(196, 185, 171);

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WindowManager windowManager;
    private View overlay;
    private MediaPlayer player;
    private Vibrator vibrator;
    private PendingIntent activeOpenIntent;
    private String activeTag;
    private int activeId;
    private final Runnable timeout = () -> closeOverlay(true);

    @Override
    public void onCreate() {
        super.onCreate();
        createKitchenChannels();
    }

    @Override
    public boolean onNotifyNotificationWithChannel(
            @NonNull String platformTag,
            int platformId,
            @NonNull Notification notification,
            @NonNull String channelName) {
        CharSequence titleValue = notification.extras == null
                ? null : notification.extras.getCharSequence(Notification.EXTRA_TITLE);
        if (titleValue == null || !"Solicitud de cocina".contentEquals(titleValue)) {
            return super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName);
        }

        boolean overlayAllowed = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                && Settings.canDrawOverlays(this);
        boolean fullScreenAllowed = Build.VERSION.SDK_INT < 34
                || getSystemService(NotificationManager.class).canUseFullScreenIntent();
        CharSequence bodyValue = notification.extras.getCharSequence(Notification.EXTRA_TEXT);
        String body = bodyValue == null ? "Nuevo pedido para cocina" : bodyValue.toString();
        Intent alertIntent = new Intent(this, KitchenAlertActivity.class)
                .putExtra(KitchenAlertActivity.EXTRA_TITLE, titleValue.toString())
                .putExtra(KitchenAlertActivity.EXTRA_BODY, body)
                .putExtra(KitchenAlertActivity.EXTRA_PLATFORM_TAG, platformTag)
                .putExtra(KitchenAlertActivity.EXTRA_PLATFORM_ID, platformId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int requestCode = platformId == 0 ? platformTag.hashCode() : platformId;
        PendingIntent appOpenIntent = PendingIntent.getActivity(
                this, requestCode + 1,
                new Intent(this, LauncherActivity.class)
                        .setData(Uri.parse("https://palatto.vercel.app/"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        alertIntent.putExtra(KitchenAlertActivity.EXTRA_OPEN_INTENT, appOpenIntent);
        PendingIntent fullScreenIntent = PendingIntent.getActivity(
                this, requestCode, alertIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        String channelId = overlayAllowed && fullScreenAllowed
                ? QUIET_KITCHEN_CHANNEL_ID : KITCHEN_CHANNEL_ID;
        Notification.Builder builder = Notification.Builder.recoverBuilder(this, notification)
                .setChannelId(channelId)
                .setCategory(Notification.CATEGORY_ALARM)
                .setPriority(Notification.PRIORITY_MAX)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setOnlyAlertOnce(false)
                .setVibrate(new long[] { 0, 500, 250, 500, 250, 900 })
                .setFullScreenIntent(fullScreenIntent, true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setTimeoutAfter(ALERT_TIMEOUT_MS);
        }
        if (!overlayAllowed && Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setSound(kitchenSoundUri());
        } else if (overlayAllowed && Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setSound(null);
        }
        builder.setContentIntent(appOpenIntent);

        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        manager.notify(platformTag, platformId, builder.build());

        if (overlayAllowed) {
            handler.post(() -> showOverlay(platformTag, platformId, body,
                    appOpenIntent, notification, fullScreenIntent));
        }
        return true;
    }

    private void createKitchenChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createChannel(manager, KITCHEN_CHANNEL_ID, "Solicitudes de cocina", true);
        createChannel(manager, QUIET_KITCHEN_CHANNEL_ID, "Alerta en pantalla de cocina", false);
    }

    private void createChannel(NotificationManager manager, String id, String name, boolean withSound) {
        if (manager.getNotificationChannel(id) != null) return;
        NotificationChannel channel = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Avisos urgentes cuando alguien espera el tiempo de cocina.");
        channel.enableVibration(!withSound ? false : true);
        if (withSound) {
            channel.setVibrationPattern(new long[] { 0, 500, 250, 500, 250, 900 });
            channel.setSound(kitchenSoundUri(), new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
        }
        manager.createNotificationChannel(channel);
    }

    private Uri kitchenSoundUri() {
        return Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.kitchen_request);
    }

    private void showOverlay(String tag, int id, String body, PendingIntent openIntent,
                             Notification sourceNotification, PendingIntent fullScreenIntent) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || !Settings.canDrawOverlays(this)) return;
        closeOverlay(false);
        activeTag = tag;
        activeId = id;
        activeOpenIntent = openIntent;
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);

        FrameLayout backdrop = new FrameLayout(this);
        backdrop.setBackgroundColor(Color.argb(242, 18, 16, 14));
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER);
        content.setPadding(dp(26), dp(28), dp(26), dp(24));

        TextView brand = text("PALATTO  ·  COCINA", 13, ORANGE, true);
        brand.setLetterSpacing(0.12f);
        add(content, brand, 0, dp(26));

        TextView alarm = text("!", 36, ORANGE, true);
        alarm.setGravity(Gravity.CENTER);
        GradientDrawable badge = new GradientDrawable();
        badge.setShape(GradientDrawable.OVAL);
        badge.setColor(SURFACE);
        badge.setStroke(dp(2), ORANGE);
        alarm.setBackground(badge);
        LinearLayout.LayoutParams badgeParams = new LinearLayout.LayoutParams(dp(78), dp(78));
        badgeParams.gravity = Gravity.CENTER_HORIZONTAL;
        content.addView(alarm, badgeParams);
        ObjectAnimator pulseX = ObjectAnimator.ofFloat(alarm, View.SCALE_X, 1f, 1.08f, 1f);
        pulseX.setDuration(1100);
        pulseX.setRepeatCount(ObjectAnimator.INFINITE);
        pulseX.setInterpolator(new AccelerateDecelerateInterpolator());
        pulseX.start();
        ObjectAnimator pulseY = ObjectAnimator.ofFloat(alarm, View.SCALE_Y, 1f, 1.08f, 1f);
        pulseY.setDuration(1100);
        pulseY.setRepeatCount(ObjectAnimator.INFINITE);
        pulseY.setInterpolator(new AccelerateDecelerateInterpolator());
        pulseY.start();

        TextView heading = text("Solicitud para cocina", 27, TEXT, true);
        heading.setGravity(Gravity.CENTER);
        add(content, heading, dp(22), dp(8));

        TextView instruction = text("Indica el tiempo de preparación", 15, MUTED, false);
        instruction.setGravity(Gravity.CENTER);
        add(content, instruction, 0, dp(22));

        TextView details = text(body, 18, TEXT, true);
        details.setGravity(Gravity.CENTER);
        details.setPadding(dp(16), dp(16), dp(16), dp(16));
        details.setBackground(rounded(SURFACE, dp(17), 0, Color.TRANSPARENT));
        add(content, details, 0, dp(24));

        Button answer = new Button(this);
        answer.setText("Atender solicitud");
        answer.setTextSize(16);
        answer.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        answer.setTextColor(BACKGROUND);
        answer.setAllCaps(false);
        answer.setMinHeight(dp(56));
        answer.setBackground(rounded(ORANGE, dp(17), 0, Color.TRANSPARENT));
        answer.setOnClickListener(view -> openRequest());
        add(content, answer, 0, dp(10));

        Button silence = new Button(this);
        silence.setText("Silenciar");
        silence.setTextSize(15);
        silence.setTextColor(TEXT);
        silence.setAllCaps(false);
        silence.setMinHeight(dp(50));
        silence.setBackground(rounded(BACKGROUND, dp(17), dp(1), MUTED));
        silence.setOnClickListener(view -> closeOverlay(true));
        add(content, silence, 0, 0);

        FrameLayout.LayoutParams contentParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        contentParams.setMargins(dp(22), dp(30), dp(22), dp(30));
        backdrop.addView(content, contentParams);

        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                type,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                        | WindowManager.LayoutParams.FLAG_LAYOUT_INSET_DECOR
                        | WindowManager.LayoutParams.FLAG_DIM_BEHIND,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.CENTER;
        params.dimAmount = 0.68f;
        try {
            windowManager.addView(backdrop, params);
            overlay = backdrop;
            startAlarm();
            handler.removeCallbacks(timeout);
            handler.postDelayed(timeout, ALERT_TIMEOUT_MS);
        } catch (WindowManager.BadTokenException | SecurityException exception) {
            overlay = null;
            Notification fallback = Notification.Builder.recoverBuilder(this, sourceNotification)
                    .setChannelId(KITCHEN_CHANNEL_ID)
                    .setCategory(Notification.CATEGORY_ALARM)
                    .setPriority(Notification.PRIORITY_MAX)
                    .setVibrate(new long[] { 0, 500, 250, 500, 250, 900 })
                    .setFullScreenIntent(fullScreenIntent, true)
                    .build();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                fallback = Notification.Builder.recoverBuilder(this, fallback)
                        .setTimeoutAfter(ALERT_TIMEOUT_MS).build();
            }
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            manager.notify(tag, id, fallback);
        }
    }

    private void openRequest() {
        PendingIntent intent = activeOpenIntent;
        closeOverlay(true);
        try {
            if (intent != null) intent.send();
            else startActivity(new Intent(this, LauncherActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP));
        } catch (PendingIntent.CanceledException exception) {
            startActivity(new Intent(this, LauncherActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP));
        }
    }

    private void closeOverlay(boolean cancelNotification) {
        handler.removeCallbacks(timeout);
        if (overlay != null && windowManager != null) {
            try { windowManager.removeView(overlay); } catch (IllegalArgumentException ignored) { }
        }
        overlay = null;
        stopAlarm();
        if (cancelNotification && activeTag != null) {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            manager.cancel(activeTag, activeId);
        }
        activeOpenIntent = null;
    }

    private void startAlarm() {
        stopAlarm();
        try {
            player = MediaPlayer.create(this, R.raw.kitchen_request);
            if (player != null) {
                player.setLooping(true);
                player.start();
            }
        } catch (RuntimeException ignored) { stopAlarm(); }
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

    private TextView text(String value, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value == null || value.trim().isEmpty() ? "Nuevo pedido" : value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        return view;
    }

    private void add(LinearLayout root, View view, int top, int bottom) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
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
    public void onDestroy() {
        closeOverlay(false);
        super.onDestroy();
    }
}
