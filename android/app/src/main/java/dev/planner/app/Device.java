package dev.planner.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Only the native client can open the durable credential. WebView receives a linked cookie. */
record Device(URI origin, String id) {
    private static final String ALIAS = "planner-device";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String CIPHER = "AES/GCM/NoPadding";

    static SharedPreferences storage(Context context) {
        return context.getSharedPreferences("device", Context.MODE_PRIVATE);
    }

    static synchronized Device current(Context context) {
        var storage = storage(context);
        String id = storage.getString("id", null);
        if (id == null) return null;
        return new Device(PlannerApi.origin(storage.getString("origin", "")), id);
    }

    private byte[] binding() {
        return (origin + "\n" + id).getBytes(StandardCharsets.UTF_8);
    }

    static synchronized Device save(Context context, URI origin, PlannerApi.Identity identity)
            throws GeneralSecurityException, IOException {
        var device = new Device(origin, identity.id());
        var key = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        key.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        var seal = Cipher.getInstance(CIPHER);
        seal.init(Cipher.ENCRYPT_MODE, key.generateKey());
        seal.updateAAD(device.binding());
        byte[] ciphertext = seal.doFinal(identity.token().getBytes(StandardCharsets.UTF_8));
        if (!storage(context).edit().clear()
                .putString("id", identity.id()).putString("origin", origin.toString())
                .putString("wrapped", Base64.encodeToString(ciphertext, Base64.NO_WRAP))
                .putString("iv", Base64.encodeToString(seal.getIV(), Base64.NO_WRAP)).commit()) {
            throw new IOException("Pairing did not persist");
        }
        return device;
    }

    private static KeyStore keyStore() throws GeneralSecurityException, IOException {
        var keys = KeyStore.getInstance(KEYSTORE);
        keys.load(null);
        return keys;
    }

    PlannerApi.Identity credential(Context context) throws GeneralSecurityException, IOException {
        SecretKey key = (SecretKey) keyStore().getKey(ALIAS, null);
        if (key == null || !equals(current(context))) throw new GeneralSecurityException();
        var storage = storage(context);
        var open = Cipher.getInstance(CIPHER);
        byte[] iv = Base64.decode(storage.getString("iv", ""), Base64.NO_WRAP);
        open.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        open.updateAAD(binding());
        byte[] wrapped = Base64.decode(storage.getString("wrapped", ""), Base64.NO_WRAP);
        return new PlannerApi.Identity(id, new String(open.doFinal(wrapped), StandardCharsets.UTF_8));
    }

    static synchronized void forget(Context context) {
        // Clear the credential and alarm queue together, even if the key is no longer available.
        if (!storage(context).edit().clear().commit()) context.deleteSharedPreferences("device");
        try {
            keyStore().deleteEntry(ALIAS);
        } catch (GeneralSecurityException | IOException ignored) {
            // No ciphertext remains. The next pairing creates a new key.
        }
    }
}
