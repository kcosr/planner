package dev.planner.app;

import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

public class PlannerMessagesTest {
    private String request(String id, String value) throws Exception {
        return new JSONObject().put("id", id).put("method", "edit")
                .put("body", new JSONObject().put("value", value)).toString();
    }

    private String chunk(String id, String value, int offset, boolean done) throws Exception {
        return new JSONObject().put("id", id).put("offset", offset).put("done", done).put("chunk", value).toString();
    }

    @Test public void independentUploadsKeepFullUnicodeValues() throws Exception {
        var page = new PlannerMessages();
        String text = "A🎨\nΔ".repeat(20000);
        String wire = request("one", text);
        for (int offset = 0; offset < wire.length(); offset += PlannerMessages.CHUNK) {
            int end = Math.min(wire.length(), offset + PlannerMessages.CHUNK);
            var decoded = page.receive(chunk("one", wire.substring(offset, end), offset, end == wire.length()), 1);
            if (end == wire.length()) {
                assertEquals("edit", decoded.method());
                assertEquals(text, decoded.body().getString("value"));
            } else {
                assertNull(decoded);
                assertEquals("hi", page.receive(request("two", "hi"), 2).body().getString("value"));
            }
        }
    }

    @Test public void rejectMissingChunksMismatchesAndStaleData() throws Exception {
        var page = new PlannerMessages();
        assertNull(page.receive("{}", 1));
        assertNull(page.receive(request("", "Bad"), 1));
        assertNull(page.receive(chunk("x", "{", 0, false), 1));
        assertNull(page.receive(chunk("x", "}", 3, true), 2).body());
        assertNull(page.receive(chunk("x", request("y", "Bad"), 0, true), 2).body());
        var wire = request("x", "Expired");
        assertNull(page.receive(chunk("x", wire.substring(0, 2), 0, false), 3));
        assertNull(page.receive(chunk("x", wire.substring(2), 2, true), 3 + PlannerMessages.LIFETIME_MS).body());
        assertEquals("ok", page.receive(request("x", "ok"), 4).body().getString("value"));
    }

    @Test public void expiryReleasesAbandonedUploadsAndReplies() throws Exception {
        var page = new PlannerMessages();
        assertFalse(page.pending());
        assertNull(page.receive(chunk("x", "{", 0, false), 10));
        var payload = new JSONObject().put("result", "large".repeat(8000));
        var path = new JSONObject(page.reply("y", payload, 15)).getString("stream");
        assertTrue(page.pending());
        page.expire(10 + PlannerMessages.LIFETIME_MS);
        assertTrue(page.pending());
        page.expire(15 + PlannerMessages.LIFETIME_MS);
        assertFalse(page.pending());
        assertNull(page.open(path, 16 + PlannerMessages.LIFETIME_MS));
    }

    @Test public void streamsAreSingleUseShortLivedAndPageScoped() throws Exception {
        var page = new PlannerMessages();
        String text = "ç😀中文".repeat(32000);
        var large = new JSONObject().put("result", text);
        String path = new JSONObject(page.reply("a", large, 1)).getString("stream");
        assertNull(new PlannerMessages().open(path, 2));
        String encoded = new String(page.open(path, 2).readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(text, new JSONObject(encoded).getString("result"));
        assertNull(page.open(path, 3));
        path = new JSONObject(page.reply("b", large, 4)).getString("stream");
        assertNull(page.open(path, 4 + PlannerMessages.LIFETIME_MS));
        var direct = new JSONObject(page.reply("c", new JSONObject().put("result", true), 5));
        assertEquals("c", direct.getString("id"));
        assertTrue(direct.getBoolean("result"));
    }
}
