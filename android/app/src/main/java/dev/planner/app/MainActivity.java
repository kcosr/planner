package dev.planner.app;

import android.Manifest;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import org.json.JSONException;

import java.io.IOException;
import java.net.URI;
import java.security.GeneralSecurityException;
import java.text.DateFormat;
import java.util.Date;
import java.util.UUID;

public final class MainActivity extends ComponentActivity implements PlannerBrowser.Host {
    private PlannerBrowser browser;
    private View panel, holder;
    private TextView title, problem, details;
    private EditText server, name, code;
    private UUID pendingItem;
    private final SharedText shares = new SharedText();
    private boolean working, refreshing, refreshAgain, resumed;
    private final ConnectivityManager.NetworkCallback network = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) {
            runOnUiThread(() -> { if (!isDestroyed() && browser != null) refresh(); });
        }
    };

    private final OnBackPressedCallback back = new OnBackPressedCallback(false) {
        @Override public void handleOnBackPressed() {
            if (browser == null || working) return;
            if (panel.getVisibility() == View.VISIBLE) showBrowser();
            else browser.back();
        }
    };

    private final androidx.activity.result.ActivityResultLauncher<String> notifyPermission =
            registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> status());

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        EdgeToEdge.enable(this);
        setContentView(R.layout.activity_main);
        View screen = findViewById(R.id.screen);
        ViewCompat.setOnApplyWindowInsetsListener(screen, (view, insets) -> {
            var p = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(p.left, p.top, p.right, p.bottom);
            return insets.inset(p.left, p.top, p.right, p.bottom);
        });
        ViewCompat.requestApplyInsets(screen);
        getOnBackPressedDispatcher().addCallback(this, back);
        panel = findViewById(R.id.panel);
        holder = findViewById(R.id.browser);
        title = findViewById(R.id.title);
        problem = findViewById(R.id.problem);
        details = findViewById(R.id.details);
        server = findViewById(R.id.server);
        code = findViewById(R.id.code);
        name = findViewById(R.id.name);
        name.setText(Build.MODEL);
        findViewById(R.id.pair).setOnClickListener(v -> pair());
        code.setOnEditorActionListener((field, action, key) -> {
            if (action != EditorInfo.IME_ACTION_DONE) return false;
            pair();
            return true;
        });
        findViewById(R.id.open).setOnClickListener(v -> {
            if (browser == null) connect(null, null, null);
            else showBrowser();
        });
        findViewById(R.id.unpair).setOnClickListener(v -> confirmUnpair(false));
        findViewById(R.id.refresh).setOnClickListener(v -> refresh());
        CompoundButton background = findViewById(R.id.background);
        background.setOnCheckedChangeListener((button, enabled) -> {
            if (enabled == Reminders.background(this)) return;
            Reminders.setBackground(getApplicationContext(), enabled);
            message(0);
            status();
            if (enabled) refresh();
        });
        findViewById(R.id.notifications).setOnClickListener(v -> openSettings(
                new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())));
        View timing = findViewById(R.id.timing);
        if (Build.VERSION.SDK_INT >= 31) {
            timing.setOnClickListener(v -> openSettings(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                    .setData(Uri.fromParts("package", getPackageName(), null))));
        } else timing.setVisibility(View.GONE);
        Reminders.setup(this);
        Intent launch = getIntent();
        if (Intent.ACTION_SEND.equals(launch.getAction())) {
            if (state == null) receiveShare(launch);
        } else pendingItem = alertItem(launch);
        if (Device.current(this) == null) pairing(0);
        else connect(null, null, null);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            if (receiveShare(intent) && !working) {
                if (browser == null) connect(null, null, null);
                else {
                    showBrowser();
                    browser.deliverShare();
                }
            }
            return;
        }
        UUID item = alertItem(intent);
        if (item == null) return;
        if (browser == null || working) pendingItem = item;
        else {
            showBrowser();
            browser.select(item);
        }
    }

    private boolean receiveShare(Intent intent) {
        // Returning from Recents must not replay the share that opened Planner.
        setIntent(new Intent(Intent.ACTION_MAIN));
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        int message = Device.current(this) == null ? R.string.share_pair : shares.accept(intent);
        if (message != 0) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        return message == 0;
    }

    @Override public String takeShare() {
        return shares.take();
    }

    private UUID alertItem(Intent intent) {
        Uri value = intent.getData();
        if (value == null || !"planner".equals(value.getScheme()) || !"alert".equals(value.getHost())
                || value.getLastPathSegment() == null) return null;
        try {
            return UUID.fromString(value.getLastPathSegment());
        } catch (IllegalArgumentException invalid) {
            return null;
        }
    }

    private void openSettings(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException unavailable) {
            Toast.makeText(this, R.string.settings_missing, Toast.LENGTH_LONG).show();
        }
    }

    private void destroyBrowser() {
        if (browser != null) browser.close();
        browser = null;
        back.setEnabled(false);
    }

    @Override protected void onDestroy() {
        destroyBrowser();
        super.onDestroy();
    }

    @Override protected void onStart() {
        super.onStart();
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(network);
    }

    @Override protected void onStop() {
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network);
        super.onStop();
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        Reminders.screen(getApplicationContext(), browser != null && panel.getVisibility() == View.GONE);
        if (working) return;
        if ((browser != null || findViewById(R.id.device).isShown()) && Device.current(this) == null) {
            pairing(R.string.revoked);
        } else if (Device.current(this) != null) {
            Reminders.recheck(getApplicationContext(), () -> {});
            status();
            refresh();
        }
    }

    @Override protected void onPause() {
        resumed = false;
        Reminders.screen(getApplicationContext(), false);
        super.onPause();
    }

    private void pair() {
        if (working) return;
        URI url;
        try {
            url = PlannerApi.origin(server.getText().toString());
        } catch (IllegalArgumentException invalid) {
            server.setError(getString(R.string.invalid_origin));
            server.requestFocus();
            return;
        }
        for (EditText field : new EditText[] {name, code}) {
            if (field.getText().toString().trim().isEmpty()) {
                field.setError(getString(R.string.required));
                field.requestFocus();
                return;
            }
        }
        String value = code.getText().toString().trim();
        code.setText("");
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(code.getWindowToken(), 0);
        connect(url, name.getText().toString().trim(), value);
    }

    private void connect(URI origin, String label, String pairingCode) {
        busy();
        destroyBrowser();
        var app = getApplicationContext();
        RefreshJob.NETWORK.execute(() -> {
            Device device = Device.current(app);
            int issue;
            try {
                if (device == null && pairingCode != null) {
                    var identity = PlannerApi.pair(origin, label, pairingCode);
                    device = Device.save(app, origin, identity);
                }
                if (device == null) {
                    runOnUiThread(() -> pairing(R.string.revoked));
                    return;
                }
                RefreshJob.schedule(app);
                RefreshJob.soon(app);
                Reminders.recheck(app, () -> {});
                var saved = device;
                String cookie = PlannerApi.session(saved.origin(), saved.credential(app).token());
                runOnUiThread(() -> start(saved, cookie));
                return;
            } catch (PlannerApi.Rejected response) {
                if (response.status == 401 && device != null) {
                    Reminders.clear(app);
                    issue = R.string.revoked;
                } else if (device == null && response.status >= 400 && response.status < 500) {
                    issue = R.string.pair_denied;
                } else issue = R.string.session_error;
            } catch (GeneralSecurityException unreadable) {
                issue = R.string.credential_error;
            } catch (IOException offline) {
                issue = R.string.connect_failed;
            } catch (JSONException | IllegalArgumentException invalid) {
                issue = R.string.format_error;
            }
            int message = issue;
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                if (Device.current(this) == null) pairing(message);
                else devicePanel(message);
            });
        });
    }

    private void start(Device device, String cookie) {
        if (isDestroyed() || isFinishing()) return;
        if (!device.equals(Device.current(this))) {
            pairing(R.string.revoked);
            return;
        }
        browser = new PlannerBrowser(this, findViewById(R.id.browser), device.origin(), this);
        browser.start(cookie, pendingItem);
        pendingItem = null;
    }

    @Override public void opened() {
        showBrowser();
        refresh();
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !Device.storage(this).getBoolean("asked", false)) {
            Device.storage(this).edit().putBoolean("asked", true).apply();
            notifyPermission.launch(Manifest.permission.POST_NOTIFICATIONS);
        }
    }

    @Override public void failed() {
        destroyBrowser();
        devicePanel(R.string.connect_failed);
    }

    @Override public void leave() {
        if (working || isFinishing() || panel.getVisibility() == View.VISIBLE) return;
        // Let Android finish the activity or move its task to the background.
        // Restore the callback in case the same activity resumes from Recents.
        back.setEnabled(false);
        try {
            getOnBackPressedDispatcher().onBackPressed();
        } finally {
            back.setEnabled(!isFinishing() && browser != null);
        }
    }

    @Override public void settings() {
        devicePanel(0);
        refresh();
    }

    // Collapse a burst of edits to one in-flight request and one follow-up.
    @Override public void refresh() {
        if (working || isDestroyed()) return;
        // A visible WebView can still ask native code to verify its pairing
        // after a 401, even when background delivery has been turned off.
        if (!resumed && !Reminders.background(this)) return;
        if (refreshing) {
            refreshAgain = true;
            return;
        }
        refreshing = true;
        findViewById(R.id.refresh).setEnabled(false);
        var app = getApplicationContext();
        RefreshJob.NETWORK.execute(() -> {
            int result = RefreshJob.refresh(app);
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                refreshing = false;
                findViewById(R.id.refresh).setEnabled(Reminders.background(this));
                if (working) return;
                if (result == R.string.revoked) pairing(result);
                else {
                    if (panel.getVisibility() == View.VISIBLE) {
                        if (Reminders.background(this)) message(result);
                        status();
                    }
                    if (refreshAgain) {
                        refreshAgain = false;
                        refresh();
                    }
                }
            });
        });
    }

    private void confirmUnpair(boolean local) {
        new AlertDialog.Builder(this)
                .setTitle(local ? R.string.forget_phone : R.string.unpair)
                .setMessage(local ? R.string.cant_revoke : R.string.unpair_prompt)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(local ? R.string.forget_phone : R.string.unpair, (dialog, button) -> {
                    busy();
                    var app = getApplicationContext();
                    RefreshJob.NETWORK.execute(() -> {
                        var device = Device.current(app);
                        boolean confirmed = device == null || local;
                        if (!confirmed) {
                            try {
                                PlannerApi.revoke(device.origin(), device.credential(app));
                                confirmed = true;
                            } catch (PlannerApi.Rejected error) {
                                confirmed = error.status == 401;
                            } catch (IOException | JSONException | GeneralSecurityException ignored) {
                                // Let the owner explicitly choose local removal while offline.
                            }
                        }
                        if (confirmed) Reminders.clear(app);
                        runOnUiThread(() -> {
                            if (isDestroyed()) return;
                            if (Device.current(this) == null) pairing(0);
                            else {
                                devicePanel(R.string.connect_failed);
                                confirmUnpair(true);
                            }
                        });
                    });
                }).show();
    }

    private void busy() {
        working = true;
        screen(R.string.connecting, 0, 0);
    }

    private void pairing(int issue) {
        destroyBrowser();
        shares.clear();
        PlannerBrowser.clearStorage(this);
        working = false;
        pendingItem = null;
        screen(R.string.pair_heading, issue, R.id.setup);
    }

    private void devicePanel(int issue) {
        working = false;
        screen(R.string.this_phone, issue, R.id.device);
        ((TextView) findViewById(R.id.open)).setText(browser == null ? R.string.retry : R.string.open);
        status();
    }

    private void status() {
        Device device = Device.current(this);
        if (device == null) return;
        boolean background = Reminders.background(this);
        ((CompoundButton) findViewById(R.id.background)).setChecked(background);
        findViewById(R.id.refresh).setEnabled(background && !refreshing);
        if (!background) {
            details.setText(getString(R.string.background_off, device.origin()));
            return;
        }
        var settings = Device.storage(this);
        var date = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT);
        long refreshed = settings.getLong("refreshed", 0);
        String snapshot = refreshed == 0 ? getString(R.string.no_snapshot) : getString(R.string.snapshot,
                date.format(new Date(refreshed)), date.format(new Date(settings.getLong("through", 0))));
        String delivery = refreshed == 0 ? "" : getString(settings.getBoolean("enabled", false)
                ? R.string.planner_on : R.string.planner_paused) + "\n";
        String summary = device.origin() + "\n\n" + snapshot + "\n\n" + delivery
                + getString(Reminders.allowed(this) ? R.string.notifications_allowed : R.string.notifications_blocked)
                + "\n" + getString(Reminders.precise(this) ? R.string.exact : R.string.inexact);
        details.setText(summary);
    }

    private void message(int issue) {
        problem.setVisibility(issue == 0 ? View.GONE : View.VISIBLE);
        if (issue != 0) problem.setText(issue);
    }

    private void screen(int heading, int issue, int visible) {
        Reminders.screen(getApplicationContext(), false);
        panel.setVisibility(View.VISIBLE);
        holder.setVisibility(View.GONE);
        title.setText(heading);
        message(issue);
        findViewById(R.id.setup).setVisibility(visible == R.id.setup ? View.VISIBLE : View.GONE);
        findViewById(R.id.device).setVisibility(visible == R.id.device ? View.VISIBLE : View.GONE);
    }

    private void showBrowser() {
        working = false;
        back.setEnabled(true);
        panel.setVisibility(View.GONE);
        holder.setVisibility(View.VISIBLE);
        Reminders.screen(getApplicationContext(), resumed);
    }
}
