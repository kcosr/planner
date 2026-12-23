package dev.planner.app;

import android.content.Context;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteException;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.UUID;

/**
 * One authoritative SQLite transaction contains the cursor, working records,
 * intent queue, exact in-flight bytes, undo and reminder inputs. No successful
 * transition is published or transmitted until endTransaction has returned.
 * Only the writer thread touches the replica. The small binding can be read
 * synchronously at process startup, including from a boot receiver.
 */
final class PlanStore extends SQLiteOpenHelper {
    record Binding(String key, String mode, String origin, String device, long synced, long backup) {
        static Binding fresh(String mode, Device paired) {
            return new Binding(UUID.randomUUID().toString(), mode,
                    paired == null ? "" : paired.origin().toString(), paired == null ? "" : paired.id(), 0, 0);
        }

        boolean matches(Device paired) {
            return paired != null && paired.id().equals(device) && paired.origin().toString().equals(origin);
        }
    }

    // A single note or pending import can exceed Android's CursorWindow.
    private static final int CHUNK = 64 * 1024;
    private volatile Binding binding;
    private volatile boolean original;
    private boolean dirty;
    private byte[] state;
    private volatile JSONObject status;

    PlanStore(Context app) {
        // Android's default corruption handler can delete the database. Never
        // replace potentially recoverable work with an empty planner.
        super(app, "planner.sqlite", null, 1, db -> { throw new SQLiteException("Unreadable planner"); });
        try (var row = getReadableDatabase().rawQuery("SELECT 1 FROM original LIMIT 1", null)) {
            original = row.moveToFirst();
        }
        try (var row = getReadableDatabase().rawQuery(
                "SELECT plan,mode,origin,device,synced,backup,dirty FROM active", null)) {
            if (row.moveToFirst()) {
                binding = new Binding(row.getString(0), row.getString(1), row.getString(2),
                        row.getString(3), row.getLong(4), row.getLong(5));
                dirty = row.getInt(6) != 0;
            }
        }
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE active (id INTEGER PRIMARY KEY CHECK(id=1), plan TEXT NOT NULL,"
                + "mode TEXT NOT NULL, origin TEXT NOT NULL, device TEXT NOT NULL, synced INTEGER NOT NULL,"
                + "backup INTEGER NOT NULL, size INTEGER NOT NULL, dirty INTEGER NOT NULL)");
        db.execSQL("CREATE TABLE original (part INTEGER PRIMARY KEY, bytes BLOB NOT NULL)");
        db.execSQL("CREATE TABLE replica (part INTEGER PRIMARY KEY, bytes BLOB NOT NULL)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        throw new SQLiteException("Update Planner to open this copy");
    }

    Binding binding() { return binding; }
    JSONObject status() { return status; }
    boolean hasOriginal() { return original; }

    // The owner may export the pre-join copy until explicitly removing it.
    byte[] original() {
        if (!original) throw new IllegalStateException();
        try (var row = getReadableDatabase().rawQuery("SELECT sum(length(bytes)) FROM original", null)) {
            if (!row.moveToFirst()) throw new SQLiteException("Missing original");
            return chunks("SELECT part,bytes FROM original ORDER BY part", row.getInt(0));
        }
    }

    void removeOriginal() {
        getWritableDatabase().execSQL("DELETE FROM original");
        original = false;
    }

    byte[] read() throws Exception {
        if (binding == null || state != null) return state;
        var db = getReadableDatabase();
        byte[] next;
        try (var row = db.rawQuery("SELECT size FROM active", null)) {
            if (!row.moveToFirst()) throw new SQLiteException("Missing planner");
            next = chunks("SELECT part,bytes FROM replica ORDER BY part", row.getInt(0));
        }
        JSONObject details = Engine.apply(next, "status", new JSONObject()).object();
        verify(binding, details);
        state = next;
        status = details;
        return state;
    }

    private byte[] chunks(String sql, int size) {
        byte[] next = new byte[size];
        int offset = 0;
        try (var rows = getReadableDatabase().rawQuery(sql, null)) {
            while (rows.moveToNext()) {
                byte[] bytes = rows.getBlob(1);
                if (rows.getLong(0) * CHUNK != offset || offset + bytes.length > next.length) {
                    throw new SQLiteException("Damaged planner");
                }
                System.arraycopy(bytes, 0, next, offset, bytes.length);
                offset += bytes.length;
            }
        }
        if (offset != next.length) throw new SQLiteException("Incomplete planner");
        return next;
    }

    private static void verify(Binding identity, JSONObject status) throws JSONException {
        if (status == null || (!identity.mode.equals("locked") && !status.getString("mode").equals(identity.mode))
                || (!identity.device.isEmpty() && !identity.device.equals(status.getString("device_id")))) {
            throw new SQLiteException("Unexpected plan identity");
        }
    }

    void save(Binding identity, Engine.Transition update) throws JSONException {
        verify(identity, update.status());
        byte[] next = update.state();
        if (next == null || next.length == 0) throw new SQLiteException("Empty planner");
        var db = getWritableDatabase();
        boolean changed = dirty || status == null || !identity.key.equals(binding.key)
                || update.status().getLong("alarm_seq") != status.getLong("alarm_seq");
        boolean joining = binding != null && binding.mode.equals("local") && identity.mode.equals("paired");
        db.beginTransaction();
        try {
            if (joining) {
                if (original) throw new IllegalStateException("Export and remove the earlier original first");
                db.execSQL("INSERT INTO original SELECT * FROM replica");
            }
            db.execSQL("INSERT OR REPLACE INTO active VALUES(1,?,?,?,?,?,?,?,?)",
                    new Object[]{identity.key, identity.mode, identity.origin, identity.device,
                            identity.synced, identity.backup, next.length, changed ? 1 : 0});
            try (var statement = db.compileStatement("INSERT OR REPLACE INTO replica VALUES(?,?)")) {
                for (int i = 0; i < next.length; i += CHUNK) {
                    int end = Math.min(i + CHUNK, next.length);
                    if (sameChunk(state, next, i, end)) continue;
                    statement.bindLong(1, i / CHUNK);
                    statement.bindBlob(2, Arrays.copyOfRange(next, i, end));
                    statement.executeInsert();
                }
            }
            db.execSQL("DELETE FROM replica WHERE part>?", new Object[]{(next.length - 1) / CHUNK});
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        dirty = changed;
        state = next;
        status = update.status();
        if (joining) original = true;
        binding = identity;
    }

    private static boolean sameChunk(byte[] old, byte[] next, int start, int end) {
        if (old == null || Math.min(old.length, start + CHUNK) != end) return false;
        for (int i = start; i < end; i++) if (old[i] != next[i]) return false;
        return true;
    }

    void contact(boolean export) {
        var b = binding;
        long now = System.currentTimeMillis();
        long synced = export ? b.synced : now;
        long backup = export ? now : b.backup;
        getWritableDatabase().execSQL("UPDATE active SET synced=?,backup=?", new Object[]{synced, backup});
        binding = new Binding(b.key, b.mode, b.origin, b.device, synced, backup);
    }

    boolean needsAlarms() { return dirty; }

    void armed(String plan, long generation) {
        if (dirty && binding != null && binding.key.equals(plan) && status.optLong("alarm_seq") == generation) {
            getWritableDatabase().execSQL("UPDATE active SET dirty=0");
            dirty = false;
        }
    }

    void lock() {
        var b = binding;
        var locked = new Binding(UUID.randomUUID().toString(), "locked", b.origin, b.device, b.synced, b.backup);
        getWritableDatabase().execSQL("UPDATE active SET plan=?,mode='locked' WHERE id=1", new Object[]{locked.key});
        binding = locked;
    }

    void discard() {
        var db = getWritableDatabase();
        db.beginTransaction();
        try {
            db.execSQL("DELETE FROM replica");
            db.execSQL("DELETE FROM active");
            db.execSQL("DELETE FROM original");
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        state = null;
        status = null;
        dirty = false;
        original = false;
        binding = null;
    }
}
