package dev.planner.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

import org.json.JSONException;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Serialize native network operations so a late refresh cannot overwrite a more recent one. */
public final class RefreshJob extends JobService {
    static final ExecutorService NETWORK = Executors.newSingleThreadExecutor();
    static final int PERIODIC = 1, SOON = 2;

    private static JobInfo.Builder builder(Context context, int id) {
        return new JobInfo.Builder(id, new ComponentName(context, RefreshJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
    }

    static void schedule(Context context) {
        synchronized (Reminders.class) {
            if (!Reminders.background(context)) return;
            var manager = context.getSystemService(JobScheduler.class);
            if (manager.getPendingJob(PERIODIC) == null) {
                manager.schedule(builder(context, PERIODIC).setPeriodic(TimeUnit.MINUTES.toMillis(30))
                        .setPersisted(true).build());
            }
        }
    }

    static void soon(Context context) {
        synchronized (Reminders.class) {
            if (!Reminders.background(context)) return;
            var manager = context.getSystemService(JobScheduler.class);
            if (manager.getPendingJob(SOON) == null) manager.schedule(builder(context, SOON).build());
        }
    }

    static void cancel(Context context) {
        var manager = context.getSystemService(JobScheduler.class);
        manager.cancel(PERIODIC);
        manager.cancel(SOON);
    }

    // Returns the UI message to show if refresh failed, or zero on success.
    static int refresh(Context context) {
        long started = Reminders.generation();
        Device device = Device.current(context);
        if (device == null) return R.string.revoked;
        try {
            var identity = device.credential(context);
            String raw = PlannerApi.alarms(device.origin(), identity.token());
            var snapshot = AlarmQueue.read(raw, System.currentTimeMillis());
            Reminders.replace(context, device, started, snapshot);
            return 0;
        } catch (PlannerApi.Rejected error) {
            if (error.status == 401) {
                Reminders.clear(context);
                return R.string.revoked;
            }
            return R.string.sync_failed;
        } catch (GeneralSecurityException error) {
            return R.string.credential_error;
        } catch (JSONException | IllegalArgumentException | IOException error) {
            return R.string.sync_failed;
        }
    }

    @Override public boolean onStartJob(JobParameters parameters) {
        if (!Reminders.background(this)) return false;
        NETWORK.execute(() -> {
            int status = Reminders.background(this) ? refresh(getApplicationContext()) : 0;
            jobFinished(parameters, status == R.string.sync_failed && parameters.getJobId() == SOON
                    && Reminders.background(this));
        });
        return true;
    }

    @Override public boolean onStopJob(JobParameters parameters) {
        return parameters.getJobId() == SOON && Reminders.background(this);
    }
}
