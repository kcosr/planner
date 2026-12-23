package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.net.URI;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import javax.net.ssl.SSLHandshakeException;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.Assert.*;

public final class AddressProofTest {
    private static final PlannerApi.Identity PHONE =
            new PlannerApi.Identity("cafebabe-0000-4000-8000-012345678901", "private_test_key");
    private static final String EPOCH = "10203040-1234-4abc-aabc-abcdef012345";
    private static final long SEQ = 9_007_199_254_740_993L;

    @Test public void sharedRustVectorsValidateTheTestPeer() throws Exception {
        JSONObject vectors;
        try (var stream = AddressProofTest.class.getResourceAsStream("/address-proof.json")) {
            assertNotNull(stream);
            vectors = new JSONObject(new String(stream.readAllBytes(), UTF_8));
        }
        var request = new TestServer.Request("POST", "/api/sync/verify", Map.of("X-Planner", "1"),
                vectors.getJSONObject("request").toString());
        var device = new PlannerApi.Identity(PHONE.id(), vectors.getString("token"));
        for (String state : List.of("active", "revoked")) {
            var expected = vectors.getJSONObject(state);
            var reply = ProofServer.verified(request, device, expected.getString("epoch"),
                    expected.getLong("seq"), expected.getBoolean("revoked"));
            assertEquals(expected.getString("proof"), new JSONObject(reply.body()).getString("proof"));
        }
    }

    @Test public void freshChallengeAuthenticatesBothStatesAndRejectsReplayedResponse() throws Exception {
        var seen = new CopyOnWriteArrayList<TestServer.Request>();
        var saved = new AtomicReference<TestServer.Reply>();
        try (var server = new TestServer(request -> {
            seen.add(request);
            if (seen.size() == 2) return saved.get();
            saved.set(ProofServer.verified(request, PHONE, EPOCH, SEQ, seen.size() == 3));
            return saved.get();
        })) {
            assertEquals(new AddressProof.Result(EPOCH, SEQ, false), AddressProof.check(server.origin(), PHONE));
            assertThrows(AddressProof.Failure.class, () -> AddressProof.check(server.origin(), PHONE));
            assertEquals(new AddressProof.Result(EPOCH, SEQ, true), AddressProof.check(server.origin(), PHONE));
        }

        assertEquals(3, seen.size());
        var nonces = new HashSet<String>();
        for (var request : seen) {
            assertFalse(request.body().contains(PHONE.token()));
            assertNull(request.headers().get("Authorization"));
            assertNull(request.headers().get("Cookie"));
            var body = new JSONObject(request.body());
            assertTrue(nonces.add(body.getString("nonce")));
            assertTrue(Math.abs(System.currentTimeMillis() / 1000 - body.getLong("issued_at")) < 300);
        }
    }

    @Test public void alteredOrAmbiguousFieldsNeverEstablishServerState() throws Exception {
        for (var field : List.of(
                Map.entry("epoch", PHONE.id()), Map.entry("epoch", "bad-id"),
                Map.entry("revoked", true), Map.entry("revoked", "false"),
                Map.entry("seq", SEQ - 1), Map.entry("seq", Long.toString(SEQ)),
                Map.entry("seq", -1), Map.entry("unexpected", true), Map.entry("proof", "0".repeat(64)))) {
            try (var server = new TestServer(request -> {
                var valid = ProofServer.verified(request, PHONE, EPOCH, SEQ, false);
                try {
                    return TestServer.Reply.json(new JSONObject(valid.body())
                            .put(field.getKey(), field.getValue()).toString());
                } catch (JSONException e) {
                    throw new AssertionError(e);
                }
            })) {
                assertThrows(field.getKey(), AddressProof.Failure.class, () -> AddressProof.check(server.origin(), PHONE));
            }
        }
    }

    @Test public void validProofCannotExcuseOversizeOrTrailingContent() throws Exception {
        var calls = new AtomicInteger();
        try (var server = new TestServer(request -> {
            var signed = ProofServer.verified(request, PHONE, EPOCH, SEQ, false).body();
            return TestServer.Reply.json(calls.incrementAndGet() == 1 ? " ".repeat(8192) + signed : signed + "{}");
        })) {
            assertThrows(AddressProof.Failure.class, () -> AddressProof.check(server.origin(), PHONE));
            assertThrows(AddressProof.Failure.class, () -> AddressProof.check(server.origin(), PHONE));
        }
    }

    @Test public void malformedAndRedirectResponsesAreUnverified() throws Exception {
        var responses = List.of(TestServer.Reply.json("not JSON"), TestServer.Reply.json("{}"),
                TestServer.Reply.json("{\"nested\":" + "[".repeat(1600) + "]".repeat(1600) + "}"),
                new TestServer.Reply(307, "Location: /unexpected", ""),
                new TestServer.Reply(401, "", "revoked"));
        var calls = new AtomicInteger();
        try (var server = new TestServer(request -> responses.get(calls.getAndIncrement()))) {
            for (int i = 0; i < responses.size(); i++) {
                assertThrows(AddressProof.Failure.class, () -> AddressProof.check(server.origin(), PHONE));
                assertEquals(i + 1, calls.get());
            }
        }
    }

    @Test public void oldServerAndTemporaryFailuresAreDistinguishedWithoutReflectingUntrustedText() throws Exception {
        var status = new AtomicInteger();
        try (var server = new TestServer(request -> new TestServer.Reply(status.get(), "", "untrusted"))) {
            status.set(403);
            var forbidden = assertThrows(AddressProof.Failure.class, () -> AddressProof.check(server.origin(), PHONE));
            assertTrue(forbidden.getMessage().contains("origin setting"));
            assertFalse(forbidden.getMessage().contains("untrusted"));
            for (int code : new int[]{404, 405}) {
                status.set(code);
                var error = assertThrows(AddressProof.Failure.class, () -> AddressProof.check(server.origin(), PHONE));
                assertTrue(error.getMessage().contains("update Planner"));
                assertFalse(error.getMessage().contains("untrusted"));
            }
            for (int code : new int[]{407, 408, 429, 502, 503}) {
                status.set(code);
                var error = assertThrows(IOException.class, () -> AddressProof.check(server.origin(), PHONE));
                assertFalse(error instanceof AddressProof.Failure);
                assertFalse(error instanceof PlannerApi.Rejected);
                assertFalse(error.getMessage().contains("untrusted"));
            }
        }
    }

    @Test public void certificateFailureNeverDowngradesToHttp() {
        var route = new HttpRoute();
        var origin = URI.create("https://planner.invalid");
        var attempts = new AtomicInteger();
        try {
            var error = assertThrows(AddressProof.Failure.class, () -> route.run(origin, url -> {
                assertEquals("https", url.getProtocol());
                attempts.incrementAndGet();
                throw new SSLHandshakeException("untrusted");
            }, () -> AddressProof.check(origin, PHONE)));
            assertEquals(1, attempts.get());
            assertFalse(error.getMessage().contains("untrusted"));
        } finally {
            route.retire(Runnable::run);
        }
    }
}
