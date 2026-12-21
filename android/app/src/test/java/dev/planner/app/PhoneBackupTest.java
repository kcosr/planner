package dev.planner.app;

import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.UUID;

import static org.junit.Assert.*;

public final class PhoneBackupTest {
    private static final String PHRASE = "violet / 雪 / ㊙ / morning";

    @Test public void restoreDetachedCopyThroughNativeRules() throws Exception {
        var empty = new JSONObject();
        var plan = Engine.apply(null, "init", new JSONObject().put("zone", "America/New_York"));
        var snapshot = Engine.apply(plan.state(), "snapshot", empty).object();
        String id = UUID.randomUUID().toString();
        var task = new JSONObject().put("list_id", snapshot.getJSONArray("lists").getJSONObject(0).getString("id"))
                .put("title", "Keep the local draft").put("id", id).put("notes", "Offline at 11:15 🛫");
        var step = new JSONObject().put("name", "create_task").put("arguments", task);
        var batch = new JSONObject().put("steps", new org.json.JSONArray().put(step));
        var edit = new JSONObject().put("operation_id", UUID.randomUUID().toString())
                .put("action", "batch").put("body", batch);
        var saved = Engine.apply(plan.state(), "edit", edit);
        var detached = Engine.apply(saved.state(), "detach", empty);
        byte[] file = PhoneBackup.seal(detached.state(), PHRASE);
        assertEquals(detached.state().length + PhoneBackup.OVERHEAD, file.length);
        assertFalse(new String(file, StandardCharsets.ISO_8859_1).contains("Keep the local draft"));
        var restored = Engine.apply(PhoneBackup.open(file, PHRASE), "detach", empty);
        assertEquals("local", restored.status().getString("mode"));
        assertNotEquals(snapshot.getString("epoch"), restored.status().getString("epoch"));
        assertEquals(0, restored.status().getInt("pending"));
        var copy = Engine.apply(restored.state(), "snapshot", empty).object();
        var row = copy.getJSONArray("items").getJSONObject(0);
        assertEquals(id, row.getString("id"));
        assertEquals(task.getString("notes"), row.getString("notes"));
        assertEquals("America/New_York", copy.getJSONObject("settings").getString("zone"));
    }

    @Test public void rejectIncompleteFilesOrIncorrectPassphraseBeforeImport() throws Exception {
        byte[] body = "Planner phone data".getBytes(StandardCharsets.UTF_8);
        assertThrows(GeneralSecurityException.class, () -> PhoneBackup.seal(body, "short"));
        byte[] first = PhoneBackup.seal(body, PHRASE), second = PhoneBackup.seal(body, PHRASE);
        assertFalse(Arrays.equals(first, second));
        assertThrows(IOException.class, () -> PhoneBackup.open(new byte[120], PHRASE));
        assertThrows(GeneralSecurityException.class, () -> PhoneBackup.open(first, PHRASE + "!"));
        assertThrows(GeneralSecurityException.class, () -> PhoneBackup.open(Arrays.copyOf(first, first.length - 1), PHRASE));
        first[first.length - 1] ^= 1;
        assertThrows(GeneralSecurityException.class, () -> PhoneBackup.open(first, PHRASE));
    }
}
