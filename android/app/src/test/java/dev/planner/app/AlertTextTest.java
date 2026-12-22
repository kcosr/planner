package dev.planner.app;

import org.junit.Test;

import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;

public final class AlertTextTest {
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
