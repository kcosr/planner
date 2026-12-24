package dev.planner.app;

import android.Manifest;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebView;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.security.GeneralSecurityException;
import java.text.DateFormat;
import java.time.LocalDate;
import java.util.Date;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

public final class MainActivity extends ComponentActivity implements PlannerBrowser.Host {
    private static final Executor AUTH = Executors.newSingleThreadExecutor();
    private Context app;
    private PlannerBrowser browser;
    private final PhoneDialogs dialogs = new PhoneDialogs(this);
    private final SharedText shares = new SharedText();
    private View panel, holder;
    private TextView title, problem, details;
    private EditText server, name, code;
    private AlertLink pendingLink;
    // Never persist a backup password in saved instance state or an Intent.
    private record Export(String key, boolean original, String phrase) {}
    private Export pendingExport;
    // Authorization belongs to the original plan and action, even after an Android prompt.
    record RecoveryRequest(String key, String mode) {
        static boolean queueReady(JSONObject status) {
            return status.opt("in_flight") instanceof Boolean && status.optJSONArray("conflicts") != null
                    && status.optInt("pending", -1) >= 0 && status.optInt("blocked", -1) >= 0;
        }

        boolean matches(JSONObject status) {
            return !key.isEmpty() && key.equals(status.optString("planKey")) && mode.equals(status.optString("mode"))
                    && (mode.equals("locked") || mode.equals("paired") && queueReady(status));
        }
    }
    private RecoveryRequest pendingRecovery;
    private boolean working, resumed, webProblem, upgrading;
    private String mode, planKey;
    private final Runnable listener = this::changed;
    private final Consumer<JSONObject> alarmListener = alarm -> {
        if (showing()) browser.alert(alarm);
    };
    private final Consumer<String> displayListener = id -> {
        if (!gone() && browser != null && (id == null || resumed && showing())) browser.display(id);
    };

    private final ConnectivityManager.NetworkCallback network = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { Phone.networkChanged(app); }
        @Override public void onLost(Network network) { Phone.networkChanged(app); }
        @Override public void onLinkPropertiesChanged(Network network, LinkProperties link) { Phone.networkChanged(app); }
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) { Phone.networkChanged(app); }
    };

    private final OnBackPressedCallback back = new OnBackPressedCallback(false) {
        @Override public void handleOnBackPressed() {
            if (working) return;
            if (findViewById(R.id.setup).isShown()) closeForm();
            else if (panel.getVisibility() == View.VISIBLE) showBrowser();
            else if (browser != null) browser.back();
        }
    };

    private final ActivityResultLauncher<String> notifyPermission = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(), granted -> status());
    private final ActivityResultLauncher<String> createDocument = registerForActivityResult(
            new ActivityResultContracts.CreateDocument("application/octet-stream"), this::export);
    private final ActivityResultLauncher<String[]> openDocument = registerForActivityResult(
            new ActivityResultContracts.OpenDocument(), this::restore);
    private final ActivityResultLauncher<Intent> confirmDevice = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), result -> {
                var request = pendingRecovery;
                pendingRecovery = null;
                if (request != null && result.getResultCode() == RESULT_OK) authenticate(request, null);
            });

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        app = getApplicationContext();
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
        bindActions();
        Reminders.setup(app);
        Phone.addListener(listener);
        Phone.addAlarmListener(alarmListener);
        mode = Phone.mode(app);
        planKey = Phone.status(app).optString("planKey");
        if (!active()) PlannerBrowser.clearStorage(app);
        if (state == null) receive(getIntent());
        upgrading = (mode.equals("setup") || mode.equals("paired")) && Recovery.method(app).isEmpty();
        route();
        if (upgrading) enrollUpgrade();
    }

    private void bindActions() {
        findViewById(R.id.connect).setOnClickListener(v -> connectForm());
        findViewById(R.id.local).setOnClickListener(v -> dialogs.local(zone -> {
            busy(R.string.opening);
            Phone.create(app, zone, finishWith(null));
        }));
        findViewById(R.id.pair).setOnClickListener(v -> pair());
        findViewById(R.id.cancel).setOnClickListener(v -> closeForm());
        code.setOnEditorActionListener((field, action, key) -> {
            if (action != EditorInfo.IME_ACTION_DONE) return false;
            pair();
            return true;
        });
        findViewById(R.id.open).setOnClickListener(v -> openPlan());
        findViewById(R.id.addresses).setOnClickListener(v -> addresses());
        findViewById(R.id.disconnect).setOnClickListener(v -> confirmDisconnect());
        findViewById(R.id.unpair).setOnClickListener(v -> confirmUnpair(false));
        findViewById(R.id.discard).setOnClickListener(v -> confirmUnpair(true));
        findViewById(R.id.refresh).setOnClickListener(v -> {
            if (upgrading) enrollUpgrade();
            else Phone.sync(app);
        });
        findViewById(R.id.retry_storage).setOnClickListener(v -> recreate());
        findViewById(R.id.recover).setOnClickListener(v -> recover(new RecoveryRequest(planKey, "locked")));
        findViewById(R.id.join).setOnClickListener(v -> {
            if (mode.equals("local")) connectForm();
            else {
                busy(R.string.connecting);
                Phone.preview(app, finishWith(this::review));
            }
        });
        findViewById(R.id.cancel_join).setOnClickListener(v -> dialogs.show(new AlertDialog.Builder(this)
                .setTitle(R.string.cancel_join).setMessage(R.string.cancel_join_hint)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.cancel_join, (dialog, button) -> {
                    busy(R.string.saving);
                    Phone.cancelJoin(app, finishWith(null));
                })));
        findViewById(R.id.export).setOnClickListener(v -> chooseExport(false));
        findViewById(R.id.export_original).setOnClickListener(v -> chooseExport(true));
        findViewById(R.id.remove_original).setOnClickListener(v -> dialogs.show(new AlertDialog.Builder(this)
                .setTitle(R.string.remove_original).setMessage(R.string.remove_original_hint)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.remove_original, (dialog, button) -> {
                    busy(R.string.saving);
                    Phone.discardOriginal(app, finishWith(result -> settings()));
                })));
        findViewById(R.id.restore).setOnClickListener(v -> {
            try {
                openDocument.launch(new String[]{"*/*"});
            } catch (ActivityNotFoundException unavailable) {
                message(getString(R.string.file_error));
            }
        });
        CompoundButton background = findViewById(R.id.background);
        background.setOnCheckedChangeListener((button, enabled) -> {
            if (enabled == Reminders.background(app)) return;
            Reminders.setBackground(app, enabled);
            status();
        });
        CompoundButton sync = findViewById(R.id.background_sync);
        sync.setOnCheckedChangeListener((button, enabled) -> {
            if (enabled != Phone.background(app)) Phone.setBackground(app, enabled);
        });
        findViewById(R.id.notifications).setOnClickListener(v -> openSettings(
                new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())));
        if (Build.VERSION.SDK_INT >= 31) {
            findViewById(R.id.timing).setOnClickListener(v -> openSettings(
                    new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                            .setData(Uri.fromParts("package", getPackageName(), null))));
        }
        findViewById(R.id.update).setOnClickListener(v -> {
            var provider = WebView.getCurrentWebViewPackage();
            String packageName = provider == null ? "com.google.android.webview" : provider.packageName;
            openSettings(new Intent(Intent.ACTION_VIEW,
                    Uri.parse("https://play.google.com/store/apps/details?id=" + packageName)));
        });
    }

    private void openSettings(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException unavailable) {
            message(getString(R.string.settings_missing));
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (receive(intent) && !working) showBrowser();
    }

    private boolean receive(Intent intent) {
        // Never replay a share or notification tap when returning from Recents.
        setIntent(new Intent(Intent.ACTION_MAIN));
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            int message = active() ? shares.accept(intent) : R.string.share_pair;
            if (message != 0) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
            return message == 0;
        }
        // An external intent is never a source of authority over the plan.
        var link = AlertLink.read(intent.getData());
        if (!active() || link == null) return false;
        pendingLink = link;
        return true;
    }

    @Override public String takeShare() {
        return shares.take();
    }

    private boolean active() {
        return Phone.readable(mode);
    }

    private boolean showing() {
        return browser != null && holder.getVisibility() == View.VISIBLE;
    }

    private boolean gone() {
        return isDestroyed() || isFinishing();
    }

    private void destroyBrowser() {
        if (browser != null) browser.close();
        browser = null;
        back.setEnabled(false);
    }

    @Override protected void onDestroy() {
        Phone.removeListener(listener);
        Phone.removeAlarmListener(alarmListener);
        dialogs.close();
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
        if (!upgrading) Phone.resume(app);
        changed();
        interactive();
        if (active()) Reminders.recheck(app, () -> {});
    }

    @Override protected void onPause() {
        resumed = false;
        if (browser != null) browser.display(null);
        Reminders.screen(app, false);
        Phone.pause(app);
        super.onPause();
    }

    // Mode and binding can change while a picker, system settings or a WebView is open.
    private void changed() {
        if (gone()) return;
        String next = Phone.mode(app);
        String key = Phone.status(app).optString("planKey");
        boolean transition = !mode.equals(next) || !key.equals(planKey);
        mode = next;
        if (transition) server.setText("");
        if (transition && (!active() || !key.equals(planKey))) {
            dialogs.close();
            destroyBrowser();
            shares.clear();
            pendingLink = null;
            pendingExport = null;
            pendingRecovery = null;
            webProblem = false;
            PlannerBrowser.clearStorage(app);
        }
        planKey = key;
        if (!working && transition) route();
        else if (!working && findViewById(R.id.device).isShown()) status();
        if (browser != null) browser.changed();
    }

    private void route() {
        if (mode.equals("locked") && !Phone.status(app).has("mode")) {
            screen(R.string.storage, R.id.storage);
            message(getString(R.string.storage_hint));
        } else if (mode.equals("empty")) {
            screen(R.string.app_name, R.id.welcome);
        } else if (mode.equals("locked")) {
            screen(R.string.locked_title, R.id.locked);
            String method = Recovery.method(app);
            boolean enrolled = method.equals("phrase") || method.equals("lock");
            visible(R.id.recover, enrolled);
            ((TextView) findViewById(R.id.locked_hint)).setText(enrolled ? R.string.locked_hint : R.string.no_recovery);
        } else if (active() && !upgrading) openPlan();
        else settings();
    }

    private void connectForm() {
        screen(R.string.pair_heading, R.id.setup);
        ((TextView) findViewById(R.id.pair)).setText(active() ? R.string.review_import : R.string.pair);
    }

    private void closeForm() {
        code.setText("");
        if (active()) settings();
        else route();
    }

    private void pair() {
        if (working) return;
        URI origin;
        try {
            origin = PlannerApi.origin(server.getText().toString());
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
        String label = name.getText().toString().trim();
        String value = code.getText().toString().trim();
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(code.getWindowToken(), 0);
        prepareRecovery(() -> {
            code.setText("");
            busy(R.string.connecting);
            Phone.pair(app, origin, label, value, finishWith(this::review, true));
        });
    }

    private void review(JSONObject result) {
        if (!mode.equals("join") || result == null) return;
        settings();
        try {
            dialogs.review(result, Phone.status(app).optString("origin"), choices -> {
                busy(R.string.connecting);
                Phone.join(app, choices, finishWith(null));
            });
        } catch (JSONException invalid) {
            message(getString(R.string.format_error));
        }
    }

    private void openPlan() {
        if (!active()) return;
        if (browser != null) {
            showBrowser();
            return;
        }
        screen(R.string.opening, 0);
        webProblem = false;
        try {
            browser = new PlannerBrowser(this, findViewById(R.id.browser), this);
            browser.start(pendingLink);
            pendingLink = null;
        } catch (UnsupportedOperationException outdated) {
            failed();
            message(getString(R.string.web_missing));
        } catch (RuntimeException unavailable) {
            failed();
        }
    }

    @Override public void opened() {
        if (!active() || working || findViewById(R.id.device).isShown()) return;
        showBrowser();
        if (resumed && Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !Device.storage(app).getBoolean("asked", false)) {
            Device.storage(app).edit().putBoolean("asked", true).apply();
            notifyPermission.launch(Manifest.permission.POST_NOTIFICATIONS);
        }
    }

    @Override public void interactive() {
        boolean visible = resumed && showing() && browser.interactive();
        if (!visible && browser != null) browser.display(null);
        Reminders.screen(app, visible);
        boolean paired = visible && mode.equals("paired");
        Phone.watchScreen(app, paired ? displayListener : null, paired ? browser.selection() : null);
    }

    @Override public void failed() {
        destroyBrowser();
        webProblem = true;
        settings();
        message(getString(R.string.web_failed));
    }

    @Override public void leave() {
        if (working || gone() || !showing()) return;
        back.setEnabled(false);
        try {
            getOnBackPressedDispatcher().onBackPressed();
        } finally {
            back.setEnabled(!gone() && browser != null);
        }
    }

    @Override public void settings() {
        screen(R.string.this_phone, R.id.device);
        status();
    }

    @Override public void addresses() {
        if (gone() || working || upgrading || dialogs.showing() || !mode.equals("paired")) return;
        var device = Device.current(app);
        var state = Phone.status(app);
        if (device == null || !mode.equals(state.optString("mode")) || !planKey.equals(state.optString("planKey"))) return;
        ServerAddresses saved;
        try {
            saved = ServerAddresses.load(app, device);
        } catch (IllegalStateException unreadable) {
            dialogs.show(new AlertDialog.Builder(this).setTitle(R.string.addresses)
                    .setMessage(R.string.addresses_unreadable).setPositiveButton(android.R.string.ok, null));
            return;
        }
        dialogs.addresses(planKey, saved);
    }

    private void chooseExport(boolean original) {
        dialogs.passphrase(original ? R.string.export_original : R.string.export, R.string.export_hint, true, phrase -> {
            pendingExport = new Export(planKey, original, phrase);
            try {
                String name = original ? "Planner-original-" : "Planner-";
                createDocument.launch(name + LocalDate.now() + ".planner");
            } catch (ActivityNotFoundException unavailable) {
                pendingExport = null;
                message(getString(R.string.file_error));
            }
        });
    }

    private boolean document(Uri uri) {
        if (uri == null || working) return false;
        if ("content".equals(uri.getScheme())) return true;
        message(getString(R.string.file_error));
        return false;
    }

    private void export(Uri uri) {
        Export request = pendingExport;
        pendingExport = null;
        if (!active() || !document(uri)) return;
        if (request == null || !request.key.equals(planKey)
                || !request.key.equals(Phone.status(app).optString("planKey"))) {
            settings();
            message(getString(R.string.export_retry));
            return;
        }
        busy(R.string.saving);
        Phone.Done done = finishWith(result -> {
            settings();
            message(getString(R.string.exported));
        });
        if (request.original) Phone.exportOriginal(app, uri, request.phrase, done);
        else Phone.exportBackup(app, uri, request.phrase, done);
    }

    private void restore(Uri uri) {
        if (!mode.equals("empty") || !document(uri)) return;
        dialogs.passphrase(R.string.restore, R.string.restore_hint, false, phrase -> {
            busy(R.string.saving);
            Phone.restoreBackup(app, uri, phrase, finishWith(null));
        });
    }

    // Upgrading an online-only installation. The credential can already exist
    // even though there has never been a local plan or a recovery method.
    private void enrollUpgrade() {
        prepareRecovery(() -> {
            upgrading = false;
            route();
            if (resumed) Phone.resume(app);
        });
    }

    private void prepareRecovery(Runnable next) {
        if (Recovery.secure(app)) enroll(null, next);
        else offerPassphrase(next);
    }

    private void offerPassphrase(Runnable next) {
        dialogs.recovery(upgrading, phrase -> {
            if (phrase == null) {
                Recovery.skip(app);
                next.run();
            } else enroll(phrase, next);
        });
    }

    private void enroll(String phrase, Runnable next) {
        busy(R.string.saving);
        AUTH.execute(() -> {
            try {
                if (phrase == null) Recovery.setDeviceLock(app);
                else Recovery.setPassphrase(app, phrase);
                runOnUiThread(() -> {
                    if (gone()) return;
                    working = false;
                    if (mode.equals("locked")) route();
                    else next.run();
                });
            } catch (GeneralSecurityException | IOException | RuntimeException unavailable) {
                runOnUiThread(() -> {
                    if (gone()) return;
                    working = false;
                    if (mode.equals("locked")) {
                        route();
                        return;
                    }
                    if (upgrading) settings();
                    else connectForm();
                    if (phrase == null) offerPassphrase(next);
                    else message(getString(R.string.recovery_failed));
                });
            }
        });
    }

    private void confirmDisconnect() {
        var state = Phone.status(app);
        var request = new RecoveryRequest(planKey, "paired");
        if (working || upgrading || !request.matches(state)) return;
        dialogs.show(new AlertDialog.Builder(this).setTitle(R.string.stop_sync)
                .setMessage(queue(state) + "\n\n" + getString(R.string.disconnect_hint))
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.stop_sync, (dialog, button) -> recover(request)));
    }

    @SuppressWarnings("deprecation")
    private void recover(RecoveryRequest request) {
        if (working || !request.matches(Phone.status(app))) return;
        int heading = request.mode.equals("locked") ? R.string.recover : R.string.stop_sync;
        if (Recovery.method(app).equals("phrase")) {
            dialogs.passphrase(heading, R.string.recovery_prompt, false, phrase -> authenticate(request, phrase));
            return;
        }
        if (Recovery.method(app).equals("lock") && Recovery.secure(app)) {
            int promptText = request.mode.equals("locked") ? R.string.recover_auth : R.string.disconnect_auth;
            Intent prompt = getSystemService(KeyguardManager.class).createConfirmDeviceCredentialIntent(
                    getString(heading), getString(promptText));
            if (prompt != null) {
                pendingRecovery = request;
                try {
                    confirmDevice.launch(prompt);
                    return;
                } catch (ActivityNotFoundException unavailable) {
                    pendingRecovery = null;
                }
            }
        }
        recoveryUnavailable(request);
    }

    private void recoveryUnavailable(RecoveryRequest request) {
        if (!request.matches(Phone.status(app))) return;
        if (request.mode.equals("locked")) {
            message(getString(R.string.recovery_unavailable));
            return;
        }
        dialogs.show(new AlertDialog.Builder(this).setTitle(R.string.stop_sync)
                .setMessage(R.string.disconnect_unavailable)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.export, (dialog, button) -> {
                    if (request.matches(Phone.status(app))) chooseExport(false);
                }));
    }

    private void authenticate(RecoveryRequest request, String phrase) {
        if (working || !request.matches(Phone.status(app))) return;
        busy(R.string.opening);
        AUTH.execute(() -> {
            boolean authorized = phrase == null ? Recovery.authorized(app) : Recovery.matches(app, phrase);
            runOnUiThread(() -> {
                if (gone()) return;
                if (!request.matches(Phone.status(app))) {
                    changed();
                    working = false;
                    route();
                } else if (!authorized) {
                    working = false;
                    if (request.mode.equals("locked")) route();
                    else settings();
                    recoveryUnavailable(request);
                } else if (request.mode.equals("locked")) Phone.recover(app, request.key, finishWith(null));
                else Phone.disconnect(app, request.key, finishWith(null));
            });
        });
    }

    private void confirmUnpair(boolean local) {
        boolean locked = mode.equals("locked");
        var state = Phone.status(app);
        var confirm = new AlertDialog.Builder(this)
                .setTitle(locked ? R.string.discard : local ? R.string.forget_phone : R.string.unpair)
                .setMessage(getString(R.string.discard_prompt)
                        + (state.optBoolean("original") ? "\n\n" + getString(R.string.discard_original) : "")
                        + (locked ? "" : "\n\n" + queue(state))
                        + (local && !locked ? "\n\n" + getString(R.string.cant_revoke) : ""))
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(local ? R.string.discard : R.string.unpair, (dialog, button) -> {
                    busy(R.string.saving);
                    Phone.unpair(app, local, (result, error) -> {
                        if (error == null) AUTH.execute(() -> Recovery.clear(app));
                        if (gone()) return;
                        if (error == null) upgrading = false;
                        finishWith(null).complete(result, error);
                        if (error != null && !local && (mode.equals("paired") || mode.equals("setup"))) {
                            confirmUnpair(true);
                        }
                    });
                });
        if (mode.equals("paired")) confirm.setNeutralButton(R.string.sync_first,
                (dialog, button) -> Phone.sync(app));
        dialogs.show(confirm);
    }

    private Phone.Done finishWith(Consumer<JSONObject> then) {
        return finishWith(then, false);
    }

    private Phone.Done finishWith(Consumer<JSONObject> then, boolean pairing) {
        return (result, error) -> {
            if (gone()) return;
            changed();
            working = false;
            if (error != null) {
                if (pairing && (mode.equals("empty") || mode.equals("local"))) connectForm();
                else if (active()) settings();
                else route();
                message(error);
                return;
            }
            route();
            if (then != null) then.accept(result);
        };
    }

    private void busy(int heading) {
        working = true;
        screen(heading, 0);
    }

    private String queue(JSONObject status) {
        var conflicts = status.optJSONArray("conflicts");
        return getString(R.string.pending, status.optInt("pending"), status.optInt("blocked"),
                conflicts == null ? 0 : conflicts.length())
                + (status.optBoolean("in_flight") ? "\n" + getString(R.string.uncertain) : "");
    }

    private void status() {
        if (findViewById(R.id.device).getVisibility() != View.VISIBLE) return;
        var state = Phone.status(app);
        boolean paired = mode.equals("paired");
        boolean joining = mode.equals("join");
        boolean setup = mode.equals("setup");
        visible(R.id.open, active() && !upgrading);
        ((TextView) findViewById(R.id.open)).setText(browser == null ? R.string.reopen : R.string.open);
        visible(R.id.update, webProblem);
        visible(R.id.refresh, paired || setup);
        findViewById(R.id.refresh).setEnabled(!state.optBoolean("syncing") && !state.optBoolean("switching"));
        visible(R.id.addresses, paired && !upgrading);
        visible(R.id.disconnect, paired && !upgrading);
        findViewById(R.id.disconnect).setEnabled(RecoveryRequest.queueReady(state));
        visible(R.id.export, active() && !upgrading);
        visible(R.id.original, active() && !upgrading && state.optBoolean("original"));
        visible(R.id.unpair, paired || setup);
        visible(R.id.join, mode.equals("local") || joining);
        ((TextView) findViewById(R.id.join)).setText(joining ? R.string.review_import : R.string.connect);
        visible(R.id.cancel_join, joining && !state.optBoolean("in_flight"));
        visible(R.id.background_sync, paired && !upgrading);
        visible(R.id.sync_hint, paired && !upgrading);
        visible(R.id.background, active());
        visible(R.id.alarm_hint, active());
        visible(R.id.timing, Build.VERSION.SDK_INT >= 31);
        ((CompoundButton) findViewById(R.id.background)).setChecked(Reminders.background(app));
        ((CompoundButton) findViewById(R.id.background_sync)).setChecked(Phone.background(app));
        var date = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT);
        var summary = new StringBuilder();
        if (upgrading) summary.append(getString(R.string.upgrade_hint));
        else if (setup) summary.append(getString(R.string.starting));
        else if (paired) {
            String origin = state.optString("origin");
            if (!origin.isEmpty()) summary.append(getString(R.string.address_selected,
                    dialogs.connection(state.optString("connection")), origin)).append('\n');
            summary.append(queue(state));
            long lastSync = state.optLong("lastSync");
            if (lastSync > 0) summary.append('\n').append(getString(R.string.synced, date.format(new Date(lastSync))));
        } else {
            summary.append(getString(R.string.phone_only));
            if (joining) summary.append('\n').append(getString(R.string.pending_import, state.optString("origin")));
        }
        if (state.optBoolean("syncing")) summary.append('\n').append(getString(R.string.syncing));
        String issue = state.optString("problem");
        if (!issue.isEmpty()) summary.append('\n').append(issue);
        if (active()) {
            long backup = state.optLong("lastBackup");
            if (backup > 0) summary.append('\n').append(getString(R.string.backup_date, date.format(new Date(backup))));
            else if (!paired) summary.append('\n').append(getString(R.string.only_copy));
            summary.append("\n\n").append(getString(state.optBoolean("enabled", true)
                    ? R.string.planner_on : R.string.planner_paused));
            if (Reminders.background(app) && state.optLong("through") > 0) {
                summary.append('\n').append(getString(R.string.alarm_date, date.format(new Date(state.optLong("through")))));
            }
            summary.append('\n').append(getString(Reminders.allowed(app)
                    ? R.string.notifications_allowed : R.string.notifications_blocked));
            summary.append('\n').append(getString(Reminders.precise(app) ? R.string.exact : R.string.inexact));
        }
        details.setText(summary);
    }

    private void visible(int id, boolean show) {
        findViewById(id).setVisibility(show ? View.VISIBLE : View.GONE);
    }

    private void message(String issue) {
        problem.setVisibility(issue == null ? View.GONE : View.VISIBLE);
        problem.setText(issue);
    }

    private void screen(int heading, int visible) {
        panel.setVisibility(View.VISIBLE);
        holder.setVisibility(View.GONE);
        interactive();
        title.setText(heading);
        message(null);
        for (int section : new int[]{R.id.welcome, R.id.setup, R.id.device, R.id.locked, R.id.storage}) {
            visible(section, section == visible);
        }
        panel.scrollTo(0, 0);
        back.setEnabled(visible == R.id.setup || browser != null || working);
    }

    private void showBrowser() {
        if (browser == null) return;
        dialogs.close();
        code.setText("");
        back.setEnabled(true);
        panel.setVisibility(View.GONE);
        holder.setVisibility(View.VISIBLE);
        interactive();
        browser.deliverShare();
        if (pendingLink != null) {
            browser.select(pendingLink);
            pendingLink = null;
        }
    }
}
