package com.lumir.mobile;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WebDavPlugin.class);
        registerPlugin(SystemChromePlugin.class);
        registerPlugin(WebFetchPlugin.class);
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().getDecorView().setBackgroundColor(Color.parseColor("#F7F5F0"));

        final View content = findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(Color.parseColor("#F7F5F0"));
            ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
                Insets sys = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                boolean keyboardOverlaysWebView =
                    (getWindow().getAttributes().softInputMode & WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST) ==
                    WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING;
                boolean imeVisible = !keyboardOverlaysWebView && insets.isVisible(WindowInsetsCompat.Type.ime());

                int bottomPadding = imeVisible ? Math.max(ime.bottom, sys.bottom) : sys.bottom;
                v.setPadding(sys.left, sys.top, sys.right, bottomPadding);

                // 不返回 CONSUMED（见 Chromium issue 461332423），而是显式归零，
                // 避免 WebView 再叠加一层 env(safe-area-inset-*) 导致双重留白。
                return new WindowInsetsCompat.Builder(insets)
                    .setInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(),
                        Insets.NONE
                    )
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                    .setVisible(WindowInsetsCompat.Type.ime(), false)
                    .build();
            });
            ViewCompat.requestApplyInsets(content);
        }
    }
}
