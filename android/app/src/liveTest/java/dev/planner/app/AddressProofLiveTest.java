package dev.planner.app;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.*;

/** Check the Android client against the real service and disposable registrations. */
public final class AddressProofLiveTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();

    @Test(timeout = 45_000) public void verifiesOnlyThePairedPhoneIncludingAfterRevocation() throws Exception {
        var builder = new ProcessBuilder(System.getProperty("planner.binary"), "--database",
                folder.getRoot().toPath().resolve("proof.sqlite").toString(), "serve", "--listen", "127.0.0.1:0");
        builder.environment().remove("PLANNER_ORIGIN");
        builder.redirectError(ProcessBuilder.Redirect.INHERIT);
        var server = builder.start();
        try (var output = new BufferedReader(new InputStreamReader(server.getInputStream(), StandardCharsets.UTF_8))) {
            String code = output.readLine().split(" ")[2];
            var origin = PlannerApi.origin(output.readLine().split(" ")[2]);
            var phone = PlannerApi.pair(origin, "Proof test", code);
            var active = AddressProof.check(origin, phone);
            var pull = PlannerApi.pull(origin, phone, null);
            assertEquals(new AddressProof.Result(pull.getString("epoch"), pull.getLong("seq"), false), active);

            var wrongKey = new PlannerApi.Identity(phone.id(), "different_key");
            var unknown = new PlannerApi.Identity(UUID.randomUUID().toString(), phone.token());
            var wrong = assertThrows(AddressProof.Failure.class, () -> AddressProof.check(origin, wrongKey));
            var missing = assertThrows(AddressProof.Failure.class, () -> AddressProof.check(origin, unknown));
            assertEquals(missing.getMessage(), wrong.getMessage());

            PlannerApi.revoke(origin, phone);
            assertEquals(new AddressProof.Result(active.epoch(), active.seq(), true), AddressProof.check(origin, phone));
            assertThrows(AddressProof.Failure.class, () -> AddressProof.check(origin, wrongKey));
            assertEquals(401, assertThrows(PlannerApi.Rejected.class, () -> PlannerApi.pull(origin, phone, null)).status);
        } finally {
            server.destroy();
            if (!server.waitFor(5, TimeUnit.SECONDS)) server.destroyForcibly();
        }
    }
}
