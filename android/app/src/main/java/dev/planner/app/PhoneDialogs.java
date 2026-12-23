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
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.net.URI;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;

final class PhoneDialogs {
    private final Activity host;
    private AlertDialog active;

    PhoneDialogs(Activity host) {
        this.host = host;
    }

    boolean showing() {
        return active != null && active.isShowing();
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

    private TextView paragraph(LinearLayout box, int format, Object... args) {
        var label = new TextView(host);
        label.setText(host.getString(format, args));
        label.setTextSize(16);
        label.setPadding(0, 0, 0, box.getPaddingTop());
        box.addView(label);
        return label;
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

    String connection(String name) {
        return host.getString(name.equals("local") ? R.string.address_local : R.string.address_tailscale);
    }

    private Button action(LinearLayout box, int label, int description, String name, Runnable click) {
        var button = new Button(host);
        button.setAllCaps(false);
        button.setText(label);
        button.setContentDescription(host.getString(description, connection(name)));
        button.setOnClickListener(v -> click.run());
        box.addView(button);
        return button;
    }

    void addresses(String plan, ServerAddresses saved) {
        if (!saved.both()) {
            editAddress(plan, saved, false);
            return;
        }
        var box = fields();
        paragraph(box, R.string.address_selected, connection(saved.selected()), saved.active()).setTextIsSelectable(true);
        action(box, R.string.address_change, R.string.address_change_label, saved.selected(),
                () -> editAddress(plan, saved, true));
        paragraph(box, R.string.address_other, connection(saved.otherName()), saved.other()).setTextIsSelectable(true);
        action(box, R.string.address_change, R.string.address_change_label, saved.otherName(),
                () -> editAddress(plan, saved, false));
        action(box, R.string.address_remove, R.string.address_remove_label, saved.otherName(),
                () -> removeAddress(plan, saved));
        paragraph(box, R.string.address_keep);
        show(dialog(R.string.addresses, box, android.R.string.ok).setNegativeButton(null, null));
    }

    private AlertDialog.Builder addressStep(String plan, ServerAddresses saved, LinearLayout box, int action) {
        DialogInterface.OnCancelListener back = dialog -> {
            if (active == dialog && !host.isFinishing() && !host.isDestroyed()) addresses(plan, saved);
        };
        return dialog(R.string.addresses, box, action)
                .setNegativeButton(android.R.string.cancel, (dialog, button) -> back.onCancel(dialog))
                .setOnCancelListener(back);
    }

    private void removeAddress(String plan, ServerAddresses saved) {
        var box = fields();
        paragraph(box, R.string.address_remove_hint, saved.other(), connection(saved.selected()));
        var notice = notice(box);
        show(addressStep(plan, saved, box, R.string.address_remove)
                .setTitle(host.getString(R.string.address_remove_label, connection(saved.otherName()))));
        submit(() -> saveAddress(plan, saved, saved.edit(saved.otherName(), null), notice, Collections.emptyList()));
    }

    private void editAddress(String plan, ServerAddresses saved, boolean selected) {
        boolean adding = !selected && !saved.both();
        var box = fields();
        var controls = new ArrayList<View>();
        var local = new RadioButton(host);
        var heading = new TextView(host);
        if (adding) {
            paragraph(box, R.string.address_current, saved.active()).setTextIsSelectable(true);
            controls.add(action(box, R.string.address_change, R.string.address_change_label, saved.selected(),
                    () -> editAddress(plan, saved, true)));
            paragraph(box, R.string.address_label);
            var group = new RadioGroup(host);
            group.setOrientation(LinearLayout.HORIZONTAL);
            var tailscale = new RadioButton(host);
            for (var button : new RadioButton[]{local, tailscale}) {
                button.setId(View.generateViewId());
                button.setText(button == local ? R.string.address_local : R.string.address_tailscale);
                button.setMinHeight(Math.round(48 * host.getResources().getDisplayMetrics().density));
                group.addView(button, new RadioGroup.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
                controls.add(button);
            }
            group.setOnCheckedChangeListener((v, id) -> heading.setText(host.getString(
                    R.string.address_url, connection(id == local.getId() ? "tailscale" : "local"))));
            group.check(saved.selected().equals("local") ? local.getId() : tailscale.getId());
            box.addView(group);
        } else {
            String name = selected ? saved.selected() : saved.otherName();
            heading.setText(host.getString(R.string.address_url, connection(name)));
        }
        var input = new EditText(host);
        input.setId(View.generateViewId());
        input.setSingleLine();
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        input.setSaveEnabled(false);
        input.setHint(R.string.address_hint);
        if (!adding) input.setText((selected ? saved.active() : saved.other()).toString());
        heading.setLabelFor(input.getId());
        box.addView(heading);
        box.addView(input);
        controls.add(input);
        var notice = notice(box);
        paragraph(box, selected ? R.string.address_switch : R.string.address_check);
        paragraph(box, R.string.address_http);
        show(adding ? dialog(R.string.addresses, box, R.string.address_save)
                : addressStep(plan, saved, box, R.string.address_save));
        active.setCanceledOnTouchOutside(false);
        submit(() -> {
            notice.setVisibility(View.GONE);
            URI url;
            try {
                url = PlannerApi.origin(input.getText().toString());
            } catch (IllegalArgumentException invalid) {
                input.setError(host.getString(R.string.invalid_origin));
                input.requestFocus();
                return;
            }
            if (url.equals(saved.local()) || url.equals(saved.tailscale())) {
                input.setError(host.getString(R.string.address_distinct));
                input.requestFocus();
                return;
            }
            var labeled = adding
                    ? ServerAddresses.single(saved.active(), local.isChecked() ? "local" : "tailscale") : saved;
            var updated = labeled.edit(selected ? labeled.selected() : labeled.otherName(), url);
            saveAddress(plan, saved, updated, notice, controls);
        });
    }

    private TextView notice(LinearLayout box) {
        var notice = new TextView(host);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        notice.setVisibility(View.GONE);
        notice.setFocusableInTouchMode(true);
        box.addView(notice);
        return notice;
    }

    private void saveAddress(String plan, ServerAddresses saved, ServerAddresses updated,
                             TextView notice, List<View> controls) {
        var dialog = active;
        var save = dialog.getButton(DialogInterface.BUTTON_POSITIVE);
        var cancel = dialog.getButton(DialogInterface.BUTTON_NEGATIVE);
        if (!save.isEnabled()) return;
        var label = save.getText();
        dialog.setCancelable(false);
        save.setEnabled(false);
        save.setText(saved.both() && !updated.both() ? R.string.saving : R.string.address_checking);
        cancel.setEnabled(false);
        controls.forEach(control -> control.setEnabled(false));
        Phone.addresses(host.getApplicationContext(), plan, saved, updated, (result, error) -> {
            if (active != dialog || !dialog.isShowing()) return;
            if (error == null) {
                close();
                return;
            }
            dialog.setCancelable(true);
            save.setEnabled(true);
            save.setText(label);
            cancel.setEnabled(true);
            controls.forEach(control -> control.setEnabled(true));
            notice.setText(error);
            notice.setVisibility(View.VISIBLE);
            notice.requestFocus();
        });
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

    private void optional(LinearLayout box, String id, String text, Set<String> selected) {
        var copy = new CheckBox(host);
        copy.setText(text);
        copy.setOnCheckedChangeListener((button, checked) -> {
            if (checked) selected.add(id);
            else selected.remove(id);
        });
        box.addView(copy);
    }

    private String recordLabel(JSONObject record) throws JSONException {
        return recordLabel(record.getString("kind"), record.getString("title"));
    }

    private String recordLabel(String kind, String title) throws JSONException {
        int format = switch (kind) {
            case "task" -> R.string.import_task;
            case "event" -> R.string.import_appointment;
            case "list" -> R.string.import_list;
            case "tag" -> R.string.import_tag;
            case "view" -> R.string.import_view;
            default -> throw new JSONException("Unknown import record");
        };
        return host.getString(format, title);
    }

    private String changes(JSONArray fields) throws JSONException {
        var names = new ArrayList<String>();
        for (int i = 0; i < fields.length(); i++) {
            int label = switch (fields.getString(i)) {
                case "name" -> R.string.import_changed_name;
                case "color" -> R.string.import_changed_color;
                case "keep_on_list" -> R.string.import_changed_keep;
                case "filters" -> R.string.import_changed_filters;
                default -> throw new JSONException("Unknown changed field");
            };
            names.add(host.getString(label));
        }
        return host.getString(R.string.import_changes, String.join(", ", names));
    }

    // The two groups are both opt-in. Differing versions are excluded by ID,
    // whereas missing records require an explicit request to restore them.
    static JSONObject importBody(String stamp, JSONObject choices, JSONArray differing,
                                 JSONArray missing, Set<String> selected) throws JSONException {
        var ignore = new JSONArray();
        for (int i = 0; i < differing.length(); i++) {
            String id = differing.getJSONObject(i).getString("id");
            if (!selected.contains(id)) ignore.put(id);
        }
        var restore = new JSONArray();
        for (int i = 0; i < missing.length(); i++) {
            String id = missing.getJSONObject(i).getString("id");
            if (selected.contains(id)) restore.put(id);
        }
        return new JSONObject().put("stamp", stamp).put("choices", choices)
                .put("ignore", ignore).put("restore", restore);
    }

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
            String label = recordLabel(record.getString("kind"), record.getString("name"));
            rename.setHint(host.getString(R.string.import_name, label));
            if (!target.isEmpty()) {
                existing.setText(host.getString(R.string.import_map, record.getString("name")));
                existing.setOnCheckedChangeListener((v, checked) -> rename.setEnabled(!checked));
                existing.setChecked(true);
                box.addView(existing);
            } else paragraph(box, R.string.import_name, label);
            box.addView(rename);
            mappings.add(new Mapping(record.getString("id"), target, existing, rename));
        }

        var selected = new HashSet<String>();
        JSONArray differing = preview.getJSONArray("differing");
        if (differing.length() > 0) paragraph(box, R.string.import_different);
        boolean explainedCopies = false;
        for (int i = 0; i < differing.length(); i++) {
            var record = differing.getJSONObject(i);
            String label = host.getString(R.string.import_optional, recordLabel(record), record.getString("server_title"));
            if (record.has("changes")) {
                if (!explainedCopies) {
                    paragraph(box, R.string.import_copies);
                    explainedCopies = true;
                }
                label += "\n" + changes(record.getJSONArray("changes"));
            }
            optional(box, record.getString("id"), label, selected);
        }
        JSONArray missing = preview.getJSONArray("missing");
        if (missing.length() > 0) paragraph(box, R.string.import_missing);
        for (int i = 0; i < missing.length(); i++) {
            var record = missing.getJSONObject(i);
            optional(box, record.getString("id"), recordLabel(record), selected);
        }
        show(dialog(R.string.review_import, box, R.string.import_plan));
        submit(() -> {
            var choices = new JSONObject();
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
                var body = importBody(stamp, choices, differing, missing, selected);
                close();
                submit.accept(body);
            } catch (JSONException invalid) {
                throw new IllegalStateException(invalid);
            }
        });
    }
}
