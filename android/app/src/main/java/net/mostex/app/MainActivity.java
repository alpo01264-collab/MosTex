package net.mostex.app;

import android.app.Activity;
import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * MosTex — управление электронными досками по Wi-Fi.
 * Веб-приложение из assets раздаётся встроенным локальным сервером
 * (http://127.0.0.1), чтобы запросы fetch к доскам в локальной сети
 * работали без ограничений file://-страниц.
 */
public class MainActivity extends Activity {
    private static final int LOCAL_PORT = 8765;
    private WebView webView;
    private LocalServer server;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        server = new LocalServer(getAssets());
        try {
            server.start(LOCAL_PORT);
        } catch (Exception e) {
            throw new RuntimeException("Не удалось запустить локальный сервер", e);
        }

        webView = new WebView(this);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);      // localStorage — список досок
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);

        // Отладка через chrome://inspect для отладочных сборок
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        webView.setWebViewClient(new WebViewClient());
        webView.loadUrl("http://127.0.0.1:" + LOCAL_PORT + "/index.html");
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) webView.destroy();
        if (server != null) server.stop();
        super.onDestroy();
    }
}
