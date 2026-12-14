/*
 * DF Pdf — lecteur minimaliste de livres dont vous êtes le héros.
 * Copyright (C) 2026 DF Pdf contributors
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option)
 * any later version. See the LICENSE file.
 */
package io.github.thezuzul.dfpdf;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Une seule activité : une WebView qui affiche la page embarquée (assets/index.html).
 * La page est servie sous https://appassets.androidplatform.net/ par interception locale :
 * aucune requête ne quitte l'appareil, et l'application n'a pas la permission INTERNET.
 */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String BASE = "https://" + HOST + "/";
    private static final int PICK_PDF = 1;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private volatile Uri sharedUri;   // PDF reçu par « Ouvrir avec »
    private boolean pageReady = false;
    private boolean barsVisible = false;   // barres système affichées par un toucher sur la page

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#1d1b19"));
        w.setNavigationBarColor(Color.parseColor("#1d1b19"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#1d1b19"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // localStorage + IndexedDB (bibliothèque)
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setSupportZoom(false);               // le zoom est géré par la page (pincement)
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setBlockNetworkLoads(true);          // double sécurité : aucun chargement réseau
        if (Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(false); // pas d'appel à Google

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                return serve(req.getUrl());
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return !HOST.equals(req.getUrl().getHost());   // jamais de navigation externe
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                deliverShared();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("application/pdf");
                try {
                    startActivityForResult(i, PICK_PDF);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        // Pont minimal : la page (locale) peut seulement afficher / masquer les barres système.
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void toggleBars() {
                runOnUiThread(() -> {
                    barsVisible = !barsVisible;
                    if (barsVisible) showSystemBars(); else hideSystemBars();
                });
            }
        }, "DFAndroid");

        handleIntent(getIntent());
        if (state == null) web.loadUrl(BASE + "index.html");
        else web.restoreState(state);
        hideSystemBars();
    }

    /** Sert la page embarquée et, à l'adresse /__shared.pdf, le PDF reçu d'une autre appli. */
    private WebResourceResponse serve(Uri u) {
        if (!HOST.equals(u.getHost())) {
            return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, null);
        }
        String path = u.getPath() == null ? "/" : u.getPath();
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        try {
            if (path.equals("/__shared.pdf") && sharedUri != null) {
                InputStream in = getContentResolver().openInputStream(sharedUri);
                return new WebResourceResponse("application/pdf", null, 200, "OK", h, in);
            }
            if (path.equals("/") || path.equals("/index.html")) {
                return new WebResourceResponse("text/html", "utf-8", 200, "OK", h, getAssets().open("index.html"));
            }
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 500, "Error", null, null);
        }
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
        deliverShared();
    }

    private void handleIntent(Intent intent) {
        if (intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
            sharedUri = intent.getData();
        }
    }

    private void deliverShared() {
        if (!pageReady || sharedUri == null) return;
        String name = JSONObject.quote(displayName(sharedUri));
        // laisse le temps au module JS de s'initialiser
        web.postDelayed(() -> web.evaluateJavascript(
            "(function f(n){ if (window.dfOpenUrl) dfOpenUrl('/__shared.pdf'," + name + ");"
            + " else if (n < 50) setTimeout(function(){ f(n+1); }, 200); })(0)", null), 100);
    }

    private String displayName(Uri uri) {
        String name = "livre.pdf";
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) { }
        return name;
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != PICK_PDF || fileCallback == null) return;
        Uri[] result = null;
        if (res == RESULT_OK && data != null && data.getData() != null) result = new Uri[]{data.getData()};
        fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    /** Retour : ferme le menu, puis revient avant le dernier lien suivi, sinon quitte. */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("window.dfBack ? dfBack() : false", v -> {
            if (!"true".equals(v)) MainActivity.super.onBackPressed();
        });
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && !barsVisible) hideSystemBars();
    }

    /** Plein écran immersif : un glissement depuis le bord fait réapparaître les barres. */
    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    @SuppressWarnings("deprecation")
    private void showSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) c.show(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
