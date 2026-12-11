package com.neoncity.ride;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Full-screen WebView hosting the 3D ride, with a JS bridge ("BikeBridge") to the bike's sensors. */
public class MainActivity extends Activity {
    static final String TAG = "NeonRide";
    private WebView web;
    private BikeBridge bridge;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_FULLSCREEN);
        WebView.setWebContentsDebuggingEnabled(true);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                Log.i(TAG, "js: " + m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });
        bridge = new BikeBridge(this);
        bridge.onExit = this::finish;
        web.addJavascriptInterface(bridge, "BikeBridge");
        setContentView(web);
        hideSystemUi();

        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION}, 1);
        }
        String extra = getIntent().getStringExtra("q");
        web.loadUrl("file:///android_asset/web/index.html" + (extra != null ? "?" + extra : ""));
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] res) { bridge.restartBle(); }

    private void hideSystemUi() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    }

    @Override public void onWindowFocusChanged(boolean f) { super.onWindowFocusChanged(f); if (f) hideSystemUi(); }
    // Back gesture: during a ride it toggles the in-game menu; otherwise it leaves the app
    @Override public void onBackPressed() {
        web.evaluateJavascript("window.__back ? window.__back() : 'exit'", r -> { if (r == null || r.contains("exit")) finish(); });
    }
    @Override protected void onResume() { super.onResume(); web.onResume(); bridge.start(); }
    @Override protected void onPause() { web.onPause(); bridge.stop(); super.onPause(); }
    @Override protected void onDestroy() { bridge.shutdown(); web.destroy(); super.onDestroy(); }
}
