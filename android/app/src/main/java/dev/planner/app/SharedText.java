package dev.planner.app;

import android.content.Intent;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayDeque;

/** In memory only. Do not open shared links or read content from a sender's URI. */
final class SharedText {
    private static final int MAX_CHARS = 128 * 1024;
    private static final int MAX_WAITING = 8;
    private final ArrayDeque<String> waiting = new ArrayDeque<>();

    private static boolean blank(CharSequence value) {
        if (value == null) return true;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (!Character.isSpaceChar(c) && !Character.isWhitespace(c) && c != '\u0085' && c != '\ufeff') return false;
        }
        return true;
    }

    int accept(Intent intent) {
        if (!Intent.ACTION_SEND.equals(intent.getAction()) || !"text/plain".equalsIgnoreCase(intent.getType())) {
            return R.string.share_empty;
        }
        try {
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            CharSequence subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
            if (blank(subject)) subject = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
            if (blank(text)) return R.string.share_empty;
            if (text.length() > MAX_CHARS || (subject != null && subject.length() > MAX_CHARS - text.length())) {
                return R.string.share_large;
            }
            if (waiting.size() >= MAX_WAITING) return R.string.share_full;
            waiting.addLast(new JSONObject().put("type", "planner.share")
                    .put("subject", blank(subject) ? "" : subject.toString())
                    .put("text", text.toString()).toString());
            return 0;
        } catch (JSONException | RuntimeException malformed) {
            // Extras are supplied by another application and may fail to unmarshal.
            return R.string.share_empty;
        }
    }

    String take() {
        return waiting.pollFirst();
    }

    void clear() {
        waiting.clear();
    }
}
