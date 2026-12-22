package dev.planner.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

import org.json.JSONObject;

/**
 * Marks work done from a notification on Android 10 and 11. Those versions have
 * no unlock step for a notification button, but they ask for one before they
 * open a screen. This one shows nothing. It asks again if it does start over
 * the lock screen, and saves only after the owner has unlocked the phone.
 */
public final class UnlockActivity extends Activity {
    private boolean asked;

    static Intent intent(Context context, String plan, JSONObject request) {
        // Two taps are separate requests, each with its own screen.
        return AlertReceiver.intent(context, UnlockActivity.class, plan, request)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_MULTIPLE_TASK);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // The system only asks for a screen that is visible.
        setShowWhenLocked(true);
    }

    @Override protected void onResume() {
        super.onResume();
        if (asked) return;
        asked = true;
        var keyguard = getSystemService(KeyguardManager.class);
        if (!locked(keyguard)) save();
        else keyguard.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
            @Override public void onDismissSucceeded() { save(); }
            // Nothing was saved. The notification stays for another try.
            @Override public void onDismissCancelled() { finishAndRemoveTask(); }
            // This is also the answer if the lock screen had just closed.
            @Override public void onDismissError() {
                if (locked(keyguard)) finishAndRemoveTask();
                else save();
            }
        });
    }

    // A swipe or a trusted place needs no credential, like on newer versions.
    private static boolean locked(KeyguardManager keyguard) {
        return keyguard.isKeyguardLocked() && keyguard.isDeviceLocked();
    }

    private void save() {
        AlertReceiver.act(getApplicationContext(), getIntent(), this::finishAndRemoveTask);
    }
}
