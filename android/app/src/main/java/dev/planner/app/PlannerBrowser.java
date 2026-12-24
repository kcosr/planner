package dev.planner.app;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.SystemClock;
import android.webkit.CookieManager;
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

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/** The only page with access to the phone repository comes from the installed APK. */
final class PlannerBrowser extends WebViewClient {
    interface Host {
        void failed();
        void opened();
        void interactive();
        void settings();
        void addresses();
        void leave();
        String takeShare();
    }

    static final String ORIGIN = "https://" + WebViewAssetLoader.DEFAULT_DOMAIN;
    private static final String POLICY = "default-src 'none'; connect-src 'self'; script-src 'self'; "
            + "style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; "
            + "base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
    private static final Map<String, String> HEADERS = Map.of("Content-Security-Policy", POLICY,
            "Cache-Control", "no-store", "X-Content-Type-Options", "nosniff", "Referrer-Policy", "no-referrer");
    private static final ScheduledExecutorService CODEC = Executors.newSingleThreadScheduledExecutor();
    private final Host host;
    private final WebView web;
    private final FrameLayout frame;
    private final Context app;
    private final String planKey;
    private final WebViewAssetLoader loader;
    private volatile PlannerMessages page;
    private TaskSelection selection;
    private JavaScriptReplyProxy port;
    private Set<String> manifest;
    private boolean closed, ready, shareRequested, mounted;
    private long pendingBack;
    private AlertLink linkOnOpen;

    private static void send(JavaScriptReplyProxy port, String message) {
        if (port != null && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            port.postMessage(message);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    PlannerBrowser(Context context, FrameLayout frame, Host host) {
        this.host = host;
        this.app = context.getApplicationContext();
        this.planKey = Phone.status(app).optString("planKey");
        this.frame = frame;
        loader = new WebViewAssetLoader.Builder().addPathHandler("/", this::asset).build();
        web = new WebView(context);
        WebSettings options = web.getSettings();
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        options.setCacheMode(WebSettings.LOAD_NO_CACHE);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(this);
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "PlannerAndroid", Set.of(ORIGIN), this::receive);
        } else {
            web.destroy();
            throw new UnsupportedOperationException("Update Android System WebView");
        }
        frame.addView(web);
    }

    // Check the repository binding as well as the page. A plan replacement may have
    // committed on the writer just before the activity receives its invalidation.
    private boolean belongsToPlan(PlannerMessages document) {
        if (document == null || document != page || planKey.isEmpty()) return false;
        JSONObject status = Phone.status(app);
        return planKey.equals(status.optString("planKey")) && Phone.readable(status.optString("mode"));
    }

    private static boolean local(Uri url) {
        String authority = url.getEncodedAuthority();
        return "https".equals(url.getScheme()) && (WebViewAssetLoader.DEFAULT_DOMAIN.equals(authority)
                || (WebViewAssetLoader.DEFAULT_DOMAIN + ":443").equals(authority));
    }

    private static boolean entry(Uri url) {
        return local(url) && "/".equals(url.getEncodedPath());
    }

    private void receive(WebView view, WebMessageCompat message, Uri source, boolean mainFrame,
                         JavaScriptReplyProxy sender) {
        PlannerMessages current = page;
        if (current == null || !mainFrame || !local(source) || message.getType() != WebMessageCompat.TYPE_STRING) return;
        port = sender;
        var selectionSource = selection.source();
        String wire = message.getData();
        CODEC.execute(() -> {
            if (current != page) return;
            var request = current.receive(wire, SystemClock.elapsedRealtime());
            if (request == null) {
                expireLater(current);
                return;
            }
            TaskSelection.Rows rows = null;
            if (request.method().equals("selection")) {
                try { rows = TaskSelection.Rows.parse(request.body()); }
                catch (JSONException invalid) { /* Report a malformed local request below. */ }
            }
            var selectedRows = rows;
            web.post(() -> {
                if (!belongsToPlan(current)) return;
                switch (request.method()) {
                    case "selection" -> {
                        if (selectedRows == null) {
                            invalid(sender, request.id());
                            return;
                        }
                        // A reconnect or permission change can supersede this page's
                        // selection source while its message is waiting for the codec.
                        if (java.util.Objects.equals(selectionSource, selection.source())) selection.mirror(selectedRows);
                    }
                    case "requestShare" -> {
                        // React requests its first share only after the editor and reminder
                        // listeners have mounted. A loaded HTML page alone is too early.
                        if (!mounted) {
                            mounted = true;
                            host.interactive();
                            deliverLink();
                        }
                        shareRequested = true;
                        deliverShare();
                    }
                    case "settings" -> host.settings();
                    case "addresses" -> host.addresses();
                    case "refresh" -> Phone.sync(app);
                    case "status", "snapshot", "alarms", "edit", "resolve", "admin", "display", "selectAddress" -> {
                        Phone.request(app, planKey, request.method(), request.body(),
                                response -> reply(current, sender, request.id(), response));
                        return;
                    }
                    default -> {
                        invalid(sender, request.id());
                        return;
                    }
                }
                send(sender, "{\"id\":" + JSONObject.quote(request.id()) + ",\"result\":true}");
            });
        });
    }

    private static void invalid(JavaScriptReplyProxy sender, String id) {
        send(sender, "{\"id\":" + JSONObject.quote(id) + ",\"status\":400,\"error\":{\"code\":\"invalid_request\","
                + "\"message\":\"Invalid phone request.\"}}");
    }

    TaskSelection selection() { return selection; }

    private void selectionStatus(boolean enabled, boolean failed) {
        if (belongsToPlan(page)) {
            send(port, "{\"event\":\"selection_status\",\"enabled\":" + enabled + ",\"failed\":" + failed + "}");
        }
    }

    private static void expireLater(PlannerMessages current) {
        if (!current.pending()) return;
        // A cleanup timer must not retain the previous document or its data after unpairing.
        var page = new java.lang.ref.WeakReference<>(current);
        CODEC.schedule(() -> {
            var remaining = page.get();
            if (remaining != null) remaining.expire(SystemClock.elapsedRealtime());
        }, PlannerMessages.LIFETIME_MS, TimeUnit.MILLISECONDS);
    }

    private void reply(PlannerMessages current, JavaScriptReplyProxy target, String id, JSONObject response) {
        CODEC.execute(() -> {
            if (page != current) return;
            try {
                String wire = current.reply(id, response, SystemClock.elapsedRealtime());
                expireLater(current);
                web.post(() -> {
                    if (belongsToPlan(current)) send(target, wire);
                });
            } catch (JSONException invalid) {
                web.post(() -> {
                    if (belongsToPlan(current)) host.failed();
                });
            }
        });
    }

    void changed() {
        send(port, "{\"event\":\"changed\"}");
    }

    void alert(JSONObject alarm) {
        if (belongsToPlan(page)) send(port, "{\"event\":\"alarm\",\"alarm\":" + alarm + "}");
    }

    void display(String id) {
        if (interactive() && belongsToPlan(page)) {
            send(port, id == null ? "{\"event\":\"display_clear\"}" : "{\"display\":" + JSONObject.quote(id) + "}");
        }
    }

    // The React workspace and WebView can finish loading in either order.
    void deliverShare() {
        if (closed || !ready || !shareRequested || !belongsToPlan(page)) return;
        String payload = host.takeShare();
        if (payload == null) return;
        shareRequested = false;
        web.postWebMessage(new WebMessage(payload), Uri.parse(ORIGIN));
    }

    static void clearStorage(Context context) {
        var browser = context.getSharedPreferences("browser", Context.MODE_PRIVATE);
        if (!browser.getBoolean("used", false)) return;
        try {
            CookieManager.getInstance().removeAllCookies(null);
            WebStorage.getInstance().deleteAllData();
            browser.edit().remove("used").apply();
        } catch (RuntimeException missingWebView) {
            // Keep the flag so a missing provider cannot prevent unpairing or recovery.
            browser.edit().remove("bundled").apply();
        }
    }

    void start(AlertLink link) {
        var settings = app.getSharedPreferences("browser", Context.MODE_PRIVATE);
        if (!settings.getBoolean("bundled", false)) clearStorage(app);
        settings.edit().putBoolean("used", true).putBoolean("bundled", true).apply();
        web.loadUrl(ORIGIN + "/" + (link == null ? "" : link.query()));
    }

    boolean interactive() {
        return mounted && ready && !closed;
    }

    void select(AlertLink link) {
        linkOnOpen = link;
        deliverLink();
    }

    private void deliverLink() {
        if (!interactive() || linkOnOpen == null) return;
        String script = linkOnOpen.script();
        linkOnOpen = null;
        web.evaluateJavascript(script, null);
    }

    void close() {
        if (closed) return;
        closed = true;
        page = null;
        port = null;
        if (selection != null) selection.disable();
        frame.removeView(web);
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
        if (local(url)) {
            if ("/android/settings".equals(url.getEncodedPath())) host.settings();
            return !entry(url);
        }
        if (request.hasGesture() && ("http".equals(url.getScheme()) || "https".equals(url.getScheme()))) {
            try {
                web.getContext().startActivity(new Intent(Intent.ACTION_VIEW, url)
                        .addCategory(Intent.CATEGORY_BROWSABLE));
            } catch (ActivityNotFoundException unavailable) {
                Toast.makeText(web.getContext(), R.string.no_browser, Toast.LENGTH_LONG).show();
            }
        }
        return true;
    }

    // The root handler only serves files enumerated by the build. Android dependency assets
    // outside planner/ and any unrecognized URLs must never fall through to the network.
    private synchronized boolean listed(String path) throws IOException, JSONException {
        if (manifest == null) {
            try (var input = app.getAssets().open("planner/manifest.json"); var out = new ByteArrayOutputStream()) {
                byte[] bytes = new byte[8192];
                int n;
                while ((n = input.read(bytes)) >= 0) out.write(bytes, 0, n);
                var paths = new JSONArray(out.toString("UTF-8"));
                var files = new HashSet<String>();
                for (int i = 0; i < paths.length(); i++) files.add(paths.getString(i));
                manifest = files;
            }
        }
        return manifest.contains(path);
    }

    private static WebResourceResponse response(String mime, InputStream data) {
        return new WebResourceResponse(mime, mime.startsWith("font/") ? null : "utf-8", 200, "OK", HEADERS, data);
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", HEADERS,
                new ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse asset(String path) {
        if (path.isEmpty()) path = "index.html";
        try {
            if (!listed(path)) return blocked();
            String mime = switch (path.substring(path.lastIndexOf('.') + 1)) {
                case "html" -> "text/html";
                case "js" -> "text/javascript";
                case "css" -> "text/css";
                case "svg" -> "image/svg+xml";
                case "woff2" -> "font/woff2";
                case "woff" -> "font/woff";
                default -> "application/octet-stream";
            };
            return response(mime, app.getAssets().open("planner/" + path, AssetManager.ACCESS_STREAMING));
        } catch (IOException | JSONException error) {
            return blocked();
        }
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        PlannerMessages current = page;
        if (!local(url) || !"GET".equals(request.getMethod())) return blocked();
        if (request.isForMainFrame() && !entry(url)) return blocked();
        String path = url.getEncodedPath();
        if (path != null && path.startsWith("/read/")) {
            if (!belongsToPlan(current)) return blocked();
            var file = current.open(path, SystemClock.elapsedRealtime());
            return file == null ? blocked() : response("application/json", file);
        }
        var asset = loader.shouldInterceptRequest(url);
        return asset == null ? blocked() : asset;
    }

    @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
        if (closed) return;
        ready = mounted = shareRequested = false;
        host.interactive();
        pendingBack = 0;
        port = null;
        if (selection != null) selection.disable();
        selection = new TaskSelection(this::selectionStatus);
        page = new PlannerMessages();
        if (!entry(Uri.parse(url))) {
            view.stopLoading();
            host.failed();
        }
    }

    @Override public void onPageFinished(WebView view, String url) {
        if (closed || !entry(Uri.parse(url))) return;
        ready = true;
        host.opened();
        deliverShare();
        deliverLink();
    }

    @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (!closed && request.isForMainFrame()) host.failed();
    }

    @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (!closed && request.isForMainFrame()) host.failed();
    }

    @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        if (!closed) host.failed();
        return true;
    }
}
