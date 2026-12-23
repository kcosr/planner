package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.UUID;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import static java.nio.charset.StandardCharsets.UTF_8;

/** Test peer shared by device and JVM HTTP tests. Never sends a fixed proof. */
final class ProofServer {
    static TestServer.Reply verified(TestServer.Request request, PlannerApi.Identity device,
                                     String epoch, long seq, boolean revoked) {
        try {
            var body = new JSONObject(request.body());
            if (!request.path().equals("/api/sync/verify") || !request.method().equals("POST")
                    || !"1".equals(request.headers().get("X-Planner"))
                    || request.headers().containsKey("Authorization") || request.headers().containsKey("Cookie")
                    || request.headers().containsKey("Origin") || body.length() != 4
                    || !body.getString("device_id").equals(device.id())) {
                throw new IllegalArgumentException("Unexpected verification request");
            }
            var message = new ByteArrayOutputStream();
            var output = new DataOutputStream(message);
            writeId(output, device.id());
            String nonce = body.getString("nonce");
            if (!nonce.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("Invalid nonce");
            for (int i = 0; i < 64; i += 2) output.writeByte(Integer.parseInt(nonce.substring(i, i + 2), 16));
            output.writeLong(body.getLong("issued_at"));
            if (!sign(device, "request", message).equals(body.getString("proof"))) {
                throw new IllegalArgumentException("Invalid client proof");
            }
            writeId(output, epoch);
            output.writeLong(seq);
            output.writeBoolean(revoked);
            return TestServer.Reply.json(new JSONObject().put("epoch", epoch).put("seq", seq)
                    .put("revoked", revoked).put("proof", sign(device, "response", message)).toString());
        } catch (IOException | GeneralSecurityException | JSONException error) {
            throw new IllegalStateException(error);
        }
    }

    private static void writeId(DataOutputStream output, String text) throws IOException {
        var id = UUID.fromString(text);
        output.writeLong(id.getMostSignificantBits());
        output.writeLong(id.getLeastSignificantBits());
    }

    private static String sign(PlannerApi.Identity device, String purpose, ByteArrayOutputStream message)
            throws GeneralSecurityException {
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(device.token().getBytes(UTF_8));
        Mac hmac = Mac.getInstance("HmacSHA256");
        hmac.init(new SecretKeySpec(hash, hmac.getAlgorithm()));
        hmac.update(("planner/address/v1/" + purpose).getBytes(UTF_8));
        hmac.update((byte) 1);
        hmac.init(new SecretKeySpec(hmac.doFinal(), hmac.getAlgorithm()));
        StringBuilder hex = new StringBuilder();
        for (byte b : hmac.doFinal(message.toByteArray())) hex.append(Integer.toHexString((b & 255) + 256), 1, 3);
        return hex.toString();
    }
}
