package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.Set;

import static org.junit.Assert.assertEquals;

public class PhoneDialogsTest {
    private static JSONArray records(String... ids) throws Exception {
        var items = new JSONArray();
        for (String id : ids) items.put(new JSONObject().put("id", id).put("title", "Review"));
        return items;
    }

    @Test public void noSelectionLeavesPreviouslyDeletedRecordsAbsent() throws Exception {
        var body = PhoneDialogs.importBody("plan", new JSONObject(), records("changed"),
                records("task", "appointment", "list", "tag", "view"), Set.of());
        assertEquals(0, body.getJSONArray("restore").length());
        assertEquals(1, body.getJSONArray("ignore").length());
        assertEquals("changed", body.getJSONArray("ignore").getString(0));
    }

    @Test public void changedListsTagsAndViewsRequireIndividualSelections() throws Exception {
        var differing = records("list", "tag", "view");
        var empty = new JSONObject();
        var missing = new JSONArray();
        var none = PhoneDialogs.importBody("plan", empty, differing, missing, Set.of());
        assertEquals(3, none.getJSONArray("ignore").length());
        var some = PhoneDialogs.importBody("plan", empty, differing, missing, Set.of("list", "view"));
        assertEquals(1, some.getJSONArray("ignore").length());
        assertEquals("tag", some.getJSONArray("ignore").getString(0));
        assertEquals(0, some.getJSONArray("restore").length());
        var all = PhoneDialogs.importBody("plan", empty, differing, missing, Set.of("list", "tag", "view"));
        assertEquals(0, all.getJSONArray("ignore").length());
    }

    @Test public void onlyExplicitlySelectedMissingIdsAreRestored() throws Exception {
        var choices = new JSONObject().put("list", new JSONObject().put("target", "inbox"));
        var body = PhoneDialogs.importBody("plan", choices, records("changed", "other"),
                records("task", "appointment", "list", "tag", "view"), Set.of("changed", "appointment", "view"));
        assertEquals("plan", body.getString("stamp"));
        assertEquals("inbox", body.getJSONObject("choices").getJSONObject("list").getString("target"));
        assertEquals(1, body.getJSONArray("ignore").length());
        assertEquals("other", body.getJSONArray("ignore").getString(0));
        var restore = body.getJSONArray("restore");
        assertEquals(2, restore.length());
        assertEquals("appointment", restore.getString(0));
        assertEquals("view", restore.getString(1));
    }
}
