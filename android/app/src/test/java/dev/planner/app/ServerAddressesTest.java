package dev.planner.app;

import org.junit.Test;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.*;

public class ServerAddressesTest {
    private static final URI LAN = URI.create("http://192.168.1.25:4180");
    private static final URI TAIL = URI.create("http://100.100.22.63:4180");

    @Test public void pairingPrefillsOneFieldAndKeepsTheEnrollmentUrl() {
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
        var corrected = suggested.edit(LAN, named);
        assertEquals("tailscale", corrected.selected());
        assertEquals(named, corrected.active());
        assertEquals(LAN, corrected.other());
        assertEquals(corrected, ServerAddresses.restore(named, corrected.encode()));
    }

    @Test public void addSelectReplaceAndRemoveKeepExactlyTheSelectedDestination() {
        var enrolled = ServerAddresses.restore(LAN, null);
        var two = enrolled.edit(LAN, TAIL);
        assertEquals(LAN, two.active());
        assertTrue(two.both());
        assertEquals("tailscale", two.otherName());
        var remote = two.select("tailscale");
        assertEquals(TAIL, remote.active());
        assertEquals(two, remote.select("local"));
        assertEquals(remote, ServerAddresses.restore(LAN, remote.encode()));

        URI replacement = URI.create("https://planner.example");
        var edited = remote.edit(replacement, TAIL);
        assertEquals(TAIL, edited.active());
        assertEquals(replacement, edited.other());
        assertEquals(replacement, two.edit(replacement, TAIL).active());
        var only = edited.edit(null, TAIL);
        var reopened = ServerAddresses.restore(LAN, only.encode());
        assertEquals(new ServerAddresses(null, TAIL, "tailscale"), reopened);
        assertFalse(reopened.both());
        assertEquals(LAN, enrolled.active());
    }

    @Test public void correctingBothFieldsKeepsTheActiveUrlAndDoesNotGuessFromSavedIps() {
        for (String selected : new String[]{"local", "tailscale"}) {
            var reversed = new ServerAddresses(TAIL, LAN, selected);
            var saved = ServerAddresses.restore(LAN, reversed.encode());
            assertEquals(reversed, saved);
            assertEquals(saved, saved.edit(TAIL, LAN));
            var corrected = saved.edit(LAN, TAIL);
            assertEquals(new ServerAddresses(LAN, TAIL, saved.otherName()), corrected);
            assertEquals(saved.active(), corrected.active());
            assertEquals(corrected, ServerAddresses.restore(TAIL, corrected.encode()));
        }
    }

    @Test public void clearingTheActiveFieldUsesTheRemainingAddressAndReaddingKeepsItSelected() {
        var both = new ServerAddresses(LAN, TAIL, "local");
        var away = both.edit(null, TAIL);
        assertEquals(TAIL, away.active());
        assertEquals(both.select("tailscale"), away.edit(LAN, TAIL));
        var home = away.edit(LAN, null);
        assertEquals(LAN, home.active());
        assertEquals(both, home.edit(LAN, TAIL));
        assertEquals(LAN, both.select("tailscale").edit(LAN, null).active());
    }

    @Test public void replacingBothUrlsKeepsTheSelectedFieldUnlessTheActiveUrlMoved() {
        URI house = URI.create("http://192.168.1.26:4180");
        URI vpn = URI.create("https://planner.example");
        var both = new ServerAddresses(LAN, TAIL, "local");
        assertEquals(house, both.edit(house, vpn).active());
        assertEquals(vpn, both.select("tailscale").edit(house, vpn).active());
        assertEquals(LAN, both.edit(house, URI.create("http://192.168.1.25:4180/")).active());
        assertEquals(TAIL, both.select("tailscale").edit(TAIL, vpn).active());
    }

    @Test public void syncDuringSecondCheckRequiresFreshProofsBeforeOneSave() throws Exception {
        var saved = ServerAddresses.restore(URI.create("https://planner.example"), null);
        var updated = saved.edit(LAN, TAIL);
        var checked = new ArrayList<URI>();
        var savedAt = new ArrayList<Long>();
        updated.checkAndSave(saved, url -> {
            checked.add(url);
            // Home answered at 8. The old address syncs to 9 while Tailscale is checked.
            return checked.size() == 1 ? 8 : 9;
        }, through -> {
            if (through < 9) return false;
            savedAt.add(through);
            return true;
        });
        assertEquals(List.of(LAN, TAIL, LAN, TAIL), checked);
        assertEquals(List.of(9L), savedAt);
    }

    @Test public void movingSavedUrlsNeedsNoChecksAndAConcurrentSyncCanOnlyRetryOnce() throws Exception {
        var saved = new ServerAddresses(TAIL, LAN, "local");
        var checked = new ArrayList<URI>();
        ServerAddresses.Check probe = url -> { checked.add(url); return 5; };
        saved.edit(LAN, TAIL).checkAndSave(saved, probe, through -> true);
        assertTrue(checked.isEmpty());
        var other = URI.create("https://planner.example");
        var updated = saved.edit(LAN, other);
        assertThrows(AddressProof.Failure.class, () -> updated.checkAndSave(saved, probe, through -> false));
        assertEquals(List.of(other, other), checked);
    }

    @Test public void rejectUnknownMissingDuplicateAndUnsafeDestinations() {
        var enrolled = ServerAddresses.restore(LAN, null);
        assertThrows(IllegalArgumentException.class, () -> enrolled.select("tailscale"));
        assertThrows(IllegalArgumentException.class, () -> enrolled.select(null));
        assertThrows(IllegalArgumentException.class, () -> enrolled.select(LAN.toString()));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit(null, null));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit(LAN, LAN));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit(LAN, URI.create("http://x/other")));
        assertThrows(IllegalArgumentException.class, () -> enrolled.edit(URI.create("https://user@x"), TAIL));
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
