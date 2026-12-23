package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.SSLException;

import static java.nio.charset.StandardCharsets.US_ASCII;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Authenticate a server before sending a native credential or any plan data. */
final class AddressProof {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final long MAX_AGE_MS = 30_000;
    private static final String UNVERIFIED = "Couldn’t verify this Planner server.";

    record Result(String epoch, long seq, boolean revoked) {}

    // Untrusted responses must never reach local key-loss or revocation handling.
    static final class Failure extends IOException {
        Failure(String message) { super(message); }
    }

    static Result check(URI origin, PlannerApi.Identity credentials) throws IOException {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(credentials.token().getBytes(UTF_8));
            byte[] nonce = new byte[32];
            RANDOM.nextBytes(nonce);
            long started = System.nanoTime();
            long issued = System.currentTimeMillis();
            long seconds = issued / 1000;
            byte[] challenge = uuid(ByteBuffer.allocate(16 + 32 + 8), credentials.id())
                    .put(nonce).putLong(seconds).array();
            var body = new JSONObject().put("device_id", credentials.id()).put("nonce", hex(nonce))
                    .put("issued_at", seconds).put("proof", hex(mac(hash, "request", challenge).doFinal()));
            var reply = PlannerApi.addressCheck(origin, body);

            // The monotonic deadline also applies to slow, trickling HTTP responses.
            // Wall time covers a phone that slept while the call was outstanding.
            long age = System.currentTimeMillis() - issued;
            if (age < 0 || age >= MAX_AGE_MS
                    || System.nanoTime() - started >= TimeUnit.MILLISECONDS.toNanos(MAX_AGE_MS)) {
                throw new Failure("Server verification expired. Try again.");
            }
            Object revision = reply.opt("seq");
            if (reply.length() != 4 || !(reply.opt("epoch") instanceof String epoch)
                    || !(revision instanceof Integer || revision instanceof Long)
                    || !(reply.opt("revoked") instanceof Boolean revoked)
                    || !(reply.opt("proof") instanceof String proof) || proof.length() != 64) {
                throw new Failure(UNVERIFIED);
            }
            long seq = ((Number) revision).longValue();
            byte[] state = uuid(ByteBuffer.allocate(16 + 8 + 1), epoch)
                    .putLong(seq).put((byte) (revoked ? 1 : 0)).array();
            String expected = hex(mac(hash, "response", challenge).doFinal(state));
            if (seq < 1 || !MessageDigest.isEqual(expected.getBytes(US_ASCII), proof.getBytes(US_ASCII))) {
                throw new Failure(UNVERIFIED);
            }
            return new Result(epoch, seq, revoked);
        } catch (PlannerApi.Rejected rejected) {
            int status = rejected.status;
            if (status <= 0 || status == 407 || status == 408 || status == 429 || status >= 500) {
                throw new IOException("Planner is unavailable. Try again.");
            }
            if (status == 403) {
                throw new Failure(UNVERIFIED + " Check whether the server’s origin setting allows this address.");
            }
            if (status == 404 || status == 405) {
                throw new Failure(UNVERIFIED + " Check the address and update Planner on the server.");
            }
            throw new Failure(UNVERIFIED + " Check the address and both clocks.");
        } catch (SSLException invalidCertificate) {
            throw new Failure(UNVERIFIED + " Check the HTTPS certificate.");
        } catch (GeneralSecurityException | JSONException | IllegalArgumentException malformed) {
            throw new Failure(UNVERIFIED);
        }
    }

    private static ByteBuffer uuid(ByteBuffer out, String text) throws Failure {
        UUID value = UUID.fromString(text);
        if (!value.toString().equals(text)) throw new Failure(UNVERIFIED);
        return out.putLong(value.getMostSignificantBits()).putLong(value.getLeastSignificantBits());
    }

    private static Mac mac(byte[] hash, String purpose, byte[] challenge) throws GeneralSecurityException {
        // RFC 5869 HKDF-Expand, one SHA-256 block. The stored hash of the
        // random credential is the PRK. The final byte is the block counter.
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(hash, "HmacSHA256"));
        byte[] key = mac.doFinal(("planner/address/v1/" + purpose + "\u0001").getBytes(US_ASCII));
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        mac.update(challenge);
        return mac;
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            result.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16));
        }
        return result.toString();
    }
}
