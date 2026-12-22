package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;

public final class AlertTextTest {
    @Test public void refreshOnlySkipsReadsWithIdenticalChoicesAndPhoneFormatting() throws Exception {
        var relative = new JSONObject().put("minutes", 10).put("local", "2027-04-01T09:10").put("at", 100);
        var fixed = new JSONObject().put("local", "2027-04-01T12:00").put("at", 200);
        var details = new JSONObject().put("snooze", new JSONArray().put(relative).put(fixed));
        var original = AlertText.displayKey(details, "UTC", false, Locale.US);
        relative.put("at", 101);
        assertEquals(original, AlertText.displayKey(details, "UTC", false, Locale.US));
        assertEquals(101, relative.getInt("at"));
        assertNotEquals(original, AlertText.displayKey(details, "Europe/London", false, Locale.US));
        assertNotEquals(original, AlertText.displayKey(details, "UTC", true, Locale.US));
        assertNotEquals(original, AlertText.displayKey(details, "UTC", false, Locale.FRANCE));
        fixed.put("at", 201);
        assertNotEquals(original, AlertText.displayKey(details, "UTC", false, Locale.US));
        fixed.put("at", 200);
        relative.put("local", "2027-04-01T09:11");
        assertNotEquals(original, AlertText.displayKey(details, "UTC", false, Locale.US));
    }

    @Test public void localTimesIgnoreThePhonesOwnZone() {
        var previous = TimeZone.getDefault();
        try {
            for (String zone : new String[]{"America/New_York", "Asia/Tokyo"}) {
                TimeZone.setDefault(TimeZone.getTimeZone(zone));
                var text = new AlertText(new SimpleDateFormat("h:mm a", Locale.US),
                        new SimpleDateFormat("EEE, MMM d", Locale.US), "Tomorrow");
                assertEquals("6:30 PM", text.when("2027-03-13T18:30", "2027-03-13"));
                // New York skips 2:30 AM on this day. The engine already resolved it.
                assertEquals("Tomorrow, 3:30 AM", text.when("2027-03-14T03:30", "2027-03-13"));
                assertEquals("Mon, Mar 15, 12:05 AM", text.when("2027-03-15T00:05", "2027-03-13"));
                assertEquals("Fri, Dec 31", text.day("2027-12-31"));
            }
        } finally {
            TimeZone.setDefault(previous);
        }
    }
}
