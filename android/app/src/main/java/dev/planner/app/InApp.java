package dev.planner.app;

/** Only a resumed Planner page can accept an alert. */
record InApp(long from, long until) {
    static final InApp HIDDEN = new InApp(0, 0);

    boolean showing() {
        return until == Long.MAX_VALUE;
    }

    InApp show(boolean visible, long now) {
        if (visible == showing()) return this;
        return visible ? new InApp(now, Long.MAX_VALUE) : new InApp(from, now);
    }

    boolean covered(long at) {
        return from <= at && at < until;
    }

    // Delayed wakes go to the currently visible page. With background reminders
    // off, only alarms due during this visit are eligible.
    boolean accepts(long at, boolean background) {
        return showing() && (background || covered(at));
    }
}
