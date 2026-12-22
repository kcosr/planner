package dev.planner.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.UUID;

/**
 * Where a notification opens the bundled interface: an item, or the choices for
 * one of its alerts. Another app can also send this link. It only opens a
 * screen, and the interface checks the alert before it offers anything.
 */
record AlertLink(UUID item, String alert, long at, String view) {
    static final String SNOOZE = "snooze", RESCHEDULE = "reschedule";

    static AlertLink item(UUID item) {
        return new AlertLink(item, null, 0, null);
    }

    static AlertLink read(String item, String alert, String at, String view) {
        try {
            var target = UUID.fromString(item);
            if (alert == null) return item(target);
            // The page receives these in a URL or a script.
            if (!alert.matches("[0-9A-Za-z:-]{1,200}")) return null;
            boolean known = SNOOZE.equals(view) || RESCHEDULE.equals(view);
            return new AlertLink(target, alert, Long.parseLong(at), known ? view : null);
        } catch (IllegalArgumentException | NullPointerException malformed) {
            return null;
        }
    }

    static AlertLink read(Uri uri) {
        if (uri == null || !uri.isHierarchical() || !"planner".equals(uri.getScheme())
                || !"alert".equals(uri.getHost())) return null;
        return read(uri.getLastPathSegment(), uri.getQueryParameter("id"), uri.getQueryParameter("at"),
                uri.getQueryParameter("view"));
    }

    Intent intent(Context context) {
        var uri = new Uri.Builder().scheme("planner").authority("alert").appendPath(item.toString());
        if (alert != null) uri.appendQueryParameter("id", alert).appendQueryParameter("at", Long.toString(at));
        if (view != null) uri.appendQueryParameter("view", view);
        return new Intent(context, MainActivity.class).setData(uri.build())
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    /** For a page that is still loading. */
    String query() {
        if (alert == null) return "?item=" + item;
        return "?alert=" + alert.replace(":", "%3A") + "&at=" + at + (view == null ? "" : "&view=" + view);
    }

    /** For a page that is already open. The shell owns the edit guard and history. */
    String script() {
        try {
            String event = alert == null ? "open" : "alert";
            String detail = alert == null ? JSONObject.quote(item.toString())
                    : new JSONObject().put("id", alert).put("at", at).putOpt("view", view).toString();
            return "window.dispatchEvent(new CustomEvent('planner:" + event + "',{detail:" + detail + "}))";
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
    }
}
