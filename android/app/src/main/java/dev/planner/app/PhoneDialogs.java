package dev.planner.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.text.InputType;
import android.text.format.Formatter;
import android.view.View;
import android.view.WindowManager;
import android.widget.ArrayAdapter;
import android.widget.AutoCompleteTextView;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.function.Consumer;

final class PhoneDialogs {
    private final Activity host;
    private AlertDialog active;

    PhoneDialogs(Activity host) {
        this.host = host;
    }

    void close() {
        if (active != null) active.dismiss();
        active = null;
    }

    void show(AlertDialog.Builder builder) {
        close();
        active = builder.show();
        active.setOnDismissListener(dialog -> {
            if (active == dialog) active = null;
        });
    }

    private LinearLayout fields() {
        var box = new LinearLayout(host);
        int pad = (int) (24 * host.getResources().getDisplayMetrics().density);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad / 2, pad, 0);
        return box;
    }

    private void paragraph(LinearLayout box, int format, Object... args) {
        var label = new TextView(host);
        label.setText(host.getString(format, args));
        label.setTextSize(16);
        label.setPadding(0, 0, 0, box.getPaddingTop());
        box.addView(label);
    }

    private AlertDialog.Builder dialog(int title, LinearLayout box, int action) {
        var scroller = new ScrollView(host);
        scroller.addView(box);
        return new AlertDialog.Builder(host).setTitle(title).setView(scroller)
                .setPositiveButton(action, null).setNegativeButton(android.R.string.cancel, null);
    }

    private void submit(Runnable click) {
        active.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(v -> click.run());
    }

    void local(Consumer<String> create) {
        var fields = fields();
        paragraph(fields, R.string.local_hint);
        paragraph(fields, R.string.zone_hint);
        var zone = new AutoCompleteTextView(host);
        var zones = new ArrayList<>(ZoneId.getAvailableZoneIds());
        Collections.sort(zones);
        String suggested = ZoneId.systemDefault().getId();
        zone.setAdapter(new ArrayAdapter<>(host, android.R.layout.simple_dropdown_item_1line, zones));
        zone.setText(zones.contains(suggested) ? suggested : "UTC", false);
        zone.setThreshold(1);
        zone.setSingleLine();
        zone.setSelectAllOnFocus(true);
        zone.setHint(R.string.zone_hint);
        zone.setOnClickListener(v -> zone.showDropDown());
        fields.addView(zone);
        show(dialog(R.string.local, fields, R.string.create));
        submit(() -> {
            String selected = zone.getText().toString().trim();
            if (!zones.contains(selected)) {
                zone.setError(host.getString(R.string.zone_invalid));
                return;
            }
            close();
            create.accept(selected);
        });
    }

    private EditText secret(LinearLayout fields, int label) {
        var edit = new EditText(host);
        edit.setSingleLine();
        edit.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        edit.setHint(label);
        edit.setSaveEnabled(false);
        edit.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        fields.addView(edit);
        return edit;
    }

    void recovery(boolean upgrading, Consumer<String> complete) {
        passphrase(R.string.recovery_setup, R.string.recovery_hint, true, upgrading, complete);
    }

    void passphrase(int title, int hint, boolean repeat, Consumer<String> complete) {
        passphrase(title, hint, repeat, false, complete);
    }

    private void passphrase(int title, int hint, boolean repeat, boolean upgrading, Consumer<String> complete) {
        var box = fields();
        paragraph(box, hint);
        if (hint == R.string.export_hint || hint == R.string.restore_hint) {
            long limit = Runtime.getRuntime().maxMemory() / 5;
            paragraph(box, R.string.backup_limit, Formatter.formatShortFileSize(host, limit));
        }
        var first = secret(box, R.string.passphrase);
        var second = repeat ? secret(box, R.string.confirm_phrase) : null;
        var builder = dialog(title, box, android.R.string.ok);
        if (title == R.string.recovery_setup) {
            // On an upgrade there is already a registration waiting to download.
            // Both explicit choices continue setup. Fresh pairing can still be cancelled.
            if (upgrading) builder.setCancelable(false).setNegativeButton(null, null);
            builder.setNeutralButton(R.string.skip, (dialog, button) -> complete.accept(null));
        }
        show(builder);
        active.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        submit(() -> {
            String value = first.getText().toString();
            if (value.trim().isEmpty() || (repeat && value.length() < 12)) {
                first.setError(host.getString(repeat ? R.string.phrase_length : R.string.required));
                return;
            }
            if (second != null && !value.contentEquals(second.getText())) {
                second.setError(host.getString(R.string.phrase_mismatch));
                return;
            }
            close();
            complete.accept(value);
        });
    }

    private record Mapping(String id, String target, CheckBox existing, EditText rename) {}

    void review(JSONObject preview, String address, Consumer<JSONObject> submit) throws JSONException {
        var box = fields();
        String stamp = preview.getString("stamp");
        paragraph(box, R.string.import_hint, address);
        paragraph(box, R.string.import_counts, preview.getInt("items"), preview.getInt("lists"),
                preview.getInt("tags"), preview.getInt("views"));
        paragraph(box, R.string.import_duplicates, preview.getInt("unchanged"), preview.getInt("duplicates"));
        JSONArray examples = preview.getJSONArray("examples");
        for (int i = 0; i < examples.length(); i++) {
            var line = new TextView(host);
            line.setText(examples.getString(i));
            box.addView(line);
        }
        String from = preview.getString("from_zone"), to = preview.getString("to_zone");
        if (!from.equals(to)) paragraph(box, R.string.import_zone, from, to);
        if (preview.getInt("untransferred") > 0) {
            paragraph(box, R.string.import_alerts, preview.getInt("untransferred"), preview.getInt("reminders"));
        }
        JSONArray tags = preview.getJSONArray("matched_tags");
        if (tags.length() > 0) {
            var names = new ArrayList<String>();
            for (int i = 0; i < tags.length(); i++) names.add("#" + tags.getString(i));
            paragraph(box, R.string.import_matching, String.join(", ", names));
        }

        var mappings = new ArrayList<Mapping>();
        JSONArray collisions = preview.getJSONArray("collisions");
        for (int i = 0; i < collisions.length(); i++) {
            var record = collisions.getJSONObject(i);
            String target = record.optString("target", "");
            var existing = new CheckBox(host);
            var rename = new EditText(host);
            rename.setSingleLine();
            rename.setText(record.getString("rename"));
            rename.setHint(host.getString(R.string.import_name, record.getString("name")));
            if (!target.isEmpty()) {
                existing.setText(host.getString(R.string.import_map, record.getString("name")));
                existing.setOnCheckedChangeListener((v, checked) -> rename.setEnabled(!checked));
                existing.setChecked(true);
                box.addView(existing);
            } else paragraph(box, R.string.import_name, record.getString("name"));
            box.addView(rename);
            mappings.add(new Mapping(record.getString("id"), target, existing, rename));
        }

        var copies = new ArrayList<CheckBox>();
        JSONArray differing = preview.getJSONArray("differing");
        if (differing.length() > 0) paragraph(box, R.string.import_different);
        for (int i = 0; i < differing.length(); i++) {
            var record = differing.getJSONObject(i);
            var copy = new CheckBox(host);
            copy.setText(host.getString(R.string.import_optional, record.getString("title"),
                    record.getString("server_title")));
            copy.setTag(record.getString("id"));
            box.addView(copy);
            copies.add(copy);
        }
        show(dialog(R.string.review_import, box, R.string.import_plan));
        submit(() -> {
            var choices = new JSONObject();
            var ignore = new JSONArray();
            try {
                for (var map : mappings) {
                    boolean use = map.existing.isChecked();
                    String name = map.rename.getText().toString().trim();
                    if (!use && name.isEmpty()) {
                        map.rename.setError(host.getString(R.string.required));
                        map.rename.requestFocus();
                        return;
                    }
                    choices.put(map.id, new JSONObject().put(use ? "target" : "rename", use ? map.target : name));
                }
                for (var copy : copies) if (!copy.isChecked()) ignore.put(copy.getTag());
                var body = new JSONObject().put("stamp", stamp).put("choices", choices).put("ignore", ignore);
                close();
                submit.accept(body);
            } catch (JSONException invalid) {
                throw new IllegalStateException(invalid);
            }
        });
    }
}
