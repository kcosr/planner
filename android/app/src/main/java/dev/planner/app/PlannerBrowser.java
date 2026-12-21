package dev.planner.app;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.SystemClock;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.util.UUID;

/** JavaScript can signal readiness or request a refresh. Neither method takes arguments. */
final class PlannerBrowser extends WebViewClient {
    interface Host {
        void failed();
        void opened();
        void settings();
        void leave();
        void refresh();
        String takeShare();
    }

    private final Host host;
    private final WebView web;
    private final FrameLayout frame;
    private final URI origin;
    private boolean closed, ready, shareRequested;
    private long pendingBack;
    private UUID itemOnOpen;

    @SuppressLint("SetJavaScriptEnabled")
    PlannerBrowser(Context context, FrameLayout frame, URI origin, Host host) {
        this.host = host;
        this.origin = origin;
        this.frame = frame;
        web = new WebView(context);
        frame.addView(web);
        WebSettings options = web.getSettings();
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(this);
        web.addJavascriptInterface(new Bridge(), "PlannerAndroid");
    }

    private final class Bridge {
        @JavascriptInterface public void refresh() {
            web.post(() -> { if (!closed) host.refresh(); });
        }

        @JavascriptInterface public void requestShare() {
            web.post(() -> {
                if (closed) return;
                shareRequested = true;
                deliverShare();
            });
        }
    }

    // The authenticated React workspace and the WebView may finish loading in
    // either order. Only pass data to the paired main frame, never in a URL or script.
    void deliverShare() {
        if (closed || !ready || !shareRequested) return;
        String payload = host.takeShare();
        if (payload == null) return;
        shareRequested = false;
        web.postWebMessage(new WebMessage(payload), Uri.parse(origin.toString()));
    }

    static void clearStorage(Context context) {
        // A new phone has no browser data. Avoid starting Chromium just to show the
        // native setup form. Keep this flag separate from the device credential so
        // a background revocation still clears WebView on the next foreground visit.
        var browser = context.getSharedPreferences("browser", Context.MODE_PRIVATE);
        if (!browser.getBoolean("used", false)) return;
        CookieManager.getInstance().removeAllCookies(null);
        WebStorage.getInstance().deleteAllData();
        browser.edit().remove("used").apply();
    }

    void start(String cookie, UUID item) {
        web.getContext().getSharedPreferences("browser", Context.MODE_PRIVATE).edit()
                .putBoolean("used", true).apply();
        CookieManager.getInstance().setCookie(origin + "/", cookie, ok -> {
            if (closed) return;
            if (!ok) {
                host.failed();
                return;
            }
            web.loadUrl(origin + "/" + (item == null ? "" : "?item=" + item));
        });
    }

    void select(UUID item) {
        if (closed) return;
        if (!ready) {
            itemOnOpen = item;
            return;
        }
        // A UUID is the only value interpolated. The shell owns the edit/leave guard and history.
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('planner:open',{detail:'"
                + item + "'}))", null);
    }

    void close() {
        if (closed) return;
        closed = true;
        frame.removeView(web);
        web.removeJavascriptInterface("PlannerAndroid");
        web.destroy();
    }

    void back() {
        if (!ready || closed) {
            host.settings();
            return;
        }
        if (pendingBack != 0) return;
        long token = pendingBack = SystemClock.elapsedRealtime();
        // Only an explicit false means that the web shell has reached its root.
        // A missing or unresponsive shell must still offer connection recovery.
        web.evaluateJavascript("typeof window.plannerBack==='function' ? window.plannerBack() : null", result -> {
            if (closed || token != pendingBack) return;
            pendingBack = 0;
            if ("true".equals(result)) return;
            if ("false".equals(result)) host.leave();
            else host.settings();
        });
        web.postDelayed(() -> {
            if (!closed && pendingBack == token) {
                pendingBack = 0;
                host.settings();
            }
        }, 1_500);
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if (closed || !request.isForMainFrame()) return true;
        if (!PlannerApi.sameOrigin(origin, url.toString())) {
            if (request.hasGesture() && ("http".equals(url.getScheme()) || "https".equals(url.getScheme()))) {
                // A tapped Markdown link can open in the system browser, outside the paired WebView.
                try {
                    web.getContext().startActivity(new Intent(Intent.ACTION_VIEW, url)
                            .addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException unavailable) {
                    Toast.makeText(web.getContext(), R.string.no_browser, Toast.LENGTH_LONG).show();
                }
            }
            return true;
        }
        if ("/android/settings".equals(url.getPath())) {
            host.settings();
            return true;
        }
        return false;
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if (PlannerApi.sameOrigin(origin, request.getUrl().toString())) return null;
        return new WebResourceResponse("text/plain", "utf-8", 403, "Blocked", null,
                new ByteArrayInputStream(new byte[0]));
    }

    @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
        ready = false;
        shareRequested = false;
        if (!closed && !PlannerApi.sameOrigin(origin, url)) {
            view.stopLoading();
            host.failed();
        }
    }

    @Override public void onPageFinished(WebView view, String url) {
        if (closed || !PlannerApi.sameOrigin(origin, url)) return;
        ready = true;
        host.opened();
        deliverShare();
        if (itemOnOpen != null) {
            select(itemOnOpen);
            itemOnOpen = null;
        }
    }

    @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (!closed && request.isForMainFrame()) host.failed();
    }

    @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (closed) return;
        if (request.isForMainFrame()) host.failed();
        else if (response.getStatusCode() == 401) host.refresh();
    }

    @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        if (!closed) host.failed();
        return true;
    }
}
