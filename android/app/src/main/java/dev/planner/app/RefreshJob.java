package dev.planner.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import java.util.HashMap;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;

/** Phone serializes synchronization. Local reminder maintenance never needs a network. */
public final class RefreshJob extends JobService {
    static final int PERIODIC = 1, SOON = 2, MAINTENANCE = 3;
    private final HashMap<Integer, JobParameters> running = new HashMap<>();

    static boolean permitted(int job, String mode, boolean reminders, boolean sync) {
        boolean registered = mode.equals("paired") || mode.equals("setup");
        return switch (job) {
            case MAINTENANCE -> reminders && (registered || mode.equals("local") || mode.equals("join"));
            case PERIODIC, SOON -> sync && registered;
            default -> false;
        };
    }

    private static boolean permitted(Context context, int job) {
        return permitted(job, Phone.mode(context), Reminders.background(context), Phone.background(context));
    }

    private static void ensure(Context context, int id) {
        var manager = context.getSystemService(JobScheduler.class);
        if (manager.getPendingJob(id) != null) return;
        var job = new JobInfo.Builder(id, new ComponentName(context, RefreshJob.class));
        if (id != MAINTENANCE) job.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
        if (id == SOON) {
            long backoff = ThreadLocalRandom.current().nextLong(30_000, 60_000);
            job.setBackoffCriteria(backoff, JobInfo.BACKOFF_POLICY_EXPONENTIAL);
        } else {
            long period = id == MAINTENANCE ? TimeUnit.HOURS.toMillis(12) : TimeUnit.MINUTES.toMillis(30);
            job.setPeriodic(period);
        }
        manager.schedule(job.setPersisted(true).build());
    }

    static void schedule(Context context) {
        if (permitted(context, PERIODIC)) ensure(context, PERIODIC);
        else cancel(context);
    }

    static void soon(Context context) {
        if (permitted(context, SOON)) ensure(context, SOON);
    }

    static void cancel(Context context) {
        var manager = context.getSystemService(JobScheduler.class);
        manager.cancel(PERIODIC);
        manager.cancel(SOON);
    }

    static void maintain(Context context, boolean enabled) {
        if (enabled) ensure(context, MAINTENANCE);
        else context.getSystemService(JobScheduler.class).cancel(MAINTENANCE);
    }

    @Override public boolean onStartJob(JobParameters parameters) {
        int id = parameters.getJobId();
        boolean local = id == MAINTENANCE;
        if (!permitted(this, id)) return false;
        running.put(id, parameters);
        var app = getApplicationContext();
        if (local) Reminders.recheck(app, () -> finish(parameters, true));
        else Phone.syncBackground(app, success -> finish(parameters, success));
        return true;
    }

    private void finish(JobParameters parameters, boolean success) {
        // A callback can arrive synchronously, after onStopJob, or during a newer run.
        new Handler(Looper.getMainLooper()).post(() -> {
            int id = parameters.getJobId();
            if (running.get(id) != parameters) return;
            running.remove(id);
            jobFinished(parameters, !success && id == SOON && permitted(this, id));
        });
    }

    @Override public boolean onStopJob(JobParameters parameters) {
        int id = parameters.getJobId();
        running.remove(id);
        return id == SOON && permitted(this, id);
    }
}
