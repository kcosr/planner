package dev.planner.app;

import org.json.JSONObject;
import org.junit.Test;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

public final class AlertLinkTest {
    private static final String ITEM = "cafebabe-0000-4000-8000-012345678901";
    private static final String ALERT = ITEM + "::2027-01-14:1799917200000";

    @Test public void anItemLinkOpensTheItem() {
        var link = AlertLink.read(ITEM, null, null, "snooze");
        assertEquals("?item=" + ITEM, link.query());
        assertEquals("window.dispatchEvent(new CustomEvent('planner:open',{detail:\"" + ITEM + "\"}))", link.script());
    }

    @Test public void anAlertLinkNamesOneDeliveryAndView() throws Exception {
        var link = AlertLink.read(ITEM, ALERT, "1799917800000", AlertLink.RESCHEDULE);
        String query = URI.create("https://example.test/" + link.query()).getRawQuery();
        assertEquals("alert=" + ALERT + "&at=1799917800000&view=reschedule",
                URLDecoder.decode(query, StandardCharsets.UTF_8));
        String script = link.script();
        assertTrue(script.contains("'planner:alert'"));
        var detail = new JSONObject(script.substring(script.indexOf("detail:") + 7, script.lastIndexOf("}))")));
        assertEquals(ALERT, detail.getString("id"));
        assertEquals(1799917800000L, detail.getLong("at"));
        assertEquals("reschedule", detail.getString("view"));
        assertFalse(AlertLink.read(ITEM, ALERT, "1", "delete").script().contains("view"));
    }

    @Test public void malformedLinksFromOtherAppsAreIgnored() {
        assertNull(AlertLink.read("not-an-item", null, null, null));
        assertNull(AlertLink.read(null, ALERT, "1", null));
        assertNull(AlertLink.read(ITEM, ALERT, null, null));
        assertNull(AlertLink.read(ITEM, ALERT, "soon", null));
        assertNull(AlertLink.read(ITEM, "'}))</script>", "1", null));
        assertNull(AlertLink.read(ITEM, "a".repeat(201), "1", null));
        assertNull(AlertLink.read(ITEM, "", "1", null));
    }
}
