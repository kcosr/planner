package dev.planner.app;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/** Local authorization for detaching a paired or locked copy. Independent of the server credential. */
final class Recovery {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "planner-recovery";

    private static SharedPreferences settings(Context app) {
        return app.getSharedPreferences("recovery", Context.MODE_PRIVATE);
    }

    static boolean secure(Context app) {
        return app.getSystemService(KeyguardManager.class).isDeviceSecure();
    }

    static String method(Context app) {
        return settings(app).getString("method", "");
    }

    // Provision before the initial download. Android invalidates this key if the device lock
    // is removed, so simply configuring a new lock later cannot release the old plan.
    @SuppressWarnings("deprecation")
    static void setDeviceLock(Context app) throws GeneralSecurityException, IOException {
        var spec = new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= 30) {
            spec.setUserAuthenticationParameters(30, KeyProperties.AUTH_DEVICE_CREDENTIAL);
        } else {
            // Android 10 uses a timed key. Biometric enrollment invalidation
            // applies only to keys requiring authentication for every use.
            spec.setUserAuthenticationValidityDurationSeconds(30);
        }
        var generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(spec.build());
        generator.generateKey();
        save(app, "lock", "", "");
    }

    static boolean authorized(Context app) {
        if (!method(app).equals("lock") || !secure(app)) return false;
        try {
            var keys = KeyStore.getInstance(KEYSTORE);
            keys.load(null);
            SecretKey key = (SecretKey) keys.getKey(ALIAS, null);
            if (key == null) return false;
            // This purpose requires successful device authentication in the last 30 seconds.
            Cipher.getInstance("AES/GCM/NoPadding").init(Cipher.ENCRYPT_MODE, key);
            return true;
        } catch (GeneralSecurityException | IOException | RuntimeException unavailable) {
            return false;
        }
    }

    static void setPassphrase(Context app, String passphrase) throws GeneralSecurityException, IOException {
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        save(app, "phrase", Base64.encodeToString(salt, Base64.NO_WRAP),
                Base64.encodeToString(verifier(passphrase, salt), Base64.NO_WRAP));
    }

    static boolean matches(Context app, String passphrase) {
        if (!method(app).equals("phrase")) return false;
        try {
            byte[] salt = Base64.decode(settings(app).getString("salt", ""), Base64.NO_WRAP);
            byte[] expected = Base64.decode(settings(app).getString("verifier", ""), Base64.NO_WRAP);
            return MessageDigest.isEqual(verifier(passphrase, salt), expected);
        } catch (GeneralSecurityException | RuntimeException unavailable) {
            return false;
        }
    }

    private static byte[] verifier(String passphrase, byte[] salt) throws GeneralSecurityException {
        var spec = new PBEKeySpec(passphrase.toCharArray(), salt, 600_000, 256);
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } finally {
            spec.clearPassword();
        }
    }

    private static void save(Context app, String method, String salt, String verifier) throws IOException {
        if (!settings(app).edit().clear().putString("method", method)
                .putString("salt", salt).putString("verifier", verifier).commit()) {
            throw new IOException("Recovery configuration could not be saved");
        }
    }

    static void skip(Context app) {
        settings(app).edit().clear().putString("method", "skipped").apply();
    }

    static void clear(Context app) {
        settings(app).edit().clear().apply();
        try {
            var keys = KeyStore.getInstance(KEYSTORE);
            keys.load(null);
            keys.deleteEntry(ALIAS);
        } catch (GeneralSecurityException | IOException unavailable) {
            // Authorization also requires the enrollment marker removed above.
        }
    }
}
