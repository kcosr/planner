package dev.planner.app;

import org.junit.Test;

import java.net.URI;

import static org.junit.Assert.*;

public class ServerAddressesTest {
    private static final URI LAN = URI.create("http://192.168.1.25:4180");
    private static final URI TAIL = URI.create("http://100.100.22.63:4180");

    @Test public void firstAddressIsTheEnrollmentUrlWithAnEditableSuggestion() {
        for (String host : new String[]{"100.64.0.0", "100.99.0.1", "100.120.0.1", "100.127.255.255"}) {
            URI origin = URI.create("http://" + host + ":4180");
            assertEquals(new ServerAddresses(null, origin, "tailscale"), ServerAddresses.restore(origin, null));
        }
        for (String host : new String[]{"100.63.255.255", "100.128.0.0", "100.80.2.test", "[fd00::1]"}) {
            URI origin = URI.create("https://" + host);
            assertEquals(new ServerAddresses(origin, null, "local"), ServerAddresses.restore(origin, null));
        }

        URI named = URI.create("https://planner.example");
        var suggested = ServerAddresses.restore(named, null);
        assertFalse(suggested.both());
        var corrected = ServerAddresses.single(suggested.active(), "tailscale").edit("local", LAN);
        assertEquals("tailscale", corrected.selected());
        assertEquals(named, corrected.active());
        assertEquals(LAN, corrected.other());
        assertEquals(corrected, ServerAddresses.restore(named, corrected.encode()));
    }

    @Test public void addSelectReplaceAndRemoveKeepExactlyTheSelectedDestination() {
        var enrolled = ServerAddresses.restore(LAN, null);
        var two = enrolled.edit("tailscale", TAIL);
        assertEquals(LAN, two.active());
        assertTrue(two.both());
        assertEquals("tailscale", two.otherName());
        var remote = two.select("tailscale");
        assertEquals(TAIL, remote.active());
        assertEquals(two, remote.select("local"));
        assertEquals(remote, ServerAddresses.restore(LAN, remote.encode()));

        URI replacement = URI.create("https://planner.example");
        var edited = remote.edit("local", replacement);
        assertEquals(TAIL, edited.active());
        assertEquals(replacement, edited.other());
        assertEquals(replacement, two.edit("local", replacement).active());
        var only = edited.edit("local", null);
        var reopened = ServerAddresses.restore(LAN, only.encode());
        assertEquals(new ServerAddresses(null, TAIL, "tailscale"), reopened);
        assertFalse(reopened.both());
        assertEquals(LAN, enrolled.active());
    }

    @Test public void rejectUnknownMissingDuplicateAndUnsafeDestinations() {
        var enrolled = ServerAddresses.restore(LAN, null);
        assertThrows(IllegalArgumentException.class, () -> enrolled.select("tailscale"));
        assertThrows(IllegalArgumentException.class, () -> enrolled.select(null));
        assertThrows(IllegalArgumentException.class, () -> enrolled.select(LAN.toString()));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit("unknown", TAIL));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit("local", null));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit("tailscale", TAIL).edit("local", null));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit("tailscale", URI.create("http://x/other")));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit("tailscale", URI.create("https://user@x")));
        assertThrows(IllegalArgumentException.class, () -> new ServerAddresses(
                URI.create("https://example"), URI.create("HTTPS://EXAMPLE:443/"), "local"));
    }

    @Test public void invalidSavedSettingsNeverReconnectToTheOldEnrollmentAddress() {
        for (String saved : new String[]{"", "{}", "{\"selected\":\"local\",\"tailscale\":\"https://x\"}",
                "{\"selected\":\"local\",\"local\":\"http://user@x\"}"}) {
            assertThrows(IllegalStateException.class, () -> ServerAddresses.restore(LAN, saved));
        }
    }
}
