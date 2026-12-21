package dev.planner.app;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/** Version 1 archives contain a private, detached plan. Never the network credential. */
final class PhoneBackup {
    private static final byte[] MAGIC = "Planner backup 1\n".getBytes(StandardCharsets.US_ASCII);
    private static final int SALT = 16, IV = 12, HEADER = MAGIC.length + SALT + IV;

    static final int OVERHEAD = HEADER + 16;

    private static Cipher cipher(char[] password, byte[] header, int mode) throws GeneralSecurityException {
        byte[] salt = Arrays.copyOfRange(header, MAGIC.length, MAGIC.length + SALT);
        var params = new PBEKeySpec(password, salt, 600_000, 256);
        Arrays.fill(password, '\0');
        try {
            var factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            byte[] key = factory.generateSecret(params).getEncoded();
            try {
                Cipher box = Cipher.getInstance("AES/GCM/NoPadding");
                var iv = new GCMParameterSpec(128, header, HEADER - IV, IV);
                box.init(mode, new SecretKeySpec(key, "AES"), iv);
                box.updateAAD(header);
                return box;
            } finally {
                Arrays.fill(key, (byte) 0);
            }
        } finally {
            params.clearPassword();
        }
    }

    static byte[] seal(byte[] plan, String phrase) throws GeneralSecurityException {
        if (phrase.length() < 12) throw new GeneralSecurityException("Use at least 12 characters.");
        byte[] header = new byte[HEADER];
        new SecureRandom().nextBytes(header);
        System.arraycopy(MAGIC, 0, header, 0, MAGIC.length);
        Cipher box = cipher(phrase.toCharArray(), header, Cipher.ENCRYPT_MODE);
        byte[] output = Arrays.copyOf(header, HEADER + box.getOutputSize(plan.length));
        int size = box.doFinal(plan, 0, plan.length, output, HEADER);
        return HEADER + size == output.length ? output : Arrays.copyOf(output, HEADER + size);
    }

    static byte[] open(byte[] archive, String phrase) throws IOException, GeneralSecurityException {
        if (archive.length <= HEADER + 16 || !Arrays.equals(MAGIC, Arrays.copyOf(archive, MAGIC.length))) {
            throw new IOException("Choose a Planner phone backup.");
        }
        Cipher box = cipher(phrase.toCharArray(), Arrays.copyOf(archive, HEADER), Cipher.DECRYPT_MODE);
        return box.doFinal(archive, HEADER, archive.length - HEADER);
    }
}
