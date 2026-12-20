package dev.planner.app;

import org.json.JSONObject;
import org.junit.Test;

import java.net.URI;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.*;

public final class PlannerApiTest {
    @Test public void lanAndTlsUseFullyQualifiedOrigins() {
        assertEquals("http://192.168.20.8:8091", PlannerApi.origin(" http://192.168.20.8:8091/ ").toString());
        assertEquals("http://planner.lan", PlannerApi.origin("http://Planner.LAN:80").toString());
        assertEquals("https://planner", PlannerApi.origin("HTTPS://planner:443/").toString());
        assertEquals("http://[fd00::2]:8080", PlannerApi.origin("http://[fd00::2]:8080").toString());
    }

    @Test public void pairingRequiresAnOriginAndNavigationIsRestrictedToIt() {
        for (String bad : new String[] {"", "192.168.1.2", "https://a.invalid:", "http://x:65536",
                "http://x:0", "http://z#id", "http://a?test", "file:///tmp", "http://x@a",
                "http://x:secret@a", "http://x/path", "https://x//", "http://x/%2F"}) {
            assertThrows(bad, IllegalArgumentException.class, () -> PlannerApi.origin(bad));
        }
        URI original = PlannerApi.origin("http://planner");
        assertTrue(PlannerApi.sameOrigin(original, "http://PLANNER:80/?item=uuid#agenda"));
        for (String bad : new String[] {"http://planner:8081", "https://planner/path",
                "http://planner@external.host", "http://planner.example", "//planner", "javascript:void(0)",
                "data:text/html,x", "http://other@planner", "invalid url"}) {
            assertFalse(bad, PlannerApi.sameOrigin(original, bad));
        }
    }

    @Test public void apiUsesDeviceBearerOnlyForNativeCalls() throws Exception {
        List<String> requests = new CopyOnWriteArrayList<>();
        var id = "cafebabe-0000-4000-8000-012345678901";
        try (var server = new TestServer(req -> {
            requests.add(req.path() + ":" + req.headers().get("Authorization") + ":"
                    + req.headers().get("X-Planner") + ":" + req.method() + ":" + req.body());
            if (req.path().equals("/api/pair")) {
                return TestServer.Reply.json("{\"id\":\"" + id + "\",\"token\":\"token_1\"}");
            }
            if (req.path().equals("/api/session")) {
                return new TestServer.Reply(200, "Set-Cookie: planner_session=web", "{}");
            }
            return TestServer.Reply.json("{}");
        })) {
            URI origin = server.origin();
            var device = PlannerApi.pair(origin, "Pixel ♪", "010011");
            assertEquals(id, device.id());
            assertFalse(device.toString().contains(device.token()));
            assertEquals("planner_session=web", PlannerApi.session(origin, device.token()));
            assertEquals("{}", PlannerApi.alarms(origin, device.token()));
            PlannerApi.revoke(origin, device);
            assertEquals(4, requests.size());
            assertTrue(requests.get(0).startsWith("/api/pair:null:1:POST:"));
            var pair = new JSONObject(requests.get(0).substring("/api/pair:null:1:POST:".length()));
            assertTrue(pair.getBoolean("native"));
            assertEquals("Pixel ♪", pair.getString("name"));
            assertEquals("010011", pair.getString("code"));
            assertEquals(Arrays.asList("/api/session:Bearer token_1:1:POST:{}",
                            "/api/alarms:Bearer token_1:null:GET:",
                            "/api/revoke:Bearer token_1:1:POST:{\"id\":\"" + id + "\"}"),
                    requests.subList(1, 4));

        }
    }

    @Test public void refusesRedirectsAndDistinguishesRevocationFromOutage() throws Exception {
        AtomicInteger count = new AtomicInteger();
        var result = new AtomicInteger();
        try (var server = new TestServer(req -> {
            count.incrementAndGet();
            return new TestServer.Reply(result.get(), "Location: /redirected", "");
        })) {
            URI origin = server.origin();
            for (int status : new int[] {302, 401, 503}) {
                result.set(status);
                var error = assertThrows(PlannerApi.Rejected.class, () -> PlannerApi.alarms(origin, "token_1"));
                assertEquals(status, error.status);
            }
            assertEquals(3, count.get());

        }
    }
}
