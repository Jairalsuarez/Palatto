/*
 * Copyright 2020 Google Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package app.vercel.palatto.twa;

import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.app.AlertDialog;
import android.content.Intent;
import android.provider.Settings;
import android.net.Uri;
import android.widget.Toast;



public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {




    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Setting an orientation crashes the app due to the transparent background on Android 8.0
        // Oreo and below. We only set the orientation on Oreo and above. This only affects the
        // splash screen and Chrome will still respect the orientation.
        // See https://github.com/GoogleChromeLabs/bubblewrap/issues/496 for details.
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        } else {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        promptForKitchenAlertPermissions();
    }

    private void promptForKitchenAlertPermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            showPermissionPrompt("overlay_prompted", "Alertas sobre otras aplicaciones",
                    "Permite que Palatto muestre las solicitudes de cocina encima de otras aplicaciones.",
                    "Abrir permiso", () -> startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:" + getPackageName()))));
            return;
        }
        if (Build.VERSION.SDK_INT >= 34 &&
                !getSystemService(android.app.NotificationManager.class).canUseFullScreenIntent()) {
            showPermissionPrompt("fullscreen_prompted", "Alertas con la pantalla bloqueada",
                    "Activa las notificaciones de pantalla completa para recibir solicitudes de cocina cuando el teléfono esté bloqueado.",
                    "Abrir ajustes", () -> startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                            Uri.parse("package:" + getPackageName()))));
        }
    }

    private void showPermissionPrompt(String preferenceKey, String title, String message,
                                     String actionLabel, Runnable openSettings) {
        android.content.SharedPreferences preferences = getSharedPreferences("palatto_alert_setup", MODE_PRIVATE);
        if (preferences.getBoolean(preferenceKey, false)) return;
        preferences.edit().putBoolean(preferenceKey, true).apply();
        new android.os.Handler(getMainLooper()).postDelayed(() -> {
            if (isFinishing() || isDestroyed()) return;
            new AlertDialog.Builder(this)
                    .setTitle(title)
                    .setMessage(message)
                    .setNegativeButton("Ahora no", (dialog, which) -> dialog.dismiss())
                    .setPositiveButton(actionLabel, (dialog, which) -> {
                        try {
                            openSettings.run();
                        } catch (RuntimeException exception) {
                            Toast.makeText(this, "Activa este permiso desde los ajustes de Palatto.", Toast.LENGTH_LONG).show();
                        }
                    })
                    .show();
        }, 1200);
    }

    @Override
    protected Uri getLaunchingUrl() {
        // Get the original launch Url.
        Uri uri = super.getLaunchingUrl();



        return uri;
    }
}
