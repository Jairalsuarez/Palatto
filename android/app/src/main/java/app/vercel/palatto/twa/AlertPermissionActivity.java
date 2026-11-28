package app.vercel.palatto.twa;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public class AlertPermissionActivity extends Activity {
    private static final int NOTIFICATION_PERMISSION_REQUEST = 7301;
    private static final int PAGE = Color.rgb(247, 242, 233);
    private static final int INK = Color.rgb(35, 31, 28);
    private static final int MUTED = Color.rgb(112, 101, 89);
    private static final int ORANGE = Color.rgb(208, 105, 37);

    private TextView heading;
    private TextView description;
    private TextView progress;
    private Button action;
    private boolean openingPalatto;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(PAGE);
        getWindow().setNavigationBarColor(PAGE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
        render();
        refreshPermissionState();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (heading != null) refreshPermissionState();
    }

    private void render() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(PAGE);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(dp(28), dp(40), dp(28), dp(24));
        ImageView logo = new ImageView(this);
        logo.setImageDrawable(getPackageManager().getApplicationIcon(getApplicationInfo()));
        logo.setScaleType(ImageView.ScaleType.CENTER_CROP);
        logo.setBackground(circle(INK));
        logo.setClipToOutline(true);
        LinearLayout.LayoutParams logoParams = new LinearLayout.LayoutParams(dp(68), dp(68));
        logoParams.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(logo, logoParams);

        TextView brand = text("PALATTO", 14, ORANGE, true);
        brand.setLetterSpacing(0.15f);
        center(brand);
        add(root, brand, dp(18), dp(0));

        heading = text("Prepara las alertas de cocina", 27, INK, true);
        heading.setGravity(Gravity.CENTER);
        add(root, heading, dp(30), dp(12));

        description = text("Palatto puede avisarte de una solicitud de cocina aunque estés usando otra aplicación.", 16, MUTED, false);
        description.setGravity(Gravity.CENTER);
        add(root, description, 0, dp(28));

        LinearLayout permissions = new LinearLayout(this);
        permissions.setOrientation(LinearLayout.VERTICAL);
        permissions.setPadding(dp(18), dp(15), dp(18), dp(15));
        permissions.setBackground(round(Color.rgb(255, 253, 249), dp(18), dp(1), Color.rgb(222, 213, 200)));
        TextView list = text("• Notificaciones para recibir el pedido\n\n• Mostrar sobre otras apps para abrir la alerta\n\n• Pantalla completa para avisar con el teléfono bloqueado", 15, INK, false);
        permissions.addView(list, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        add(root, permissions, 0, dp(24));

        progress = text("", 13, MUTED, false);
        progress.setGravity(Gravity.CENTER);
        add(root, progress, 0, dp(8));

        action = new Button(this);
        action.setAllCaps(false);
        action.setTextColor(Color.rgb(250, 246, 239));
        action.setTextSize(16);
        action.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        action.setMinHeight(dp(56));
        action.setBackground(round(ORANGE, dp(16), 0, ORANGE));
        action.setOnClickListener(view -> requestCurrentPermission());
        add(root, action, 0, dp(8));

        Button skip = new Button(this);
        skip.setText("Continuar a Palatto");
        skip.setAllCaps(false);
        skip.setTextColor(INK);
        skip.setTextSize(15);
        skip.setMinHeight(dp(50));
        skip.setBackground(round(PAGE, dp(16), dp(1), Color.rgb(201, 190, 174)));
        skip.setOnClickListener(view -> openPalatto());
        add(root, skip, 0, 0);

        scroll.addView(root);
        setContentView(scroll);
    }

    private void refreshPermissionState() {
        if (openingPalatto || heading == null) return;
        if (notificationsAllowed() && overlayAllowed() && fullScreenAllowed()) {
            openPalatto();
            return;
        }

        if (!notificationsAllowed()) {
            heading.setText("Activa las notificaciones");
            description.setText("Palatto necesita permiso para mostrar las solicitudes que llegan desde la cocina.");
            action.setText(Build.VERSION.SDK_INT >= 33 &&
                    checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    ? "Permitir notificaciones" : "Abrir ajustes de notificaciones");
            progress.setText("Paso 1 de 3");
        } else if (!overlayAllowed()) {
            heading.setText("Avisar sobre otras apps");
            description.setText("Permite que la solicitud de cocina aparezca encima de la app que estés usando.");
            action.setText("Permitir superposición");
            progress.setText("Paso 2 de 3");
        } else {
            heading.setText("Avisar con la pantalla bloqueada");
            description.setText("Activa las alertas de pantalla completa para que no se pierdan solicitudes con el teléfono bloqueado.");
            action.setText("Abrir ajustes de pantalla completa");
            progress.setText("Paso 3 de 3");
        }
    }

    private boolean notificationsAllowed() {
        if (Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        NotificationManager manager = getSystemService(NotificationManager.class);
        return manager != null && manager.areNotificationsEnabled();
    }

    private boolean overlayAllowed() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this);
    }

    private boolean fullScreenAllowed() {
        return Build.VERSION.SDK_INT < 34 || getSystemService(NotificationManager.class).canUseFullScreenIntent();
    }

    private void requestCurrentPermission() {
        if (!notificationsAllowed()) {
            if (Build.VERSION.SDK_INT >= 33 &&
                    checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTIFICATION_PERMISSION_REQUEST);
            } else {
                Intent settings = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                startActivity(settings);
            }
            return;
        }
        if (!overlayAllowed()) {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getPackageName())));
            return;
        }
        if (Build.VERSION.SDK_INT >= 34 && !fullScreenAllowed()) {
            startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                    Uri.parse("package:" + getPackageName())));
            return;
        }
        openPalatto();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST) refreshPermissionState();
    }

    private void openPalatto() {
        if (openingPalatto) return;
        openingPalatto = true;
        startActivity(new Intent(this, LauncherActivity.class)
                .setData(Uri.parse("https://palatto.vercel.app/"))
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP));
        finish();
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        return view;
    }

    private void add(LinearLayout root, View view, int top, int bottom) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = top;
        params.bottomMargin = bottom;
        root.addView(view, params);
    }

    private void center(TextView view) { view.setGravity(Gravity.CENTER); }

    private GradientDrawable round(int color, int radius, int strokeWidth, int strokeColor) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(radius);
        if (strokeWidth > 0) drawable.setStroke(strokeWidth, strokeColor);
        return drawable;
    }

    private GradientDrawable circle(int color) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setShape(GradientDrawable.OVAL);
        return drawable;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
